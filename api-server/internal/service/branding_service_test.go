package service

import (
	"context"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
)

// brandingRepoStub holds one image per slot and counts how often an
// image's bytes are loaded.
type brandingRepoStub struct {
	settings string
	images   map[string]*repository.BrandingImage
	loads    int
}

func (r *brandingRepoStub) Settings(context.Context) ([]byte, error) {
	return []byte(r.settings), nil
}
func (r *brandingRepoStub) SaveSettings(context.Context, []byte, time.Time) error { return nil }
func (r *brandingRepoStub) ImageETags(context.Context) (map[string]string, error) {
	out := map[string]string{}
	for slot, img := range r.images {
		out[slot] = img.ETag
	}
	return out, nil
}
func (r *brandingRepoStub) Image(_ context.Context, slot string) (*repository.BrandingImage, error) {
	img, found := r.images[slot]
	if !found {
		return nil, repository.ErrBrandingImageNotFound
	}
	r.loads++
	// A database hands out a fresh copy on each read.
	fresh := *img
	fresh.Data = append([]byte(nil), img.Data...)
	return &fresh, nil
}
func (r *brandingRepoStub) SaveImage(_ context.Context, img *repository.BrandingImage, _ time.Time) error {
	r.images[img.Slot] = img
	return nil
}
func (r *brandingRepoStub) DeleteImage(_ context.Context, slot string) error {
	delete(r.images, slot)
	return nil
}

// Every visitor reads the images without a credential: however many ask,
// the process holds one copy of each, replaced when the stored one changes
// (another replica's upload included, hence the ETag checked each time).
func TestBrandingImageIsLoadedOncePerVersion(t *testing.T) {
	repo := &brandingRepoStub{images: map[string]*repository.BrandingImage{
		"wallpaper-light": {Slot: "wallpaper-light", ContentType: "image/png", Data: []byte("first"), ETag: "e1"},
	}}
	svc := NewBrandingService(repo, nil)
	ctx := context.Background()
	read := func() *repository.BrandingImage {
		t.Helper()
		img, notModified, err := svc.Image(ctx, "wallpaper-light", "")
		if err != nil || notModified {
			t.Fatalf("notModified=%v err=%v", notModified, err)
		}
		return img
	}

	first := read()
	for range 3 {
		if again := read(); &again.Data[0] != &first.Data[0] {
			t.Fatal("a second read holds its own copy of the image")
		}
	}
	if repo.loads != 1 {
		t.Fatalf("the image was loaded %d times for one version", repo.loads)
	}

	// Replaced behind this process's back.
	repo.images["wallpaper-light"] = &repository.BrandingImage{Slot: "wallpaper-light", ContentType: "image/png", Data: []byte("second"), ETag: "e2"}
	if got := read(); string(got.Data) != "second" || got.ETag != "e2" {
		t.Fatalf("a stale image is served: %s %s", got.Data, got.ETag)
	}
	read()
	if repo.loads != 2 {
		t.Fatalf("the image was loaded %d times for two versions", repo.loads)
	}

	delete(repo.images, "wallpaper-light")
	if _, _, err := svc.Image(ctx, "wallpaper-light", ""); err == nil {
		t.Fatal("a deleted image is still served")
	}
}

// A browser revalidating the image it holds is answered while the bytes
// are being loaded for someone else.
func TestBrandingImageNotModifiedDoesNotWaitForALoad(t *testing.T) {
	svc := NewBrandingService(&brandingRepoStub{images: map[string]*repository.BrandingImage{
		"favicon": {Slot: "favicon", ETag: "e1"},
	}}, nil)
	svc.imagesMu.Lock()
	defer svc.imagesMu.Unlock()
	done := make(chan bool, 1)
	go func() {
		_, notModified, err := svc.Image(context.Background(), "favicon", `"e1"`)
		done <- notModified && err == nil
	}()
	select {
	case ok := <-done:
		if !ok {
			t.Fatal("a matching ETag is not answered as not modified")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a matching ETag waits for the load lock")
	}
}

type auditRepoStub struct{ repository.AuditRepository }

func (auditRepoStub) Insert(context.Context, *model.AuditLog) error { return nil }

func TestBrandingDeleteImageDropsTheCachedBytes(t *testing.T) {
	svc := NewBrandingService(&brandingRepoStub{images: map[string]*repository.BrandingImage{
		"favicon":   {Slot: "favicon", Data: []byte("x"), ETag: "e1"},
		"logo-dark": {Slot: "logo-dark", Data: []byte("y"), ETag: "e2"},
	}}, NewAuditService(auditRepoStub{}))
	ctx := context.Background()
	for _, slot := range []string{"favicon", "logo-dark"} {
		if _, _, err := svc.Image(ctx, slot, ""); err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.DeleteImage(ctx, Actor{}, "favicon"); err != nil {
		t.Fatal(err)
	}
	if svc.images["favicon"] != nil || svc.images["logo-dark"] == nil {
		t.Fatalf("the cache must lose the deleted slot and only it: %v", svc.images)
	}
}

// The anonymous read keeps what is marked public, not what is not marked
// reserved: a value this version does not know stays out.
func TestBrandingPublicReadKeepsOnlyPublicVisibilities(t *testing.T) {
	repo := &brandingRepoStub{settings: `{
		"announcement": {"text": "for later", "level": "info", "visibility": "admins"},
		"footerLinks": [
			{"label": "everywhere", "visibility": "everywhere"},
			{"label": "before", "visibility": "before-sign-in"},
			{"label": "after", "visibility": "after-sign-in"},
			{"label": "unknown", "visibility": "admins"},
			{"label": "unset"}
		]}`}
	public, err := NewBrandingService(repo, nil).Get(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if public.Announcement != nil {
		t.Errorf("the anonymous read carries the announcement %+v", public.Announcement)
	}
	if len(public.FooterLinks) != 2 || public.FooterLinks[0].Label != "everywhere" || public.FooterLinks[1].Label != "before" {
		t.Errorf("the anonymous read carries %+v", public.FooterLinks)
	}
}

// A document stored before the wallpaper and sign-in options existed reads
// back with their defaults, for an anonymous caller too.
func TestBrandingOldDocumentReadsTheNewDefaults(t *testing.T) {
	repo := &brandingRepoStub{settings: `{"productName":"Acme","login":{"layout":"centered","title":"Hi","subtitle":""}}`}
	for _, signedIn := range []bool{false, true} {
		got, err := NewBrandingService(repo, nil).Get(context.Background(), signedIn)
		if err != nil {
			t.Fatal(err)
		}
		if got.Login != (model.BrandingLogin{Layout: "centered", Title: "Hi", Visual: "desktop"}) ||
			got.Wallpaper != (model.BrandingWallpaper{Mode: "waas", Pattern: "plis", Veil: 75}) {
			t.Errorf("signedIn %v: %+v", signedIn, got)
		}
	}
}

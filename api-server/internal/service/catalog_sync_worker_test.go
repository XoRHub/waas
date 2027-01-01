package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"

	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/catalog"
)

const workerCatalogManifest = `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def
    os: linux
    app: firefox
    version: "1.0.0"
    icon: firefox
    displayName: Firefox
    description: "  Managed, policy-hardened Firefox in a kiosk session.  "
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
    os: weirdos
    app: ubuntu-xfce
`

// catalogWorkerFixture builds a CatalogSyncWorker on a fake k8s client
// (status subresource enabled for WorkspaceImage) and a real
// SQLCatalogRepository backed by a throwaway sqlite file.
func catalogWorkerFixture(t *testing.T, objs ...client.Object) (*CatalogSyncWorker, client.WithWatch, repository.CatalogRepository) {
	t.Helper()
	c := fake.NewClientBuilder().
		WithScheme(k8s.Scheme).
		WithObjects(objs...).
		WithStatusSubresource(&waasv1alpha2.WorkspaceImage{}).
		Build()
	db, err := database.Open(filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	catalogRepo := repository.NewSQLCatalogRepository(db)
	w := NewCatalogSyncWorker(c, "default", catalogRepo, 42*time.Minute)
	return w, c, catalogRepo
}

func workerRegistryImage(name string, cat *waasv1alpha2.ImageCatalogSpec) *waasv1alpha2.WorkspaceImage {
	return &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "default"},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "XorHub images",
			Registry:    "ghcr.io/xorhub/waas-workspace-images",
			Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC},
			Enabled:     true,
			Catalog:     cat,
		},
	}
}

func workerURLSource(url string) *waasv1alpha2.ImageCatalogSpec {
	return &waasv1alpha2.ImageCatalogSpec{From: waasv1alpha2.ImageCatalogSource{URL: url}}
}

func workerCatalogStatus(t *testing.T, c client.Client, namespace, name string) *waasv1alpha2.ImageCatalogStatus {
	t.Helper()
	got := &waasv1alpha2.WorkspaceImage{}
	if err := c.Get(context.Background(), types.NamespacedName{Namespace: namespace, Name: name}, got); err != nil {
		t.Fatalf("Get: %v", err)
	}
	return got.Status.Catalog
}

// waitForCondition is the package's bounded-wait helper: every wait
// synchronizes on an observable effect (an HTTP hit, a database row) —
// never an arbitrary sleep.
func waitForCondition(t *testing.T, msg string, cond func() bool) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for !cond() {
		select {
		case <-deadline:
			t.Fatal(msg)
		case <-time.After(10 * time.Millisecond):
		}
	}
}

// waitForEntries blocks until the image has n catalog entries — the
// observable end of an asynchronous sync.
func waitForEntries(t *testing.T, repo repository.CatalogRepository, name string, n int) {
	t.Helper()
	waitForCondition(t, fmt.Sprintf("%s never reached %d catalog entries", name, n), func() bool {
		entries, err := repo.ListEntries(context.Background(), name)
		if err != nil {
			t.Fatal(err)
		}
		return len(entries) == n
	})
}

// repointSource re-points an image's catalog source, retrying on
// conflict: the worker status-patches the same object as soon as a sync
// lands (and waitForEntries returns BEFORE that patch, since
// ReplaceEntries precedes it), so a plain read-modify-Update would flake
// on the resourceVersion check.
func repointSource(t *testing.T, c client.Client, name, url string) {
	t.Helper()
	ctx := context.Background()
	key := types.NamespacedName{Namespace: "default", Name: name}
	waitForCondition(t, "re-pointing "+name+" kept conflicting", func() bool {
		got := &waasv1alpha2.WorkspaceImage{}
		if err := c.Get(ctx, key, got); err != nil {
			t.Fatal(err)
		}
		got.Spec.Catalog = workerURLSource(url)
		err := c.Update(ctx, got)
		if err != nil && !apierrors.IsConflict(err) {
			t.Fatal(err)
		}
		return err == nil
	})
}

// countingCatalogServer serves workerCatalogManifest on every path and
// counts hits per path, so a test can prove which sources were fetched
// and how many times.
func countingCatalogServer(t *testing.T) (*httptest.Server, func(path string) int) {
	t.Helper()
	var mu sync.Mutex
	hits := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(wr http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits[r.URL.Path]++
		mu.Unlock()
		_, _ = wr.Write([]byte(workerCatalogManifest))
	}))
	t.Cleanup(srv.Close)
	return srv, func(path string) int {
		mu.Lock()
		defer mu.Unlock()
		return hits[path]
	}
}

// watchSyncFixture wires the fixture exactly like main.go: the shared
// image watch with the worker as observer plus the RunEventSync
// consumer — with the ticker disabled (interval 0), the configuration
// where the watch path must carry manifest creations on its own.
//
// It only returns once the watch is proven live: a fake-client watch
// delivers nothing emitted before its (goroutine-side) registration, so
// a warmup image's source is re-pointed until one of its syncs lands.
func watchSyncFixture(t *testing.T, srvURL string) (*CatalogSyncWorker, client.WithWatch, repository.CatalogRepository) {
	t.Helper()
	w, c, catalogRepo := catalogWorkerFixture(t)
	w.interval = 0
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	hub := NewEventHub()
	go hub.RunWatchWithObserver(ctx, c, &waasv1alpha2.WorkspaceImageList{}, "images", nil,
		w.OnImageEvent, client.InNamespace("default"))
	go w.RunEventSync(ctx)

	warmup := workerRegistryImage("watch-warmup", workerURLSource(srvURL+"/warmup"))
	if err := c.Create(ctx, warmup); err != nil {
		t.Fatalf("creating warmup image: %v", err)
	}
	deadline := time.After(3 * time.Second)
	for i := 0; ; i++ {
		entries, err := catalogRepo.ListEntries(ctx, "watch-warmup")
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) > 0 {
			return w, c, catalogRepo
		}
		select {
		case <-deadline:
			t.Fatal("watch never became live")
		case <-time.After(20 * time.Millisecond):
		}
		repointSource(t, c, "watch-warmup", fmt.Sprintf("%s/warmup/%d", srvURL, i))
	}
}

// TestCatalogWorkerWatchSyncsManifestCreations covers the GitOps path
// end to end: a WorkspaceImage applied through the k8s API syncs
// without any tick (the ticker is disabled), a pure status patch does
// not refetch, and repointing spec.catalog does.
func TestCatalogWorkerWatchSyncsManifestCreations(t *testing.T) {
	srv, hitCount := countingCatalogServer(t)
	_, c, catalogRepo := watchSyncFixture(t, srv.URL)
	ctx := context.Background()

	img := workerRegistryImage("manifest-img", workerURLSource(srv.URL+"/a"))
	if err := c.Create(ctx, img); err != nil {
		t.Fatalf("Create: %v", err)
	}
	waitForEntries(t, catalogRepo, "manifest-img", 2)
	if got := hitCount("/a"); got != 1 {
		t.Fatalf("manifest fetches = %d after creation, want 1", got)
	}

	// A pure status patch (what every sync emits) must not refetch. The
	// proof is ordered, not timed: watch events are delivered in order,
	// so once the later source change has synced, the status event has
	// necessarily been processed — without a fetch.
	// The sync stores its entries before it writes the status.
	got := &waasv1alpha2.WorkspaceImage{}
	waitForCondition(t, "the sync never wrote its status", func() bool {
		if err := c.Get(ctx, types.NamespacedName{Namespace: "default", Name: "manifest-img"}, got); err != nil {
			t.Fatal(err)
		}
		return got.Status.Catalog != nil
	})
	orig := got.DeepCopy()
	got.Status.Catalog.LastSyncError = "poked by test"
	if err := c.Status().Patch(ctx, got, client.MergeFrom(orig)); err != nil {
		t.Fatalf("status patch: %v", err)
	}
	repointSource(t, c, "manifest-img", srv.URL+"/b")
	waitForCondition(t, "source change never triggered a re-fetch", func() bool { return hitCount("/b") == 1 })
	if got := hitCount("/a"); got != 1 {
		t.Fatalf("manifest fetches = %d on the old source, want still 1 (status patch must not refetch)", got)
	}
}

// TestCatalogWorkerOnImageEventDiscriminant pins the watch handler's
// decision table without goroutines: what lands in the pending set is
// asserted directly, so re-deliveries and status noise are proven
// no-ops deterministically (regardless of fake-vs-real generation
// semantics — the discriminant is the source itself).
func TestCatalogWorkerOnImageEventDiscriminant(t *testing.T) {
	srv, _ := countingCatalogServer(t)
	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, _, _ := catalogWorkerFixture(t, img)
	ctx := context.Background()

	if err := w.syncOne(ctx, img); err != nil {
		t.Fatalf("initial sync: %v", err)
	}

	// ADDED re-delivery (watch restart re-lists everything): no-op.
	w.OnImageEvent(watch.Added, img)
	if pending := w.drainPending(); len(pending) != 0 {
		t.Fatalf("ADDED re-delivery queued %v, want nothing", pending)
	}

	// Status-only MODIFIED (every sync emits one): no-op.
	statusOnly := img.DeepCopy()
	statusOnly.Status.Catalog = &waasv1alpha2.ImageCatalogStatus{LastSyncError: "x"}
	w.OnImageEvent(watch.Modified, statusOnly)
	if pending := w.drainPending(); len(pending) != 0 {
		t.Fatalf("status-only change queued %v, want nothing", pending)
	}

	// Non-WorkspaceImage objects flow through the same hub: ignored.
	w.OnImageEvent(watch.Added, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "s", Namespace: "default"}})
	if pending := w.drainPending(); len(pending) != 0 {
		t.Fatalf("foreign object queued %v, want nothing", pending)
	}

	// A moved source queues a sync.
	moved := img.DeepCopy()
	moved.Spec.Catalog = workerURLSource(srv.URL + "/v2")
	w.OnImageEvent(watch.Modified, moved)
	if pending := w.drainPending(); len(pending) != 1 || pending[0] != "waas-images" {
		t.Fatalf("source change queued %v, want [waas-images]", pending)
	}

	// Removing the source forgets it, so re-adding the SAME source
	// resyncs instead of being mistaken for already-synced.
	removed := img.DeepCopy()
	removed.Spec.Catalog = nil
	w.OnImageEvent(watch.Modified, removed)
	w.OnImageEvent(watch.Modified, img)
	if pending := w.drainPending(); len(pending) != 1 {
		t.Fatalf("re-added source queued %v, want one sync", pending)
	}

	// DELETED purges the tracking: a deleted-then-recreated image (same
	// name, same source) resyncs.
	if err := w.syncOne(ctx, img); err != nil {
		t.Fatalf("re-sync: %v", err)
	}
	w.OnImageEvent(watch.Deleted, img)
	w.OnImageEvent(watch.Added, img)
	if pending := w.drainPending(); len(pending) != 1 {
		t.Fatalf("recreated image queued %v, want one sync", pending)
	}
}

func TestCatalogSyncWorkerSuccessPopulatesTable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)

	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("catalog_entries = %+v, want 2 rows", entries)
	}
	// Unknown os values degrade to empty (enum-safe), not fail the sync.
	for _, e := range entries {
		if e.Image == "ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc" && e.OS != "" {
			t.Errorf("unknown os should normalize to empty, got %q", e.OS)
		}
		// The description survives full-length (no 80-char shortening),
		// only trimmed.
		if e.Image == "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def" && e.Description != "Managed, policy-hardened Firefox in a kiosk session." {
			t.Errorf("description should round-trip trimmed, got %q", e.Description)
		}
	}

	st := workerCatalogStatus(t, c, "default", "waas-images")
	if st == nil || st.Source != catalogSourceFetched || st.LastSyncTime == nil || st.LastSyncError != "" {
		t.Fatalf("sync bookkeeping wrong: %+v", st)
	}
}

const workerRecommendationManifest = `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
    os: linux
    app: ubuntu-xfce
    profile: hardened
    recommended:
      podSecurityContext:
        runAsUser: 1000
      securityContext:
        readOnlyRootFilesystem: true
      env:
        - name: WAAS_AUDIO_ENABLED
          protocols: [vnc]
          requires: [WAAS_AUDIO_SINK]
`

func TestCatalogSyncWorkerCopiesRecommendation(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerRecommendationManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, _, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)

	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("catalog_entries = %+v, want 1 row", entries)
	}
	e := entries[0]
	if e.Profile != "hardened" {
		t.Errorf("profile = %q, want hardened", e.Profile)
	}
	if e.Recommended == nil {
		t.Fatal("recommended = nil, want populated")
	}
	var got struct {
		PodSecurityContext struct {
			RunAsUser int64 `json:"runAsUser"`
		} `json:"podSecurityContext"`
		SecurityContext struct {
			ReadOnlyRootFilesystem bool `json:"readOnlyRootFilesystem"`
		} `json:"securityContext"`
		Env []struct {
			Name      string   `json:"name"`
			Protocols []string `json:"protocols"`
			Requires  []string `json:"requires"`
		} `json:"env"`
	}
	if err := json.Unmarshal(e.Recommended, &got); err != nil {
		t.Fatalf("recommended did not land as valid JSON: %v (%s)", err, e.Recommended)
	}
	if got.PodSecurityContext.RunAsUser != 1000 || !got.SecurityContext.ReadOnlyRootFilesystem {
		t.Errorf("recommended mismatch: %+v", got)
	}
	if len(got.Env) != 1 || got.Env[0].Name != "WAAS_AUDIO_ENABLED" || len(got.Env[0].Requires) != 1 || got.Env[0].Requires[0] != "WAAS_AUDIO_SINK" {
		t.Errorf("env hint mismatch: %+v", got.Env)
	}
}

func TestCatalogSyncWorkerCopiesKasmVNC(t *testing.T) {
	manifest := `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: docker.io/kasmweb/terminal:1.19.0
    kasmvnc:
      version: "1.5.1"
      defaults: |
        ---
        desktop:
          allow_resize: true
  - image: docker.io/kasmweb/firefox:1.19.0
  - image: docker.io/kasmweb/chrome:1.19.0
    kasmvnc:
      version: "1.5.1"
      defaults: "` + strings.Repeat("x", 64<<10+1) + `"
`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(manifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("kasm", workerURLSource(srv.URL))
	w, _, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)

	entries, err := catalogRepo.ListEntries(ctx, "kasm")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("catalog_entries = %+v, want 3 rows", entries)
	}
	// ORDER BY image: chrome, firefox, terminal.
	var got struct {
		Version  string `json:"version"`
		Defaults string `json:"defaults"`
	}
	if err := json.Unmarshal(entries[2].KasmVNC, &got); err != nil {
		t.Fatalf("kasmvnc did not land as valid JSON: %v (%s)", err, entries[2].KasmVNC)
	}
	if got.Version != "1.5.1" || got.Defaults != "---\ndesktop:\n  allow_resize: true\n" {
		t.Errorf("kasmvnc mismatch: %+v", got)
	}
	if entries[1].KasmVNC != nil {
		t.Errorf("absent kasmvnc should stay nil: %s", entries[1].KasmVNC)
	}
	// Oversized defaults: the whole hint is dropped, the row survives.
	if entries[0].KasmVNC != nil {
		t.Errorf("oversized defaults must drop the hint: %d bytes stored", len(entries[0].KasmVNC))
	}
}

const workerProfileManifest = `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def
    os: linux
    app: firefox
    profile: hardened
  - image: ghcr.io/xorhub/waas-workspace-images/chrome:1.0.0@sha256:ghi
    os: linux
    app: chrome
    profile: normal
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
    os: linux
    app: ubuntu-xfce
    profile: banana
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-mate:1.1.0@sha256:jkl
    os: linux
    app: ubuntu-mate
    profile: Hardened
`

func TestCatalogSyncWorkerNormalizesUnknownProfile(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerProfileManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, _, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)

	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 4 {
		t.Fatalf("catalog_entries = %+v, want 4 rows", entries)
	}
	want := map[string]string{
		"ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def":     "hardened",
		"ghcr.io/xorhub/waas-workspace-images/chrome:1.0.0@sha256:ghi":      "normal",
		"ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc": "", // unknown value
		"ghcr.io/xorhub/waas-workspace-images/ubuntu-mate:1.1.0@sha256:jkl": "", // wrong case
	}
	for _, e := range entries {
		got, ok := want[e.Image]
		if !ok {
			t.Errorf("unexpected catalog entry %s", e.Image)
			continue
		}
		if e.Profile != got {
			t.Errorf("%s: profile = %q, want %q", e.Image, e.Profile, got)
		}
	}
}

const workerArchManifest = `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def
    architectures: [amd64]
  - image: ghcr.io/xorhub/waas-workspace-images/chrome:1.0.0@sha256:ghi
    architectures: [amd64, arm64, riscv64, amd64]
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
`

func TestCatalogSyncWorkerNormalizesArchitectures(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerArchManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, _, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)

	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("catalog_entries = %+v, want 3 rows", entries)
	}
	want := map[string][]string{
		"ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def":     {"amd64"},
		"ghcr.io/xorhub/waas-workspace-images/chrome:1.0.0@sha256:ghi":      {"amd64", "arm64"}, // unknown + duplicate dropped
		"ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc": nil,                // absent = unknown
	}
	for _, e := range entries {
		got, ok := want[e.Image]
		if !ok {
			t.Errorf("unexpected catalog entry %s", e.Image)
			continue
		}
		if !slices.Equal(e.Architectures, got) {
			t.Errorf("%s: architectures = %v, want %v", e.Image, e.Architectures, got)
		}
	}
}

func TestNormalizeDescription(t *testing.T) {
	if got := normalizeDescription("  spaced out  "); got != "spaced out" {
		t.Errorf("trim: got %q", got)
	}
	// The cap is a defensive bound against a hostile manifest, sized
	// far above any legitimate description; the cut must stay valid
	// UTF-8 even when it lands mid-rune.
	long := strings.Repeat("a", 2047) + "héllo"
	got := normalizeDescription(long)
	if len(got) > 2048 || !utf8.ValidString(got) {
		t.Errorf("cap: len=%d valid=%v", len(got), utf8.ValidString(got))
	}
	if short := normalizeDescription("short"); short != "short" {
		t.Errorf("under-cap description must pass through, got %q", short)
	}
	// The kasmvnc version is shown verbatim in the template editor:
	// same trim-and-cap, sized for a version string.
	k := normalizeKasmVNC(&catalog.KasmVNCInfo{Version: " " + strings.Repeat("9", 100), Defaults: "---\n"})
	if k == nil || len(k.Version) != 64 || k.Version[0] != '9' || k.Defaults != "---\n" {
		t.Errorf("kasmvnc version cap: %+v", k)
	}
}

func TestCatalogSyncWorkerFailureLeavesTableUntouched(t *testing.T) {
	healthy := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if !healthy {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	w.syncAll(ctx)
	before, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil || len(before) != 2 {
		t.Fatalf("precondition failed: %+v %v", before, err)
	}
	beforeStatus := workerCatalogStatus(t, c, "default", "waas-images")

	healthy = false
	w.syncAll(ctx)

	after, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	// Stale-but-served: the table must stay exactly as it was.
	if len(after) != 2 {
		t.Fatalf("catalog_entries changed on a failed sync: %+v", after)
	}
	st := workerCatalogStatus(t, c, "default", "waas-images")
	if st.LastSyncError == "" {
		t.Fatal("want lastSyncError set on failure")
	}
	if !st.LastSyncTime.Equal(beforeStatus.LastSyncTime) {
		t.Error("lastSyncTime must keep the last SUCCESS time, not the failed attempt")
	}
	if st.Source != catalogSourceFetched {
		t.Errorf("source must be kept from the last success, got %q", st.Source)
	}
}

func TestCatalogSyncWorkerSyncNowSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	// Interval 0 would disable Run(); SyncNow must not depend on it.
	w, _, catalogRepo := catalogWorkerFixture(t, img)
	w.interval = 0
	ctx := context.Background()

	if err := w.SyncNow(ctx, img); err != nil {
		t.Fatalf("SyncNow: %v", err)
	}
	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil || len(entries) != 2 {
		t.Fatalf("catalog_entries = %+v %v, want 2 rows", entries, err)
	}
	// The passed img must carry the fresh status in-memory: the admin
	// endpoint projects it without a re-Get.
	if img.Status.Catalog == nil || img.Status.Catalog.Source != catalogSourceFetched ||
		img.Status.Catalog.LastSyncTime == nil || img.Status.Catalog.LastSyncError != "" {
		t.Fatalf("in-memory status not updated: %+v", img.Status.Catalog)
	}
}

func TestCatalogSyncWorkerSyncNowFailureReturnsErrorAndKeepsEntries(t *testing.T) {
	healthy := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if !healthy {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	if err := w.SyncNow(ctx, img); err != nil {
		t.Fatalf("precondition sync: %v", err)
	}

	healthy = false
	err := w.SyncNow(ctx, img)
	// Unlike the ticker path, the caller must see the fetch error.
	if err == nil {
		t.Fatal("SyncNow must return the fetch error")
	}
	// Stale-but-served: the table keeps the last successful entries.
	entries, lerr := catalogRepo.ListEntries(ctx, "waas-images")
	if lerr != nil || len(entries) != 2 {
		t.Fatalf("catalog_entries changed on a failed sync: %+v %v", entries, lerr)
	}
	st := workerCatalogStatus(t, c, "default", "waas-images")
	if st.LastSyncError == "" {
		t.Fatal("want lastSyncError patched on failure")
	}
}

// TestCatalogSyncWorkerSyncNowBoundedWhileBusy pins the F8 bound: a
// force-sync queued behind another image's in-flight sync must give up
// at its deadline with errSyncBusy instead of hanging the
// HTTP request that carries it. The held semaphore stands in for that
// unrelated in-flight sync; the short caller deadline (tighter than
// catalogForceSyncTimeout, which WithTimeout only ever lowers to) keeps
// the test fast.
func TestCatalogSyncWorkerSyncNowBoundedWhileBusy(t *testing.T) {
	img := workerRegistryImage("waas-images", workerURLSource("http://catalog.invalid"))
	w, _, _ := catalogWorkerFixture(t, img)

	w.syncSem <- struct{}{}
	defer func() { <-w.syncSem }()

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- w.SyncNow(ctx, img) }()
	select {
	case err := <-done:
		// The sentinel, not context.DeadlineExceeded: only the give-up on
		// the wait may map to the admin 503.
		if !errors.Is(err, errSyncBusy) {
			t.Fatalf("SyncNow error = %v, want errSyncBusy", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("SyncNow still blocked behind the busy sync at its deadline")
	}
}

func TestCatalogSyncWorkerIndependentPerImage(t *testing.T) {
	healthySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer healthySrv.Close()
	brokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer brokenSrv.Close()

	good := workerRegistryImage("good-registry", workerURLSource(healthySrv.URL))
	bad := workerRegistryImage("bad-registry", workerURLSource(brokenSrv.URL))
	w, c, catalogRepo := catalogWorkerFixture(t, good, bad)
	ctx := context.Background()

	w.syncAll(ctx)

	goodEntries, err := catalogRepo.ListEntries(ctx, "good-registry")
	if err != nil || len(goodEntries) != 2 {
		t.Fatalf("good-registry unaffected by the other's failure: %+v %v", goodEntries, err)
	}
	goodStatus := workerCatalogStatus(t, c, "default", "good-registry")
	if goodStatus == nil || goodStatus.LastSyncError != "" {
		t.Fatalf("good-registry status should be clean: %+v", goodStatus)
	}

	badEntries, err := catalogRepo.ListEntries(ctx, "bad-registry")
	if err != nil || len(badEntries) != 0 {
		t.Fatalf("bad-registry must have no entries: %+v %v", badEntries, err)
	}
	badStatus := workerCatalogStatus(t, c, "default", "bad-registry")
	if badStatus == nil || badStatus.LastSyncError == "" {
		t.Fatalf("bad-registry status should record the failure: %+v", badStatus)
	}
}

func TestCatalogSyncWorkerRunSyncsImmediately(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	c := fake.NewClientBuilder().
		WithScheme(k8s.Scheme).
		WithObjects(img).
		WithStatusSubresource(&waasv1alpha2.WorkspaceImage{}).
		Build()
	db, err := database.Open(filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	catalogRepo := repository.NewSQLCatalogRepository(db)
	// A long interval: if Run() waited for the first tick, this test
	// would time out instead of observing an immediate sync.
	w := NewCatalogSyncWorker(c, "default", catalogRepo, time.Hour)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() {
		w.Run(ctx)
		close(done)
	}()

	waitForEntries(t, catalogRepo, "waas-images", 2)
	cancel()
	<-done
}

func TestCatalogSyncWorkerBearerToken(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		gotAuth = req.Header.Get("Authorization")
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	cat := workerURLSource(srv.URL)
	cat.Auth = &waasv1alpha2.ImageCatalogAuth{
		BearerToken: &waasv1alpha2.BearerTokenAuth{SecretRef: "catalog-token"},
	}
	img := workerRegistryImage("waas-images", cat)
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "catalog-token", Namespace: "default"},
		Data:       map[string][]byte{"token": []byte("s3cr3t")},
	}
	w, _, catalogRepo := catalogWorkerFixture(t, img, secret)
	w.syncAll(context.Background())

	if gotAuth != "Bearer s3cr3t" {
		t.Errorf("Authorization = %q, want bearer token", gotAuth)
	}
	entries, err := catalogRepo.ListEntries(context.Background(), "waas-images")
	if err != nil || len(entries) != 2 {
		t.Fatalf("catalog_entries = %+v %v, want 2 rows", entries, err)
	}
}

func TestCatalogSyncWorkerSkipsNonCatalogEntries(t *testing.T) {
	exact := &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "exact", Namespace: "default"},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "Exact entry",
			Image:       "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def",
			Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC},
			Enabled:     true,
		},
	}
	registryNoCatalog := &waasv1alpha2.WorkspaceImage{
		ObjectMeta: metav1.ObjectMeta{Name: "registry-plain", Namespace: "default"},
		Spec: waasv1alpha2.WorkspaceImageSpec{
			DisplayName: "Registry without catalog",
			Registry:    "docker.io/kasmweb",
			Protocols:   []waasv1alpha2.Protocol{waasv1alpha2.ProtocolKasmVNC},
			Enabled:     true,
		},
	}
	w, c, catalogRepo := catalogWorkerFixture(t, exact, registryNoCatalog)
	w.syncAll(context.Background())

	for _, name := range []string{"exact", "registry-plain"} {
		entries, err := catalogRepo.ListEntries(context.Background(), name)
		if err != nil || len(entries) != 0 {
			t.Errorf("%s: want no catalog entries, got %+v %v", name, entries, err)
		}
		if st := workerCatalogStatus(t, c, "default", name); st != nil {
			t.Errorf("%s: no status expected, got %+v", name, st)
		}
	}
}

// captureLogs redirects the default slog handler into a buffer for the
// duration of a test, so a decision whose whole point is to STAY SILENT
// can be asserted instead of merely described in a comment.
func captureLogs(t *testing.T) *strings.Builder {
	t.Helper()
	var buf strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelError})))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buf
}

// syncPending re-reads the image at consume time because the event that
// queued the name may be stale. Three outcomes share that one read, and
// the two failing ones are swallowed on purpose — the queue is
// best-effort and the next event re-queues — so only a test can show
// that they neither take the consumer loop down nor blur into each
// other: a deleted image is the ORDINARY outcome of a delete event and
// must stay silent, while an unreachable API server is worth a log line.
func TestSyncPendingHandlesTheThreeOutcomesOfItsRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerCatalogManifest))
	}))
	defer srv.Close()

	// The nominal case first: without it the two failure cases below pass
	// against a syncPending that does nothing at all.
	t.Run("image present: the queued name is actually synced", func(t *testing.T) {
		logs := captureLogs(t)
		img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
		w, _, catalogRepo := catalogWorkerFixture(t, img)

		w.syncPending(context.Background(), "waas-images")

		entries, err := catalogRepo.ListEntries(context.Background(), "waas-images")
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 2 {
			t.Fatalf("consuming a queued name must sync it, got %d entries", len(entries))
		}
		if logs.String() != "" {
			t.Fatalf("a successful sync must log no error, got %q", logs.String())
		}
	})

	t.Run("image deleted between the event and the consume", func(t *testing.T) {
		logs := captureLogs(t)
		// Same image as above, absent from the cluster: the read fails
		// with NotFound where it would otherwise have produced 2 entries.
		w, _, catalogRepo := catalogWorkerFixture(t)

		w.syncPending(context.Background(), "waas-images")

		if entries, _ := catalogRepo.ListEntries(context.Background(), "waas-images"); len(entries) != 0 {
			t.Fatalf("a vanished image must sync nothing, got %+v", entries)
		}
		// The distinction that matters: a delete event is routine, and
		// logging it as an error would turn ordinary use into noise.
		if logs.String() != "" {
			t.Fatalf("a deleted image must stay silent, got %q", logs.String())
		}
	})

	t.Run("the read itself fails", func(t *testing.T) {
		logs := captureLogs(t)
		img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
		c := fake.NewClientBuilder().
			WithScheme(k8s.Scheme).
			WithObjects(img).
			WithStatusSubresource(&waasv1alpha2.WorkspaceImage{}).
			WithInterceptorFuncs(interceptor.Funcs{
				Get: func(_ context.Context, _ client.WithWatch, _ client.ObjectKey, _ client.Object, _ ...client.GetOption) error {
					return errors.New("apiserver unreachable")
				},
			}).
			Build()
		db, err := database.Open(filepath.Join(t.TempDir(), "catalog.db"))
		if err != nil {
			t.Fatalf("opening database: %v", err)
		}
		t.Cleanup(func() { db.Close() })
		catalogRepo := repository.NewSQLCatalogRepository(db)
		w := NewCatalogSyncWorker(c, "default", catalogRepo, time.Minute)

		// The image exists here — only the read is broken — so a sync
		// would have produced entries. It must not, and it must not
		// propagate or panic either: one unreadable image cannot stop the
		// consumer loop.
		w.syncPending(context.Background(), "waas-images")

		if entries, _ := catalogRepo.ListEntries(context.Background(), "waas-images"); len(entries) != 0 {
			t.Fatalf("a failed read must sync nothing, got %+v", entries)
		}
		if !strings.Contains(logs.String(), "apiserver unreachable") {
			t.Fatalf("an unreadable image must be reported, got %q", logs.String())
		}
	})
}

const workerVersionsManifest = `apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: firefox:1.1.0
    app: firefox
    version: "1.1.0"
    kasmvnc:
      version: "1.5.1"
    versions:
      - version: "1.2.0-rc1"
        image: firefox:1.2.0-rc1
        channel: edge
        waas: ">=0.9"
      - version: "1.1.0"
        image: firefox:1.1.0
  - image: terminal:1.0.0
    app: terminal
  - image: firefox:1.1.0
    app: firefox-duplicate
`

// A versioned manifest syncs end to end: one row per version sharing the
// entry's default image as group identity, an unversioned entry left
// ungrouped, and an image repeated by a later entry dropped instead of
// failing the sync on the primary key.
func TestCatalogSyncWorkerExpandsVersions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(workerVersionsManifest))
	}))
	defer srv.Close()

	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	if err := w.syncOne(ctx, img); err != nil {
		t.Fatalf("sync failed: %v", err)
	}

	entries, err := catalogRepo.ListEntries(ctx, "waas-images")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("catalog_entries = %+v, want 3 rows", entries)
	}
	// ORDER BY image: firefox:1.1.0, firefox:1.2.0-rc1, terminal:1.0.0.
	def, edge, plain := entries[0], entries[1], entries[2]
	if def.App != "firefox" || def.DefaultImage != def.Image || def.Channel != catalog.ChannelStable || def.KasmVNC == nil {
		t.Errorf("default version row: %+v", def)
	}
	if edge.DefaultImage != def.Image || edge.Channel != catalog.ChannelEdge || edge.WaasRange != ">=0.9" || edge.Version != "1.2.0-rc1" || edge.KasmVNC != nil {
		t.Errorf("edge version row: %+v", edge)
	}
	if plain.App != "terminal" || plain.DefaultImage != "" || plain.Channel != "" {
		t.Errorf("unversioned entry must stay ungrouped: %+v", plain)
	}

	if st := workerCatalogStatus(t, c, "default", "waas-images"); st == nil || st.LastSyncError != "" {
		t.Fatalf("sync bookkeeping wrong: %+v", st)
	}
}

// workerKasmListing is a minimal Kasm registry listing: one workspace on
// the default channel, one that does not publish it.
const workerKasmListing = `{
  "channels": ["develop", "1.19.0", "1.19.0-rolling-weekly"],
  "default_channel": "1.19.0-rolling-weekly",
  "workspaces": [
    {"friendly_name": "Terminal", "description": "A terminal.", "image_src": "terminal.png",
     "docker_registry": "https://index.docker.io/v1/", "architecture": ["amd64", "s390x"],
     "compatibility": [{"version": "1.19.x", "image": "kasmweb/terminal:develop",
       "available_tags": ["develop", "1.19.0", "1.19.0-rolling-weekly"]}]},
    {"friendly_name": "Old", "docker_registry": "https://index.docker.io/v1/",
     "compatibility": [{"version": "1.18.x", "image": "kasmweb/old:develop", "available_tags": ["develop"]}]}
  ]
}`

func TestCatalogSyncWorkerRegistryAPI(t *testing.T) {
	body, status := []byte(workerKasmListing), http.StatusOK
	// TLS: only an https listing yields icons.
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	img := workerRegistryImage("kasm", &waasv1alpha2.ImageCatalogSpec{
		From: waasv1alpha2.ImageCatalogSource{RegistryAPI: &waasv1alpha2.CatalogRegistryAPISource{
			Type: waasv1alpha2.CatalogRegistryAPIKasm, URL: srv.URL + "/1.1/list.json",
		}},
	})
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	w.HTTPClient = srv.Client()
	ctx := context.Background()

	if err := w.syncOne(ctx, img); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	entries, err := catalogRepo.ListEntries(ctx, "kasm")
	if err != nil {
		t.Fatal(err)
	}
	// The channel image and its plain release, grouped under the former;
	// no `waas` range, so compatibility stays unknown.
	const def = "docker.io/kasmweb/terminal:1.19.0-rolling-weekly"
	byImage := map[string]repository.CatalogEntry{}
	for _, e := range entries {
		byImage[e.Image] = e
		if e.DefaultImage != def || e.WaasRange != "" || e.DisplayName != "Terminal" || e.OS != "linux" ||
			e.Icon != srv.URL+"/1.1/icons/terminal.png" ||
			!slices.Equal(e.Architectures, []string{"amd64"}) {
			t.Errorf("row mismatch: %+v", e)
		}
	}
	if len(entries) != 2 || byImage[def].Version != "1.19.0-rolling-weekly" ||
		byImage["docker.io/kasmweb/terminal:1.19.0"].Version != "1.19.0" {
		t.Fatalf("catalog_entries = %+v, want the channel row and its release", entries)
	}
	if st := workerCatalogStatus(t, c, "default", "kasm"); st.Source != catalogSourceFetched || st.LastSyncError != "" {
		t.Errorf("status = %+v", st)
	}

	// Every failure below is stale-but-served: the two rows stay. The
	// source is re-read from img each time: a status patch replaces the
	// object's content, pointers included.
	source := func() *waasv1alpha2.CatalogRegistryAPISource { return img.Spec.Catalog.From.RegistryAPI }

	// The watch handler tells sources apart down to the channel: the
	// synced one is a no-op, another channel queues a sync.
	w.OnImageEvent(watch.Modified, img)
	if pending := w.drainPending(); len(pending) != 0 {
		t.Fatalf("identical registryAPI source queued %v, want nothing", pending)
	}
	rechanneled := img.DeepCopy()
	rechanneled.Spec.Catalog.From.RegistryAPI.Channel = "1.19.0"
	w.OnImageEvent(watch.Modified, rechanneled)
	if pending := w.drainPending(); len(pending) != 1 || pending[0] != "kasm" {
		t.Fatalf("channel change queued %v, want [kasm]", pending)
	}

	failures := map[string]func(){
		"HTTP 502":             func() { status = http.StatusBadGateway },
		"exceeds":              func() { body = make([]byte, catalogMaxBytes+1) },
		"is not published":     func() { source().Channel = "9.9.9" },
		"unsupported":          func() { source().Type = "harbor" },
		"parsing kasm registr": func() { body = []byte("<html>") },
	}
	for want, breakIt := range failures {
		body, status = []byte(workerKasmListing), http.StatusOK
		source().Channel, source().Type = "", waasv1alpha2.CatalogRegistryAPIKasm
		breakIt()
		if err := w.syncOne(ctx, img); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want a sync error containing %q, got %v", want, err)
		}
		after, err := catalogRepo.ListEntries(ctx, "kasm")
		if err != nil || len(after) != 2 {
			t.Errorf("%s: catalog_entries changed on a failed sync: %+v %v", want, after, err)
		}
	}
}

// The response cap is source-neutral: a from.url manifest gets it too.
func TestCatalogSyncWorkerURLResponseCap(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(make([]byte, catalogMaxBytes+1))
	}))
	defer srv.Close()
	img := workerRegistryImage("waas-images", workerURLSource(srv.URL))
	w, _, _ := catalogWorkerFixture(t, img)
	if err := w.syncOne(context.Background(), img); err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Fatalf("want an oversized-response error, got %v", err)
	}
}

// workerLinuxserverListing is a minimal linuxserver.io images listing
// (include_config=true): one Selkies desktop, one web app on port 3000.
const workerLinuxserverListing = `{"status": "OK", "data": {"repositories": {"linuxserver": [
  {"name": "webtop", "description": "A desktop.", "category": "Remote Desktop", "stable": true, "deprecated": false,
   "tags": [{"tag": "latest"}, {"tag": "ubuntu-xfce"}], "architectures": [{"arch": "x86_64", "tag": "amd64-latest"}],
   "config": {"ports": [{"internal": "3000"}, {"internal": "3001"}]}},
  {"name": "hedgedoc", "stable": true, "tags": [{"tag": "latest"}], "config": {"ports": [{"internal": "3000"}]}}
]}}}`

func TestCatalogSyncWorkerRegistryAPILinuxserver(t *testing.T) {
	body := []byte(workerLinuxserverListing)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	img := workerRegistryImage("linuxserver", &waasv1alpha2.ImageCatalogSpec{
		From: waasv1alpha2.ImageCatalogSource{RegistryAPI: &waasv1alpha2.CatalogRegistryAPISource{
			Type: waasv1alpha2.CatalogRegistryAPILinuxserver, URL: srv.URL, Channel: "ubuntu-xfce",
		}},
	})
	w, c, catalogRepo := catalogWorkerFixture(t, img)
	ctx := context.Background()

	if err := w.syncOne(ctx, img); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	entries, err := catalogRepo.ListEntries(ctx, "linuxserver")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Image != "lscr.io/linuxserver/webtop:ubuntu-xfce" || entries[0].DisplayName != "Webtop" ||
		entries[0].OS != "linux" || !slices.Equal(entries[0].Architectures, []string{"amd64"}) {
		t.Fatalf("catalog_entries = %+v, want the webtop desktop only", entries)
	}
	if st := workerCatalogStatus(t, c, "default", "linuxserver"); st.Source != catalogSourceFetched || st.LastSyncError != "" {
		t.Errorf("status = %+v", st)
	}

	// A listing fetched without include_config is a failed sync, never
	// an empty catalog: the row stays.
	body = []byte(`{"data": {"repositories": {"linuxserver": [{"name": "webtop", "stable": true, "tags": [{"tag": "latest"}]}]}}}`)
	if err := w.syncOne(ctx, img); err == nil || !strings.Contains(err.Error(), "include_config=true") {
		t.Errorf("want a no-config sync error, got %v", err)
	}
	if after, err := catalogRepo.ListEntries(ctx, "linuxserver"); err != nil || len(after) != 1 {
		t.Errorf("catalog_entries changed on a failed sync: %+v %v", after, err)
	}
}

// A manifest read from a ConfigMap or a Secret: a missing key is a sync
// failure that names it.
func TestCatalogSyncWorkerConfigMapAndSecretSources(t *testing.T) {
	cm := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: "manifest", Namespace: "default"},
		Data:       map[string]string{catalogDefaultKey: workerCatalogManifest},
	}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "manifest", Namespace: "default"},
		Data:       map[string][]byte{"catalog": []byte(workerCatalogManifest)},
	}
	fromCM := func(key string) waasv1alpha2.ImageCatalogSource {
		return waasv1alpha2.ImageCatalogSource{ConfigMapKeyRef: &waasv1alpha2.CatalogConfigMapSource{Name: "manifest", Key: key}}
	}
	fromSecret := func(key string) waasv1alpha2.ImageCatalogSource {
		return waasv1alpha2.ImageCatalogSource{SecretKeyRef: &waasv1alpha2.CatalogSecretSource{Name: "manifest", Key: key}}
	}
	for _, tc := range []struct {
		name    string
		from    waasv1alpha2.ImageCatalogSource
		wantErr string // empty: the sync succeeds
	}{
		{name: "configmap default key", from: fromCM("")},
		{name: "configmap missing key", from: fromCM("nope"), wantErr: `has no "nope" key`},
		{name: "secret", from: fromSecret("catalog")},
		{name: "secret missing key", from: fromSecret("nope"), wantErr: `has no "nope" key`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			img := workerRegistryImage("waas-images", &waasv1alpha2.ImageCatalogSpec{From: tc.from})
			w, _, catalogRepo := catalogWorkerFixture(t, img, cm.DeepCopy(), secret.DeepCopy())
			err := w.SyncNow(context.Background(), img)
			entries, listErr := catalogRepo.ListEntries(context.Background(), "waas-images")
			if listErr != nil {
				t.Fatal(listErr)
			}
			if tc.wantErr == "" {
				if err != nil || len(entries) != 2 {
					t.Fatalf("SyncNow = %v, %d entries, want 2", err, len(entries))
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) || len(entries) != 0 {
				t.Fatalf("SyncNow = %v, %d entries, want %q and none", err, len(entries), tc.wantErr)
			}
		})
	}
}

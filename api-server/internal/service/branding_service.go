package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
)

const (
	brandingSmallImageMaxBytes = 512 << 10
	// BrandingImageMaxBytes is the largest upload any slot takes (a
	// wallpaper, the sign-in illustration): what the router lets through
	// on the upload route.
	BrandingImageMaxBytes = 5 << 20
	// BrandingImagePath is where the images are served from, and under
	// /admin where they are uploaded: the slot follows.
	BrandingImagePath = "/branding/images/"

	brandingMaxLinks = 10

	brandingDefaultVeil = 75
)

// brandingSlots is every image slot with its size limit in bytes.
var brandingSlots = map[string]int{
	"logo-light":      brandingSmallImageMaxBytes,
	"logo-dark":       brandingSmallImageMaxBytes,
	"favicon":         brandingSmallImageMaxBytes,
	"wallpaper-light": BrandingImageMaxBytes,
	"wallpaper-dark":  BrandingImageMaxBytes,
	"login-visual":    BrandingImageMaxBytes,
}

// brandingColorTokens are the --waas-* variables an administrator may
// override: the brand and surface colors. The state colors (ready, paused,
// error...) carry meaning and stay the portal's.
var brandingColorTokens = map[string]bool{
	"primary": true, "on-primary": true, "tint": true, "on-tint": true, "accent": true,
	"canvas": true, "surface": true, "soft": true, "ink": true, "muted": true,
	"line": true, "line-strong": true, "focus": true,
}

// A color ends up in a style sheet: one fixed shape, nothing a CSS parser
// could read as anything else.
var brandingColor = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// BrandingService owns the instance appearance: the settings document and
// the uploaded images. Everything an administrator sends is shown to
// every visitor, signed in or not, so all of it is validated here.
type BrandingService struct {
	repo  repository.BrandingRepository
	audit *AuditService

	// images is the one copy of each slot's image every response writes
	// from: the images are read without a credential, and a copy per
	// request would be memory any visitor can claim. Read-only once here.
	imagesMu sync.Mutex
	images   map[string]*repository.BrandingImage
}

func NewBrandingService(repo repository.BrandingRepository, audit *AuditService) *BrandingService {
	return &BrandingService{repo: repo, audit: audit, images: map[string]*repository.BrandingImage{}}
}

// Get returns the appearance with defaults filled in. An anonymous caller
// (signedIn false) is not sent the links and announcement reserved to
// signed-in users: hiding them in the page would still expose them.
func (s *BrandingService) Get(ctx context.Context, signedIn bool) (*model.Branding, error) {
	raw, err := s.repo.Settings(ctx)
	if err != nil {
		return nil, err
	}
	var out model.Branding
	if raw != nil {
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, fmt.Errorf("decoding stored branding settings: %w", err)
		}
	}
	if out.ProductName == "" {
		out.ProductName = "WaaS"
	}
	if out.CornerStyle == "" {
		out.CornerStyle = "default"
	}
	if out.Login.Layout == "" {
		out.Login.Layout = "split"
	}
	if out.Login.Visual == "" {
		out.Login.Visual = "desktop"
	}
	if out.Wallpaper.Mode == "" {
		out.Wallpaper.Mode = "waas"
	}
	if out.Wallpaper.Pattern == "" {
		out.Wallpaper.Pattern = "plis"
	}
	if out.Wallpaper.Veil == 0 {
		out.Wallpaper.Veil = brandingDefaultVeil
	}
	if !signedIn {
		// Kept when marked public, not when not marked reserved: a value
		// this version does not know stays out.
		isPublic := func(v model.BrandingVisibility) bool {
			return v == model.BrandingEverywhere || v == model.BrandingBeforeSignIn
		}
		if out.Announcement != nil && !isPublic(out.Announcement.Visibility) {
			out.Announcement = nil
		}
		public := out.FooterLinks[:0]
		for _, link := range out.FooterLinks {
			if isPublic(link.Visibility) {
				public = append(public, link)
			}
		}
		out.FooterLinks = public
	}
	etags, err := s.repo.ImageETags(ctx)
	if err != nil {
		return nil, err
	}
	for slot, etag := range etags {
		if out.Images == nil {
			out.Images = map[string]string{}
		}
		out.Images[slot] = "/api/v1" + BrandingImagePath + slot + "?v=" + etag
	}
	return &out, nil
}

// Update replaces the settings with in, validated. The images are not part
// of it: they have their own upload and delete.
func (s *BrandingService) Update(ctx context.Context, actor Actor, in model.Branding) (*model.Branding, error) {
	in.Images = nil
	if err := validateBranding(&in); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return nil, fmt.Errorf("encoding branding settings: %w", err)
	}
	if err := s.repo.SaveSettings(ctx, raw, time.Now()); err != nil {
		return nil, err
	}
	s.audit.Record(ctx, actor, "branding.updated", "branding", "settings", "")
	return s.Get(ctx, true)
}

// Image returns one uploaded image. When ifNoneMatch (the request header)
// names its current ETag, notModified is true and the image comes without
// its data. The data is shared between callers and must not be modified:
// it is loaded once per version, the ETag read on each call telling when
// another replica replaced it.
func (s *BrandingService) Image(ctx context.Context, slot, ifNoneMatch string) (img *repository.BrandingImage, notModified bool, err error) {
	etags, err := s.repo.ImageETags(ctx)
	if err != nil {
		return nil, false, err
	}
	etag, found := etags[slot]
	if found && strings.Contains(ifNoneMatch, `"`+etag+`"`) {
		return &repository.BrandingImage{Slot: slot, ETag: etag}, true, nil
	}
	// Held while loading: callers arriving together wait for the one copy
	// instead of each loading theirs.
	s.imagesMu.Lock()
	defer s.imagesMu.Unlock()
	if !found {
		delete(s.images, slot)
		return nil, false, apierror.NotFound("no image in this slot")
	}
	if img = s.images[slot]; img != nil && img.ETag == etag {
		return img, false, nil
	}
	img, err = s.repo.Image(ctx, slot)
	if errors.Is(err, repository.ErrBrandingImageNotFound) {
		return nil, false, apierror.NotFound("no image in this slot")
	}
	if err != nil {
		return nil, false, err
	}
	s.images[slot] = img
	return img, false, nil
}

// SetImage reads body as the slot's new image. The size limit applies
// while reading, and the type is read from the bytes: what the client
// says it sent is never looked at.
func (s *BrandingService) SetImage(ctx context.Context, actor Actor, slot string, body io.Reader) (*model.Branding, error) {
	limit, known := brandingSlots[slot]
	if !known {
		return nil, apierror.NotFound("unknown image slot " + slot)
	}
	tooLarge := apierror.TooLarge(fmt.Sprintf("the %s image is limited to %d KiB", slot, limit>>10))
	data, err := io.ReadAll(io.LimitReader(body, int64(limit)+1))
	if err != nil {
		// The router's own cap on the request body.
		if tooBig := (*http.MaxBytesError)(nil); errors.As(err, &tooBig) {
			return nil, tooLarge
		}
		return nil, apierror.BadRequest("reading the image: " + err.Error())
	}
	if len(data) > limit {
		return nil, tooLarge
	}
	contentType, err := brandingImageType(slot, data)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(data)
	img := &repository.BrandingImage{Slot: slot, ContentType: contentType, Data: data, ETag: hex.EncodeToString(sum[:16])}
	if err := s.repo.SaveImage(ctx, img, time.Now()); err != nil {
		return nil, err
	}
	s.audit.Record(ctx, actor, "branding.image_uploaded", "branding", slot,
		fmt.Sprintf("type=%s bytes=%d", contentType, len(data)))
	return s.Get(ctx, true)
}

// DeleteImage empties the slot: the portal's own image shows again.
func (s *BrandingService) DeleteImage(ctx context.Context, actor Actor, slot string) error {
	err := s.repo.DeleteImage(ctx, slot)
	// After the row is gone, so that a load under way cannot put the bytes
	// back; whatever the outcome, the next read loads what is stored.
	s.imagesMu.Lock()
	delete(s.images, slot)
	s.imagesMu.Unlock()
	if errors.Is(err, repository.ErrBrandingImageNotFound) {
		return apierror.NotFound("no image in this slot")
	}
	if err != nil {
		return err
	}
	s.audit.Record(ctx, actor, "branding.image_deleted", "branding", slot, "")
	return nil
}

// brandingImageType names the type the image is served as, from its bytes:
// PNG, JPEG or WebP, and ICO for the favicon. Anything else is refused.
func brandingImageType(slot string, data []byte) (string, error) {
	sniffed := http.DetectContentType(data)
	switch sniffed {
	case "image/png", "image/jpeg", "image/webp":
		return sniffed, nil
	case "image/x-icon":
		if slot == "favicon" {
			return sniffed, nil
		}
	}
	return "", apierror.BadRequest("the image must be a PNG, JPEG or WebP file, or an ICO file for the favicon")
}

// validateBranding checks in and normalizes it in place (trimmed texts,
// lowercase colors, canonical URLs).
func validateBranding(in *model.Branding) error {
	var err error
	if in.ProductName, err = brandingText("productName", in.ProductName, 64); err != nil {
		return err
	}
	if in.LogoHeight != 0 && (in.LogoHeight < 16 || in.LogoHeight > 96) {
		return apierror.BadRequest("logoHeight must be 0 or between 16 and 96")
	}
	for theme, colors := range map[string]map[string]string{"light": in.Colors.Light, "dark": in.Colors.Dark} {
		for token, value := range colors {
			if !brandingColorTokens[token] {
				return apierror.BadRequest(fmt.Sprintf("colors.%s: %q is not a color that can be changed", theme, token))
			}
			if colors[token], err = brandingHexColor(fmt.Sprintf("colors.%s.%s", theme, token), value); err != nil {
				return err
			}
		}
	}
	if err := brandingOneOf("cornerStyle", in.CornerStyle, "", "default", "square", "round"); err != nil {
		return err
	}
	if err := brandingOneOf("login.layout", in.Login.Layout, "", "split", "left", "centered"); err != nil {
		return err
	}
	if err := brandingOneOf("login.visual", in.Login.Visual, "", "desktop", "image", "plain"); err != nil {
		return err
	}
	w := &in.Wallpaper
	if err := brandingOneOf("wallpaper.mode", w.Mode, "", "waas", "none", "motif", "color", "image"); err != nil {
		return err
	}
	if err := brandingOneOf("wallpaper.pattern", w.Pattern, "", "plis", "w", "windows"); err != nil {
		return err
	}
	if w.Color != "" {
		if w.Color, err = brandingHexColor("wallpaper.color", w.Color); err != nil {
			return err
		}
	} else if w.Mode == "color" {
		return apierror.BadRequest("wallpaper.color is required when wallpaper.mode is color")
	}
	if w.Veil != 0 && (w.Veil < 60 || w.Veil > 95) {
		return apierror.BadRequest("wallpaper.veil must be 0 or between 60 and 95")
	}
	if in.Login.Title, err = brandingText("login.title", in.Login.Title, 120); err != nil {
		return err
	}
	if in.Login.Subtitle, err = brandingText("login.subtitle", in.Login.Subtitle, 300); err != nil {
		return err
	}
	if a := in.Announcement; a != nil {
		if a.Text, err = brandingText("announcement.text", a.Text, 500); err != nil {
			return err
		}
		if a.Level == "" {
			a.Level = "info"
		}
		// Without text there is no announcement, whatever else is set.
		if a.Text == "" {
			in.Announcement = nil
		} else if err := brandingOneOf("announcement.level", a.Level, "info", "warning"); err != nil {
			return err
		} else if err := brandingVisibility("announcement.visibility", a.Visibility); err != nil {
			return err
		}
	}
	if len(in.FooterLinks) > brandingMaxLinks {
		return apierror.BadRequest(fmt.Sprintf("footerLinks: at most %d links", brandingMaxLinks))
	}
	for i := range in.FooterLinks {
		link, field := &in.FooterLinks[i], fmt.Sprintf("footerLinks[%d]", i)
		if link.Label, err = brandingText(field+".label", link.Label, 60); err != nil {
			return err
		}
		if link.Label == "" {
			return apierror.BadRequest(field + ".label is required")
		}
		if link.URL, err = brandingURL(field+".url", link.URL); err != nil {
			return err
		}
		if err := brandingVisibility(field+".visibility", link.Visibility); err != nil {
			return err
		}
		if link.Position == "" {
			link.Position = "center"
		}
		if err := brandingOneOf(field+".position", link.Position, "center", "right"); err != nil {
			return err
		}
	}
	return nil
}

// brandingHexColor returns value in lowercase, or refuses what is not
// written #rrggbb.
func brandingHexColor(field, value string) (string, error) {
	value = strings.ToLower(value)
	if !brandingColor.MatchString(value) {
		return "", apierror.BadRequest(field + " must be a color written #rrggbb")
	}
	return value, nil
}

// brandingBlank are the characters that show nothing and are neither
// spaces nor format characters: fillers, the blank braille pattern, the
// combining grapheme joiner.
var brandingBlank = &unicode.RangeTable{R16: []unicode.Range16{
	{Lo: 0x034f, Hi: 0x034f, Stride: 1}, {Lo: 0x115f, Hi: 0x1160, Stride: 1}, {Lo: 0x2800, Hi: 0x2800, Stride: 1},
	{Lo: 0x3164, Hi: 0x3164, Stride: 1}, {Lo: 0xffa0, Hi: 0xffa0, Stride: 1},
}}

// brandingText trims a one-line plain text and refuses what has no place
// in one: control characters, the angle brackets of markup, so that a
// page rendering the value carelessly still has nothing to run, and the
// invisible format characters (direction overrides, zero-width spaces,
// line separators) that make a text read as another. The zero-width
// joiner stays: emoji sequences are built with it. A text showing nothing
// is returned empty.
func brandingText(field, value string, maxRunes int) (string, error) {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) > maxRunes {
		return "", apierror.BadRequest(fmt.Sprintf("%s: at most %d characters", field, maxRunes))
	}
	if strings.ContainsFunc(value, func(r rune) bool {
		return unicode.IsControl(r) || r == '<' || r == '>' || r == '\u2028' || r == '\u2029' ||
			(unicode.Is(unicode.Cf, r) && r != '\u200d')
	}) {
		return "", apierror.BadRequest(field + ": control and invisible formatting characters, < and > are not accepted")
	}
	if showsNothing(value) {
		return "", nil
	}
	return value, nil
}

// showsNothing reports a text without a single visible character.
func showsNothing(value string) bool {
	return !strings.ContainsFunc(value, func(r rune) bool {
		return !unicode.IsSpace(r) && !unicode.In(r, unicode.Cf, brandingBlank, unicode.Variation_Selector)
	})
}

// brandingURL accepts an empty value (a label without a link) or an
// absolute http(s) URL, returned in canonical form. Any other scheme
// (javascript:, data:...) would run or load something on click. Quotes,
// angle brackets and spaces are written percent-encoded in a URL: as they
// are, they are what ends an attribute in a page rendering it carelessly.
func brandingURL(field, value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	if strings.ContainsFunc(value, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune("\"'`<>", r) }) {
		return "", apierror.BadRequest(field + " must not hold quotes, <, > or spaces: write them percent-encoded")
	}
	u, err := url.Parse(value)
	if err != nil || len(value) > 2048 || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return "", apierror.BadRequest(field + " must be an http or https URL, without credentials")
	}
	return u.String(), nil
}

func brandingVisibility(field string, v model.BrandingVisibility) error {
	return brandingOneOf(field, string(v),
		string(model.BrandingEverywhere), string(model.BrandingBeforeSignIn), string(model.BrandingAfterSignIn))
}

func brandingOneOf(field, value string, allowed ...string) error {
	for _, a := range allowed {
		if value == a {
			return nil
		}
	}
	return apierror.BadRequest(fmt.Sprintf("%s must be one of %s", field, strings.Join(allowed, ", ")))
}

package handler

import (
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/xorhub/waas/api-server/internal/middleware"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/service"
)

// brandingImageWriteTimeout is how long a client has to read an image: 5 MiB
// at most, which a slow mobile link still carries in that time.
const brandingImageWriteTimeout = 2 * time.Minute

// BrandingHandler serves the instance appearance: what the sign-in page
// reads without a session, the full document, and the admin's edits.
type BrandingHandler struct {
	svc *service.BrandingService
}

func NewBrandingHandler(svc *service.BrandingService) *BrandingHandler {
	return &BrandingHandler{svc: svc}
}

// Public handles GET /api/v1/branding/public (no credential): the
// appearance without what is reserved to signed-in users.
func (h *BrandingHandler) Public(w http.ResponseWriter, r *http.Request) {
	h.get(w, r, false)
}

// Get handles GET /api/v1/branding: the whole appearance.
func (h *BrandingHandler) Get(w http.ResponseWriter, r *http.Request) {
	h.get(w, r, true)
}

func (h *BrandingHandler) get(w http.ResponseWriter, r *http.Request, signedIn bool) {
	branding, err := h.svc.Get(r.Context(), signedIn)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, branding)
}

// Update handles PUT /api/v1/admin/branding: replaces the settings.
func (h *BrandingHandler) Update(w http.ResponseWriter, r *http.Request) {
	var in model.Branding
	if err := decode(r, &in); err != nil {
		fail(w, r, err)
		return
	}
	branding, err := h.svc.Update(r.Context(), middleware.Actor(r), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, branding)
}

// Image handles GET /api/v1/branding/images/{slot} (no credential: the
// sign-in page shows them). The bytes are an administrator's upload served
// from the portal's own origin, so the response is locked down: the type
// is the one the server found in the bytes and may not be guessed again,
// and opened as a document the image can run and load nothing.
func (h *BrandingHandler) Image(w http.ResponseWriter, r *http.Request) {
	img, notModified, err := h.svc.Image(r.Context(), chi.URLParam(r, "slot"), r.Header.Get("If-None-Match"))
	if err != nil {
		fail(w, r, err)
		return
	}
	header := w.Header()
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	header.Set("ETag", `"`+img.ETag+`"`)
	// The URL the API hands out names the version: that one never
	// changes. Any other is checked against the ETag on each use.
	if r.URL.Query().Get("v") == img.ETag {
		header.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		header.Set("Cache-Control", "no-cache")
	}
	if notModified {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	header.Set("Content-Type", img.ContentType)
	header.Set("Content-Length", strconv.Itoa(len(img.Data)))
	// The server sets no write timeout (it streams events): without this
	// one a reader that stalls would hold its response open for good. It
	// is lifted once everything is sent: the server would leave it on the
	// connection, to cut short whatever is asked on it next.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(brandingImageWriteTimeout))
	_, _ = w.Write(img.Data)
	_ = rc.Flush()
	_ = rc.SetWriteDeadline(time.Time{})
}

// UploadImage handles PUT /api/v1/admin/branding/images/{slot}: the
// request body is the image itself.
func (h *BrandingHandler) UploadImage(w http.ResponseWriter, r *http.Request) {
	branding, err := h.svc.SetImage(r.Context(), middleware.Actor(r), chi.URLParam(r, "slot"), r.Body)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, branding)
}

// DeleteImage handles DELETE /api/v1/admin/branding/images/{slot}.
func (h *BrandingHandler) DeleteImage(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.DeleteImage(r.Context(), middleware.Actor(r), chi.URLParam(r, "slot")); err != nil {
		fail(w, r, err)
		return
	}
	noContent(w)
}

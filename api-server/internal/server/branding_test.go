package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/model"
)

func brandingOf(t *testing.T, rec *httptest.ResponseRecorder) model.Branding {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("got %d: %s", rec.Code, rec.Body)
	}
	var out struct {
		Data model.Branding `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Data
}

// doRaw sends body as it is: an image upload, or a conditional read.
func doRaw(h http.Handler, method, path, token string, body []byte, headers ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// sized is a file of n bytes starting with the given signature.
func sized(signature string, n int) []byte {
	return append([]byte(signature), make([]byte, n-len(signature))...)
}

// deadlineRecorder records the write deadlines a handler sets.
type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadlines []time.Time
}

func (d *deadlineRecorder) SetWriteDeadline(at time.Time) error {
	d.deadlines = append(d.deadlines, at)
	return nil
}

const pngSignature = "\x89PNG\r\n\x1a\n"

// Nothing saved: both reads answer the WaaS defaults and nothing else.
func TestBrandingDefaults(t *testing.T) {
	h, _ := newTestServer(t)
	const want = `{"data":{"productName":"WaaS","logoHeight":0,"colors":{},"cornerStyle":"default","login":{"layout":"split","title":"","subtitle":"","visual":"desktop"},"wallpaper":{"mode":"waas","pattern":"plis","color":"","veil":75}}}`
	for _, token := range []string{"", login(t, h)} {
		path := "/api/v1/branding"
		if token == "" {
			path += "/public"
		}
		rec := doJSON(t, h, http.MethodGet, path, token, nil)
		if got := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %s", path, rec.Code, got)
		}
	}
	if rec := doRaw(h, http.MethodGet, "/api/v1/branding/images/logo-light", "", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("an empty slot: %d", rec.Code)
	}
}

// What is reserved to signed-in users is left out by the server, not by
// the page: an anonymous read must not carry it at all.
func TestBrandingPublicReadFiltersOnTheServer(t *testing.T) {
	h, _ := newTestServer(t)
	token := login(t, h)
	saved := brandingOf(t, doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{
		"productName": "  Acme Desk ",
		"colors":      map[string]any{"light": map[string]string{"primary": "#AB12EF"}},
		"cornerStyle": "round",
		"login":       map[string]string{"layout": "centered", "title": "Bonjour"},
		"announcement": map[string]string{
			"text": "Maintenance on the intranet wiki tonight", "visibility": "after-sign-in",
		},
		"footerLinks": []map[string]string{
			{"label": "Legal", "url": "HTTPS://example.com/legal", "visibility": "everywhere"},
			{"label": "Status", "url": "https://status.example.com", "visibility": "before-sign-in", "position": "right"},
			{"label": "Intranet", "url": "http://intranet.corp.lan/secret", "visibility": "after-sign-in"},
			{"label": "No address", "visibility": "everywhere"},
		},
	}))
	if saved.ProductName != "Acme Desk" || saved.Colors.Light["primary"] != "#ab12ef" || saved.Announcement.Level != "info" ||
		saved.FooterLinks[0].URL != "https://example.com/legal" || saved.FooterLinks[0].Position != "center" {
		t.Fatalf("the saved settings are not normalized: %+v", saved)
	}

	full := brandingOf(t, doJSON(t, h, http.MethodGet, "/api/v1/branding", token, nil))
	if len(full.FooterLinks) != 4 || full.Announcement == nil || full.Login.Layout != "centered" || full.CornerStyle != "round" {
		t.Fatalf("a signed-in read must carry everything: %+v", full)
	}

	rec := doJSON(t, h, http.MethodGet, "/api/v1/branding/public", "", nil)
	public := brandingOf(t, rec)
	if len(public.FooterLinks) != 3 || public.Announcement != nil || public.ProductName != "Acme Desk" {
		t.Fatalf("anonymous read: %+v", public)
	}
	for _, reserved := range []string{"intranet", "Intranet", "Maintenance", "after-sign-in"} {
		if strings.Contains(rec.Body.String(), reserved) {
			t.Fatalf("the anonymous read carries %q: %s", reserved, rec.Body)
		}
	}

	// A joiner inside an emoji is part of it; a text of nothing visible is
	// no text; an announcement without text is no announcement.
	cleared := brandingOf(t, doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{
		"productName":  "\u200d \u200d",
		"login":        map[string]string{"title": "Bonjour 👨\u200d👩\u200d👧"},
		"announcement": map[string]string{},
	}))
	if cleared.ProductName != "WaaS" || cleared.Login.Title != "Bonjour 👨\u200d👩\u200d👧" || cleared.Announcement != nil {
		t.Fatalf("cleared: %+v", cleared)
	}
	blank := doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{
		"announcement": map[string]string{"text": " \u200d ", "level": "warning", "visibility": "everywhere"},
	})
	if brandingOf(t, blank).Announcement != nil {
		t.Fatalf("an announcement of nothing visible is kept: %s", blank.Body)
	}

	// The wallpaper and sign-in options are read back, by anyone, with the
	// defaults of what was left out.
	brandingOf(t, doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{
		"login":     map[string]string{"layout": "left", "visual": "image"},
		"wallpaper": map[string]any{"mode": "color", "color": "#AB12EF"},
	}))
	options := brandingOf(t, doJSON(t, h, http.MethodGet, "/api/v1/branding/public", "", nil))
	if options.Login != (model.BrandingLogin{Layout: "left", Visual: "image"}) ||
		options.Wallpaper != (model.BrandingWallpaper{Mode: "color", Pattern: "plis", Color: "#ab12ef", Veil: 75}) {
		t.Fatalf("options: %+v", options)
	}
	for _, wallpaper := range []map[string]any{
		{"mode": "image", "veil": 60}, {"mode": "image", "veil": 95}, {"mode": "motif", "pattern": "windows"}, {"mode": "none"},
	} {
		if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{"wallpaper": wallpaper}); rec.Code != http.StatusOK {
			t.Errorf("wallpaper %v: got %d %s", wallpaper, rec.Code, rec.Body)
		}
	}
	// What the mode does not use is kept, for the day the mode changes.
	unused := brandingOf(t, doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{
		"wallpaper": map[string]any{"mode": "none", "pattern": "w", "color": "#AB12EF", "veil": 80},
	}))
	if unused.Wallpaper != (model.BrandingWallpaper{Mode: "none", Pattern: "w", Color: "#ab12ef", Veil: 80}) {
		t.Fatalf("unused wallpaper fields: %+v", unused.Wallpaper)
	}

	// An empty document is back to the defaults.
	reset := brandingOf(t, doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, map[string]any{}))
	if reset.ProductName != "WaaS" || len(reset.FooterLinks) != 0 || len(reset.Colors.Light) != 0 ||
		reset.Login.Visual != "desktop" || reset.Wallpaper != (model.BrandingWallpaper{Mode: "waas", Pattern: "plis", Veil: 75}) {
		t.Fatalf("reset: %+v", reset)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/audit-logs?action=branding.", token, nil)
	if n := strings.Count(rec.Body.String(), `"action":"branding.updated"`); n != 10 {
		t.Fatalf("expected 10 audited updates, got %d: %s", n, rec.Body)
	}
}

func TestBrandingUpdateRefusesWhatCouldRunOrLeak(t *testing.T) {
	h, _ := newTestServer(t)
	token := login(t, h)
	link := func(fields map[string]string) map[string]any {
		l := map[string]string{"label": "L", "url": "https://example.com", "visibility": "everywhere"}
		for k, v := range fields {
			l[k] = v
		}
		return map[string]any{"footerLinks": []map[string]string{l}}
	}
	color := func(theme, token, value string) map[string]any {
		return map[string]any{"colors": map[string]any{theme: map[string]string{token: value}}}
	}
	manyLinks := make([]map[string]string, 11)
	for i := range manyLinks {
		manyLinks[i] = map[string]string{"label": "L", "visibility": "everywhere"}
	}
	for name, body := range map[string]map[string]any{
		"javascript link":              link(map[string]string{"url": "javascript:alert(1)"}),
		"javascript link, cased":       link(map[string]string{"url": " JaVaScRiPt:alert(1)"}),
		"data link":                    link(map[string]string{"url": "data:text/html,<script>alert(1)</script>"}),
		"relative link":                link(map[string]string{"url": "/admin"}),
		"scheme-relative link":         link(map[string]string{"url": "//evil.example"}),
		"link without host":            link(map[string]string{"url": "https:///path"}),
		"link with credentials":        link(map[string]string{"url": "https://user:pw@example.com"}),
		"link with a tab":              link(map[string]string{"url": "https://exa\tmple.com"}),
		"link without label":           link(map[string]string{"label": " "}),
		"link with a port and no host": link(map[string]string{"url": "https://:8443/path"}),
		"link with a double quote":     link(map[string]string{"url": `https://example.com/"onmouseover="alert(1)`}),
		"link with a single quote":     link(map[string]string{"url": "https://example.com/'onmouseover='alert(1)"}),
		"link with a backquote":        link(map[string]string{"url": "https://example.com/`"}),
		"link with markup":             link(map[string]string{"url": "https://example.com/<script>"}),
		"link with a closing bracket":  link(map[string]string{"url": "https://example.com/a>b"}),
		"link with a space":            link(map[string]string{"url": "https://example.com/a b"}),
		"link with a wide space":       link(map[string]string{"url": "https://example.com/a\u3000b"}),
		"label of joiners":             link(map[string]string{"label": "\u200d\u200d"}),
		"label of blank characters":    link(map[string]string{"label": "\u3164 \u2800\ufe0f"}),
		"direction override":           {"productName": "Acme\u202egpj.exe"},
		"direction mark":               {"productName": "Acme\u200e"},
		"zero-width space":             {"productName": "Ac\u200bme"},
		"byte order mark":              {"login": map[string]string{"title": "\ufeffWelcome"}},
		"line separator":               {"login": map[string]string{"subtitle": "one\u2028two"}},
		"paragraph separator":          {"announcement": map[string]string{"text": "one\u2029two", "visibility": "everywhere"}},
		"markup in a label":            link(map[string]string{"label": "<img src=x onerror=alert(1)>"}),
		"unknown visibility":           link(map[string]string{"visibility": "admins"}),
		"missing visibility":           link(map[string]string{"visibility": ""}),
		"unknown position":             link(map[string]string{"position": "top"}),
		"too many links":               {"footerLinks": manyLinks},
		"markup in the name":           {"productName": "<script>alert(1)</script>"},
		"control character":            {"productName": "Acme\u0000"},
		"name too long":                {"productName": strings.Repeat("é", 65)},
		"markup in login text":         {"login": map[string]string{"subtitle": "</p><script>"}},
		"unknown layout":               {"login": map[string]string{"layout": "fancy"}},
		"unknown login visual":         {"login": map[string]string{"visual": "video"}},
		"unknown wallpaper mode":       {"wallpaper": map[string]any{"mode": "video"}},
		"unknown wallpaper pattern":    {"wallpaper": map[string]any{"pattern": "url(//evil)"}},
		"wallpaper color with CSS":     {"wallpaper": map[string]any{"color": "#ffffff; background: url(//evil)"}},
		"short wallpaper color":        {"wallpaper": map[string]any{"color": "#fff"}},
		"color mode without a color":   {"wallpaper": map[string]any{"mode": "color"}},
		"veil too light":               {"wallpaper": map[string]any{"veil": 59}},
		"veil too heavy":               {"wallpaper": map[string]any{"veil": 96}},
		"negative veil":                {"wallpaper": map[string]any{"veil": -1}},
		"unknown corner style":         {"cornerStyle": "8px; background: url(//evil)"},
		"logo height":                  {"logoHeight": 4000},
		"announcement, no visibility":  {"announcement": map[string]string{"text": "hello"}},
		"announcement level":           {"announcement": map[string]string{"text": "hello", "visibility": "everywhere", "level": "<b>"}},
		"unknown color token":          color("light", "shadow-card", "#000000"),
		"token with CSS":               color("dark", "primary; } body { display: none", "#000000"),
		"named color":                  color("light", "primary", "red"),
		"short color":                  color("light", "primary", "#fff"),
		"color with CSS":               color("light", "primary", "#ffffff; background: url(https://evil.example)"),
		"color function":               color("dark", "ink", "rgb(0 0 0)"),
		"color, trailing newline":      color("dark", "ink", "#000000\n"),
		"css variable":                 color("light", "accent", "var(--x)"),
	} {
		if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/branding", token, body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	// A refused write saves nothing.
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/branding", token, nil); brandingOf(t, rec).ProductName != "WaaS" {
		t.Fatalf("a refused write changed the settings: %s", rec.Body)
	}
}

func TestBrandingImages(t *testing.T) {
	h, _ := newTestServer(t)
	token := login(t, h)
	upload := func(slot string, body []byte, headers ...string) *httptest.ResponseRecorder {
		return doRaw(h, http.MethodPut, "/api/v1/admin/branding/images/"+slot, token, body, headers...)
	}

	// The type comes from the bytes: the client's header says nothing.
	refused := map[string][]byte{
		"HTML":            []byte("<html><script>alert(1)</script></html>"),
		"GIF":             []byte("GIF89a\x01\x00\x01\x00"),
		"SVG":             []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>`),
		"SVG with prolog": []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>`),
		"empty":           nil,
		"binary":          {0xde, 0xad, 0xbe, 0xef},
	}
	for name, body := range refused {
		rec := upload("logo-light", body, "Content-Type", "image/png")
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "PNG, JPEG or WebP file, or an ICO file for the favicon") {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	if rec := upload("logo-light", sized("\x00\x00\x01\x00", 64)); rec.Code != http.StatusBadRequest {
		t.Errorf("an ICO file is for the favicon only: %d", rec.Code)
	}
	if rec := upload("banner", sized(pngSignature, 64)); rec.Code != http.StatusNotFound {
		t.Errorf("unknown slot: %d", rec.Code)
	}

	// Each slot's limit is the last size accepted.
	for slot, limit := range map[string]int{"logo-dark": 512 << 10, "favicon": 512 << 10, "wallpaper-light": 5 << 20, "login-visual": 5 << 20} {
		if rec := upload(slot, sized(pngSignature, limit+1)); rec.Code != http.StatusRequestEntityTooLarge {
			t.Errorf("%s over its limit: got %d", slot, rec.Code)
		}
		if rec := upload(slot, sized(pngSignature, limit)); rec.Code != http.StatusOK {
			t.Errorf("%s at its limit: got %d %s", slot, rec.Code, rec.Body)
		}
	}
	// The larger body is the upload route's alone.
	if rec := doRaw(h, http.MethodPut, "/api/v1/admin/branding", token, []byte(`{"productName":"`+strings.Repeat("a", 2<<20))); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("settings over the usual body cap: got %d", rec.Code)
	}

	accepted := map[string]struct {
		body        []byte
		contentType string
	}{
		"logo-light":     {sized(pngSignature, 64), "image/png"},
		"logo-dark":      {sized("\xff\xd8\xff\xe0", 64), "image/jpeg"},
		"favicon":        {sized("\x00\x00\x01\x00", 64), "image/x-icon"},
		"wallpaper-dark": {sized("RIFF\x00\x00\x00\x00WEBPVP8 ", 64), "image/webp"},
		"login-visual":   {sized(pngSignature, 64), "image/png"},
	}
	var urls map[string]string
	for slot, img := range accepted {
		// A lying header changes nothing.
		urls = brandingOf(t, upload(slot, img.body, "Content-Type", "text/html")).Images
	}
	if len(urls) != 6 {
		t.Fatalf("expected the 6 slots, got %v", urls)
	}
	// Anonymous: the sign-in page shows them, and lists them.
	if public := brandingOf(t, doJSON(t, h, http.MethodGet, "/api/v1/branding/public", "", nil)); len(public.Images) != 6 {
		t.Fatalf("anonymous read: %v", public.Images)
	}
	for slot, img := range accepted {
		rec := doRaw(h, http.MethodGet, urls[slot], "", nil)
		if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), img.body) {
			t.Fatalf("%s: got %d, %d bytes", slot, rec.Code, rec.Body.Len())
		}
		for header, want := range map[string]string{
			"Content-Type":            img.contentType,
			"X-Content-Type-Options":  "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
			"Cache-Control":           "public, max-age=31536000, immutable",
		} {
			if got := rec.Header().Get(header); got != want {
				t.Errorf("%s %s: got %q, want %q", slot, header, got, want)
			}
		}
		etag := rec.Header().Get("ETag")
		if etag == "" || !strings.HasSuffix(urls[slot], "?v="+strings.Trim(etag, `"`)) {
			t.Errorf("%s: ETag %q does not match its URL %s", slot, etag, urls[slot])
		}

		// Without the version the URL is revalidated, cheaply.
		bare := "/api/v1/branding/images/" + slot
		if rec := doRaw(h, http.MethodGet, bare, "", nil); rec.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s without version: Cache-Control %q", slot, rec.Header().Get("Cache-Control"))
		}
		rec = doRaw(h, http.MethodGet, bare, "", nil, "If-None-Match", "W/"+etag)
		if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 || rec.Header().Get("ETag") != etag {
			t.Errorf("%s revalidation: got %d, %d bytes", slot, rec.Code, rec.Body.Len())
		}
		if rec := doRaw(h, http.MethodGet, bare, "", nil, "If-None-Match", `"stale"`); rec.Code != http.StatusOK {
			t.Errorf("%s with a stale ETag: got %d", slot, rec.Code)
		}
	}

	// The server never times a response out (it streams events): an image
	// sets its own limit, or a reader that stalls holds its response open.
	// The limit is lifted once written: the server would leave it on the
	// connection, for whatever request comes next.
	slow := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	before := time.Now()
	h.ServeHTTP(slow, httptest.NewRequest(http.MethodGet, urls["wallpaper-dark"], nil))
	if set := slow.deadlines; slow.Code != http.StatusOK || len(set) != 2 ||
		!set[0].After(before) || set[0].After(before.Add(10*time.Minute)) || !set[1].IsZero() {
		t.Errorf("an image response must set a write deadline, then lift it: %d, deadlines %v", slow.Code, slow.deadlines)
	}

	// A new upload changes the URL.
	if again := brandingOf(t, upload("logo-light", sized(pngSignature, 32))).Images; again["logo-light"] == urls["logo-light"] {
		t.Fatalf("the URL did not change with the image: %s", again["logo-light"])
	}

	del := func(slot string) int {
		return doRaw(h, http.MethodDelete, "/api/v1/admin/branding/images/"+slot, token, nil).Code
	}
	if code := del("favicon"); code != http.StatusNoContent {
		t.Fatalf("delete: %d", code)
	}
	if code := del("favicon"); code != http.StatusNotFound {
		t.Fatalf("deleting an empty slot: %d", code)
	}
	if rec := doRaw(h, http.MethodGet, "/api/v1/branding/images/favicon", "", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a deleted image is still served: %d", rec.Code)
	}

	audit := doJSON(t, h, http.MethodGet, "/api/v1/audit-logs?action=branding.image&page_size=50", token, nil).Body.String()
	if !strings.Contains(audit, `"action":"branding.image_uploaded"`) || !strings.Contains(audit, "type=image/webp") ||
		strings.Count(audit, `"action":"branding.image_deleted"`) != 1 {
		t.Fatalf("audit trail: %s", audit)
	}
}

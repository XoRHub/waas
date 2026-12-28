package gateway

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"html"
	"io"
	"net/http"
	"net/url"
)

// FramePath, below the session of every Framed annex
// ({prefix}{sessionID}/waas/frame), is the mux's own as well: the wrapper
// page the portal embeds instead of the desktop's client. The page frames
// that client on its own origin and relays a closed list of messages to
// the portal (frame.js), so the portal never reads a document the desktop
// serves. The mux answers it itself, before the annex: a desktop cannot
// serve anything under that path.
const FramePath = "/waas/frame"

// Framed is an Annex whose client is a web page the desktop serves.
type Framed interface {
	// ClientPage names the client's page below the session ("" is its
	// index), and a CSS selector that matches in that page and in no
	// error page answered in its place.
	ClientPage() (page, marker string)
}

//go:embed frame.js
var frameJS string

const frameCSS = `html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0;overflow:hidden;background:#000}`

// The features the client may use are the ones the portal delegates to
// this page (its own iframe's allow, set from the policy): all of them are
// passed on.
const frameHead = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Remote desktop</title><style>` + frameCSS + `</style></head>` +
	`<body><iframe id="client" title="Remote desktop" allow="clipboard-read; clipboard-write; microphone; camera; gamepad; fullscreen; autoplay; window-management; keyboard-map; screen-wake-lock"`

// frameCSP lets the page run its one script, apply its one style and
// frame its own origin, nothing else, under the portal only: ancestor is
// 'self' while there is one hostname, the portal's origin otherwise.
func frameCSP(ancestor string) string {
	return "default-src 'none'; script-src '" + cspHash(frameJS) + "'; style-src '" + cspHash(frameCSS) +
		"'; frame-src 'self'; frame-ancestors " + ancestor + "; base-uri 'none'; form-action 'none'"
}

func cspHash(inline string) string {
	sum := sha256.Sum256([]byte(inline))
	return "sha256-" + base64.StdEncoding.EncodeToString(sum[:])
}

// serveFrame answers the wrapper page of a session. The page's own query
// is the client's. The portal sets the session cookie first and asks for
// this page without a token: the client shares the page's origin and can
// read its URL. A token that came all the same is not handed on (a client
// may have a token parameter of its own, Selkies), nor is the page's URL
// sent as a referrer. portal is the portal's origin where it is not the
// page's own ("" on one hostname): the page is told whom it talks to.
func serveFrame(w http.ResponseWriter, r *http.Request, a Annex, f Framed, sid, portal string) {
	page, marker := f.ClientPage()
	src := a.Prefix() + url.PathEscape(sid) + "/" + page
	q := r.URL.Query()
	q.Del("token")
	if len(q) > 0 {
		src += "?" + q.Encode()
	}
	ancestor, told := "'self'", ""
	if portal != "" {
		ancestor, told = portal, `" data-portal="`+html.EscapeString(portal)
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", frameCSP(ancestor))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	// The page names a session: never reused for another.
	h.Set("Cache-Control", "no-store")
	_, _ = io.WriteString(w, frameHead+` src="`+html.EscapeString(src)+`" data-ready="`+html.EscapeString(marker)+told+
		`"></iframe><script>`+frameJS+`</script></body></html>`)
}

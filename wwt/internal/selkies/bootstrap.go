package selkies

import (
	"context"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const GatewayCookie = "__Secure-waas-selkies"

var bootstrapToken = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

type ViewerBootstrap struct {
	GatewayCredential string
	ViewerToken       string
	ExpiresAt         time.Time
}

// BootstrapAuthority atomically consumes a one-time grant bound to one
// authorized viewer, session, and host. It must reject replay across replicas.
type BootstrapAuthority interface {
	Consume(context.Context, string, string, string) (ViewerBootstrap, error)
}

// Bootstrap keeps both credentials off the URL request line. The portal sends
// an origin-checked POST into the viewer iframe; downstream requests receive
// a host-only HttpOnly cookie. Portal and streaming hosts must be same-site
// in deployment so SameSite=Strict does not depend on third-party cookies.
func (h *Handler) Bootstrap(authority BootstrapAuthority) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sid, rest, ok := viewerPath(r)
		if authority == nil || !ok || rest != "/bootstrap" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		if origin := r.Header.Values("Origin"); len(origin) != 1 || origin[0] != h.portalOrigin ||
			!strings.EqualFold(r.Host, sid+"."+h.streamingZone) {
			http.Error(w, "untrusted bootstrap origin", http.StatusForbidden)
			return
		}
		mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mt != "application/x-www-form-urlencoded" {
			http.Error(w, "invalid bootstrap body", http.StatusBadRequest)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		if err := r.ParseForm(); err != nil || len(r.PostForm) != 1 || len(r.PostForm["grant"]) != 1 ||
			!bootstrapToken.MatchString(r.PostForm.Get("grant")) {
			http.Error(w, "invalid bootstrap grant", http.StatusBadRequest)
			return
		}
		g, err := authority.Consume(r.Context(), sid, strings.ToLower(r.Host), r.PostForm.Get("grant"))
		seconds := int(time.Until(g.ExpiresAt).Seconds())
		if err != nil || seconds < 1 || seconds > 3600 ||
			!bootstrapToken.MatchString(g.GatewayCredential) || !bootstrapToken.MatchString(g.ViewerToken) ||
			g.GatewayCredential == g.ViewerToken {
			http.Error(w, "bootstrap authorization unavailable", http.StatusUnauthorized)
			return
		}
		base := fmt.Sprintf("/selkies/%s/", sid)
		http.SetCookie(w, &http.Cookie{
			Name: GatewayCookie, Value: g.GatewayCredential, Path: base, Secure: true, HttpOnly: true,
			SameSite: http.SameSiteStrictMode, MaxAge: seconds,
		})
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Location", (&url.URL{Path: base, Fragment: "token=" + g.ViewerToken}).String())
		w.WriteHeader(http.StatusSeeOther)
	}
}

package selkies

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type fakeBootstrap struct{ used atomic.Bool }

func (f *fakeBootstrap) Consume(_ context.Context, sid, host, grant string) (ViewerBootstrap, error) {
	if sid != testSID || host != testHost || grant != strings.Repeat("x", 43) || !f.used.CompareAndSwap(false, true) {
		return ViewerBootstrap{}, nil
	}
	return ViewerBootstrap{
		GatewayCredential: strings.Repeat("y", 43), ViewerToken: strings.Repeat("z", 43),
		ExpiresAt: time.Now().Add(time.Minute),
	}, nil
}

func TestBootstrapIsHostOnlyOneTimeAndKeepsCredentialsOutOfQuery(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer upstream.Close()
	h, _ := newTestHandler(t, upstream)
	f := &fakeBootstrap{}
	call := func(origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "https://"+testHost+"/selkies/"+testSID+"/bootstrap",
			strings.NewReader("grant="+strings.Repeat("x", 43)))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.Bootstrap(f).ServeHTTP(w, r)
		return w
	}
	if w := call("https://unrelated.example.test"); w.Code != http.StatusForbidden || f.used.Load() {
		t.Fatal("foreign origins must not consume the grant")
	}
	w := call("https://portal.example.test")
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/selkies/"+testSID+"/#token="+strings.Repeat("z", 43) {
		t.Fatal("expected fragment-only viewer authorization")
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != GatewayCookie || cookies[0].Domain != "" ||
		cookies[0].Path != "/selkies/"+testSID+"/" || !cookies[0].HttpOnly || !cookies[0].Secure ||
		cookies[0].SameSite != http.SameSiteStrictMode {
		t.Fatal("gateway cookie must be host-only, HTTPS-only and scoped to the session")
	}
	if w := call("https://portal.example.test"); w.Code != http.StatusUnauthorized {
		t.Fatal("replayed bootstrap was accepted")
	}
}

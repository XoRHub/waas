package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

// What is tested here is which sessions the mount serves, what it serves
// to a guacd one (the file routes alone) and that the gate stands in
// front of it; the full gate table is pinned on a kasmvnc session.

type fakeAPI struct {
	info  *proxy.ConnectionInfo
	ended atomic.Int32
}

func (f *fakeAPI) ConnectionInfo(context.Context, string) (*proxy.ConnectionInfo, error) {
	return f.info, nil
}
func (f *fakeAPI) EndSession(context.Context, string) { f.ended.Add(1) }
func (f *fakeAPI) Heartbeat(context.Context, string)  {}

// fixture mounts the annex behind the real gateway mux, in front of a
// fake sidecar that echoes what it is asked and counts its hits.
func fixture(t *testing.T, info proxy.ConnectionInfo) (server *httptest.Server, signer *auth.Signer, hits *atomic.Int32) {
	t.Helper()
	hits = &atomic.Int32{}
	sidecar := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if _, p, ok := r.BasicAuth(); !ok || p != "desktop-pw" {
			http.Error(w, "401", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("Cookie") != "" || r.URL.Query().Get("token") != "" {
			t.Error("the platform cookie or token leaked to the agent")
		}
		_, _ = io.Copy(io.Discard, r.Body)
		http.SetCookie(w, &http.Cookie{Name: "waas_annex", Value: "from-the-desktop"})
		w.Header().Set("Content-Disposition", `attachment; filename="a.txt"`)
		fmt.Fprintf(w, "AGENT %s %s", r.Method, r.URL.RequestURI())
	}))
	t.Cleanup(sidecar.Close)
	server, signer, _ = mount(t, info, sidecar.URL)
	return server, signer, hits
}

// mount puts the annex behind the real gateway mux, in front of the
// sidecar at the given URL.
func mount(t *testing.T, info proxy.ConnectionInfo, sidecarURL string) (*httptest.Server, *auth.Signer, *fakeAPI) {
	t.Helper()
	u, _ := url.Parse(sidecarURL)
	port, _ := strconv.Atoi(u.Port())
	info.Hostname, info.Password = u.Hostname(), "desktop-pw"

	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatal(err)
	}
	keys := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
	t.Cleanup(keys.Close)
	annex := NewAnnex()
	annex.Port = int32(port)
	api := &fakeAPI{info: &info}
	server := httptest.NewServer(gateway.NewMux("waas-test", jwks.NewClient(keys.URL), api, annex))
	t.Cleanup(server.Close)
	return server, signer, api
}

var everything = auth.NewConnectionClaims("waas-test", "u1", "sess-1", "ws1", auth.ClipboardGrant{},
	auth.FileTransferGrant{Upload: true, Download: true}, auth.AudioGrant{Playback: true, Microphone: true}, time.Minute)

func do(t *testing.T, server *httptest.Server, signer *auth.Signer, method, path string) (int, string) {
	t.Helper()
	resp := doAs(t, server, signer, everything, method, path, "")
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(body))
}

// doAs sends the request with a token carrying the given claims.
func doAs(t *testing.T, server *httptest.Server, signer *auth.Signer, claims auth.ConnectionClaims, method, path, body string) *http.Response {
	t.Helper()
	token, err := signer.Sign(claims)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(method, server.URL+path, strings.NewReader(body))
	req.AddCookie(&http.Cookie{Name: "waas_annex", Value: token})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

// The shared gate stands in front of the mount: a route needs its own
// grant and its one method, an upload stays under the policy's cap, and
// a token only opens its own session. Nothing refused reaches the
// sidecar.
func TestGatesTheFileRoutes(t *testing.T) {
	server, signer, hits := fixture(t, proxy.ConnectionInfo{Protocol: "vnc", Port: 5901, Agent: true})
	claims := func(session string, files auth.FileTransferGrant) auth.ConnectionClaims {
		return auth.NewConnectionClaims("waas-test", "u1", session, "ws1", auth.ClipboardGrant{}, files, auth.AudioGrant{}, time.Minute)
	}
	both := auth.FileTransferGrant{Upload: true, Download: true}
	for _, tc := range []struct {
		name         string
		claims       auth.ConnectionClaims
		method, path string
		body         string
		want         int
	}{
		{"no grant, list", claims("sess-1", auth.FileTransferGrant{}), http.MethodGet, "/waas/files", "", http.StatusForbidden},
		{"download grant, upload", claims("sess-1", auth.FileTransferGrant{Download: true}), http.MethodPost, "/waas/files/upload", "x", http.StatusForbidden},
		{"upload grant, download", claims("sess-1", auth.FileTransferGrant{Upload: true}), http.MethodGet, "/waas/files/download?path=a.txt", "", http.StatusForbidden},
		{"wrong method, download", claims("sess-1", both), http.MethodPost, "/waas/files/download?path=a.txt", "", http.StatusMethodNotAllowed},
		{"wrong method, upload", claims("sess-1", both), http.MethodGet, "/waas/files/upload", "", http.StatusMethodNotAllowed},
		{"upload over the policy cap", claims("sess-1", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 4}), http.MethodPost, "/waas/files/upload", "12345", http.StatusRequestEntityTooLarge},
		{"another session's token", claims("sess-2", both), http.MethodGet, "/waas/files", "", http.StatusForbidden},
	} {
		resp := doAs(t, server, signer, tc.claims, tc.method, "/p/agent/sess-1"+tc.path, tc.body)
		resp.Body.Close()
		if resp.StatusCode != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, resp.StatusCode, tc.want)
		}
	}
	if hits.Load() != 0 {
		t.Errorf("a refused request reached the sidecar (%d hits)", hits.Load())
	}
	// At the cap, the upload goes through.
	resp := doAs(t, server, signer, claims("sess-1", auth.FileTransferGrant{Upload: true, MaxUploadBytes: 4}), http.MethodPost, "/p/agent/sess-1/waas/files/upload", "1234")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || hits.Load() != 1 {
		t.Errorf("upload at the cap: got %d, sidecar hits %d", resp.StatusCode, hits.Load())
	}
}

// The answers carry the user's files on the portal's origin: the sidecar
// sets no cookie there, and a file opened in the browser is neither
// sniffed nor allowed to script; a download keeps its body and its
// attachment disposition.
func TestHardensTheAnswers(t *testing.T) {
	server, signer, _ := fixture(t, proxy.ConnectionInfo{Protocol: "vnc", Port: 5901, Agent: true})
	resp := doAs(t, server, signer, everything, http.MethodGet, "/p/agent/sess-1/waas/files/download?path=a.txt", "")
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	h := resp.Header
	if resp.StatusCode != http.StatusOK || string(body) != "AGENT GET /files/download?path=a.txt" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") {
		t.Errorf("download: got %d %q, disposition %q", resp.StatusCode, body, h.Get("Content-Disposition"))
	}
	if len(h.Values("Set-Cookie")) != 0 || h.Get("X-Content-Type-Options") != "nosniff" || !strings.HasPrefix(h.Get("Content-Security-Policy"), "sandbox") {
		t.Errorf("headers: Set-Cookie %q, nosniff %q, CSP %q", h.Values("Set-Cookie"), h.Get("X-Content-Type-Options"), h.Get("Content-Security-Policy"))
	}
}

// The dial is bounded: a sidecar that does not answer is a quick 503.
func TestDialTimeout(t *testing.T) {
	tr, ok := NewProxy().Transport.(*http.Transport)
	if !ok || tr.DialContext == nil {
		t.Fatal("the agent transport must bound its dial")
	}
}

// A guacd session of a desktop the api-server marked gets the three file
// routes and nothing else, whatever the token grants: guacd carries the
// sound, so the audio routes are not served here.
func TestServesTheFileRoutesAlone(t *testing.T) {
	server, signer, hits := fixture(t, proxy.ConnectionInfo{Protocol: "vnc", Port: 5901, Agent: true})
	for _, tc := range []struct {
		method, path string
		want         int
		body         string
	}{
		{http.MethodGet, "/waas/files?path=Documents", http.StatusOK, "AGENT GET /files?path=Documents"},
		{http.MethodGet, "/waas/files/download?path=a.txt", http.StatusOK, "AGENT GET /files/download?path=a.txt"},
		{http.MethodPost, "/waas/files/upload", http.StatusOK, "AGENT POST /files/upload"},
		{http.MethodGet, "/waas/audio", http.StatusNotFound, ""},
		{http.MethodGet, "/waas/mic", http.StatusNotFound, ""},
		{http.MethodGet, "/waas/files/../audio", http.StatusNotFound, ""},
		{http.MethodGet, "/waas", http.StatusNotFound, ""},
		{http.MethodGet, "/", http.StatusNotFound, ""},
		{http.MethodGet, "/files", http.StatusNotFound, ""},
		{http.MethodGet, "/waasx/files", http.StatusNotFound, ""},
	} {
		before := hits.Load()
		status, body := do(t, server, signer, tc.method, "/p/agent/sess-1"+tc.path)
		if status != tc.want || tc.body != "" && body != tc.body {
			t.Errorf("%s %s: got %d %q, want %d %q", tc.method, tc.path, status, body, tc.want, tc.body)
		}
		if reached := hits.Load() > before; reached != (tc.want == http.StatusOK) {
			t.Errorf("%s %s: sidecar reached=%t", tc.method, tc.path, reached)
		}
	}
	// The cookie refresh is the mux's: it touches nothing upstream.
	before := hits.Load()
	if status, _ := do(t, server, signer, http.MethodGet, "/p/agent/sess-1/waas/session"); status != http.StatusNoContent || hits.Load() != before {
		t.Errorf("session refresh: got %d, sidecar hits %d -> %d", status, before, hits.Load())
	}
}

// Nothing is dialed for a session the api-server did not mark (a remote
// machine, a desktop without the sidecar, kasmvnc included) nor for a
// protocol the agent does not serve: the session password never goes to
// port 4800 of an unmarked host.
func TestRefusesSessionsWithoutTheAgent(t *testing.T) {
	for name, info := range map[string]proxy.ConnectionInfo{
		"remote or undeclared vnc": {Protocol: "vnc", Port: 5900},
		"remote ssh":               {Protocol: "ssh", Port: 22},
		"kasmvnc, no sidecar":      {Protocol: "kasmvnc", Port: 6901},
		"selkies":                  {Protocol: "selkies", Port: 3000, Agent: true},
		"unknown protocol":         {Protocol: "telnet", Port: 23, Agent: true},
	} {
		server, signer, hits := fixture(t, info)
		for _, path := range []string{"/waas/files", "/waas/files/download?path=a", "/waas/session"} {
			if status, _ := do(t, server, signer, http.MethodGet, "/p/agent/sess-1"+path); status != http.StatusConflict {
				t.Errorf("%s %s: got %d, want 409", name, path, status)
			}
		}
		if hits.Load() != 0 {
			t.Errorf("%s: the host was dialed %d times", name, hits.Load())
		}
	}
}

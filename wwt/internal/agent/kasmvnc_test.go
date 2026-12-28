package agent

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/waasagent"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

// The kasmvnc sessions' side of the mount, and with it the full gate
// table (grants, methods, path tricks, the upload cap): files and audio.

// kasmvnc is a session of a kasmvnc desktop the api-server marked.
var kasmvnc = proxy.ConnectionInfo{Protocol: "kasmvnc", Port: 6901, Agent: true}

// newFakeAgent mimics the waas-agent: plain HTTP, the session's Basic
// pair, echoing method and path (in the body, and in the
// X-Fake-Agent header even on an error) — and, on the audio routes, a
// WebSocket that speaks one binary frame then echoes. It asserts that
// the platform cookie does not leak upstream.
func newFakeAgent(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("X-Fake-Agent", r.URL.Path)
		if u, p, ok := r.BasicAuth(); !ok || u != "kasm_user" || p != "desktop-pw" {
			http.Error(w, "401", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("Cookie") != "" {
			t.Errorf("platform cookie leaked to the agent: %q", r.Header.Get("Cookie"))
		}
		if r.URL.Path == waasagent.PathAudio || r.URL.Path == waasagent.PathMic {
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			_ = ws.WriteMessage(websocket.BinaryMessage, []byte("PCM "+r.URL.Path))
			for {
				mt, msg, err := ws.ReadMessage()
				if err != nil {
					return
				}
				if err := ws.WriteMessage(mt, msg); err != nil {
					return
				}
			}
		}
		fmt.Fprintf(w, "AGENT %s %s", r.Method, r.URL.RequestURI())
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func filesToken(t *testing.T, signer *auth.Signer, sid string, grant auth.FileTransferGrant) string {
	t.Helper()
	return grantsToken(t, signer, sid, grant, auth.AudioGrant{})
}

func grantsToken(t *testing.T, signer *auth.Signer, sid string, files auth.FileTransferGrant, audio auth.AudioGrant) string {
	t.Helper()
	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u1", sid, "ws1", auth.ClipboardGrant{}, files, audio, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	return token
}

func readAll(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	var sb strings.Builder
	buf := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(buf)
		sb.Write(buf[:n])
		if err != nil {
			return sb.String()
		}
	}
}

// Every file route is gated on the token's grant, each with exactly one
// method, and only an allowed request reaches the sidecar — with the
// injected Basic pair and its query intact.
func TestFileRoutesGatedOnTheGrant(t *testing.T) {
	agent, agentHits := newFakeAgent(t)
	server, signer, _ := mount(t, kasmvnc, agent.URL)

	none := auth.FileTransferGrant{}
	down := auth.FileTransferGrant{Download: true}
	up := auth.FileTransferGrant{Upload: true}
	both := auth.FileTransferGrant{Upload: true, Download: true}
	cases := []struct {
		grant  auth.FileTransferGrant
		method string
		path   string
		want   int
		body   string
	}{
		// No grant: everything 403, nothing reaches the sidecar.
		{none, http.MethodGet, "/waas/files", http.StatusForbidden, ""},
		{none, http.MethodGet, "/waas/files/download?path=a.txt", http.StatusForbidden, ""},
		{none, http.MethodPost, "/waas/files/upload", http.StatusForbidden, ""},
		// Download only: list and download, no upload.
		{down, http.MethodGet, "/waas/files?path=Documents", http.StatusOK, "AGENT GET /files?path=Documents"},
		{down, http.MethodGet, "/waas/files/download?path=a.txt", http.StatusOK, "AGENT GET /files/download?path=a.txt"},
		{down, http.MethodPost, "/waas/files/upload", http.StatusForbidden, ""},
		// Upload only: list and upload, no download.
		{up, http.MethodGet, "/waas/files", http.StatusOK, "AGENT GET /files"},
		{up, http.MethodPost, "/waas/files/upload?dir=in", http.StatusOK, "AGENT POST /files/upload?dir=in"},
		{up, http.MethodGet, "/waas/files/download?path=a.txt", http.StatusForbidden, ""},
		// One method per route, whatever the grant.
		{both, http.MethodPost, "/waas/files", http.StatusMethodNotAllowed, ""},
		{both, http.MethodPost, "/waas/files/download?path=a.txt", http.StatusMethodNotAllowed, ""},
		{both, http.MethodGet, "/waas/files/upload", http.StatusMethodNotAllowed, ""},
		{both, http.MethodDelete, "/waas/files/download?path=a.txt", http.StatusMethodNotAllowed, ""},
		// Unknown agent routes, including normalization tricks that must
		// not resolve to a gated one.
		{both, http.MethodGet, "/waas", http.StatusNotFound, ""},
		{both, http.MethodGet, "/waas/", http.StatusNotFound, ""},
		{both, http.MethodGet, "/waas/other", http.StatusNotFound, ""},
		{both, http.MethodGet, "/waas/files/../files/download/../../../api/downloads", http.StatusNotFound, ""},
		// Trailing-slash and dot variants normalize onto the gated route.
		{down, http.MethodGet, "/waas/files/", http.StatusOK, "AGENT GET /files"},
		{none, http.MethodGet, "/waas//files/./download?path=a.txt", http.StatusForbidden, ""},
	}
	for _, tc := range cases {
		agentBefore := agentHits.Load()
		req, _ := http.NewRequest(tc.method, server.URL+"/p/agent/sess-1"+tc.path, nil)
		req.AddCookie(&http.Cookie{Name: "waas_annex", Value: filesToken(t, signer, "sess-1", tc.grant)})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", tc.method, tc.path, err)
		}
		body := readAll(t, resp)
		if resp.StatusCode != tc.want {
			t.Errorf("%+v %s %s: expected %d, got %d (%s)", tc.grant, tc.method, tc.path, tc.want, resp.StatusCode, strings.TrimSpace(body))
		}
		if tc.body != "" && body != tc.body {
			t.Errorf("%s %s: expected upstream %q, got %q", tc.method, tc.path, tc.body, body)
		}
		if reached := agentHits.Load() > agentBefore; reached != (tc.want == http.StatusOK) {
			t.Errorf("%+v %s %s: agent reached=%v for status %d", tc.grant, tc.method, tc.path, reached, resp.StatusCode)
		}
	}
}

// The audio routes are gated on the audio grant, each direction its own,
// and a full file-transfer grant opens neither. The gate table is
// exercised with plain GETs: an allowed one reaches the sidecar's route
// (its X-Fake-Agent header names it), whose upgrader answers 400 to a
// non-WebSocket request.
func TestAudioRoutesGatedOnTheGrant(t *testing.T) {
	agent, agentHits := newFakeAgent(t)
	server, signer, _ := mount(t, kasmvnc, agent.URL)

	files := auth.FileTransferGrant{Upload: true, Download: true}
	playback := auth.AudioGrant{Playback: true}
	mic := auth.AudioGrant{Microphone: true}
	for _, tc := range []struct {
		files   auth.FileTransferGrant
		audio   auth.AudioGrant
		method  string
		path    string
		want    int
		reached bool
	}{
		{files, auth.AudioGrant{}, http.MethodGet, "/waas/audio", http.StatusForbidden, false},
		{files, auth.AudioGrant{}, http.MethodGet, "/waas/mic", http.StatusForbidden, false},
		{auth.FileTransferGrant{}, playback, http.MethodGet, "/waas/mic", http.StatusForbidden, false},
		{auth.FileTransferGrant{}, mic, http.MethodGet, "/waas/audio", http.StatusForbidden, false},
		{auth.FileTransferGrant{}, playback, http.MethodPost, "/waas/audio", http.StatusMethodNotAllowed, false},
		{auth.FileTransferGrant{}, mic, http.MethodPost, "/waas/mic", http.StatusMethodNotAllowed, false},
		{auth.FileTransferGrant{}, playback, http.MethodGet, "/waas/audio", http.StatusBadRequest, true},
		{auth.FileTransferGrant{}, mic, http.MethodGet, "/waas/mic", http.StatusBadRequest, true},
		// An audio grant opens no file route.
		{auth.FileTransferGrant{}, auth.AudioGrant{Playback: true, Microphone: true}, http.MethodGet, "/waas/files", http.StatusForbidden, false},
	} {
		agentBefore := agentHits.Load()
		req, _ := http.NewRequest(tc.method, server.URL+"/p/agent/sess-1"+tc.path, nil)
		req.AddCookie(&http.Cookie{Name: "waas_annex", Value: grantsToken(t, signer, "sess-1", tc.files, tc.audio)})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body := readAll(t, resp)
		if resp.StatusCode != tc.want {
			t.Errorf("%+v/%+v %s %s: expected %d, got %d (%s)", tc.files, tc.audio, tc.method, tc.path, tc.want, resp.StatusCode, strings.TrimSpace(body))
		}
		if reached := agentHits.Load() > agentBefore; reached != tc.reached {
			t.Errorf("%+v %s %s: agent reached=%v for status %d", tc.audio, tc.method, tc.path, reached, resp.StatusCode)
		}
		if want := strings.TrimPrefix(tc.path, "/waas"); tc.reached && resp.Header.Get("X-Fake-Agent") != want {
			t.Errorf("%s: expected the agent's %s route to answer, got %q", tc.path, want, resp.Header.Get("X-Fake-Agent"))
		}
	}
}

// The audio WebSocket is relayed to the sidecar end to end, and it is
// not a desktop stream: closing it does not end the session.
func TestAudioWebsocketPassthroughIsNotADesktopStream(t *testing.T) {
	agent, _ := newFakeAgent(t)
	server, signer, api := mount(t, kasmvnc, agent.URL)

	token := grantsToken(t, signer, "sess-1", auth.FileTransferGrant{}, auth.AudioGrant{Playback: true, Microphone: true})
	for _, p := range []string{"/waas/audio", "/waas/mic"} {
		wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/p/agent/sess-1" + p + "?token=" + token
		ws, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{server.URL}})
		if err != nil {
			t.Fatalf("dialing %s through the proxy: %v", p, err)
		}
		if _, msg, err := ws.ReadMessage(); err != nil || string(msg) != "PCM "+strings.TrimPrefix(p, "/waas") {
			t.Fatalf("%s: expected the agent's first frame, got %q err=%v", p, msg, err)
		}
		if err := ws.WriteMessage(websocket.BinaryMessage, []byte("frame-1")); err != nil {
			t.Fatal(err)
		}
		if _, msg, err := ws.ReadMessage(); err != nil || string(msg) != "frame-1" {
			t.Fatalf("%s: expected the echo, got %q err=%v", p, msg, err)
		}
		ws.Close()
	}
	time.Sleep(20 * time.Millisecond)
	if api.ended.Load() != 0 {
		t.Fatalf("closing an audio socket ended the session %d times", api.ended.Load())
	}
}

// A sidecar that does not answer: 503, not a desktop's 502.
func TestFileRoutesAnswer503WithoutTheSidecar(t *testing.T) {
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	server, signer, _ := mount(t, kasmvnc, closed.URL)

	req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/agent/sess-1/waas/files", nil)
	req.AddCookie(&http.Cookie{Name: "waas_annex", Value: filesToken(t, signer, "sess-1", auth.FileTransferGrant{Download: true})})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 without the sidecar, got %d", resp.StatusCode)
	}
}

// The policy's upload cap rides the token: a declared length over it is
// refused before the sidecar is reached, a chunked body is cut off once
// it passes it, both 413; a body of exactly the cap goes through, and so
// does any size without a cap.
func TestUploadCappedByTheGrant(t *testing.T) {
	// Keyed by case: a cut-off request may reach the sidecar after its 413.
	var reachedBy sync.Map
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reachedBy.Store(r.Header.Get("X-Case"), true)
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil {
			http.Error(w, "truncated", http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, "AGENT %d", n)
	}))
	defer agent.Close()
	server, signer, _ := mount(t, kasmvnc, agent.URL)

	const limit = 1024
	cases := []struct {
		name    string
		limit   int64
		size    int
		chunked bool
		want    int
	}{
		{"declared, at the cap", limit, limit, false, http.StatusOK},
		{"declared, one byte over", limit, limit + 1, false, http.StatusRequestEntityTooLarge},
		{"chunked, at the cap", limit, limit, true, http.StatusOK},
		{"chunked, one byte over", limit, limit + 1, true, http.StatusRequestEntityTooLarge},
		{"chunked, far over", limit, 64 * limit, true, http.StatusRequestEntityTooLarge},
		{"no cap", 0, 64 * limit, false, http.StatusOK},
		{"no cap, chunked", 0, 64 * limit, true, http.StatusOK},
	}
	for _, tc := range cases {
		var body io.Reader = bytes.NewReader(make([]byte, tc.size))
		if tc.chunked {
			// Hides the length: the client sends Transfer-Encoding: chunked.
			body = struct{ io.Reader }{body}
		}
		req, _ := http.NewRequest(http.MethodPost, server.URL+"/p/agent/sess-1/waas/files/upload", body)
		if chunked := req.ContentLength <= 0; chunked != tc.chunked {
			t.Fatalf("%s: chunked=%v", tc.name, chunked)
		}
		req.Header.Set("X-Case", tc.name)
		req.AddCookie(&http.Cookie{Name: "waas_annex", Value: filesToken(t, signer, "sess-1", auth.FileTransferGrant{Upload: true, MaxUploadBytes: tc.limit})})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got := readAll(t, resp)
		if resp.StatusCode != tc.want {
			t.Errorf("%s: expected %d, got %d (%s)", tc.name, tc.want, resp.StatusCode, strings.TrimSpace(got))
		}
		if tc.want == http.StatusOK && got != fmt.Sprintf("AGENT %d", tc.size) {
			t.Errorf("%s: the sidecar must get the whole body, got %q", tc.name, got)
		}
		// A chunked over-cap body is cut mid-relay: whether the sidecar saw
		// the request by then is a race.
		if _, reached := reachedBy.Load(tc.name); (!tc.chunked || tc.want == http.StatusOK) && reached != (tc.want == http.StatusOK) {
			t.Errorf("%s: agent reached=%v", tc.name, reached)
		}
	}
}

// A WebSocket upgrade whose Origin is another site (or opaque) is refused
// before anything upstream; a same-origin one and an Origin-less one
// (non-browser clients) go through.
func TestCrossOriginUpgradeRefused(t *testing.T) {
	agent, agentHits := newFakeAgent(t)
	server, signer, _ := mount(t, kasmvnc, agent.URL)

	token := grantsToken(t, signer, "sess-1", auth.FileTransferGrant{}, auth.AudioGrant{Playback: true})
	dialer := websocket.Dialer{}
	const p = "/waas/audio"
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/p/agent/sess-1" + p + "?token=" + token
	for _, origin := range []string{"https://evil.example", "null", "http://127.0.0.1.evil.example"} {
		before := agentHits.Load()
		_, resp, err := dialer.Dial(wsURL, http.Header{"Origin": []string{origin}})
		if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s from %s: expected 403, got err=%v resp=%v", p, origin, err, resp)
		}
		if agentHits.Load() != before {
			t.Errorf("%s from %s: a cross-origin upgrade must reach nothing upstream", p, origin)
		}
	}
	for _, h := range []http.Header{{"Origin": []string{server.URL}}, nil} {
		ws, _, err := dialer.Dial(wsURL, h)
		if err != nil {
			t.Fatalf("%s with Origin %v: %v", p, h, err)
		}
		ws.Close()
	}
}

// Only the portal's own pages call this mount: a request a browser marks
// as coming from another page (another site, a sibling subdomain such as
// a desktop's own origin) is refused before the token is even read — no
// cookie set, nothing dialed. A request without the header is not a
// browser's and passes, as on the api-server; so does a GET the user
// started themselves ("none": a pasted download link), but no other
// method.
func TestRefusesRequestsFromOtherOrigins(t *testing.T) {
	agent, hits := newFakeAgent(t)
	server, signer, _ := mount(t, kasmvnc, agent.URL)
	token := filesToken(t, signer, "sess-1", auth.FileTransferGrant{Upload: true, Download: true})
	for _, path := range []string{"/waas/files", "/waas/files/download?path=a.txt", "/waas/session"} {
		for site, want := range map[string]bool{"": true, "same-origin": true, "same-site": false, "cross-site": false, "none": true} {
			before := hits.Load()
			sep := "?"
			if strings.Contains(path, "?") {
				sep = "&"
			}
			req, _ := http.NewRequest(http.MethodGet, server.URL+"/p/agent/sess-1"+path+sep+"token="+token, nil)
			if site != "" {
				req.Header.Set("Sec-Fetch-Site", site)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if ok := resp.StatusCode < 300; ok != want || !want && resp.StatusCode != http.StatusForbidden {
				t.Errorf("%s from %q: got %d, allowed=%t", path, site, resp.StatusCode, want)
			}
			if !want && (len(resp.Cookies()) != 0 || hits.Load() != before) {
				t.Errorf("%s from %q: a refused request set a cookie or reached the sidecar", path, site)
			}
		}
	}
	before := hits.Load()
	req, _ := http.NewRequest(http.MethodPost, server.URL+"/p/agent/sess-1/waas/files/upload?token="+token, nil)
	req.Header.Set("Sec-Fetch-Site", "none")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden || hits.Load() != before {
		t.Errorf("POST from \"none\": got %d, sidecar reached=%t", resp.StatusCode, hits.Load() != before)
	}
}

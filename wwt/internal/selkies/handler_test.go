package selkies

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testSID = "ad0b638e-2b9f-45dd-9395-5e9dd61562ea"
const testHost = testSID + ".stream.example.test"

func TestRecheckOutcomesDistinguishDeadlineAuthorityAndInactive(t *testing.T) {
	for _, row := range []struct {
		parent, query, authority error
		want                     string
	}{
		{nil, context.DeadlineExceeded, fmt.Errorf("opaque authority failure"), "recheck_deadline"},
		{nil, nil, fmt.Errorf("opaque authority failure"), "recheck_authority_error"},
		{nil, nil, nil, "recheck_inactive"},
		{context.Canceled, context.Canceled, fmt.Errorf("not emitted"), ""},
	} {
		if got := recheckOutcome(row.parent, row.query, row.authority); got != row.want {
			t.Errorf("unexpected recheck outcome %q; want %q", got, row.want)
		}
	}
}

type fakeAuthority struct {
	result  Grant
	active  atomic.Bool
	current func(context.Context) (bool, error)
}

func (f *fakeAuthority) Authorize(r *http.Request, sid string) (Grant, error) {
	if sid != testSID || r.Header.Get("Cookie") != "gateway=verified" || !f.active.Load() {
		return Grant{}, fmt.Errorf("unauthorized")
	}
	return f.result, nil
}

func (f *fakeAuthority) Current(ctx context.Context, sid, pod string, _ *http.Request) (bool, error) {
	if f.current != nil {
		return f.current(ctx)
	}
	return sid == testSID && pod == f.result.PodUID && f.active.Load(), nil
}

func TestWatchClosesOnAnAuthorityResponseAfterDeadline(t *testing.T) {
	auth := &fakeAuthority{current: func(ctx context.Context) (bool, error) {
		<-ctx.Done()
		return true, nil
	}}
	h := &Handler{authority: auth, recheck: 10 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		h.watch(ctx, cancel, testSID, "pod-a", httptest.NewRequest(http.MethodGet, "/", nil))
	}()
	select {
	case <-stopped:
		if ctx.Err() == nil {
			t.Fatal("late authorization must cancel the stream")
		}
	case <-time.After(time.Second):
		t.Fatal("watcher did not cancel the stream after its authority deadline")
	}
}

func newTestHandler(t *testing.T, upstream *httptest.Server) (*Handler, *fakeAuthority) {
	t.Helper()
	raw, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeAuthority{result: Grant{PodUID: "pod-a", Origin: raw, Transport: upstream.Client().Transport, ExpiresAt: time.Now().Add(time.Minute)}}
	f.active.Store(true)
	h, err := New(f, "https://stream.example.test", "https://portal.example.test")
	if err != nil {
		t.Fatal(err)
	}
	h.recheck = 10 * time.Millisecond
	return h, f
}

func TestViewerRestrictsHostMethodSurfaceAndUpstreamCredentials(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/assets/client.js" || r.Header.Get("Authorization") != "" ||
			r.Header.Get("Selkies-Authorization") != "" || r.Header.Get("Cookie") != "" ||
			r.Header.Get("X-Forwarded-Host") != "" {
			t.Error("unsafe request reached upstream")
		}
		w.Header().Set("Set-Cookie", "upstream=not-for-browser")
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	h, _ := newTestHandler(t, upstream)
	for _, test := range []struct {
		method, host, suffix, cookie string
		want                         int
	}{
		{"GET", testHost, "/assets/client.js", "gateway=verified", 200},
		{"GET", testHost, "/assets/client.js", "", 401},
		{"GET", "stream.example.test", "/assets/client.js", "gateway=verified", 403},
		{"POST", testHost, "/api/tokens", "gateway=verified", 404},
		{"GET", testHost, "/api/tokens", "gateway=verified", 404},
		{"GET", testHost, "/api/recording", "gateway=verified", 404},
		{"GET", testHost, "/assets/extra//file.js", "gateway=verified", 404},
		{"GET", testHost, "/assets/client.js?setting=not-supported", "gateway=verified", 404},
	} {
		r := httptest.NewRequest(test.method, "https://"+test.host+"/selkies/"+testSID+test.suffix, nil)
		r.Header.Set("Cookie", test.cookie)
		r.Header.Set("Authorization", "admin")
		r.Header.Set("Selkies-Authorization", "admin")
		r.Header.Set("X-Forwarded-Host", "other.invalid")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != test.want {
			t.Errorf("%s %s got %d, want %d", test.method, test.suffix, w.Code, test.want)
		}
		if w.Code == 200 && (w.Header().Get("Set-Cookie") != "" ||
			w.Header().Get("Content-Security-Policy") != "frame-ancestors https://portal.example.test") {
			t.Error("viewer response must use only gateway framing policy and credentials")
		}
	}
}

func TestLiveStreamClosesWhenAuthorityRevokes(t *testing.T) {
	opened := make(chan struct{})
	closed := make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Origin"), "https://127.0.0.1:") ||
			r.Header.Get("Sec-WebSocket-Protocol") != "selkies, selkies.token.test" {
			t.Error("authenticating client subprotocol and rewritten origin must reach the streamer")
		}
		conn, buf, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		defer close(closed)
		_, _ = buf.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		_ = buf.Flush()
		close(opened)
		_, _ = buf.ReadByte()
	}))
	defer upstream.Close()
	h, auth := newTestHandler(t, upstream)
	gateway := httptest.NewServer(h)
	defer gateway.Close()
	raw, err := url.Parse(gateway.URL)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialTimeout("tcp", raw.Host, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "GET /selkies/%s/api/websockets HTTP/1.1\r\nHost: %s\r\nOrigin: https://%s\r\nCookie: gateway=verified\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Protocol: selkies, selkies.token.test\r\n\r\n", testSID, testHost, testHost)
	select {
	case <-opened:
	case <-time.After(2 * time.Second):
		t.Fatal("gateway did not open a TLS websocket tunnel")
	}
	auth.active.Store(false)
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("revocation did not close the existing upstream connection")
	}
}

package proxy

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/guac"
	"github.com/xorhub/waas/wwt/internal/jwks"
)

type fakeAPI struct {
	info  *ConnectionInfo
	ended atomic.Int32
}

func (f *fakeAPI) ConnectionInfo(context.Context, string) (*ConnectionInfo, error) {
	if f.info == nil {
		return nil, fmt.Errorf("no such session")
	}
	return f.info, nil
}

func (f *fakeAPI) EndSession(context.Context, string) { f.ended.Add(1) }

func (f *fakeAPI) Heartbeat(context.Context, string) {}

// The client reads the api-server's answer as that server writes it: the
// payload under "data", fetched with the internal token; anything but a
// 200 is no connection at all.
func TestConnectionInfoClientReadsTheInternalPayload(t *testing.T) {
	want := ConnectionInfo{
		Protocol: "vnc", Hostname: "203.0.113.10", Port: 5900, Username: "u", Password: "vnc-secret",
		Params: map[string]string{"color-depth": "24"}, Agent: true, SFTP: true,
		SFTPLogin: &guac.SFTPLogin{Port: 2222, HostKey: "hk", Username: "ops", Password: "ssh-secret"},
	}
	status := http.StatusOK
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/internal/v1/sessions/sess-1/connection" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("X-Internal-Token"); got != "tok" {
			t.Errorf("internal token = %q", got)
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"data": want})
	}))
	defer api.Close()
	client := NewHTTPAPIClient(api.URL, "tok")

	got, err := client.ConnectionInfo(context.Background(), "sess-1")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(*got, want) {
		t.Fatalf("decoded %+v, want %+v", *got, want)
	}

	status = http.StatusNotFound
	if got, err := client.ConnectionInfo(context.Background(), "sess-1"); err == nil {
		t.Fatalf("a 404 must be an error, got %+v", got)
	}
}

// A non-2xx answer to a session callback (e.g. an unknown session) is not a
// transport error but must still surface in the logs.
func TestSessionCallbackRejectionIsLogged(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "nope", http.StatusNotFound)
	}))
	defer api.Close()
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	defer slog.SetDefault(prev)

	NewHTTPAPIClient(api.URL, "tok").Heartbeat(context.Background(), "sess-1")

	if out := logs.String(); !strings.Contains(out, "session callback rejected") || !strings.Contains(out, "status=404") {
		t.Fatalf("expected a rejection warning, got %q", out)
	}
}

// newJWKSServer serves the signer's public keys like the API server does.
func newJWKSServer(t *testing.T, signer *auth.Signer) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
}

// newFakeGuacd listens on a real TCP port, counts connections, and speaks
// the server side of the handshake, then echoes one instruction. It
// announces params after the platform ones and reports each connect.
func newFakeGuacd(t *testing.T, params ...string) (addr string, dials *atomic.Int32, connects <-chan []string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening: %v", err)
	}
	t.Cleanup(func() { ln.Close() })

	var count atomic.Int32
	recorded := make(chan []string, 1)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			count.Add(1)
			go func(conn net.Conn) {
				defer conn.Close()
				r := bufio.NewReader(conn)
				if _, err := guac.ReadInstruction(r); err != nil { // select
					return
				}
				args := guac.Instruction{Opcode: "args", Args: append([]string{"VERSION_1_5_0", "hostname", "port", "password"}, params...)}
				conn.Write([]byte(args.Encode()))
				for {
					inst, err := guac.ReadInstruction(r)
					if err != nil {
						return
					}
					if inst.Opcode == "connect" {
						select {
						case recorded <- inst.Args:
						default:
						}
						break
					}
				}
				ready := guac.Instruction{Opcode: "ready", Args: []string{"$c1"}}
				conn.Write([]byte(ready.Encode()))
				// Stream one frame so the test can observe the pipe.
				sync := guac.Instruction{Opcode: "sync", Args: []string{"12345"}}
				conn.Write([]byte(sync.Encode()))
				// Then keep reading until the client closes.
				buf := make([]byte, 1024)
				for {
					if _, err := conn.Read(buf); err != nil {
						return
					}
				}
			}(conn)
		}
	}()
	return ln.Addr().String(), &count, recorded
}

func newTestHandler(t *testing.T, api APIClient, guacdAddr string) (*Handler, *auth.Signer) {
	t.Helper()
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("generating signer: %v", err)
	}
	jwksServer := newJWKSServer(t, signer)
	t.Cleanup(jwksServer.Close)
	return NewHandler("waas-test", jwks.NewClient(jwksServer.URL), api, guacdAddr), signer
}

func TestRejectsWithoutValidTokenBeforeDialingGuacd(t *testing.T) {
	guacdAddr, dials, _ := newFakeGuacd(t)
	handler, signer := newTestHandler(t, &fakeAPI{}, guacdAddr)
	server := httptest.NewServer(handler)
	defer server.Close()

	// Missing token.
	resp, err := http.Get(server.URL + "/ws")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// Wrong audience: a valid *access* token must not open desktops.
	accessToken, err := signer.Sign(auth.NewAccessClaims("waas-test", "user-1", auth.RoleUser, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	resp, err = http.Get(server.URL + "/ws?token=" + accessToken)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for access token, got %d", resp.StatusCode)
	}

	// Expired connection token.
	expired, err := signer.Sign(auth.NewConnectionClaims("waas-test", "u", "s", "w", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, -time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	resp, err = http.Get(server.URL + "/ws?token=" + expired)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for expired token, got %d", resp.StatusCode)
	}

	if got := dials.Load(); got != 0 {
		t.Fatalf("guacd must never be dialed for invalid tokens; got %d dials", got)
	}
}

// Every annex protocol has its own data plane (/p/<protocol>): guacd is
// never dialed for one, whatever the token.
func TestGuacPathRejectsAnnexSessions(t *testing.T) {
	for _, name := range []string{"kasmvnc", "selkies"} {
		guacdAddr, dials, _ := newFakeGuacd(t)
		api := &fakeAPI{info: &ConnectionInfo{Protocol: name, Hostname: "ws-annex", Port: 6901, Password: "pw"}}
		handler, signer := newTestHandler(t, api, guacdAddr)
		server := httptest.NewServer(handler)
		defer server.Close()

		token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, auth.AudioGrant{}, time.Minute))
		if err != nil {
			t.Fatalf("signing: %v", err)
		}
		resp, err := http.Get(server.URL + "/ws?token=" + token)
		if err != nil {
			t.Fatalf("GET: %v", err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if want := name + " sessions connect through /p/" + name + ", not /ws\n"; resp.StatusCode != http.StatusConflict || string(body) != want {
			t.Fatalf("%s session on the guacd path: got %d %q, want 409 %q", name, resp.StatusCode, body, want)
		}
		if dials.Load() != 0 {
			t.Fatalf("guacd must not be dialed for %s sessions; got %d dials", name, dials.Load())
		}
	}
}

func TestProxiesValidConnection(t *testing.T) {
	guacdAddr, dials, _ := newFakeGuacd(t)
	api := &fakeAPI{info: &ConnectionInfo{Protocol: "vnc", Hostname: "ws-marc", Port: 5901, Password: "pw"}}
	handler, signer := newTestHandler(t, api, guacdAddr)
	server := httptest.NewServer(handler)
	defer server.Close()

	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{Copy: true, Paste: true}, auth.FileTransferGrant{}, auth.AudioGrant{}, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws?token=" + token + "&width=1280&height=720"
	ws, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dialing ws: %v (resp=%v)", err, resp)
	}
	defer ws.Close()

	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, message, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("reading from ws: %v", err)
	}
	if !strings.Contains(string(message), "sync") {
		t.Fatalf("expected guacd sync frame, got %q", message)
	}
	if dials.Load() != 1 {
		t.Fatalf("expected exactly one guacd connection, got %d", dials.Load())
	}

	ws.Close()
	deadline := time.Now().Add(3 * time.Second)
	for api.ended.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if api.ended.Load() == 0 {
		t.Fatal("expected the session to be ended after disconnect")
	}
}

// The token's audio grant reaches the handshake: a denied direction is
// switched off over permissive params, a granted one leaves them alone.
func TestHandshakeCarriesTheAudioGrant(t *testing.T) {
	permissive := map[string]string{"enable-audio": "true", "disable-audio": "false", "enable-audio-input": "true"}
	for _, tc := range []struct {
		name  string
		grant auth.AudioGrant
		want  []string
	}{
		{"denied", auth.AudioGrant{}, []string{"false", "true", "false"}},
		{"granted", auth.AudioGrant{Playback: true, Microphone: true}, []string{"true", "false", "true"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guacdAddr, _, connects := newFakeGuacd(t, "enable-audio", "disable-audio", "enable-audio-input")
			api := &fakeAPI{info: &ConnectionInfo{Protocol: "rdp", Hostname: "ws-x", Port: 3389, Params: permissive}}
			handler, signer := newTestHandler(t, api, guacdAddr)
			server := httptest.NewServer(handler)
			defer server.Close()

			token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{}, auth.FileTransferGrant{}, tc.grant, time.Minute))
			if err != nil {
				t.Fatalf("signing: %v", err)
			}
			ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?token="+token, nil)
			if err != nil {
				t.Fatalf("dialing ws: %v", err)
			}
			defer ws.Close()

			// The upgrade follows the handshake, so the connect is recorded.
			// Its first four values are the version, host, port and password.
			if got := (<-connects)[4:]; !slices.Equal(got, tc.want) {
				t.Fatalf("audio params: got %v, want %v", got, tc.want)
			}
		})
	}
}

// guacd's SFTP needs both the endpoint's opt-in (the connection info) and
// the token's grant: without the first, a granted token (an in-cluster
// session's, meant for the waas-agent) enables nothing.
func TestHandshakeEnablesSFTPOnlyOnAnOptedInEndpoint(t *testing.T) {
	grant := auth.FileTransferGrant{Upload: true}
	for _, tc := range []struct {
		name  string
		sftp  bool
		grant auth.FileTransferGrant
		want  []string
	}{
		{"in-cluster", false, grant, []string{"false", "true", "true"}},
		{"opted in, denied", true, auth.FileTransferGrant{}, []string{"false", "true", "true"}},
		{"opted in, upload", true, grant, []string{"true", "false", "true"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guacdAddr, _, connects := newFakeGuacd(t, "enable-sftp", "sftp-disable-upload", "sftp-disable-download")
			api := &fakeAPI{info: &ConnectionInfo{Protocol: "ssh", Hostname: "203.0.113.10", Port: 22, SFTP: tc.sftp,
				Params: map[string]string{"enable-sftp": "true", "sftp-disable-upload": "false", "sftp-disable-download": "false"}}}
			handler, signer := newTestHandler(t, api, guacdAddr)
			server := httptest.NewServer(handler)
			defer server.Close()

			token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{}, tc.grant, auth.AudioGrant{}, time.Minute))
			if err != nil {
				t.Fatalf("signing: %v", err)
			}
			ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?token="+token, nil)
			if err != nil {
				t.Fatalf("dialing ws: %v", err)
			}
			defer ws.Close()

			if got := (<-connects)[4:]; !slices.Equal(got, tc.want) {
				t.Fatalf("sftp params: got %v, want %v", got, tc.want)
			}
		})
	}
}

// On vnc the SSH login is not the screen's: an opted-in session without
// one gets no SFTP (guacd would attempt SSH with an empty login and abort the session),
// and with one guacd is sent it, towards the session's own host.
func TestHandshakeVNCSFTPNeedsItsOwnLogin(t *testing.T) {
	for _, tc := range []struct {
		name  string
		login *guac.SFTPLogin
		want  []string // enable-sftp, sftp-hostname, sftp-username, sftp-password
	}{
		{"no login", nil, []string{"false", "", "", ""}},
		{"login", &guac.SFTPLogin{Username: "ops", Password: "ssh-secret"}, []string{"true", "203.0.113.10", "ops", "ssh-secret"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guacdAddr, _, connects := newFakeGuacd(t, "enable-sftp", "sftp-hostname", "sftp-username", "sftp-password")
			api := &fakeAPI{info: &ConnectionInfo{Protocol: "vnc", Hostname: "203.0.113.10", Port: 5900, Password: "vnc-secret", SFTP: true, SFTPLogin: tc.login,
				Params: map[string]string{"sftp-hostname": "evil"}}}
			handler, signer := newTestHandler(t, api, guacdAddr)
			server := httptest.NewServer(handler)
			defer server.Close()

			token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{}, auth.FileTransferGrant{Upload: true}, auth.AudioGrant{}, time.Minute))
			if err != nil {
				t.Fatalf("signing: %v", err)
			}
			ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?token="+token, nil)
			if err != nil {
				t.Fatalf("dialing ws: %v", err)
			}
			defer ws.Close()

			if got := (<-connects)[4:]; !slices.Equal(got, tc.want) {
				t.Fatalf("sftp params: got %v, want %v", got, tc.want)
			}
		})
	}
}

// newDribblingGuacd handshakes, then streams a large instruction in tiny TCP
// writes followed by a sync — reproducing the arbitrary segmentation that
// corrupted VNC sessions. It also records everything the proxy sends it.
func newDribblingGuacd(t *testing.T, payload guac.Instruction) (addr string, received *syncBuffer) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening: %v", err)
	}
	t.Cleanup(func() { ln.Close() })

	received = &syncBuffer{}
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		r := bufio.NewReader(conn)
		if _, err := guac.ReadInstruction(r); err != nil { // select
			return
		}
		args := guac.Instruction{Opcode: "args", Args: []string{"VERSION_1_5_0", "hostname", "port", "password"}}
		conn.Write([]byte(args.Encode()))
		for {
			inst, err := guac.ReadInstruction(r)
			if err != nil {
				return
			}
			if inst.Opcode == "connect" {
				break
			}
		}
		conn.Write([]byte(guac.Instruction{Opcode: "ready", Args: []string{"$c1"}}.Encode()))

		// Dribble a big instruction 100 bytes at a time.
		wire := []byte(payload.Encode() + guac.Instruction{Opcode: "sync", Args: []string{"1"}}.Encode())
		for i := 0; i < len(wire); i += 100 {
			end := min(i+100, len(wire))
			if _, err := conn.Write(wire[i:end]); err != nil {
				return
			}
		}
		// Record whatever the proxy forwards from the browser.
		buf := make([]byte, 4096)
		for {
			n, err := conn.Read(buf)
			if n > 0 {
				received.Write(buf[:n])
			}
			if err != nil {
				return
			}
		}
	}()
	return ln.Addr().String(), received
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// TestFramesEndOnInstructionBoundaries is the regression test for the broken
// VNC sessions: every WebSocket message must parse as complete instructions,
// however guacd segments its TCP writes.
func TestFramesEndOnInstructionBoundaries(t *testing.T) {
	big := guac.Instruction{Opcode: "png", Args: []string{"0", "3", "0", "0", strings.Repeat("iVBORw0KGgoAAAANSUhEUg", 3000)}}
	guacdAddr, received := newDribblingGuacd(t, big)
	api := &fakeAPI{info: &ConnectionInfo{Protocol: "vnc", Hostname: "ws-x", Port: 5901, Password: "pw"}}
	handler, signer := newTestHandler(t, api, guacdAddr)
	server := httptest.NewServer(handler)
	defer server.Close()

	token, err := signer.Sign(auth.NewConnectionClaims("waas-test", "user-1", "sess-1", "ws-1", auth.ClipboardGrant{Copy: true, Paste: true}, auth.FileTransferGrant{}, auth.AudioGrant{}, time.Minute))
	if err != nil {
		t.Fatalf("signing: %v", err)
	}
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?token="+token, nil)
	if err != nil {
		t.Fatalf("dialing ws: %v", err)
	}
	defer ws.Close()

	var stream bytes.Buffer
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	for !strings.Contains(stream.String(), "4.sync") {
		_, message, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("reading from ws: %v (got %d bytes so far)", err, stream.Len())
		}
		// The invariant guacamole-common-js relies on: each message is a
		// standalone sequence of complete instructions.
		r := bufio.NewReader(bytes.NewReader(message))
		for r.Buffered() > 0 || !atEOF(r) {
			if _, err := guac.ReadInstruction(r); err != nil {
				t.Fatalf("WebSocket message does not end on an instruction boundary: %v", err)
			}
			if atEOF(r) {
				break
			}
		}
		stream.Write(message)
	}
	want := big.Encode() + guac.Instruction{Opcode: "sync", Args: []string{"1"}}.Encode()
	if stream.String() != want {
		t.Fatalf("reassembled stream corrupted: got %d bytes, want %d", stream.Len(), len(want))
	}

	// Tunnel-internal ping: echoed verbatim to the browser, never to guacd.
	ping := "0.,4.ping,13.1751791234567;"
	if err := ws.WriteMessage(websocket.TextMessage, []byte(ping)); err != nil {
		t.Fatalf("sending ping: %v", err)
	}
	_, echo, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("reading ping echo: %v", err)
	}
	if string(echo) != ping {
		t.Fatalf("expected identical ping echo, got %q", echo)
	}

	// A real instruction still reaches guacd; the ping never does.
	key := "3.key,5.65307,1.1;"
	if err := ws.WriteMessage(websocket.TextMessage, []byte(key)); err != nil {
		t.Fatalf("sending key: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(received.String(), key) && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if got := received.String(); !strings.Contains(got, key) {
		t.Fatalf("key instruction never reached guacd (got %q)", got)
	}
	if strings.Contains(received.String(), "ping") {
		t.Fatal("tunnel-internal ping must never reach guacd")
	}
}

func atEOF(r *bufio.Reader) bool {
	_, err := r.Peek(1)
	return err != nil
}

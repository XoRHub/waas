// Package proxy bridges browser WebSockets to guacd. Security invariant:
// the connection JWT is fully validated BEFORE any TCP connection to guacd
// is opened — guacd itself has no authentication.
package proxy

import (
	"bufio"
	"context"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/wwt/internal/guac"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/metrics"
)

// APIClient is the slice of the API server's internal API the proxy needs.
type APIClient interface {
	ConnectionInfo(ctx context.Context, sessionID string) (*ConnectionInfo, error)
	EndSession(ctx context.Context, sessionID string)
	// Heartbeat marks a kasmvnc session's desktop stream as still live.
	Heartbeat(ctx context.Context, sessionID string)
}

// ConnectionInfo mirrors the API server's internal payload.
type ConnectionInfo struct {
	Protocol string `json:"protocol"`
	Hostname string `json:"hostname"`
	Port     int32  `json:"port"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	// Params are extra guacd connection parameters (template + vetted
	// user overrides), resolved server-side.
	Params map[string]string `json:"params,omitempty"`
	// Agent: the api-server marks a desktop pod of this cluster whose
	// template runs the waas-agent for this session's protocol and, on
	// vnc, that carries the sidecar; never a remote machine. The guacd
	// sessions' file routes need it.
	Agent bool `json:"agent,omitempty"`
	// SFTP: a remote endpoint that opted in to guacd's SFTP. Without it
	// the session gets no SFTP whatever its token grants.
	SFTP bool `json:"sftp,omitempty"`
	// SFTPLogin: the SSH login of that SFTP where the session's own is not
	// SSH's (vnc).
	SFTPLogin *guac.SFTPLogin `json:"sftpLogin,omitempty"`
}

// Handler upgrades /ws requests and relays them to guacd.
type Handler struct {
	Issuer      string
	Keys        *jwks.Client
	API         APIClient
	GuacdAddr   string
	DialTimeout time.Duration

	upgrader websocket.Upgrader
}

func NewHandler(issuer string, keys *jwks.Client, api APIClient, guacdAddr string) *Handler {
	return &Handler{
		Issuer:      issuer,
		Keys:        keys,
		API:         api,
		GuacdAddr:   guacdAddr,
		DialTimeout: 10 * time.Second,
		upgrader: websocket.Upgrader{
			Subprotocols: []string{"guacamole"},
			// The browser origin is enforced upstream (same-origin ingress);
			// the real gate is the signed connection token below.
			CheckOrigin: func(*http.Request) bool { return true },
		},
	}
}

// ServeHTTP handles GET /ws?token=…&width=…&height=…&dpi=….
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	// 1. Validate the token first. No valid token, no guacd connection —
	// this check is the entire security model of guacd.
	claims, err := h.validateToken(ctx, r.URL.Query().Get("token"))
	if err != nil {
		slog.WarnContext(ctx, "rejected connection", "error", err, "remote", r.RemoteAddr)
		http.Error(w, "invalid connection token", http.StatusUnauthorized)
		return
	}

	// 2. Resolve the session into connection parameters (server-side only;
	// desktop credentials never transit through the browser).
	info, err := h.API.ConnectionInfo(ctx, claims.SessionID)
	if err != nil {
		slog.ErrorContext(ctx, "resolving session", "session", claims.SessionID, "error", err)
		http.Error(w, "session cannot be connected", http.StatusConflict)
		return
	}

	// An annex session (kasmvnc, selkies) is reverse-proxied by its
	// /p/<protocol> endpoint — guacd cannot speak to its server. Refusing
	// here keeps a stolen token from ever confusing one data path for the
	// other.
	p, _ := protocol.Lookup(info.Protocol)
	if p.Class == protocol.ClassAnnex {
		http.Error(w, fmt.Sprintf("%s sessions connect through /p/%s, not /ws", p.Name, p.Name), http.StatusConflict)
		return
	}

	// 3. Only now dial guacd and run the handshake.
	conn, err := net.DialTimeout("tcp", h.GuacdAddr, h.DialTimeout)
	if err != nil {
		slog.ErrorContext(ctx, "dialing guacd", "error", err)
		http.Error(w, "desktop gateway unavailable", http.StatusBadGateway)
		return
	}

	// guacd's own file transfer only exists where the endpoint opted in;
	// everywhere else (every in-cluster session) the grant is the
	// waas-agent's and must not reach guacd. Where the protocol's login is
	// not SSH's, no SSH login means no SFTP: guacd would attempt SSH
	// with an empty username and password and abort the session.
	var files auth.FileTransferGrant
	var sftpLogin *guac.SFTPLogin
	if info.SFTP && (!p.RemoteSFTPLogin || info.SFTPLogin != nil) {
		files = claims.FileTransfer
		if files.Upload || files.Download {
			sftpLogin = info.SFTPLogin
		}
	}

	params := guac.ConnectionParams{
		Protocol:     info.Protocol,
		Hostname:     info.Hostname,
		Port:         info.Port,
		Username:     info.Username,
		Password:     info.Password,
		Extra:        info.Params,
		Clipboard:    claims.Clipboard,
		Audio:        claims.Audio,
		Files:        files,
		SFTPLogin:    sftpLogin,
		Width:        intQuery(r, "width"),
		Height:       intQuery(r, "height"),
		DPI:          intQuery(r, "dpi"),
		ClientLayout: r.URL.Query().Get("layout"),
	}
	connID, guacdReader, err := guac.Handshake(conn, params)
	if err != nil {
		conn.Close()
		slog.ErrorContext(ctx, "guacd handshake failed", "session", claims.SessionID, "error", err)
		http.Error(w, "desktop connection failed", http.StatusBadGateway)
		return
	}

	ws, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		conn.Close()
		return
	}

	slog.InfoContext(ctx, "session connected",
		"session", claims.SessionID, "workspace", claims.WorkspaceID, "guacdConnection", connID,
		"clipboardCopy", claims.Clipboard.Copy, "clipboardPaste", claims.Clipboard.Paste)
	metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolGuacd).Inc()
	h.pipe(ws, conn, guacdReader, guac.NewStreamFilter(claims.Clipboard, files))
	metrics.ActiveTunnels.WithLabelValues(metrics.ProtocolGuacd).Dec()

	// Best-effort bookkeeping once the stream closes.
	endCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	h.API.EndSession(endCtx, claims.SessionID)
	slog.InfoContext(ctx, "session ended", "session", claims.SessionID)
}

func (h *Handler) validateToken(ctx context.Context, token string) (*auth.ConnectionClaims, error) {
	return ValidateConnectionToken(ctx, h.Keys, h.Issuer, token)
}

// ValidateConnectionToken verifies a connection JWT against the API
// server's JWKS. Shared by the guacd tunnel and the kasm reverse proxy —
// both paths gate on the exact same token semantics (and the same
// rejection counter).
func ValidateConnectionToken(ctx context.Context, keys *jwks.Client, issuer, token string) (*auth.ConnectionClaims, error) {
	claims, err := validateConnectionToken(ctx, keys, issuer, token)
	if err != nil {
		metrics.TokenValidationFailures.Inc()
	}
	return claims, err
}

func validateConnectionToken(ctx context.Context, keys *jwks.Client, issuer, token string) (*auth.ConnectionClaims, error) {
	if token == "" {
		return nil, fmt.Errorf("missing token")
	}
	// Peek at the (unverified) header to select the key, then verify
	// signature and claims for real with the shared validator.
	parser := jwt.NewParser()
	unverified, _, err := parser.ParseUnverified(token, &auth.ConnectionClaims{})
	if err != nil {
		return nil, fmt.Errorf("parsing token: %w", err)
	}
	kid, _ := unverified.Header["kid"].(string)
	var key *rsa.PublicKey
	if key, err = keys.Key(ctx, kid); err != nil {
		return nil, err
	}
	return auth.VerifyConnectionToken(token, issuer, key)
}

// pipe relays both directions until either side closes.
//
// guacd → browser is re-framed on instruction boundaries: the JS tunnel
// parses each WebSocket message as complete instructions, while TCP reads
// split anywhere. Forwarding raw chunks corrupts big frames (black artifact
// regions) and eventually closes the tunnel, dropping all user input.
//
// The stream filter enforces the token's clipboard and file-transfer
// grants on both directions and handles the overlay's live toggles
// (tunnel-internal "waas-clipboard" controls).
func (h *Handler) pipe(ws *websocket.Conn, guacd net.Conn, guacdReader *bufio.Reader, filter *guac.StreamFilter) {
	done := make(chan struct{}, 2)

	// Both goroutines write to the WebSocket (frames, ping echoes, acks)
	// and gorilla/websocket forbids concurrent writers.
	var wsMu sync.Mutex
	writeWS := func(data []byte) error {
		wsMu.Lock()
		defer wsMu.Unlock()
		return ws.WriteMessage(websocket.TextMessage, data)
	}

	// guacd → browser
	go func() {
		// A malformed stream must only tear down this one connection, never
		// panic the shared wwt process (net/http's per-request recover does
		// not reach here). Still signal done so the parent never deadlocks.
		defer func() {
			if r := recover(); r != nil {
				slog.Error("pipe goroutine panicked", "direction", "guacd->browser", "error", r)
			}
			done <- struct{}{}
		}()
		var framer guac.Framer
		buf := make([]byte, 32*1024)
		for {
			n, err := guacdReader.Read(buf)
			if n > 0 {
				frame, ferr := framer.Push(buf[:n])
				if ferr != nil {
					slog.Error("guacd stream corrupted", "error", ferr)
					return
				}
				if len(frame) > 0 {
					frame, ferr = filter.FilterToBrowser(frame)
					if ferr != nil {
						slog.Error("filtering guacd stream", "error", ferr)
						return
					}
				}
				if len(frame) > 0 {
					if err := writeWS(frame); err != nil {
						return
					}
					metrics.ProxiedBytes.WithLabelValues(metrics.DirectionToBrowser).Add(float64(len(frame)))
				}
			}
			if err != nil {
				return
			}
		}
	}()

	// browser → guacd
	go func() {
		// Same crash isolation as the sibling goroutine: a panic here
		// (e.g. a malformed browser instruction) kills only this tunnel.
		defer func() {
			if r := recover(); r != nil {
				slog.Error("pipe goroutine panicked", "direction", "browser->guacd", "error", r)
			}
			done <- struct{}{}
		}()
		// Bound inbound frames so a single message can never force a huge
		// allocation before the parser's own length guard runs. A legal
		// Guacamole instruction is ≤ ~32 KiB; MaxPendingBytes (1 MiB) is
		// already the frame ceiling, so a small multiple of it is a
		// generous belt on top of the ReadInstruction bound.
		ws.SetReadLimit(4 * guac.MaxPendingBytes)
		for {
			_, message, err := ws.ReadMessage()
			if err != nil {
				return
			}
			// Tunnel-internal messages (zero-length opcode) are for the
			// endpoint, not guacd: answer pings with an identical ping,
			// process WaaS controls, swallow anything else.
			if guac.IsInternalMessage(message) {
				var reply []byte
				if guac.IsInternalPing(message) {
					reply = message
				} else {
					reply = filter.HandleControl(message)
				}
				if reply != nil {
					if err := writeWS(reply); err != nil {
						return
					}
				}
				continue
			}
			forward, reply, ferr := filter.FilterToGuacd(message)
			if ferr != nil {
				slog.Error("filtering browser stream", "error", ferr)
				return
			}
			if reply != nil {
				if err := writeWS(reply); err != nil {
					return
				}
			}
			if len(forward) > 0 {
				if _, err := guacd.Write(forward); err != nil {
					return
				}
				metrics.ProxiedBytes.WithLabelValues(metrics.DirectionToDesktop).Add(float64(len(forward)))
			}
		}
	}()

	<-done
	ws.Close()
	guacd.Close()
	<-done
}

func intQuery(r *http.Request, name string) int {
	v, _ := strconv.Atoi(r.URL.Query().Get(name))
	return v
}

// HTTPAPIClient talks to the API server's internal endpoints with the shared
// internal token.
type HTTPAPIClient struct {
	BaseURL       string
	InternalToken string
	Client        *http.Client
}

func NewHTTPAPIClient(baseURL, internalToken string) *HTTPAPIClient {
	return &HTTPAPIClient{
		BaseURL:       baseURL,
		InternalToken: internalToken,
		Client:        &http.Client{Timeout: 10 * time.Second},
	}
}

func (c *HTTPAPIClient) ConnectionInfo(ctx context.Context, sessionID string) (*ConnectionInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/internal/v1/sessions/%s/connection", c.BaseURL, sessionID), nil)
	if err != nil {
		return nil, fmt.Errorf("building connection-info request: %w", err)
	}
	req.Header.Set("X-Internal-Token", c.InternalToken)
	resp, err := c.Client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetching connection info: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetching connection info: status %d", resp.StatusCode)
	}
	var out struct {
		Data ConnectionInfo `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, fmt.Errorf("decoding connection info: %w", err)
	}
	return &out.Data, nil
}

func (c *HTTPAPIClient) EndSession(ctx context.Context, sessionID string) {
	c.postSession(ctx, sessionID, "end")
}

func (c *HTTPAPIClient) Heartbeat(ctx context.Context, sessionID string) {
	c.postSession(ctx, sessionID, "heartbeat")
}

// postSession fires POST /internal/v1/sessions/{id}/{action}; best effort,
// failures are only logged.
func (c *HTTPAPIClient) postSession(ctx context.Context, sessionID, action string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		fmt.Sprintf("%s/internal/v1/sessions/%s/%s", c.BaseURL, sessionID, action), nil)
	if err != nil {
		return
	}
	req.Header.Set("X-Internal-Token", c.InternalToken)
	resp, err := c.Client.Do(req)
	if err != nil {
		slog.Warn("session callback failed", "session", sessionID, "action", action, "error", err)
		return
	}
	if resp.StatusCode >= 300 {
		slog.Warn("session callback rejected", "session", sessionID, "action", action, "status", resp.StatusCode)
	}
	// Drain so the connection can be reused; nothing to do on error.
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
}

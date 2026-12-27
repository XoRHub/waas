// Package auth holds the JWT claim shapes and signing primitives shared by the
// API server (which issues tokens) and the WebSocket proxy (which validates
// them before ever opening a TCP connection to guacd).
package auth

import (
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Role is the platform-level role carried in access tokens.
type Role string

const (
	RoleAdmin Role = "admin"
	RoleUser  Role = "user"
)

// Token audiences. The proxy only ever accepts connection tokens, so a stolen
// API access token can never be replayed against guacd. Likewise the SSE
// stream only accepts stream tokens and every API route only accepts API
// tokens — both directions matter: an API bearer can never ride the query
// string into the stream, and a stream token leaked in an access log opens
// no API route.
const (
	AudienceAPI        = "waas-api"
	AudienceConnection = "waas-connection"
	AudienceStream     = "waas-stream"
)

// AccessClaims is the payload of the API access token.
type AccessClaims struct {
	Role Role `json:"role"`
	jwt.RegisteredClaims
}

// ClipboardGrant is the clipboard permission the API server resolved from
// the user's WorkspacePolicy and stamped into the connection token. The
// proxy enforces it by filtering clipboard instructions — the frontend
// only mirrors it. Zero value = both directions denied (fail closed).
type ClipboardGrant struct {
	// Copy permits remote → local clipboard (copy from the workspace).
	Copy bool `json:"copy"`
	// Paste permits local → remote clipboard (paste into the workspace).
	Paste bool `json:"paste"`
}

// FileTransferGrant is the file-transfer permission resolved from the
// user's WorkspacePolicy, stamped next to the clipboard grant. Zero value
// = both directions denied (fail closed). wwt enforces it on the
// waas-agent file routes; the kasmvnc downloads surface stays blocked
// outright regardless.
type FileTransferGrant struct {
	// Upload permits local → workspace files.
	Upload bool `json:"upload"`
	// Download permits workspace → local files.
	Download bool `json:"download"`
	// MaxUploadBytes is the policy's cap on one upload request's body; 0
	// = no policy limit (the template's own cap still applies).
	MaxUploadBytes int64 `json:"maxUploadBytes,omitempty"`
}

// AudioGrant is the audio permission resolved from the user's
// WorkspacePolicy. Zero value = both directions denied (fail closed).
// wwt enforces it on the waas-agent audio routes and in the guacd
// handshake.
type AudioGrant struct {
	// Playback permits workspace → browser sound.
	Playback bool `json:"playback"`
	// Microphone permits browser → workspace sound.
	Microphone bool `json:"microphone"`
}

// ConnectionClaims is the payload of the short-lived token that authorizes a
// single desktop connection through the WebSocket proxy. It deliberately
// carries no connection secrets (VNC/RDP credentials stay server-side); the
// proxy exchanges the session ID against the API server's internal endpoint.
type ConnectionClaims struct {
	SessionID    string            `json:"sessionId"`
	WorkspaceID  string            `json:"workspaceId"`
	Clipboard    ClipboardGrant    `json:"clipboard"`
	FileTransfer FileTransferGrant `json:"fileTransfer"`
	Audio        AudioGrant        `json:"audio"`
	jwt.RegisteredClaims
}

// NewAccessClaims builds access-token claims for a user.
func NewAccessClaims(issuer, userID string, role Role, ttl time.Duration) AccessClaims {
	return AccessClaims{
		Role:             role,
		RegisteredClaims: registered(issuer, userID, AudienceAPI, ttl),
	}
}

// NewStreamClaims builds stream-token claims for a user: the short-lived
// token the SSE client passes as a query parameter (EventSource cannot set
// headers). It reuses the AccessClaims shape — the role gates fleet-wide
// event visibility — because the AUDIENCE, not the form, is what separates
// it from an API access token.
func NewStreamClaims(issuer, userID string, role Role, ttl time.Duration) AccessClaims {
	return AccessClaims{
		Role:             role,
		RegisteredClaims: registered(issuer, userID, AudienceStream, ttl),
	}
}

// NewConnectionClaims builds connection-token claims for one session.
func NewConnectionClaims(issuer, userID, sessionID, workspaceID string, clipboard ClipboardGrant, files FileTransferGrant, audio AudioGrant, ttl time.Duration) ConnectionClaims {
	return ConnectionClaims{
		SessionID:        sessionID,
		WorkspaceID:      workspaceID,
		Clipboard:        clipboard,
		FileTransfer:     files,
		Audio:            audio,
		RegisteredClaims: registered(issuer, userID, AudienceConnection, ttl),
	}
}

func registered(issuer, subject, audience string, ttl time.Duration) jwt.RegisteredClaims {
	now := time.Now().UTC()
	return jwt.RegisteredClaims{
		Issuer:    issuer,
		Subject:   subject,
		Audience:  jwt.ClaimStrings{audience},
		IssuedAt:  jwt.NewNumericDate(now),
		NotBefore: jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(ttl)),
	}
}

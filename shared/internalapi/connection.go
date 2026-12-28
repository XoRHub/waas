// Package internalapi holds the payloads of the api-server's internal
// service-to-service API (/internal/v1), read by wwt. The two live in
// separate Go modules: one definition here is what keeps the producer and
// the consumer on the same wire format.
package internalapi

// ConnectionInfo is what the WebSocket proxy needs to reach a desktop. It is
// only ever served on the internal service-to-service endpoint.
type ConnectionInfo struct {
	Protocol string `json:"protocol"`
	Hostname string `json:"hostname"`
	Port     int32  `json:"port"`
	Password string `json:"password,omitempty"`
	Username string `json:"username,omitempty"`
	// Params are extra guacd connection parameters: the template's locked
	// params merged with the session's user overrides (user wins only on
	// allow-listed names).
	Params map[string]string `json:"params,omitempty"`
	// Agent: the session's desktop is a pod of this cluster whose
	// template runs the waas-agent for the session's protocol and whose
	// running pod carries the sidecar. wwt only relays a session's agent
	// routes to the sidecar with it; never set for a remote workspace.
	Agent bool `json:"agent,omitempty"`
	// SFTP: the session targets a remote endpoint that opted in to guacd's
	// SFTP. wwt only enables it, within the token's fileTransfer grant,
	// with this; never set for an in-cluster workspace.
	SFTP bool `json:"sftp,omitempty"`
	// SFTPLogin: the SSH server and credentials of that SFTP where the
	// session's own are not SSH's (vnc). wwt sends them to guacd with the
	// session's hostname; without it such a session gets no SFTP.
	SFTPLogin *SFTPLogin `json:"sftpLogin,omitempty"`
}

// SFTPLogin is the SSH side of a remote endpoint's SFTP, as the
// api-server resolved it from the endpoint and its Secret. The host is
// not in it: it is always the session's own.
type SFTPLogin struct {
	Port       int32  `json:"port,omitempty"`
	HostKey    string `json:"hostKey,omitempty"`
	Username   string `json:"username"`
	Password   string `json:"password,omitempty"`
	PrivateKey string `json:"privateKey,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/driver"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/protocol"
)

// RemoteWorkspaceService manages user-registered OUT-OF-CLUSTER machines
// reachable through guacd. It is deliberately independent from
// WorkspaceService: no template, no operator, no quota — the only shared
// pieces are the session store, the connection-token flow and the guacd
// parameter registry.
//
// Access is policy-gated (WorkspacePolicy.spec.remoteWorkspaces, fail
// closed) and credentials live in one Kubernetes Secret per entry —
// never in the database, never in an API response.
type RemoteWorkspaceService struct {
	kube      client.Client
	namespace string
	users     repository.UserRepository
	remotes   repository.RemoteWorkspaceRepository
	sessions  repository.SessionRepository
	audit     *AuditService
	signer    *auth.Signer
	// wol emits Wake-on-LAN packets via an external relay; nil = feature
	// disabled (no relay configured).
	wol WoLSender
	// events notifies the SSE hub on mutations; nil = no live updates.
	events *EventHub
	// hostGuard refuses hostnames that target the cluster itself; nil =
	// disabled (unit tests only — main.go always wires it).
	hostGuard *HostGuard

	issuer        string
	connectionTTL time.Duration
	// desktopsHost is config.DesktopsHost, for ConnectResult.
	desktopsHost string
}

// WithDesktopsHost wires the desktops' own hostname.
func (s *RemoteWorkspaceService) WithDesktopsHost(host string) *RemoteWorkspaceService {
	s.desktopsHost = host
	return s
}

func NewRemoteWorkspaceService(kube client.Client, namespace string, users repository.UserRepository,
	remotes repository.RemoteWorkspaceRepository, sessions repository.SessionRepository,
	audit *AuditService, signer *auth.Signer, issuer string, connectionTTL time.Duration) *RemoteWorkspaceService {
	return &RemoteWorkspaceService{
		kube: kube, namespace: namespace, users: users, remotes: remotes, sessions: sessions,
		audit: audit, signer: signer, issuer: issuer, connectionTTL: connectionTTL,
	}
}

// WithWoL wires the Wake-on-LAN relay (kept out of the constructor to
// leave existing call sites untouched).
func (s *RemoteWorkspaceService) WithWoL(wol WoLSender) *RemoteWorkspaceService {
	s.wol = wol
	return s
}

// WithEvents wires the SSE hub (same optional pattern as WithWoL).
func (s *RemoteWorkspaceService) WithEvents(hub *EventHub) *RemoteWorkspaceService {
	s.events = hub
	return s
}

// WithHostGuard wires the in-cluster target guard (same optional
// pattern as WithWoL). main.go always sets it; only unit tests leave
// it nil.
func (s *RemoteWorkspaceService) WithHostGuard(g *HostGuard) *RemoteWorkspaceService {
	s.hostGuard = g
	return s
}

// notifyChange is nil-safe: deployments without the hub just skip it.
func (s *RemoteWorkspaceService) notifyChange(ownerID string) {
	if s.events != nil {
		s.events.Notify("remote-workspaces", ownerID)
	}
}

// RemoteCredentialsInput carries the secret material for one remote
// machine, write-only. Pointer semantics per key: nil = keep the stored
// value, empty string = delete it, anything else = replace it.
type RemoteCredentialsInput struct {
	Username   *string `json:"username,omitempty"`
	Password   *string `json:"password,omitempty"`
	PrivateKey *string `json:"privateKey,omitempty"`
	Passphrase *string `json:"passphrase,omitempty"`
	// The SSH login of the Files (SFTP) of an endpoint whose own login is
	// not SSH's (vnc): never the screen's password.
	SFTPUsername   *string `json:"sftpUsername,omitempty"`
	SFTPPassword   *string `json:"sftpPassword,omitempty"`
	SFTPPrivateKey *string `json:"sftpPrivateKey,omitempty"`
	SFTPPassphrase *string `json:"sftpPassphrase,omitempty"`
}

// secretKeys maps input fields onto the guacd credential vocabulary used
// by the connection resolver (same keys as template credential Secrets).
func (c *RemoteCredentialsInput) secretKeys() map[string]*string {
	if c == nil {
		return nil
	}
	return map[string]*string{
		"username":    c.Username,
		"password":    c.Password,
		"private-key": c.PrivateKey,
		"passphrase":  c.Passphrase,

		sftpUsernameKey:   c.SFTPUsername,
		sftpPasswordKey:   c.SFTPPassword,
		sftpPrivateKeyKey: c.SFTPPrivateKey,
		sftpPassphraseKey: c.SFTPPassphrase,
	}
}

// The Secret keys of an endpoint's SFTP login, apart from the session's
// own credentials.
const (
	sftpUsernameKey   = "sftp-username"
	sftpPasswordKey   = "sftp-password"
	sftpPrivateKeyKey = "sftp-private-key"
	sftpPassphraseKey = "sftp-passphrase"
)

// sftpLoginStored: a username and a password or key. Anything less and
// guacd would attempt SSH with an empty username or password and abort
// the whole session.
func sftpLoginStored(has func(key string) bool) bool {
	return has(sftpUsernameKey) && (has(sftpPasswordKey) || has(sftpPrivateKeyKey))
}

// RemoteProtocolInput is one endpoint of the machine.
type RemoteProtocolInput struct {
	Name    string            `json:"name"`
	Port    int32             `json:"port"`
	Default bool              `json:"default,omitempty"`
	Params  map[string]string `json:"params,omitempty"`
	// Files enables guacd's SFTP file transfer on the endpoint.
	Files bool `json:"files,omitempty"`
	// SFTP is the SSH server of those files, where the protocol needs one
	// of its own (vnc); ignored elsewhere and without Files.
	SFTP *model.RemoteSFTP `json:"sftp,omitempty"`
}

// RemoteWorkspaceInput is the create/update payload. Protocols is the
// multi-endpoint shape; the legacy single Port/Protocol/Params fields
// stay accepted (used when Protocols is empty) so older clients keep
// working unchanged.
type RemoteWorkspaceInput struct {
	Name        string                  `json:"name"`
	Hostname    string                  `json:"hostname"`
	Port        int32                   `json:"port,omitempty"`
	Protocol    string                  `json:"protocol,omitempty"`
	Protocols   []RemoteProtocolInput   `json:"protocols,omitempty"`
	MACAddress  string                  `json:"macAddress,omitempty"`
	Params      map[string]string       `json:"params,omitempty"`
	Credentials *RemoteCredentialsInput `json:"credentials,omitempty"`
}

// WoLSender emits a Wake-on-LAN magic packet for a MAC address. The
// packet must originate on the target's L2 network, which a pod cannot
// reach — so this is delegated to an external relay (see HTTPWoLRelay).
type WoLSender interface {
	Wake(ctx context.Context, mac string) error
}

// requireFeature enforces the policy gate. Fail closed: no user record,
// no resolvable policy or a policy without remoteWorkspaces all deny.
// Platform admins always pass.
func (s *RemoteWorkspaceService) requireFeature(ctx context.Context, actor Actor) error {
	if actor.Role == string(auth.RoleAdmin) {
		return nil
	}
	user, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		return apierror.Forbidden("remote workspaces are not enabled for your account")
	}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := s.kube.List(ctx, policies, client.InNamespace(s.namespace)); err != nil {
		return fmt.Errorf("listing workspace policies: %w", err)
	}
	pol, _, denial := policy.Resolve(policies.Items, identityFor(user))
	if denial != nil || !policy.RemoteWorkspacesAllowed(pol) {
		return apierror.Forbidden("remote workspaces are not enabled for your policy")
	}
	return nil
}

// validateRemoteProtocolName gates which protocols a remote workspace may
// declare or connect with: the registry protocols marked RemoteAllowed,
// i.e. all but kasmvnc today. KasmVNC is in-cluster only — the wwt
// reverse-proxy targets a KasmVNC server co-located in the cluster, and
// the "external machine" semantics have no kasm equivalent (never
// exercised, not documented, not tested).
func validateRemoteProtocolName(name string) error {
	info, known := protocol.Lookup(name)
	if !known {
		var allowed []string
		for _, p := range protocol.All() {
			if p.RemoteAllowed {
				allowed = append(allowed, p.Name)
			}
		}
		return apierror.BadRequest(fmt.Sprintf("protocol must be one of %v", allowed))
	}
	if !info.RemoteAllowed {
		return apierror.BadRequest(name + " is not supported for remote workspaces")
	}
	return nil
}

// normalizeRemoteProtocols validates the endpoint list and returns the
// canonical form: the legacy single-protocol input becomes a one-entry
// list, exactly one entry is default (the first when none is marked),
// every entry's params go through the same registry gate as templates.
func normalizeRemoteProtocols(in RemoteWorkspaceInput) ([]model.RemoteProtocol, error) {
	entries := in.Protocols
	if len(entries) == 0 {
		entries = []RemoteProtocolInput{{Name: in.Protocol, Port: in.Port, Default: true, Params: in.Params}}
	}
	out := make([]model.RemoteProtocol, 0, len(entries))
	seen := map[string]bool{}
	defaults := 0
	for _, e := range entries {
		if err := validateRemoteProtocolName(e.Name); err != nil {
			return nil, err
		}
		if seen[e.Name] {
			return nil, apierror.BadRequest(fmt.Sprintf("protocol %q is declared twice", e.Name))
		}
		seen[e.Name] = true
		if e.Port < 1 || e.Port > 65535 {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s]: port must be between 1 and 65535", e.Name))
		}
		// Same registry gate as templates: unknown and platform-owned
		// parameters (credentials, gateways, recording…) are rejected.
		if v := params.ValidateTemplateParams(e.Name, e.Params); v != nil {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].params: %v", e.Name, v))
		}
		if e.Files && !remoteSFTP(e.Name) {
			return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s]: file transfer (SFTP) is not available on this protocol", e.Name))
		}
		var sftp *model.RemoteSFTP
		if info, _ := protocol.Lookup(e.Name); e.Files && info.RemoteSFTPLogin && e.SFTP != nil {
			sftp = &model.RemoteSFTP{Port: e.SFTP.Port, HostKey: strings.TrimSpace(e.SFTP.HostKey)}
			if sftp.Port < 0 || sftp.Port > 65535 {
				return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].sftp: port must be between 1 and 65535", e.Name))
			}
			// guacd reads one known-hosts entry: [@marker] hosts keytype key.
			if strings.ContainsAny(sftp.HostKey, "\r\n") {
				return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].sftp: hostKey must be a single line", e.Name))
			}
			fields := strings.Fields(sftp.HostKey)
			if len(fields) > 0 && strings.HasPrefix(fields[0], "@") {
				fields = fields[1:]
			}
			if sftp.HostKey != "" && len(fields) < 3 {
				return nil, apierror.BadRequest(fmt.Sprintf("protocols[%s].sftp: hostKey must be a known_hosts line (host, key type, key), such as \"203.0.113.10 ssh-ed25519 AAAA…\"", e.Name))
			}
			if *sftp == (model.RemoteSFTP{}) {
				sftp = nil
			}
		}
		if e.Default {
			defaults++
		}
		out = append(out, model.RemoteProtocol{Name: e.Name, Port: e.Port, Default: e.Default, Params: e.Params, Files: e.Files, SFTP: sftp})
	}
	if defaults > 1 {
		return nil, apierror.BadRequest("at most one protocol may be marked default")
	}
	if defaults == 0 {
		out[0].Default = true
	}
	return out, nil
}

// remoteSFTP reports whether a remote endpoint of the protocol may serve
// files over guacd's SFTP.
func remoteSFTP(name string) bool {
	info, _ := protocol.Lookup(name)
	return info.RemoteSFTP
}

// servesFiles: the endpoint opted in to SFTP, on a protocol that still
// offers it (a stored row may outlive the registry's rule) and, where
// the protocol's own login is not SSH's, with an SSH login stored for it:
// it fails closed without one.
func servesFiles(rw *model.RemoteWorkspace, e model.RemoteProtocol) bool {
	info, _ := protocol.Lookup(e.Name)
	if !e.Files || !info.RemoteSFTP {
		return false
	}
	return !info.RemoteSFTPLogin || sftpLoginStored(func(key string) bool { return slices.Contains(rw.CredentialKeys, key) })
}

// staleSecretKeys: the stored secrets that must not follow the entry to a
// server they were not typed for. Another host (names ignore case) makes
// every one stale, another SSH port only the SFTP login. The screen's
// username is no secret and stays.
func staleSecretKeys(rw *model.RemoteWorkspace, hostname string, protocols []model.RemoteProtocol) []string {
	sftp := []string{sftpUsernameKey, sftpPasswordKey, sftpPrivateKeyKey, sftpPassphraseKey}
	if !strings.EqualFold(hostname, rw.Hostname) {
		return append(sftp, "password", "private-key", "passphrase")
	}
	for i := range protocols {
		if info, _ := protocol.Lookup(protocols[i].Name); info.RemoteSFTPLogin && sftpPort(rw.ProtocolNamed(protocols[i].Name)) != sftpPort(&protocols[i]) {
			return sftp
		}
	}
	return nil
}

// sftpPort is the SSH port an endpoint's SFTP connects to (22 unset).
func sftpPort(e *model.RemoteProtocol) int32 {
	if e == nil || e.SFTP == nil || e.SFTP.Port == 0 {
		return 22
	}
	return e.SFTP.Port
}

func duplicateRemoteName(name string) error {
	return apierror.Conflict(fmt.Sprintf("you already have a remote workspace named %q", name))
}

// validateRemoteInput is a method (not a free function) to reach the
// host guard: the hostname is user-chosen and must not target the
// cluster itself (see remote_host_guard.go).
//
// current is the stored name ("" on creation): the form resends it on every
// save, so an unchanged one is not judged and an old value blocks nothing.
func (s *RemoteWorkspaceService) validateRemoteInput(ctx context.Context, in RemoteWorkspaceInput, current string) error {
	name := strings.TrimSpace(in.Name)
	if name != current {
		var err error
		if name, err = validateDisplayName("name", name); err != nil {
			return err
		}
	}
	if name == "" {
		return apierror.BadRequest("name is required")
	}
	host := strings.TrimSpace(in.Hostname)
	if host == "" || strings.ContainsAny(host, " \t/@") {
		return apierror.BadRequest("hostname must be a bare host or IP (no scheme, no path, no credentials)")
	}
	if err := s.hostGuard.Check(ctx, host); err != nil {
		return err
	}
	if in.MACAddress != "" {
		if _, err := normalizeMAC(in.MACAddress); err != nil {
			return apierror.BadRequest("macAddress: " + err.Error())
		}
	}
	return nil
}

// syncLegacyProtocolFields mirrors the default endpoint into the legacy
// single-protocol fields, which stay stored and serialized so older
// clients and the admin fleet view keep a meaningful protocol/port.
func syncLegacyProtocolFields(rw *model.RemoteWorkspace) {
	def := rw.DefaultProtocol()
	rw.Protocol, rw.Port, rw.Params = def.Name, def.Port, def.Params
}

// normalizeMAC validates and canonicalizes a MAC to lower-case
// colon-separated form (net.ParseMAC accepts colon/hyphen/dot notations).
func normalizeMAC(mac string) (string, error) {
	hw, err := net.ParseMAC(strings.TrimSpace(mac))
	if err != nil {
		return "", fmt.Errorf("not a valid MAC address (expected aa:bb:cc:dd:ee:ff)")
	}
	return hw.String(), nil
}

// List returns the caller's remote workspaces (strictly own entries —
// even admins do not see others' remotes, the credentials are personal).
func (s *RemoteWorkspaceService) List(ctx context.Context, actor Actor) ([]model.RemoteWorkspace, error) {
	if err := s.requireFeature(ctx, actor); err != nil {
		return nil, err
	}
	return s.remotes.ListByOwner(ctx, actor.ID)
}

// Create registers a remote machine and stores its credentials in a
// dedicated Kubernetes Secret.
func (s *RemoteWorkspaceService) Create(ctx context.Context, actor Actor, in RemoteWorkspaceInput) (*model.RemoteWorkspace, error) {
	if err := s.requireFeature(ctx, actor); err != nil {
		return nil, err
	}
	if err := s.validateRemoteInput(ctx, in, ""); err != nil {
		return nil, err
	}
	protocols, err := normalizeRemoteProtocols(in)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	rw := &model.RemoteWorkspace{
		ID:         uuid.NewString(),
		OwnerID:    actor.ID,
		Name:       strings.TrimSpace(in.Name),
		Hostname:   strings.TrimSpace(in.Hostname),
		Protocols:  protocols,
		MACAddress: canonicalMAC(in.MACAddress),
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	syncLegacyProtocolFields(rw)
	rw.SecretName = "waas-remote-" + rw.ID

	// Secret first (rollback is trivial), row second.
	keys, err := s.writeCredentials(ctx, rw, in.Credentials, true, nil)
	if err != nil {
		return nil, err
	}
	rw.CredentialKeys = keys
	if err := s.remotes.Create(ctx, rw); err != nil {
		// Roll the Secret back; a failure here leaves an orphan Secret and
		// must at least be visible (the audit script also lists them).
		if delErr := s.kube.Delete(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: s.namespace, Name: rw.SecretName}}); delErr != nil && !apierrors.IsNotFound(delErr) {
			slog.Error("rolling back credentials secret failed; secret is orphaned",
				"secret", rw.SecretName, "error", delErr)
		}
		if errors.Is(err, repository.ErrDuplicate) {
			return nil, duplicateRemoteName(rw.Name)
		}
		return nil, err
	}
	s.audit.Record(ctx, actor, "remote_workspace.created", "remote_workspace", rw.ID,
		fmt.Sprintf("name=%q target=%s:%d protocol=%s", rw.Name, rw.Hostname, rw.Port, rw.Protocol))
	s.notifyChange(rw.OwnerID)
	return rw, nil
}

// Get returns one of the caller's remote workspaces.
func (s *RemoteWorkspaceService) Get(ctx context.Context, actor Actor, id string) (*model.RemoteWorkspace, error) {
	if err := s.requireFeature(ctx, actor); err != nil {
		return nil, err
	}
	return s.fetchOwned(ctx, actor, id)
}

// Update edits target/params and (optionally) rotates credentials.
func (s *RemoteWorkspaceService) Update(ctx context.Context, actor Actor, id string, in RemoteWorkspaceInput) (*model.RemoteWorkspace, error) {
	if err := s.requireFeature(ctx, actor); err != nil {
		return nil, err
	}
	rw, err := s.fetchOwned(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	if err := s.validateRemoteInput(ctx, in, rw.Name); err != nil {
		return nil, err
	}
	protocols, err := normalizeRemoteProtocols(in)
	if err != nil {
		return nil, err
	}
	name, hostname := strings.TrimSpace(in.Name), strings.TrimSpace(in.Hostname)
	// Before the Secret is written: a refused rename must not leave new
	// credentials stored for the old host.
	if name != rw.Name {
		mine, err := s.remotes.ListByOwner(ctx, actor.ID)
		if err != nil {
			return nil, err
		}
		if slices.ContainsFunc(mine, func(o model.RemoteWorkspace) bool { return o.Name == name }) {
			return nil, duplicateRemoteName(name)
		}
	}
	stale := staleSecretKeys(rw, hostname, protocols)
	rw.Name = name
	rw.Hostname = hostname
	rw.Protocols = protocols
	rw.MACAddress = canonicalMAC(in.MACAddress)
	rw.UpdatedAt = time.Now().UTC()
	syncLegacyProtocolFields(rw)

	keys, err := s.writeCredentials(ctx, rw, in.Credentials, false, stale)
	if err != nil {
		return nil, err
	}
	rw.CredentialKeys = keys
	if err := s.remotes.Update(ctx, rw); err != nil {
		if errors.Is(err, repository.ErrDuplicate) {
			return nil, duplicateRemoteName(rw.Name)
		}
		return nil, err
	}
	s.audit.Record(ctx, actor, "remote_workspace.updated", "remote_workspace", rw.ID,
		fmt.Sprintf("name=%q target=%s:%d protocol=%s credentialsRotated=%t", rw.Name, rw.Hostname, rw.Port, rw.Protocol, in.Credentials != nil))
	s.notifyChange(rw.OwnerID)
	return rw, nil
}

// Delete removes the entry and its credentials Secret. No cluster
// resources are involved beyond the Secret — remote machines have no
// provisioning lifecycle by design.
func (s *RemoteWorkspaceService) Delete(ctx context.Context, actor Actor, id string) error {
	if err := s.requireFeature(ctx, actor); err != nil {
		return err
	}
	rw, err := s.fetchOwned(ctx, actor, id)
	if err != nil {
		return err
	}
	if err := s.remotes.Delete(ctx, rw.ID); err != nil {
		return err
	}
	if err := s.kube.Delete(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: s.namespace, Name: rw.SecretName}}); err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("deleting credentials secret %s: %w", rw.SecretName, err)
	}
	// Same contract as provisioned workspaces: no session may stay
	// "active" on a deleted target (the sweeper re-covers failures).
	if _, err := s.sessions.EndAllForWorkspace(ctx, rw.ID, time.Now().UTC()); err != nil {
		slog.Error("ending sessions of deleted remote workspace failed; the session sweeper will retry",
			"remoteWorkspace", rw.Name, "error", err)
	}
	s.audit.Record(ctx, actor, "remote_workspace.deleted", "remote_workspace", rw.ID, fmt.Sprintf("name=%q", rw.Name))
	s.notifyChange(rw.OwnerID)
	return nil
}

// Connect opens a guacd session towards the remote machine, mirroring
// the provisioned-workspace flow (session row + short-lived token).
func (s *RemoteWorkspaceService) Connect(ctx context.Context, actor Actor, id string, in ConnectInput) (*ConnectResult, error) {
	if err := s.requireFeature(ctx, actor); err != nil {
		return nil, err
	}
	rw, err := s.fetchOwned(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	// The caller may pick any endpoint the machine declares (protocol
	// quick-switch); default when unspecified — same contract as
	// provisioned workspaces.
	entry := rw.DefaultProtocol()
	requested := in.Params
	var warnings []string
	if in.Protocol != "" {
		if chosen := rw.ProtocolNamed(in.Protocol); chosen != nil {
			entry = *chosen
		} else {
			warnings = append(warnings, protocolFallbackWarning(in.Protocol, entry.Name, requested))
			requested = nil
		}
	}
	// Entries stored before the kasmvnc ban stay rejected at connect time.
	if err := validateRemoteProtocolName(entry.Name); err != nil {
		return nil, err
	}
	// Entries stored before the host guard stay rejected at connect time.
	if err := s.hostGuard.Check(ctx, rw.Hostname); err != nil {
		return nil, err
	}
	// Connect-time tweaks go through the same registry gate as the stored
	// params; the owner registered the machine, so no template allow-list
	// applies beyond the platform tier ban.
	applied, invalid := validParams(requested, func(one map[string]string) *params.Violation {
		return params.ValidateTemplateParams(entry.Name, one)
	})
	warnings = append(warnings, invalid...)

	session := &model.Session{
		ID:            uuid.NewString(),
		UserID:        actor.ID,
		WorkspaceID:   rw.ID,
		WorkspaceName: rw.Name,
		Protocol:      entry.Name,
		ClientIP:      actor.ClientIP,
		StartedAt:     time.Now().UTC(),
		Params:        applied,
		Kind:          model.SessionKindRemote,
	}
	if err := s.sessions.Create(ctx, session); err != nil {
		return nil, fmt.Errorf("recording session: %w", err)
	}

	// Policy grant clamped by the effective disable-copy/disable-paste
	// params (stored registration overlaid with connect-time tweaks) —
	// same rule as provisioned workspaces: params restrict, never grant.
	grants := resolvePolicyGrants(ctx, s.kube, s.namespace, s.users, actor)
	grants.Clipboard = clampClipboardGrant(grants.Clipboard, mergeParams(entry.Params, applied))
	// A remote machine has no waas-agent: its files are only served by
	// guacd's SFTP, on an endpoint that opted in. Elsewhere the token and
	// the capabilities must not carry a right nothing could honor.
	if !servesFiles(rw, entry) {
		if entry.Files && remoteSFTP(entry.Name) && (grants.Files.Upload || grants.Files.Download) {
			warnings = append(warnings, "Files (SFTP) is enabled on this endpoint but no SSH username with a password or private key is stored for it: file transfer is off")
		}
		grants.Files = auth.FileTransferGrant{}
	}
	token, err := s.signer.Sign(auth.NewConnectionClaims(s.issuer, actor.ID, session.ID, rw.ID, grants.Clipboard, grants.Files, grants.Audio, s.connectionTTL))
	if err != nil {
		return nil, fmt.Errorf("issuing connection token: %w", err)
	}
	s.audit.Record(ctx, actor, "session.started", "session", session.ID,
		fmt.Sprintf("remoteWorkspace=%q target=%s:%d protocol=%s", rw.Name, rw.Hostname, entry.Port, entry.Name))

	return &ConnectResult{
		SessionID:       session.ID,
		ConnectionToken: token,
		Protocol:        entry.Name,
		Capabilities:    driver.For(entry.Name).Capabilities(grants),
		DesktopsHost:    s.desktopsHost,
		Warnings:        warnings,
	}, nil
}

// AdminList returns every remote workspace for the admin fleet view:
// metadata + owner + last connection, never credentials. Admin-only
// (mounted behind RequireAdmin); the personal ownership rule does not
// apply to this read since no secret material is exposed.
func (s *RemoteWorkspaceService) AdminList(ctx context.Context) ([]model.RemoteWorkspaceAdmin, error) {
	all, err := s.remotes.ListAll(ctx)
	if err != nil {
		return nil, err
	}
	activity, err := s.sessions.Activity(ctx)
	if err != nil {
		return nil, err
	}
	ownerOf := ownerLookup(ctx, s.users)
	out := make([]model.RemoteWorkspaceAdmin, 0, len(all))
	for i := range all {
		rw := &all[i]
		row := model.RemoteWorkspaceAdmin{
			ID: rw.ID, OwnerID: rw.OwnerID,
			Name: rw.Name, Hostname: rw.Hostname, Port: rw.Port, Protocol: rw.Protocol,
			MACAddress: rw.MACAddress, HasCredentials: len(rw.CredentialKeys) > 0,
			CreatedAt: rw.CreatedAt,
		}
		if u := ownerOf(rw.OwnerID); u != nil {
			row.OwnerUsername, row.OwnerDisplayName = u.Username, u.DisplayName
		}
		if act, ok := activity[rw.ID]; ok {
			t := act.LastActivity
			row.LastConnectedAt = &t
			row.ActiveNow = act.ActiveNow
		}
		out = append(out, row)
	}
	return out, nil
}

// Wake emits a Wake-on-LAN magic packet for a remote workspace through
// the configured relay. Requires the feature, ownership, a stored MAC and
// a configured relay.
func (s *RemoteWorkspaceService) Wake(ctx context.Context, actor Actor, id string) error {
	if err := s.requireFeature(ctx, actor); err != nil {
		return err
	}
	rw, err := s.fetchOwned(ctx, actor, id)
	if err != nil {
		return err
	}
	if rw.MACAddress == "" {
		return apierror.BadRequest("this remote workspace has no MAC address; set one to enable Wake-on-LAN")
	}
	if s.wol == nil {
		return apierror.Unavailable("Wake-on-LAN is not configured on this platform (no relay)")
	}
	if err := s.wol.Wake(ctx, rw.MACAddress); err != nil {
		return apierror.Unavailable(fmt.Sprintf("wake relay failed: %v", err))
	}
	s.audit.Record(ctx, actor, "remote_workspace.woke", "remote_workspace", rw.ID,
		fmt.Sprintf("name=%q mac=%s", rw.Name, rw.MACAddress))
	return nil
}

// canonicalMAC normalizes a MAC (already validated) to colon form; empty
// stays empty.
func canonicalMAC(mac string) string {
	if mac == "" {
		return ""
	}
	if n, err := normalizeMAC(mac); err == nil {
		return n
	}
	return mac
}

func (s *RemoteWorkspaceService) fetchOwned(ctx context.Context, actor Actor, id string) (*model.RemoteWorkspace, error) {
	rw, err := s.remotes.FindByID(ctx, id)
	if errors.Is(err, repository.ErrRemoteWorkspaceNotFound) {
		return nil, apierror.NotFound("remote workspace not found")
	}
	if err != nil {
		return nil, err
	}
	// Ownership is strict — remotes and their credentials are personal.
	if rw.OwnerID != actor.ID {
		return nil, apierror.NotFound("remote workspace not found")
	}
	return rw, nil
}

// writeCredentials creates or patches the credentials Secret and returns
// the sorted list of keys it now holds. On create, a Secret always
// exists (possibly empty) so delete/rotate logic stays uniform. The stale
// keys the input does not supply again are deleted (staleSecretKeys).
func (s *RemoteWorkspaceService) writeCredentials(ctx context.Context, rw *model.RemoteWorkspace, in *RemoteCredentialsInput, isNew bool, stale []string) ([]string, error) {
	secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: s.namespace, Name: rw.SecretName}}
	if !isNew {
		if err := s.kube.Get(ctx, client.ObjectKeyFromObject(secret), secret); err != nil && !apierrors.IsNotFound(err) {
			return nil, fmt.Errorf("reading credentials secret %s: %w", rw.SecretName, err)
		} else if apierrors.IsNotFound(err) {
			isNew = true
		}
	}
	if secret.Data == nil {
		secret.Data = map[string][]byte{}
	}
	if secret.Labels == nil {
		secret.Labels = map[string]string{}
	}
	secret.Labels["app.kubernetes.io/managed-by"] = "waas-api-server"
	secret.Labels["waas.xorhub.io/remote-workspace"] = rw.ID
	secret.Labels[waasv1alpha2.LabelOwner] = rw.OwnerID

	supplied := in.secretKeys()
	for _, key := range stale {
		if supplied[key] == nil {
			delete(secret.Data, key)
		}
	}
	for key, value := range supplied {
		switch {
		case value == nil:
			// keep stored value
		case *value == "":
			delete(secret.Data, key)
		default:
			secret.Data[key] = []byte(*value)
		}
	}

	var err error
	if isNew {
		err = s.kube.Create(ctx, secret)
	} else {
		err = s.kube.Update(ctx, secret)
	}
	if err != nil {
		return nil, fmt.Errorf("writing credentials secret %s: %w", rw.SecretName, err)
	}

	keys := make([]string, 0, len(secret.Data))
	for k := range secret.Data {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys, nil
}

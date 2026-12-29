package service

// This file owns the connect flow of WorkspaceService (workspace_service.go):
// opening a desktop session, its protocol and guacd parameter overrides, the
// policy grants, and the connection info wwt resolves over the internal API
// (credentials included: never the frontend). Do NOT add new responsibilities
// here: they live in a dedicated workspace_<feature>.go satellite.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/driver"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/internalapi"
	"github.com/xorhub/waas/shared/protocol"
)

// ConnectInput is the optional connect-time payload: a protocol choice and
// guacd parameter overrides among the template's user-tunable names. What
// no longer fits is ignored with a warning (see Connect).
type ConnectInput struct {
	Protocol string            `json:"protocol,omitempty"`
	Params   map[string]string `json:"params,omitempty"`
}

// ConnectResult carries what the frontend needs to open the desktop stream.
type ConnectResult struct {
	SessionID       string `json:"sessionId"`
	ConnectionToken string `json:"connectionToken"`
	Protocol        string `json:"protocol"`
	// Capabilities mirror what the token/policy actually enforce, so the
	// in-session overlay can show or grey out its toggles truthfully.
	Capabilities *model.SessionCapabilities `json:"capabilities,omitempty"`
	// DesktopsHost is the hostname the session's page is served at when
	// the protocol's client is a page of the desktop and the platform
	// keeps those on a hostname of their own (a bare hostname: the
	// portal's scheme and port apply). Empty: the portal's.
	DesktopsHost string `json:"desktopsHost,omitempty"`
	// Warnings travel in the response envelope, not in the result.
	Warnings []string `json:"-"`
}

// Connect opens a desktop session: it records the session and issues the
// short-lived connection token the WebSocket proxy will validate before
// dialing guacd. The caller may pick any protocol the template declares
// and override the guacd parameters the template allow-lists.
func (s *WorkspaceService) Connect(ctx context.Context, actor Actor, id string, in ConnectInput) (*ConnectResult, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	if ws.Status.Phase != waasv1alpha2.PhaseRunning {
		return nil, apierror.Conflict(fmt.Sprintf("workspace is %s, not Running", ws.Status.Phase))
	}

	protocol := ws.Status.Protocol
	if in.Protocol != "" {
		protocol = in.Protocol
	}
	// The template is resolved on EVERY connect, not only when overrides
	// need vetting: its locked params (disable-copy/disable-paste) feed
	// the clipboard clamp below even on a plain no-override connect.
	tpl, entry, tplErr := s.templateEntry(ctx, ws, protocol)
	requested := in.Params
	var warnings []string
	// A saved preference outlives what it was saved against: whatever no
	// longer fits is ignored and named, the desktop opens anyway.
	if len(requested) > 0 || in.Protocol != "" {
		// A template gone since Running (the operator has not yet moved the
		// workspace to Pending) is one of those; a failed lookup is not.
		if tplErr != nil && !apierrors.IsNotFound(tplErr) {
			return nil, fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, tplErr)
		}
		if entry == nil && protocol != ws.Status.Protocol {
			warnings = append(warnings, protocolFallbackWarning(protocol, ws.Status.Protocol, requested))
			protocol, requested = ws.Status.Protocol, nil
			entry = tpl.Spec.ProtocolNamed(protocol) // empty spec when the template is gone
		}
	}
	if err := s.checkOrigin(protocol); err != nil {
		return nil, err
	}
	var applied map[string]string
	switch {
	case len(requested) == 0:
	case entry == nil:
		warnings = append(warnings, paramsNotApplied(slices.Sorted(maps.Keys(requested)),
			fmt.Sprintf("the workspace's template no longer describes protocol %q", protocol)))
	default:
		// Locked parameters stay locked (the template's userParams expanded
		// to flat names — cat: selectors resolved — admins bypass it).
		isAdmin := actor.Role == string(auth.RoleAdmin)
		allowList := params.ResolveUserParamNames(protocol, entry.UserParams)
		if !isAdmin {
			var denied []string
			requested, denied = s.delegatedParams(ctx, actor, tpl, protocol, allowList, requested)
			warnings = append(warnings, denied...)
		}
		// The registry gates what remains, names AND values: platform-owned
		// parameters are dropped for everyone.
		var invalid []string
		applied, invalid = validParams(requested, func(one map[string]string) *params.Violation {
			return params.ValidateUserOverrides(protocol, one, allowList, isAdmin)
		})
		warnings = append(warnings, invalid...)
	}

	session := &model.Session{
		ID:            uuid.NewString(),
		UserID:        actor.ID,
		WorkspaceID:   string(ws.UID),
		WorkspaceName: ws.Name,
		Protocol:      protocol,
		ClientIP:      actor.ClientIP,
		StartedAt:     time.Now().UTC(),
		Params:        applied,
	}
	if err := s.sessions.Create(ctx, session); err != nil {
		return nil, fmt.Errorf("recording session: %w", err)
	}
	result, err := s.connectResult(ctx, actor, ws, session, tpl, entry)
	if err != nil {
		return nil, err
	}
	result.Warnings = warnings
	s.audit.Record(ctx, actor, "session.started", "session", session.ID, "workspace="+ws.Name+" protocol="+protocol)
	return result, nil
}

// RefreshConnectionToken mints a fresh connection token for one of the
// caller's OPEN sessions, with the grants re-resolved: the kasmvnc data
// plane authenticates every request with the token (as a session cookie),
// and a desktop outlives the token's TTL many times over — without this
// the client's own reconnect and the Files section stop working a few
// minutes in. Same scope as Connect: the workspace's owner, who also
// started the session; an ended session is 409 like ConnectionInfo. No
// audit line — the session was audited when it started, and this runs
// every few minutes for its whole lifetime.
func (s *WorkspaceService) RefreshConnectionToken(ctx context.Context, actor Actor, id, sessionID string) (*ConnectResult, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	session, err := s.sessions.FindByID(ctx, sessionID)
	if err != nil && !errors.Is(err, repository.ErrSessionNotFound) {
		return nil, fmt.Errorf("finding session %s: %w", sessionID, err)
	}
	// Another workspace's or another user's session: not found, never a
	// 403 that confirms the id exists.
	if err != nil || session.WorkspaceID != string(ws.UID) || session.UserID != actor.ID {
		return nil, apierror.NotFound("session not found")
	}
	if session.EndedAt != nil {
		return nil, apierror.Conflict("session already ended")
	}
	// A session opened before the shared origin was withdrawn is not renewed.
	if err := s.checkOrigin(session.Protocol); err != nil {
		return nil, err
	}
	tpl, entry, _ := s.templateEntry(ctx, ws, session.Protocol)
	return s.connectResult(ctx, actor, ws, session, tpl, entry)
}

// checkOrigin refuses a session of an annex protocol, whose page is served
// by the desktop, when that page would run on the portal's own origin
// without the platform having accepted it.
func (s *WorkspaceService) checkOrigin(name string) error {
	if p, _ := protocol.Lookup(name); p.Class != protocol.ClassAnnex || s.desktopsHost != "" || s.sharedOrigin {
		return nil
	}
	return apierror.Conflict(name + " desktops are not enabled on this platform: an administrator must give them a hostname of their own " +
		"(Helm value desktops.host), or accept that they share the portal's origin (desktops.allowSharedOrigin)")
}

// templateEntry resolves the workspace's template and the protocol entry
// a session uses on it; tplErr is the template lookup's outcome. entry is
// nil when the lookup failed or the template no longer declares protocol.
func (s *WorkspaceService) templateEntry(ctx context.Context, ws *waasv1alpha2.Workspace, protocol string) (tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol, tplErr error) {
	tpl = &waasv1alpha2.WorkspaceTemplate{}
	tplErr = s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: ws.Spec.TemplateRef}, tpl)
	if tplErr == nil {
		entry = tpl.Spec.ProtocolNamed(protocol)
	}
	return tpl, entry, tplErr
}

// connectResult resolves the connecting user's grants and signs the
// session's connection token: the one minting path, so a refreshed token
// carries exactly what a fresh connect would.
//
// Clipboard rights come from the CONNECTING user's policy. On guacd
// protocols they travel inside the token and wwt enforces them per
// tunnel (disable-copy/disable-paste). On kasmvnc there is no guacd
// tunnel: the operator bakes the same policy decision into the
// container's kasmvnc.yaml (data_loss_prevention), so the grant here is
// only reported as capabilities for the overlay — the container is what
// actually enforces it. The two agree on personal kasmvnc workspaces
// (owner == connecting user); the operator follows the workspace owner
// because container-level DLP is one-per-workload.
//
// The policy grant is then clamped by the session's effective
// disable-copy/disable-paste params — template values overlaid with
// the vetted connect-time overrides, the same precedence guacd sees
// via ConnectionInfo. Params only ever restrict, never grant. A
// template that failed to resolve, or no longer declares the protocol
// (its locks are unknown), fails closed like every other resolution
// failure here: session yes, clipboard no.
// File transfer rides the same resolution: policy-only (no params
// clamp it), carried in the token and the capabilities for the
// routes that will enforce it. A template whose waas-agent does not
// serve the session (turned off on kasmvnc, not declared on vnc)
// drops the rights the agent alone serves (file transfer and audio on
// kasmvnc, file transfer on vnc), from the token as from the
// capabilities; so does a desktop whose pod runs without the sidecar.
func (s *WorkspaceService) connectResult(ctx context.Context, actor Actor, ws *waasv1alpha2.Workspace, session *model.Session, tpl *waasv1alpha2.WorkspaceTemplate, entry *waasv1alpha2.WorkspaceProtocol) (*ConnectResult, error) {
	grants := resolvePolicyGrants(ctx, s.kube, s.namespace, s.users, actor)
	if entry == nil {
		// Rights are dropped; the idle bound is an obligation and stays,
		// when the policy resolved (none otherwise, see resolvePolicyGrants).
		grants = driver.Grants{IdleDisconnectAfter: grants.IdleDisconnectAfter}
	} else {
		grants.Clipboard = clampClipboardGrant(grants.Clipboard, mergeParams(entry.Params, session.Params))
		grants = grants.WithoutAgent(entry, s.agentServes(ctx, ws, tpl, entry.Name))
	}
	token, err := s.signer.Sign(auth.NewConnectionClaims(s.issuer, actor.ID, session.ID, string(ws.UID), grants.Clipboard, grants.Files, grants.Audio, s.connectionTTL))
	if err != nil {
		return nil, fmt.Errorf("issuing connection token: %w", err)
	}
	drv := driver.For(session.Protocol)
	capabilities := drv.Capabilities(grants)
	if entry != nil {
		drv.Extras(tpl, capabilities)
	}
	return &ConnectResult{
		SessionID:       session.ID,
		ConnectionToken: token,
		Protocol:        session.Protocol,
		Capabilities:    capabilities,
		DesktopsHost:    s.desktopsHost,
	}, nil
}

// EffectiveProtocolConfig returns the config the operator actually
// materialized for one of this workspace's protocols (kasmvnc's
// kasmvnc.yaml): the per-workspace ConfigMap built by the operator from
// the protocol driver's RenderConfig (admin template config + policy
// enforcement) and mounted read-only in the pod. This is what a "show me
// the applied config" view must display — the template's raw field alone
// misses the policy layer. Same authorization scope as Get: strictly
// the workspace's owner, like every by-ID action. The ConfigMap is
// addressed with the SAME CRD naming helpers the operator uses
// (EffectiveWorkloadName/EffectiveTargetNamespace), never a re-derived
// convention. One 404 for every "nothing to show": a protocol the
// workspace's template does not declare (or a template that is gone), a
// protocol with no config, a ConfigMap not reconciled yet.
func (s *WorkspaceService) EffectiveProtocolConfig(ctx context.Context, actor Actor, id, protocolName string) (string, error) {
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		return "", err
	}
	notFound := apierror.NotFound(fmt.Sprintf("this workspace has no configuration for protocol %q", protocolName))
	_, entry, tplErr := s.templateEntry(ctx, ws, protocolName)
	if tplErr != nil && !apierrors.IsNotFound(tplErr) {
		return "", fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, tplErr)
	}
	dataKey := driver.For(protocolName).ConfigMapKey()
	if entry == nil || dataKey == "" {
		return "", notFound
	}
	cm := &corev1.ConfigMap{}
	key := client.ObjectKey{Namespace: ws.EffectiveTargetNamespace(), Name: ws.EffectiveWorkloadName()}
	if err := s.kube.Get(ctx, key, cm); err != nil {
		if apierrors.IsNotFound(err) {
			return "", notFound
		}
		return "", fmt.Errorf("fetching %s config %s/%s: %w", protocolName, key.Namespace, key.Name, err)
	}
	content, ok := cm.Data[dataKey]
	if !ok {
		return "", notFound
	}
	return content, nil
}

// protocolFallbackWarning says a connect used another protocol than asked,
// and that the params tuned for the asked one did not follow.
func protocolFallbackWarning(asked, used string, requested map[string]string) string {
	msg := fmt.Sprintf("protocol %q is no longer offered: connected with %q", asked, used)
	if len(requested) > 0 {
		msg += "; " + paramsNotApplied(slices.Sorted(maps.Keys(requested)), fmt.Sprintf("saved for %q", asked))
	}
	return msg
}

// paramsNotApplied is the warning naming the connect params left out, and why.
func paramsNotApplied(names []string, reason string) string {
	return fmt.Sprintf("connection parameters not applied: %s (%s)", strings.Join(names, ", "), reason)
}

// validParams keeps the params `check` accepts, judged one at a time (the
// validators stop at their first violation), and warns about each other.
func validParams(requested map[string]string, check func(map[string]string) *params.Violation) (map[string]string, []string) {
	kept := map[string]string{}
	var warnings []string
	for _, name := range slices.Sorted(maps.Keys(requested)) {
		if v := check(map[string]string{name: requested[name]}); v != nil {
			warnings = append(warnings, paramsNotApplied([]string{name}, v.Message))
			continue
		}
		kept[name] = requested[name]
	}
	return kept, warnings
}

// delegatedParams keeps what a non-admin may override among a connect's
// params and names the rest in a warning. Dropped, not refused: a saved
// preference outlives its grant, and must not make the desktop unreachable.
func (s *WorkspaceService) delegatedParams(ctx context.Context, actor Actor, tpl *waasv1alpha2.WorkspaceTemplate, protocol string, allowList []string, requested map[string]string) (map[string]string, []string) {
	policies, policiesErr := s.policies(ctx)
	user, userErr := s.users.FindByID(ctx, actor.ID)
	reason := "not user-configurable for protocol " + protocol
	if rights := paramRightsOf(user, policies, policiesErr); rights == nil {
		slog.Error("resolving connection parameter rights failed", "user", actor.ID, "error", errors.Join(userErr, policiesErr))
		allowList, reason = nil, "your rights could not be verified"
	} else if denial := policy.ConnectParamsRight(tpl, rights.pol, rights.id); denial != nil {
		allowList, reason = nil, denial.Message
	}
	kept := map[string]string{}
	var dropped []string
	for _, name := range slices.Sorted(maps.Keys(requested)) {
		if slices.Contains(allowList, name) {
			kept[name] = requested[name]
		} else {
			dropped = append(dropped, name)
		}
	}
	if len(dropped) == 0 {
		return kept, nil
	}
	return kept, []string{paramsNotApplied(dropped, reason)}
}

// resolvePolicyGrants reads the connecting user's session rights off
// their WorkspacePolicy: the shared policy resolution used by both
// workspace and remote-workspace connects. The clipboard comes back
// unclamped (the caller applies the session's params). Resolution failure
// (no user record, no matching policy) fails closed on the zero value:
// session yes, rights no. The idle bound goes with it, and that one
// fails open: without a resolved policy nothing declares a bound.
func resolvePolicyGrants(ctx context.Context, kube client.Client, namespace string, users repository.UserRepository, actor Actor) driver.Grants {
	user, err := users.FindByID(ctx, actor.ID)
	if err != nil {
		return driver.Grants{}
	}
	policies := &waasv1alpha2.WorkspacePolicyList{}
	if err := kube.List(ctx, policies, client.InNamespace(namespace)); err != nil {
		return driver.Grants{}
	}
	pol, _, denial := policy.Resolve(policies.Items, identityFor(user))
	if denial != nil {
		return driver.Grants{}
	}
	var g driver.Grants
	g.PolicyClipboard.Copy, g.PolicyClipboard.Paste = policy.ClipboardOf(pol)
	g.Clipboard = g.PolicyClipboard
	g.Files.Upload, g.Files.Download = policy.FileTransferOf(pol)
	g.Files.MaxUploadBytes = policy.MaxUploadBytesOf(pol)
	g.Audio.Playback, g.Audio.Microphone = policy.AudioOf(pol)
	g.IdleDisconnectAfter = policy.IdleDisconnectOf(pol)
	return g
}

// clampClipboardGrant applies the disable-copy/disable-paste connection
// parameters on top of the policy grant. Params only ever restrict:
// true forces the direction off whatever the policy says, absent/false
// leaves the policy's decision alone. A malformed value blocks too —
// fail closed, the same doctrine as grant resolution itself.
func clampClipboardGrant(grant auth.ClipboardGrant, params map[string]string) auth.ClipboardGrant {
	if clipboardParamBlocks(params["disable-copy"]) {
		grant.Copy = false
	}
	if clipboardParamBlocks(params["disable-paste"]) {
		grant.Paste = false
	}
	return grant
}

func clipboardParamBlocks(value string) bool {
	if value == "" {
		return false
	}
	block, err := strconv.ParseBool(value)
	return err != nil || block
}

// mergeParams overlays connect-time overrides on the locked base params
// (template entry or remote registration) — the single precedence rule
// shared by the guacd resolution and the clipboard clamp, so wwt
// enforcement and the session menu always see the same effective values.
func mergeParams(base, overrides map[string]string) map[string]string {
	merged := make(map[string]string, len(base)+len(overrides))
	for k, v := range base {
		merged[k] = v
	}
	for k, v := range overrides {
		merged[k] = v
	}
	return merged
}

// EndSession closes a session record (called by the proxy on disconnect via
// the internal API, or by the frontend).
func (s *WorkspaceService) EndSession(ctx context.Context, sessionID string) error {
	if err := s.sessions.End(ctx, sessionID, time.Now().UTC()); err != nil {
		return err
	}
	return nil
}

// HeartbeatSession records that a kasmvnc desktop stream of the session is
// still live (called by wwt on a ticker); the SessionSweeper ends the
// session once the heartbeats stop.
func (s *WorkspaceService) HeartbeatSession(ctx context.Context, sessionID string) error {
	return s.sessions.Touch(ctx, sessionID, time.Now().UTC())
}

// ConnectionInfo resolves a session into the guacd connection parameters.
// Internal endpoint only: this is where desktop credentials would surface,
// so it must never be reachable from outside the cluster.
func (s *WorkspaceService) ConnectionInfo(ctx context.Context, sessionID string) (*internalapi.ConnectionInfo, error) {
	session, err := s.sessions.FindByID(ctx, sessionID)
	if err != nil {
		if errors.Is(err, repository.ErrSessionNotFound) {
			return nil, apierror.NotFound("session not found")
		}
		return nil, fmt.Errorf("finding session %s: %w", sessionID, err)
	}
	if session.EndedAt != nil {
		return nil, apierror.Conflict("session already ended")
	}

	// Remote-workspace sessions resolve against the remote registry, not
	// the cluster: the machine lives outside, guacd dials it directly.
	if session.Kind == model.SessionKindRemote {
		return s.remoteConnectionInfo(ctx, session)
	}

	ws, err := s.findByUID(ctx, session.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if ws.Status.Phase != waasv1alpha2.PhaseRunning || ws.Status.Address == "" {
		return nil, apierror.Conflict("workspace is not running")
	}

	info := &internalapi.ConnectionInfo{
		Protocol: ws.Status.Protocol,
		Hostname: ws.Status.Address,
		Port:     ws.Status.Port,
	}
	// The session may target any protocol the workspace serves, not just
	// the default one recorded in status.
	if session.Protocol != "" && session.Protocol != info.Protocol {
		for _, p := range ws.Status.Protocols {
			if p.Name == session.Protocol {
				info.Protocol, info.Port = p.Name, p.Port
				break
			}
		}
	}
	// The resolved protocol, not the session's: wwt serves the page on it.
	if err := s.checkOrigin(info.Protocol); err != nil {
		return nil, err
	}
	// Desktop credentials stay server-side: resolved from Secrets only
	// (credentialsSecretRef or the operator-generated fallback) and handed
	// to guacd by the proxy, never exposed to the browser. Literal env
	// passwords in the template/overrides are deliberately NOT read.
	tpl := &waasv1alpha2.WorkspaceTemplate{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: ws.Spec.TemplateRef}, tpl); err == nil {
		// Template params first (locked), then the session's vetted user
		// overrides.
		entry := tpl.Spec.ProtocolNamed(info.Protocol)
		if entry != nil {
			info.Params = mergeParams(entry.Params, session.Params)
		} else if len(session.Params) > 0 {
			info.Params = session.Params
		}
		// Credentials Secret (username/password): the platform-blessed
		// source. Resolution failure is a hard error —
		// silently connecting with stale credentials would be worse.
		if entry != nil && entry.CredentialsSecretRef != "" {
			if _, err := s.applyCredentialsSecret(ctx, entry.CredentialsSecretRef, info); err != nil {
				return nil, err
			}
		}
	}
	// Generated credentials: when no explicit source provided a password
	// (credentialsSecretRef), the operator generated one; its resolver
	// copy lives next to the CR, under the name the protocol's driver
	// shares with the operator. Resolution failure is a hard error —
	// connecting with a password the pod does not run with would be worse.
	if secret := driver.For(info.Protocol).GeneratedSecretName(ws.Name); secret != "" && info.Password == "" {
		// The operator never generates for a windows VM (it injects
		// nothing into it — the drivers' Credentials report no generated
		// password there), so the Secret lookup below could only fail
		// with a bare NotFound: name the actual fix instead.
		if tpl.Spec.OS == waasv1alpha2.OSWindows {
			return nil, apierror.Conflict(fmt.Sprintf("template %q declares %s on a windows VM without a credentialsSecretRef: the operator injects no credentials into a KubeVirt VM, so the protocol entry must name the Secret holding the VM's own account", tpl.Name, info.Protocol))
		}
		if _, err := s.applyCredentialsSecret(ctx, secret, info); err != nil {
			return nil, err
		}
	}
	profileDefaults(info, tpl.Spec.ImageProfile)
	// Only ever set here, for a desktop pod of this cluster that runs the
	// sidecar: a remote machine has none, and wwt must never send the
	// session password to whatever else listens on port 4800.
	info.Agent = s.agentServes(ctx, ws, tpl, info.Protocol)
	return info, nil
}

// profileDefaults fills the image profile's user: the template's
// imageProfile.user, else the driver default (protocol.Info.DefaultUser)
// — the in-cluster images run a fixed account, only the credential is
// per-workspace. For kasmvnc it is KasmVNC's HTTP Basic user (wwt
// injects it), not a unix account. A credentials Secret with an
// explicit username still wins. A protocol without a default user
// (in-cluster rdp is a windows VM) keeps the Secret's username or none
// (guacd then prompts): the profile invents none. Never applied to a
// remote workspace, whose machine is outside the image contract.
func profileDefaults(info *internalapi.ConnectionInfo, profile *waasv1alpha2.ImageProfile) {
	p, known := protocol.Lookup(info.Protocol)
	if !known || info.Username != "" || p.DefaultUser == "" {
		return
	}
	info.Username = p.DefaultUser
	if profile != nil && profile.User != "" {
		info.Username = profile.User
	}
}

// remoteConnectionInfo resolves a remote-workspace session: target from
// the registry row, credentials from its dedicated Secret, parameters =
// stored params merged with the session's vetted connect-time tweaks.
func (s *WorkspaceService) remoteConnectionInfo(ctx context.Context, session *model.Session) (*internalapi.ConnectionInfo, error) {
	if s.remotes == nil {
		return nil, apierror.NotFound("remote workspaces are not configured on this server")
	}
	rw, err := s.remotes.FindByID(ctx, session.WorkspaceID)
	if errors.Is(err, repository.ErrRemoteWorkspaceNotFound) {
		return nil, apierror.NotFound("remote workspace not found")
	}
	if err != nil {
		return nil, err
	}
	// The session recorded which endpoint was chosen at connect time;
	// resolve port and stored params from that entry (default when the
	// session predates multi-protocol remotes).
	entry := rw.DefaultProtocol()
	if session.Protocol != "" {
		if chosen := rw.ProtocolNamed(session.Protocol); chosen != nil {
			entry = *chosen
		}
	}
	info := &internalapi.ConnectionInfo{
		Protocol: entry.Name,
		Hostname: rw.Hostname,
		Port:     entry.Port,
		Params:   mergeParams(entry.Params, session.Params),
		SFTP:     servesFiles(rw, entry),
	}
	secret, err := s.applyCredentialsSecret(ctx, rw.SecretName, info)
	if err != nil {
		return nil, err
	}
	if p, _ := protocol.Lookup(entry.Name); info.SFTP && p.RemoteSFTPLogin {
		info.SFTPLogin = sftpLogin(secret, entry)
		info.SFTP = info.SFTPLogin != nil
	}
	return info, nil
}

// sftpLogin resolves the SSH side of an endpoint's SFTP from the sftp-*
// keys of its credentials Secret; nil when the Secret holds no complete
// login (the row's key list said otherwise), which turns the SFTP off.
func sftpLogin(secret *corev1.Secret, entry model.RemoteProtocol) *internalapi.SFTPLogin {
	if !sftpLoginStored(func(key string) bool { return len(secret.Data[key]) > 0 }) {
		return nil
	}
	login := &internalapi.SFTPLogin{
		Username:   string(secret.Data[sftpUsernameKey]),
		Password:   string(secret.Data[sftpPasswordKey]),
		PrivateKey: string(secret.Data[sftpPrivateKeyKey]),
		Passphrase: string(secret.Data[sftpPassphraseKey]),
	}
	if entry.SFTP != nil {
		login.Port, login.HostKey = entry.SFTP.Port, entry.SFTP.HostKey
	}
	return login
}

// applyCredentialsSecret loads a protocol's credentials Secret into the
// connection info. Key names follow the guacd vocabulary: username,
// password, private-key, passphrase. One resolver serves cluster and
// remote workspaces alike, which is why the ssh keys are still read
// here: no in-cluster protocol consumes them (vnc and windows rdp are
// username/password only), remote ssh sessions do. It returns the Secret
// for what else a caller reads from it (a remote endpoint's SFTP login).
func (s *WorkspaceService) applyCredentialsSecret(ctx context.Context, name string, info *internalapi.ConnectionInfo) (*corev1.Secret, error) {
	secret := &corev1.Secret{}
	if err := s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: name}, secret); err != nil {
		return nil, fmt.Errorf("resolving credentials secret %s: %w", name, err)
	}
	if v, ok := secret.Data["username"]; ok {
		info.Username = string(v)
	}
	if v, ok := secret.Data["password"]; ok {
		info.Password = string(v)
	}
	if info.Params == nil {
		info.Params = map[string]string{}
	}
	if v, ok := secret.Data["private-key"]; ok {
		info.Params["private-key"] = string(v)
	}
	if v, ok := secret.Data["passphrase"]; ok {
		info.Params["passphrase"] = string(v)
	}
	return secret, nil
}

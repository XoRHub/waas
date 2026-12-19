package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sync/errgroup"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/policy"
	profile "github.com/xorhub/waas/operator/pkg/selkies"
	"github.com/xorhub/waas/shared/selkies"
)

const selkiesSessionTTL = 30 * time.Minute
const selkiesBootstrapTTL = 30 * time.Second

type selkiesAuthority struct {
	coordinator     *SelkiesCoordinator
	policyClipboard bool
	displayMode     profile.DisplayMode
	claims          *repository.SelkiesClaims
	zone            string
	key             []byte
	writeController func(context.Context, http.RoundTripper, *url.URL, string, string) error
}

// EnableSelkiesViewer is only called at startup, behind the explicit API gate.
func (s *WorkspaceService) EnableSelkiesViewer(claims *repository.SelkiesClaims, streamingOrigin, portalOrigin, rawKey string) error {
	zone, err := selkies.ViewerOrigins(streamingOrigin, portalOrigin)
	if err != nil {
		return err
	}
	key, err := base64.RawURLEncoding.Strict().DecodeString(rawKey)
	if err != nil || len(key) != 32 || claims == nil {
		return fmt.Errorf("Selkies viewer requires its own 32-byte URL-safe key and claim store")
	}
	s.selkies = &selkiesAuthority{coordinator: NewSelkiesCoordinator(claims), claims: claims, zone: zone, key: key, displayMode: profile.DisplayFixed, writeController: selkies.WriteController}
	return nil
}

// EnableSelkiesPolicyClipboard is set at startup with the corresponding
// operator flag. An unset flag revokes any old clipboard-capable tunnel.
func (s *WorkspaceService) EnableSelkiesPolicyClipboard(enabled bool) {
	if s.selkies != nil {
		s.selkies.policyClipboard = enabled
	}
}

// SetSelkiesDisplayMode is called at startup, with the same bound as the
// operator. Stale Pods cannot retain a mode the platform has disabled.
func (s *WorkspaceService) SetSelkiesDisplayMode(raw string) error {
	mode, err := profile.ParseDisplayMode(raw)
	if err == nil && s.selkies != nil {
		s.selkies.displayMode = mode
	}
	return err
}

func (a *selkiesAuthority) host(sid string) string { return sid + "." + a.zone }
func selkiesDenied() error                         { return apierror.Forbidden("Selkies viewer authorization unavailable") }
func selkiesUnavailable() error {
	return apierror.Conflict("Selkies viewer unavailable; use VNC or try again")
}

func digest(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func (a *selkiesAuthority) credential(purpose string, c repository.SelkiesClaim, owner string) string {
	mac := hmac.New(sha256.New, a.key)
	fields, _ := json.Marshal([]string{"waas-selkies-v1", purpose, c.WorkspaceID, c.PodUID, c.ProcessID, c.SessionID, owner, fmt.Sprint(c.AuthEpoch), fmt.Sprint(c.ExpiresAt.UnixMilli()), a.host(c.SessionID)})
	_, _ = mac.Write(fields)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func selkiesGeneration(c repository.SelkiesClaim) string {
	return digest(c.PodUID + "\x00" + c.ProcessID)
}

func selkiesUserEpoch(u *model.User) int64 {
	if u.TokensValidAfter == nil {
		return 0
	}
	return u.TokensValidAfter.UnixNano()
}

// Resolve current owner, identity, policy, template and approved image; none
// of these rely on a cookie assertion or a cached admission decision.
func (s *WorkspaceService) selkiesPolicy(ctx context.Context, ws *waas.Workspace, owner string) (*model.User, string, error) {
	u, image, _, _, err := s.selkiesPolicyWithClipboard(ctx, ws, owner)
	return u, image, err
}

func (s *WorkspaceService) selkiesPolicyWithClipboard(ctx context.Context, ws *waas.Workspace, owner string) (*model.User, string, profile.ClipboardMode, bool, error) {
	if ws == nil || owner == "" || ws.Spec.Owner != owner || ws.Spec.Paused || !ws.DeletionTimestamp.IsZero() || ws.Status.Phase != waas.PhaseRunning {
		return nil, "", profile.ClipboardOff, false, selkiesDenied()
	}
	// These are independent live reads. Overlap them within the same request
	// budget rather than caching grants or extending the gateway watchdog.
	denied := selkiesDenied()
	var u *model.User
	var tpl *waas.WorkspaceTemplate
	list := &waas.WorkspacePolicyList{}
	images := &waas.WorkspaceImageList{}
	g, live := errgroup.WithContext(ctx)
	g.Go(func() error {
		var err error
		u, err = s.users.FindByID(live, owner)
		if err != nil || u == nil || !u.Active {
			return denied
		}
		return nil
	})
	g.Go(func() error { return s.kube.List(live, list, client.InNamespace(s.namespace)) })
	g.Go(func() error { return s.kube.List(live, images, client.InNamespace(s.namespace)) })
	g.Go(func() error {
		var entry *waas.WorkspaceProtocol
		var err error
		tpl, entry, err = s.templateEntry(live, ws, profile.Protocol)
		if err != nil || entry == nil {
			return denied
		}
		return nil
	})
	if g.Wait() != nil || ctx.Err() != nil {
		return nil, "", profile.ClipboardOff, false, denied
	}
	identity := policy.Identity{Owner: u.ID, Username: u.Username, Groups: u.Groups}
	pol, _, denial := policy.Resolve(list.Items, identity)
	if denial != nil || pol == nil || policy.WatermarkOf(pol) != "" {
		return nil, "", profile.ClipboardOff, false, selkiesDenied()
	}
	img := policy.FindImage(images.Items, tpl.Spec.Image)
	if img == nil || profile.ValidateProfile(tpl, img) != nil || policy.ImageAllowed(img, pol, identity) != nil {
		return nil, "", profile.ClipboardOff, false, selkiesDenied()
	}
	only := profile.Only(tpl)
	return u, tpl.Spec.Image, profile.ClipboardForPolicy(!only && s.selkies != nil && s.selkies.policyClipboard, pol), only, nil
}

func (s *WorkspaceService) connectSelkies(ctx context.Context, actor Actor, ws *waas.Workspace, in ConnectInput) (*ConnectResult, error) {
	a := s.selkies
	if a == nil {
		return nil, selkiesUnavailable()
	}
	if len(in.Params) != 0 {
		return nil, apierror.BadRequest("Selkies does not accept connection overrides")
	}
	if ws.Status.Selkies == nil {
		return nil, selkiesUnavailable()
	}
	user, image, allowedClipboard, only, err := s.selkiesPolicyWithClipboard(ctx, ws, actor.ID)
	if err != nil {
		return nil, err
	}
	if actor.AuthIssuedAt.IsZero() || (user.TokensValidAfter != nil && actor.AuthIssuedAt.Before(*user.TokensValidAfter)) {
		return nil, selkiesDenied()
	}
	endpoint, master, runtime, err := s.selkiesEndpointSnapshot(ctx, ws, image)
	if err != nil || runtime.Only != only || !runtime.Clipboard.Within(allowedClipboard) || !runtime.Display.Within(a.displayMode) {
		return nil, selkiesUnavailable()
	}
	origin, transport, err := endpoint.PinnedTransport()
	if err != nil {
		return nil, selkiesUnavailable()
	}
	now := time.Now().UTC()
	expires := now.Add(selkiesSessionTTL)
	if actor.AuthExpiresAt.IsZero() || !actor.AuthExpiresAt.After(now.Add(selkiesBootstrapTTL)) {
		return nil, selkiesDenied()
	}
	if actor.AuthExpiresAt.Before(expires) {
		expires = actor.AuthExpiresAt
	}
	sid := uuid.NewString()
	claim := repository.SelkiesClaim{WorkspaceID: string(ws.UID), PodUID: ws.Status.Selkies.PodUID, ProcessID: ws.Status.Selkies.ContainerID,
		SessionID: sid, AuthEpoch: selkiesUserEpoch(user), ExpiresAt: expires}
	write := func(ctx context.Context, token string) error {
		return a.writeController(ctx, transport, origin, master, token)
	}
	old, exists, err := a.claims.ForWorkspace(ctx, claim.WorkspaceID)
	if err != nil {
		return nil, selkiesUnavailable()
	}
	if exists {
		if old.PodUID != claim.PodUID {
			// A live lookup proved the immutable, singleton Pod name now belongs
			// to another UID. Its independent TLS identity will not accept writes
			// in flight to the former generation.
			if _, err := a.claims.ForgetGonePod(ctx, claim.WorkspaceID, old.PodUID); err != nil {
				return nil, selkiesUnavailable()
			}
		} else if old.ProcessID == claim.ProcessID && (!now.Before(old.ExpiresAt) || old.AuthEpoch != claim.AuthEpoch) {
			// A process change within the same Pod is NOT proof an old write is
			// gone: the restarted process shares the Pod-level TLS identity.
			if err := a.coordinator.Revoke(ctx, old, write); err != nil {
				return nil, selkiesUnavailable()
			}
		}
	}
	bootstrap, err := selkies.NewToken()
	if err != nil {
		return nil, selkiesUnavailable()
	}
	session := &model.Session{ID: sid, UserID: actor.ID, WorkspaceID: claim.WorkspaceID, WorkspaceName: ws.Name,
		Protocol: profile.Protocol, ClientIP: actor.ClientIP, StartedAt: now}
	if err := s.sessions.Create(ctx, session); err != nil {
		return nil, selkiesUnavailable()
	}
	success := false
	defer func() {
		if !success {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
			defer cancel()
			_ = s.sessions.End(cleanup, sid, time.Now().UTC())
		}
	}()
	if _, err := a.coordinator.Register(ctx, claim, a.credential("viewer", claim, actor.ID), write); err != nil {
		return nil, selkiesUnavailable()
	}
	if _, _, _, err := s.currentSelkies(ctx, sid, a.host(sid)); err != nil {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
		defer cancel()
		_ = a.coordinator.Revoke(cleanup, claim, write)
		return nil, selkiesUnavailable()
	}
	grantTime := time.Now().UTC()
	if ok, err := a.claims.SaveBootstrap(ctx, claim, digest(bootstrap), grantTime, grantTime.Add(selkiesBootstrapTTL)); err != nil || !ok {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
		defer cancel()
		_ = a.coordinator.Revoke(cleanup, claim, write)
		return nil, selkiesUnavailable()
	}
	success = true
	s.audit.Record(ctx, actor, "session.started", "session", sid, "workspace="+ws.Name+" protocol=selkies")
	return &ConnectResult{SessionID: sid, Protocol: profile.Protocol, Capabilities: &model.SessionCapabilities{ClipboardCopy: runtime.Clipboard.Copy(), ClipboardPaste: runtime.Clipboard.Paste(),
		SelkiesAutoResize: runtime.Display.AutoResize(), SelkiesMultiScreen: runtime.Display.MultiScreen()},
		Selkies: &selkies.Launch{BootstrapURL: "https://" + a.host(sid) + "/selkies/" + sid + "/bootstrap", Grant: bootstrap, VNCFallback: !only}}, nil
}

func (s *WorkspaceService) currentSelkies(ctx context.Context, sid, host string) (repository.SelkiesClaim, *model.Session, selkies.Endpoint, error) {
	a := s.selkies
	denied := selkiesDenied()
	var c repository.SelkiesClaim
	var empty selkies.Endpoint
	if a == nil || !selkies.ValidSessionID(sid) || host != a.host(sid) {
		return c, nil, empty, denied
	}
	sess, err := s.sessions.FindByID(ctx, sid)
	if err != nil || sess == nil || sess.Protocol != profile.Protocol || sess.Kind == model.SessionKindRemote || sess.EndedAt != nil {
		return c, nil, empty, denied
	}
	ws := &waas.Workspace{}
	g, live := errgroup.WithContext(ctx)
	g.Go(func() error {
		var found bool
		var err error
		c, found, err = a.claims.ForWorkspace(live, sess.WorkspaceID)
		if err != nil || !found || c.SessionID != sid {
			return denied
		}
		active, err := a.claims.Active(live, c, time.Now())
		if err != nil || !active {
			return denied
		}
		return nil
	})
	g.Go(func() error {
		if s.kube.Get(live, client.ObjectKey{Namespace: s.namespace, Name: sess.WorkspaceName}, ws) != nil || string(ws.UID) != sess.WorkspaceID {
			return denied
		}
		return nil
	})
	if g.Wait() != nil || ctx.Err() != nil {
		return c, nil, empty, denied
	}
	user, image, allowedClipboard, only, err := s.selkiesPolicyWithClipboard(ctx, ws, sess.UserID)
	if err != nil || ws.Status.Selkies == nil || selkiesUserEpoch(user) != c.AuthEpoch || ws.Status.Selkies.PodUID != c.PodUID || ws.Status.Selkies.ContainerID != c.ProcessID {
		return c, nil, empty, denied
	}
	endpoint, _, runtime, err := s.selkiesEndpointSnapshot(ctx, ws, image)
	if err != nil || runtime.Only != only || !runtime.Clipboard.Within(allowedClipboard) || !runtime.Display.Within(a.displayMode) {
		return c, nil, empty, denied
	}
	return c, sess, endpoint, nil
}

func (s *WorkspaceService) ConsumeSelkiesBootstrap(ctx context.Context, sid string, req selkies.ViewerRequest) (selkies.Bootstrap, error) {
	var out selkies.Bootstrap
	if !selkies.ValidCredential(req.Credential) || req.Generation != "" {
		return out, selkiesDenied()
	}
	c, session, _, err := s.currentSelkies(ctx, sid, req.Host)
	if err != nil {
		return out, err
	}
	a := s.selkies
	ok, err := a.claims.ConsumeBootstrap(ctx, c, digest(req.Credential), time.Now())
	if err != nil || !ok {
		return out, selkiesDenied()
	}
	return selkies.Bootstrap{GatewayCredential: a.credential("gateway", c, session.UserID),
		ViewerToken: a.credential("viewer", c, session.UserID), ExpiresAt: c.ExpiresAt}, nil
}

func (s *WorkspaceService) AuthorizeSelkies(ctx context.Context, sid string, req selkies.ViewerRequest) (selkies.ViewerAccess, error) {
	var out selkies.ViewerAccess
	if !selkies.ValidCredential(req.Credential) {
		return out, selkiesDenied()
	}
	c, session, endpoint, err := s.currentSelkies(ctx, sid, req.Host)
	if err != nil {
		return out, err
	}
	generation := selkiesGeneration(c)
	if !hmac.Equal([]byte(req.Credential), []byte(s.selkies.credential("gateway", c, session.UserID))) ||
		(req.Generation != "" && req.Generation != generation) {
		return out, selkiesDenied()
	}
	return selkies.ViewerAccess{Generation: generation, Endpoint: endpoint, ExpiresAt: c.ExpiresAt}, nil
}

func (s *WorkspaceService) EndOwnedSelkies(ctx context.Context, actor Actor, wid, sid string) error {
	if _, err := s.fetchByID(ctx, actor, wid); err != nil {
		return err
	}
	sess, err := s.sessions.FindByID(ctx, sid)
	if err != nil || sess == nil || sess.UserID != actor.ID || sess.WorkspaceID != wid || sess.Protocol != profile.Protocol {
		return apierror.NotFound("session not found")
	}
	if err := s.sessions.End(ctx, sid, time.Now().UTC()); err != nil {
		return err
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
	defer cancel()
	s.revokeSelkies(cleanup, sess)
	return nil
}

// DB closure above stops new gateway access even if deletion, expiry or an
// uncertain network write prevents clearing the upstream table immediately.
func (s *WorkspaceService) revokeSelkies(ctx context.Context, sess *model.Session) {
	a := s.selkies
	if a == nil {
		return
	}
	c, found, err := a.claims.ForWorkspace(ctx, sess.WorkspaceID)
	if err != nil || !found || c.SessionID != sess.ID {
		return
	}
	ws := &waas.Workspace{}
	if s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: sess.WorkspaceName}, ws) != nil || string(ws.UID) != sess.WorkspaceID ||
		ws.Status.Selkies == nil || c.PodUID != ws.Status.Selkies.PodUID || c.ProcessID != ws.Status.Selkies.ContainerID {
		return
	}
	// Clearing an old controller must remain possible after image approval or policy is withdrawn.
	origin, transport, master, err := s.resolveSelkiesEndpoint(ctx, ws, "")
	if err != nil {
		return
	}
	_ = a.coordinator.Revoke(ctx, c, func(ctx context.Context, token string) error {
		return a.writeController(ctx, transport, origin, master, token)
	})
}

// RunSelkiesCleanup is independent of gateway connectivity. It removes
// controller entries for expired or revoked sessions, including after an API
// replica restarts. Multiple API replicas safely race the revocation CAS.
func (s *WorkspaceService) RunSelkiesCleanup(ctx context.Context) {
	if s.selkies == nil {
		return
	}
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.sweepSelkies(ctx)
		}
	}
}

func (s *WorkspaceService) sweepSelkies(ctx context.Context) {
	a := s.selkies
	work, stop := context.WithTimeout(ctx, 2*time.Second)
	rows, err := a.claims.ActiveClaims(work)
	stop()
	if err != nil {
		return
	}
	for _, c := range rows {
		if ctx.Err() != nil {
			return
		}
		s.sweepSelkiesClaim(ctx, c)
	}
}

func (s *WorkspaceService) sweepSelkiesClaim(ctx context.Context, c repository.SelkiesClaim) {
	ctx, stop := context.WithTimeout(ctx, 6*time.Second)
	defer stop()
	sess, err := s.sessions.FindByID(ctx, c.SessionID)
	if err != nil || sess == nil {
		return
	}
	ws := &waas.Workspace{}
	err = s.kube.Get(ctx, client.ObjectKey{Namespace: s.namespace, Name: sess.WorkspaceName}, ws)
	// Gone or paused is rejected by the live gateway before this sweep.
	if err != nil || c.WorkspaceID != string(ws.UID) {
		return
	}
	expired := !time.Now().Before(c.ExpiresAt)
	user, _, err := s.selkiesPolicy(ctx, ws, sess.UserID)
	invalid := err != nil || selkiesUserEpoch(user) != c.AuthEpoch
	if !expired && !invalid && sess.EndedAt == nil {
		return
	}
	if s.sessions.End(ctx, c.SessionID, time.Now().UTC()) != nil {
		return
	}
	s.revokeSelkies(ctx, sess)
}

package service

// Connect-time parameter governance: tuning guacd parameters consumes the
// "protocolParams" right in BOTH the template's overrides.allowedFields
// and the policy's — the same template ∩ policy contract as creation-time
// overrides (policy.CheckOverrides), enforced here because the input
// arrives at session time. The template's per-protocol userParams (exact
// names or cat: category selectors, resolved against the registry) stays
// the fine-grained filter on names.

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// seedRunningWorkspace seeds the given template plus a Running workspace
// CR stamped from it (status through the subresource, like the operator
// writes it). The workspace belongs to "u1", the tests' default actor.
func seedRunningWorkspace(t *testing.T, f *remoteFixture, uid string, tpl *waasv1alpha2.WorkspaceTemplate) {
	t.Helper()
	seedRunningWorkspaceOwned(t, f, uid, "u1", tpl)
}

func seedRunningWorkspaceOwned(t *testing.T, f *remoteFixture, uid, owner string, tpl *waasv1alpha2.WorkspaceTemplate) {
	t.Helper()
	ctx := context.Background()
	if err := f.kube.Create(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "w1", Namespace: testNS, UID: types.UID(uid)},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: tpl.Name, Owner: owner},
	}
	if err := f.kube.Create(ctx, ws); err != nil {
		t.Fatal(err)
	}
	ws.Status = waasv1alpha2.WorkspaceStatus{
		Phase: waasv1alpha2.PhaseRunning, Address: "w1.ns.svc", Port: 5901, Protocol: "vnc",
		Protocols: []waasv1alpha2.WorkspaceProtocolStatus{{Name: "vnc", Port: 5901, Default: true}},
	}
	if err := f.kube.Status().Update(ctx, ws); err != nil {
		t.Fatal(err)
	}
}

// runningWorkspace is the common case: a template that delegates display
// params wholesale (cat:display → color-depth, encodings, …) plus one
// plain name, and grants protocolParams in its allowedFields.
func runningWorkspace(t *testing.T, f *remoteFixture, uid string) {
	t.Helper()
	seedRunningWorkspace(t, f, uid, &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux, Image: "reg/xfce:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true,
					UserParams: []string{"cat:display", "enable-audio"}},
			},
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
			},
		},
	})
}

// connectDropping connects and checks that the session stores exactly
// `kept` and that the warnings name `dropped` and the reason.
func connectDropping(t *testing.T, f *remoteFixture, requested, kept map[string]string, dropped, reason string) {
	t.Helper()
	ctx := context.Background()
	res, err := f.workspace.Connect(ctx, Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1", ConnectInput{Params: requested})
	if err != nil {
		t.Fatalf("a forbidden param must not block the connect: %v", err)
	}
	session, err := f.sessionsDB.FindByID(ctx, res.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if !maps.Equal(session.Params, kept) {
		t.Fatalf("session params = %v, want %v", session.Params, kept)
	}
	got := strings.Join(res.Warnings, "\n")
	if !strings.Contains(got, "not applied: "+dropped+" (") || !strings.Contains(got, reason) {
		t.Fatalf("warnings = %q, want %q dropped because %q", got, dropped, reason)
	}
}

func restrictivePolicy(fields ...waasv1alpha2.OverridableField) waasv1alpha2.WorkspacePolicy {
	return waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "restricted"},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			Overrides: &waasv1alpha2.PolicyOverrides{AllowedFields: fields},
		},
	}
}

func TestConnectParamsDeniedWithoutPolicyRight(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldEnv)})
	runningWorkspace(t, f, "uid-1")
	actor := Actor{ID: "u1", Role: string(auth.RoleUser)}

	// Params allowed by the TEMPLATE (userParams + allowedFields) but the
	// POLICY does not grant protocolParams: dropped, even malformed ones.
	connectDropping(t, f, map[string]string{"color-depth": "batman"}, nil,
		"color-depth", `policy "restricted" does not allow overriding "protocolParams"`)

	// No params: plain connect stays allowed under the same policy.
	if _, err := f.workspace.Connect(context.Background(), actor, "uid-1", ConnectInput{}); err != nil {
		t.Fatalf("plain connect must pass: %v", err)
	}
}

func TestConnectParamsAllowedByPolicyOrAdmin(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}, {ID: "a1", Username: "root", Role: auth.RoleAdmin}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldProtocolParams)})
	runningWorkspace(t, f, "uid-1")

	// Template AND policy grant protocolParams: accepted.
	if _, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1",
		ConnectInput{Params: map[string]string{"color-depth": "16"}}); err != nil {
		t.Fatalf("params with the policy right must pass: %v", err)
	}
}

func TestConnectParamsCategorySelector(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldProtocolParams)})
	runningWorkspace(t, f, "uid-1")
	actor := Actor{ID: "u1", Role: string(auth.RoleUser)}

	// A name delegated only through cat:display: accepted.
	if _, err := f.workspace.Connect(context.Background(), actor, "uid-1",
		ConnectInput{Params: map[string]string{"encodings": "zrle"}}); err != nil {
		t.Fatalf("param delegated via cat: must pass the resolved gate: %v", err)
	}
	// A plain name next to the selector: accepted too (entries are additive).
	if _, err := f.workspace.Connect(context.Background(), actor, "uid-1",
		ConnectInput{Params: map[string]string{"enable-audio": "true", "color-depth": "16"}}); err != nil {
		t.Fatalf("plain name + cat: names must pass: %v", err)
	}
	// A registered name outside the resolved list stays locked, and so does
	// a platform-owned one; the allowed one still applies.
	connectDropping(t, f,
		map[string]string{"read-only": "true", "password": "x", "color-depth": "16"},
		map[string]string{"color-depth": "16"}, "password, read-only", "not user-configurable")
	// Invalid values and unregistered names are dropped one by one.
	connectDropping(t, f,
		map[string]string{"color-depth": "batman", "encodings": "zrle"},
		map[string]string{"encodings": "zrle"}, "color-depth", "must be")
	connectDropping(t, f,
		map[string]string{"gone-param": "1", "color-depth": "16"},
		map[string]string{"color-depth": "16"}, "gone-param", "not user-configurable")
}

// Admins skip the delegation, not the registry.
func TestConnectParamsAdminInvalidDropped(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "root", Role: auth.RoleAdmin}}, nil)
	runningWorkspace(t, f, "uid-1")
	res, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleAdmin)}, "uid-1",
		ConnectInput{Params: map[string]string{"gone-param": "1", "color-depth": "batman", "password": "x", "read-only": "true"}})
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	session, err := f.sessionsDB.FindByID(context.Background(), res.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if !maps.Equal(session.Params, map[string]string{"read-only": "true"}) || len(res.Warnings) != 3 {
		t.Fatalf("params = %v, warnings = %q", session.Params, res.Warnings)
	}
}

// A preference for a protocol the template dropped, or for a template deleted
// before the workspace left Running, opens the default desktop without the
// stale params.
func TestConnectStalePreference(t *testing.T) {
	saved := map[string]string{"color-depth": "16"}
	for name, tc := range map[string]struct {
		protocol string
		deleted  bool
		warning  string
	}{
		"protocol no longer offered": {protocol: "rdp", warning: `protocol "rdp" is no longer offered: connected with "vnc"; connection parameters not applied: color-depth (saved for "rdp")`},
		"template deleted":           {deleted: true, warning: "no longer describes protocol"},
		"both":                       {protocol: "rdp", deleted: true, warning: `connected with "vnc"`},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
			runningWorkspace(t, f, "uid-1")
			if tc.deleted {
				tpl := &waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS}}
				if err := f.kube.Delete(ctx, tpl); err != nil {
					t.Fatal(err)
				}
			}
			res, err := f.workspace.Connect(ctx, Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1",
				ConnectInput{Protocol: tc.protocol, Params: saved})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			session, err := f.sessionsDB.FindByID(ctx, res.SessionID)
			if err != nil {
				t.Fatal(err)
			}
			got := strings.Join(res.Warnings, "\n")
			if res.Protocol != "vnc" || session.Protocol != "vnc" || len(session.Params) != 0 || !strings.Contains(got, tc.warning) {
				t.Fatalf("protocol = %s, params = %v, warnings = %q", res.Protocol, session.Params, got)
			}
		})
	}
}

func TestConnectParamsAdminBypass(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "a1", Username: "root", Role: auth.RoleAdmin}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldEnv)})
	// The admin's OWN workspace: the rights bypass applies there only.
	seedRunningWorkspaceOwned(t, f, "uid-1", "a1", &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux, Image: "reg/xfce:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true,
					UserParams: []string{"cat:display", "enable-audio"}},
			},
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
			},
		},
	})
	admin := Actor{ID: "a1", Role: string(auth.RoleAdmin)}
	// Admin bypasses the protocolParams rights on their own workspace.
	if _, err := f.workspace.Connect(ctx, admin, "uid-1",
		ConnectInput{Params: map[string]string{"color-depth": "16"}}); err != nil {
		t.Fatalf("admin must bypass the protocolParams rights: %v", err)
	}

	// Another user's workspace: ownership is strict, the role opens no
	// session there — 404, exactly like a plain non-owner.
	other := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "w2", Namespace: testNS, UID: types.UID("uid-2")},
		Spec:       waasv1alpha2.WorkspaceSpec{TemplateRef: "xfce", Owner: "u1"},
	}
	if err := f.kube.Create(ctx, other); err != nil {
		t.Fatal(err)
	}
	if _, err := f.workspace.Connect(ctx, admin, "uid-2", ConnectInput{}); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Fatalf("admin connect on another user's workspace must be not-found, got %v", err)
	}
}

// The ubuntu-firefox reproduction: userParams delegated but NO overrides
// block at all — the template never allowed connect-time tweaks, so a
// plain user must be rejected even though the name is in userParams and
// no policy stands in the way.
func TestConnectParamsDeniedWithoutTemplateRight(t *testing.T) {
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	seedRunningWorkspace(t, f, "uid-1", &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "firefox", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux, Image: "reg/firefox:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true,
					UserParams: []string{"enable-audio", "color-depth"}},
			},
		},
	})
	actor := Actor{ID: "u1", Role: string(auth.RoleUser)}

	connectDropping(t, f, map[string]string{"color-depth": "16"}, nil,
		"color-depth", `template "firefox" does not allow overriding "protocolParams"`)

	// No params: plain connect is untouched by the gate.
	if _, err := f.workspace.Connect(context.Background(), actor, "uid-1", ConnectInput{}); err != nil {
		t.Fatalf("plain connect must pass: %v", err)
	}
}

// The template owner bypasses the template gate ("may override any field
// … like an admin") but stays subject to the policy one — the exact
// CheckOverrides contract, mirrored at connect time.
func TestConnectParamsTemplateOwnerBypass(t *testing.T) {
	ownedTemplate := func() *waasv1alpha2.WorkspaceTemplate {
		return &waasv1alpha2.WorkspaceTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: "owned", Namespace: testNS},
			Spec: waasv1alpha2.WorkspaceTemplateSpec{
				OS: waasv1alpha2.OSLinux, Image: "reg/owned:1",
				Protocols: []waasv1alpha2.WorkspaceProtocol{
					{Name: "vnc", Port: 5901, Default: true,
						UserParams: []string{"color-depth"}},
				},
				// Owner set, but protocolParams NOT in allowedFields.
				Overrides: &waasv1alpha2.TemplateOverrides{Owner: "alice"},
			},
		}
	}

	// Owner + a policy granting protocolParams: accepted despite the
	// template's missing right.
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}, {ID: "u2", Username: "bob"}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldProtocolParams)})
	seedRunningWorkspace(t, f, "uid-1", ownedTemplate())
	if _, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1",
		ConnectInput{Params: map[string]string{"color-depth": "16"}}); err != nil {
		t.Fatalf("template owner must bypass the template gate: %v", err)
	}

	// Same workspace ownership but a username that is NOT the template
	// owner: the template gate holds even with a permissive policy.
	f2 := newRemoteFixture(t, []model.User{{ID: "u1", Username: "carol"}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldProtocolParams)})
	seedRunningWorkspace(t, f2, "uid-1", ownedTemplate())
	connectDropping(t, f2, map[string]string{"color-depth": "16"}, nil,
		"color-depth", `template "owned" does not allow overriding`)

	// Owner whose policy does NOT grant protocolParams: the policy gate
	// still applies to the owner.
	f3 := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}},
		[]waasv1alpha2.WorkspacePolicy{restrictivePolicy(waasv1alpha2.FieldEnv)})
	seedRunningWorkspace(t, f3, "uid-1", ownedTemplate())
	connectDropping(t, f3, map[string]string{"color-depth": "16"}, nil,
		"color-depth", `policy "restricted" does not allow overriding`)
}

// failingPolicyList is a cluster where the policies cannot be listed.
type failingPolicyList struct{ client.Client }

func (c failingPolicyList) List(ctx context.Context, list client.ObjectList, opts ...client.ListOption) error {
	if _, ok := list.(*waasv1alpha2.WorkspacePolicyList); ok {
		return errors.New("apiserver unavailable")
	}
	return c.Client.List(ctx, list, opts...)
}

// failingTemplateGet is a cluster where templates cannot be read.
type failingTemplateGet struct{ client.Client }

func (c failingTemplateGet) Get(ctx context.Context, key client.ObjectKey, obj client.Object, opts ...client.GetOption) error {
	if _, ok := obj.(*waasv1alpha2.WorkspaceTemplate); ok {
		return errors.New("apiserver unavailable")
	}
	return c.Client.Get(ctx, key, obj, opts...)
}

// A failed lookup is not a deleted template: nothing gets silently dropped.
func TestConnectTemplateLookupErrorWithPreference(t *testing.T) {
	for name, in := range map[string]ConnectInput{
		"params":   {Params: map[string]string{"color-depth": "16"}},
		"protocol": {Protocol: "rdp"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
			runningWorkspace(t, f, "uid-1")
			f.workspace.kube = failingTemplateGet{f.workspace.kube}
			_, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1", in)
			if err == nil || !strings.Contains(err.Error(), "apiserver unavailable") {
				t.Fatalf("err = %v, want the lookup failure", err)
			}
		})
	}
}

// failingUserLookup is a user store that cannot be read.
type failingUserLookup struct{ repository.UserRepository }

func (failingUserLookup) FindByID(context.Context, string) (*model.User, error) {
	return nil, errors.New("database unavailable")
}

// Rights that cannot be read are not "unrestricted".
func TestConnectParamsFailClosed(t *testing.T) {
	requested := map[string]string{"color-depth": "16"}

	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	runningWorkspace(t, f, "uid-1")
	f.workspace.kube = failingPolicyList{f.workspace.kube}
	connectDropping(t, f, requested, nil, "color-depth", "could not be verified")

	noUser := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, nil)
	runningWorkspace(t, noUser, "uid-1")
	noUser.workspace.users = failingUserLookup{noUser.workspace.users}
	connectDropping(t, noUser, requested, nil, "color-depth", "could not be verified")
}

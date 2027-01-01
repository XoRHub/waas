package service

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/database"
	"github.com/xorhub/waas/api-server/internal/k8s"
	"github.com/xorhub/waas/api-server/internal/model"
	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/shared/internalapi"
	"github.com/xorhub/waas/shared/protocol"
)

// remoteFixture wires a RemoteWorkspaceService (and the WorkspaceService
// used by the internal connection resolver) against SQLite + fake kube.
type remoteFixture struct {
	remote     *RemoteWorkspaceService
	workspace  *WorkspaceService
	kube       client.Client
	remotes    repository.RemoteWorkspaceRepository
	users      repository.UserRepository
	sessionsDB repository.SessionRepository
	auditSvc   *AuditService
	signer     *auth.Signer
}

func (f *remoteFixture) sessions() repository.SessionRepository { return f.sessionsDB }
func (f *remoteFixture) audit() *AuditService                   { return f.auditSvc }

func newRemoteFixture(t *testing.T, usersIn []model.User, policies []waasv1alpha2.WorkspacePolicy) *remoteFixture {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "remote.db"))
	if err != nil {
		t.Fatalf("opening database: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	users := repository.NewSQLUserRepository(db)
	now := time.Now().UTC()
	for i := range usersIn {
		u := usersIn[i]
		if u.Role == "" {
			u.Role = auth.RoleUser
		}
		u.Active, u.CreatedAt, u.UpdatedAt = true, now, now
		if err := users.Create(context.Background(), &u); err != nil {
			t.Fatalf("seeding user %s: %v", u.Username, err)
		}
	}
	kube, err := k8s.NewClient(true)
	if err != nil {
		t.Fatalf("building fake kube client: %v", err)
	}
	for i := range policies {
		p := policies[i]
		p.Namespace = testNS
		if err := kube.Create(context.Background(), &p); err != nil {
			t.Fatalf("seeding policy %s: %v", p.Name, err)
		}
	}
	signer, err := auth.GenerateSigner()
	if err != nil {
		t.Fatalf("generating signer: %v", err)
	}
	sessions := repository.NewSQLSessionRepository(db)
	remotes := repository.NewSQLRemoteWorkspaceRepository(db)
	audit := NewAuditService(repository.NewSQLAuditRepository(db))
	return &remoteFixture{
		remote: NewRemoteWorkspaceService(kube, testNS, users, remotes, sessions,
			audit, signer, "waas-test", time.Minute),
		workspace: NewWorkspaceService(kube, testNS, users, sessions, audit, signer,
			NewTemplateService(kube, testNS, audit, NewGovernanceService(kube, testNS, users, audit, nil)),
			"waas-test", time.Minute).WithRemoteWorkspaces(remotes).WithSharedOrigin(true),
		kube:       kube,
		remotes:    remotes,
		users:      users,
		sessionsDB: sessions,
		auditSvc:   audit,
		signer:     signer,
	}
}

func remotePolicy(enabled bool) waasv1alpha2.WorkspacePolicy {
	return waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "default"},
		Spec:       waasv1alpha2.WorkspacePolicySpec{RemoteWorkspaces: enabled},
	}
}

func strp(s string) *string { return &s }

// fakeWoL records the MACs it was asked to wake.
type fakeWoL struct {
	woke []string
	err  error
}

func (f *fakeWoL) Wake(_ context.Context, mac string) error {
	if f.err != nil {
		return f.err
	}
	f.woke = append(f.woke, mac)
	return nil
}

func TestRemoteWorkspaceMACAndWake(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1", Role: "user"}

	// Invalid MAC is rejected.
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "bad", Hostname: "h", Port: 22, Protocol: "ssh", MACAddress: "not-a-mac",
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("invalid MAC must be rejected, got %v", err)
	}

	// Valid MAC is normalized to lower colon form.
	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh", MACAddress: "AA-BB-CC-DD-EE-FF",
	})
	if err != nil {
		t.Fatalf("create with MAC: %v", err)
	}
	if rw.MACAddress != "aa:bb:cc:dd:ee:ff" {
		t.Fatalf("MAC must be normalized, got %q", rw.MACAddress)
	}

	// Wake without a relay configured -> unavailable.
	if err := f.remote.Wake(ctx, actor, rw.ID); err == nil {
		t.Fatal("wake without a relay must fail")
	}

	// With a relay, Wake sends the normalized MAC.
	relay := &fakeWoL{}
	f.remote = f.remote.WithWoL(relay)
	if err := f.remote.Wake(ctx, actor, rw.ID); err != nil {
		t.Fatalf("wake with relay: %v", err)
	}
	if len(relay.woke) != 1 || relay.woke[0] != "aa:bb:cc:dd:ee:ff" {
		t.Fatalf("relay must receive the normalized MAC, got %v", relay.woke)
	}

	// A remote without a MAC cannot be woken.
	noMac, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{Name: "nomac", Hostname: "h2", Port: 22, Protocol: "ssh"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.remote.Wake(ctx, actor, noMac.ID); !apierror.IsBadRequest(err) {
		t.Fatalf("wake without MAC must be a bad request, got %v", err)
	}
}

func TestRemoteWorkspacesFailClosed(t *testing.T) {
	ctx := context.Background()
	actor := Actor{ID: "u1", Username: "u1", Role: "user"}
	input := RemoteWorkspaceInput{Name: "lab", Hostname: "10.0.0.5", Port: 22, Protocol: "ssh"}

	// Policy without the flag.
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(false)})
	if _, err := f.remote.Create(ctx, actor, input); !apierror.IsForbidden(err) {
		t.Fatalf("policy without remoteWorkspaces must deny, got %v", err)
	}
	// No policy at all.
	f = newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, nil)
	if _, err := f.remote.List(ctx, actor); !apierror.IsForbidden(err) {
		t.Fatalf("no policy must deny (fail closed), got %v", err)
	}
	// Admins bypass the gate.
	f = newRemoteFixture(t, []model.User{{ID: "a1", Username: "root", Role: auth.RoleAdmin}}, nil)
	if _, err := f.remote.Create(ctx, Actor{ID: "a1", Username: "root", Role: "admin"}, input); err != nil {
		t.Fatalf("admin must bypass the policy gate: %v", err)
	}
}

func TestRemoteWorkspaceLifecycleAndConnection(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}, {ID: "u2", Username: "u2"}},
		[]waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1", Role: "user"}

	// Unknown / platform-owned params are rejected by the registry gate.
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "bad", Hostname: "h", Port: 22, Protocol: "ssh",
		Params: map[string]string{"hostname": "evil"},
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("platform-owned param must be rejected, got %v", err)
	}

	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "lab-server", Hostname: "192.168.1.50", Port: 22, Protocol: "ssh",
		Params: map[string]string{"color-scheme": "green-black"},
		Credentials: &RemoteCredentialsInput{
			Username: strp("root"), Password: strp("hunter2"), PrivateKey: strp("KEYDATA"),
		},
	})
	if err != nil {
		t.Fatalf("creating remote workspace: %v", err)
	}
	if len(rw.CredentialKeys) != 3 {
		t.Fatalf("expected 3 credential keys, got %v", rw.CredentialKeys)
	}

	// The credentials live in a Secret, never in the row or the response.
	secret := &corev1.Secret{}
	if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "waas-remote-" + rw.ID}, secret); err != nil {
		t.Fatalf("credentials secret must exist: %v", err)
	}
	if string(secret.Data["password"]) != "hunter2" {
		t.Fatalf("secret must hold the password, got %q", secret.Data["password"])
	}

	// Ownership is strict.
	if _, err := f.remote.Get(ctx, Actor{ID: "u2", Username: "u2", Role: "user"}, rw.ID); !apierror.IsNotFound(err) {
		t.Fatalf("foreign remote must be invisible, got %v", err)
	}

	// Credential rotation: nil keeps, empty removes, value replaces.
	rw, err = f.remote.Update(ctx, actor, rw.ID, RemoteWorkspaceInput{
		Name: "lab-server", Hostname: "192.168.1.50", Port: 2222, Protocol: "ssh",
		Credentials: &RemoteCredentialsInput{Password: strp("rotated"), PrivateKey: strp("")},
	})
	if err != nil {
		t.Fatalf("updating remote workspace: %v", err)
	}
	if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "waas-remote-" + rw.ID}, secret); err != nil {
		t.Fatal(err)
	}
	if string(secret.Data["password"]) != "rotated" || string(secret.Data["username"]) != "root" {
		t.Fatalf("rotation semantics broken: %v", secret.Data)
	}
	if _, still := secret.Data["private-key"]; still {
		t.Fatal("empty string must delete the private-key entry")
	}

	// Connect issues a remote-kind session the internal resolver turns
	// into guacd parameters, credentials included, params merged.
	res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{Params: map[string]string{"font-size": "16"}})
	if err != nil {
		t.Fatalf("connecting: %v", err)
	}
	if res.Protocol != "ssh" || res.ConnectionToken == "" {
		t.Fatalf("unexpected connect result: %+v", res)
	}
	info, err := f.workspace.ConnectionInfo(ctx, res.SessionID)
	if err != nil {
		t.Fatalf("resolving connection info: %v", err)
	}
	if info.Hostname != "192.168.1.50" || info.Port != 2222 || info.Protocol != "ssh" {
		t.Fatalf("target mismatch: %+v", info)
	}
	if info.Username != "root" || info.Password != "rotated" {
		t.Fatalf("credentials must come from the secret: %+v", info)
	}
	if info.Params["font-size"] != "16" {
		t.Fatalf("connect-time params must merge: %+v", info.Params)
	}

	// Delete removes the row AND the credentials secret.
	if err := f.remote.Delete(ctx, actor, rw.ID); err != nil {
		t.Fatalf("deleting: %v", err)
	}
	if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "waas-remote-" + rw.ID}, secret); err == nil {
		t.Fatal("credentials secret must be deleted with the entry")
	}
}

// kasmvnc is in-cluster only: registering or connecting a remote
// workspace with it must fail with an explicit 400. The wwt kasm
// reverse-proxy targets a KasmVNC server co-located in the cluster;
// the "external machine" semantics were never verified live and are
// deliberately unsupported.
func TestRemoteKasmvncRejected(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}},
		[]waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1", Role: "user"}

	// Legacy single-protocol input.
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "kasm-box", Hostname: "192.168.1.60", Port: 6901, Protocol: "kasmvnc",
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("kasmvnc remote must be rejected, got %v", err)
	}

	// Multi-endpoint input: one kasmvnc entry poisons the whole list.
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "mixed", Hostname: "192.168.1.60",
		Protocols: []RemoteProtocolInput{
			{Name: "ssh", Port: 22, Default: true},
			{Name: "kasmvnc", Port: 6901},
		},
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("kasmvnc endpoint must be rejected, got %v", err)
	}

	// Update of an existing remote cannot sneak kasmvnc in either.
	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "lab", Hostname: "192.168.1.60", Port: 22, Protocol: "ssh",
	})
	if err != nil {
		t.Fatalf("creating ssh remote: %v", err)
	}
	if _, err := f.remote.Update(ctx, actor, rw.ID, RemoteWorkspaceInput{
		Name: "lab", Hostname: "192.168.1.60", Port: 6901, Protocol: "kasmvnc",
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("kasmvnc update must be rejected, got %v", err)
	}

	// Rows stored before the ban (or written around the service) are
	// still refused at connect time, both as the default endpoint and
	// as an explicit protocol choice.
	now := time.Now().UTC()
	legacy := &model.RemoteWorkspace{
		ID: "legacy-kasm", OwnerID: actor.ID, Name: "legacy-kasm",
		Hostname: "192.168.1.61", SecretName: "waas-remote-legacy-kasm",
		Protocols: []model.RemoteProtocol{{Name: "kasmvnc", Port: 6901, Default: true}},
		Protocol:  "kasmvnc", Port: 6901,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := f.remotes.Create(ctx, legacy); err != nil {
		t.Fatalf("seeding legacy kasmvnc row: %v", err)
	}
	if _, err := f.remote.Connect(ctx, actor, legacy.ID, ConnectInput{}); !apierror.IsBadRequest(err) {
		t.Fatalf("connect to legacy kasmvnc default must be rejected, got %v", err)
	}
	if _, err := f.remote.Connect(ctx, actor, legacy.ID, ConnectInput{Protocol: "kasmvnc"}); !apierror.IsBadRequest(err) {
		t.Fatalf("explicit kasmvnc connect must be rejected, got %v", err)
	}
}

// The image profile's user is an in-cluster default: a remote machine is
// outside the image contract and resolves with its Secret's username or
// none, whatever its protocol (a kasmvnc row predates the remote ban).
func TestRemoteConnectionInfoProfileUser(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}},
		[]waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	now := time.Now().UTC()
	for _, proto := range protocol.Names() {
		id := "remote-" + proto
		if err := f.remotes.Create(ctx, &model.RemoteWorkspace{
			ID: id, OwnerID: "u1", Name: id, Hostname: "192.168.1.61", SecretName: "waas-" + id,
			Protocols: []model.RemoteProtocol{{Name: proto, Port: 1234, Default: true}},
			Protocol:  proto, Port: 1234, CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			t.Fatalf("seeding %s row: %v", proto, err)
		}
		if err := f.kube.Create(ctx, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: "waas-" + id, Namespace: testNS},
			Data:       map[string][]byte{"password": []byte("pw")},
		}); err != nil {
			t.Fatal(err)
		}
		if err := f.sessionsDB.Create(ctx, &model.Session{
			ID: "s-" + proto, UserID: "u1", WorkspaceID: id, WorkspaceName: id,
			Protocol: proto, StartedAt: now, Kind: model.SessionKindRemote,
		}); err != nil {
			t.Fatal(err)
		}
		info, err := f.workspace.ConnectionInfo(ctx, "s-"+proto)
		if err != nil {
			t.Fatalf("%s: connection info: %v", proto, err)
		}
		if info.Username != "" {
			t.Errorf("remote %s: username %q, want none", proto, info.Username)
		}
	}
}

// Multi-protocol remotes: the endpoint list round-trips through the
// repository, legacy single-protocol inputs and rows keep working, the
// connect flow honors the chosen protocol, and the connection resolver
// dials that endpoint's port with its params.
func TestRemoteWorkspaceMultiProtocol(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1"}

	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name:     "lab-box",
		Hostname: "203.0.113.10",
		Protocols: []RemoteProtocolInput{
			{Name: "ssh", Port: 22, Default: true, Params: map[string]string{"color-scheme": "green-black"}},
			{Name: "vnc", Port: 5900, Params: map[string]string{"color-depth": "16"}},
		},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	// Legacy mirror fields follow the default endpoint.
	if rw.Protocol != "ssh" || rw.Port != 22 {
		t.Fatalf("legacy fields must mirror the default endpoint, got %s:%d", rw.Protocol, rw.Port)
	}

	// Round-trip through the repository.
	got, err := f.remote.Get(ctx, actor, rw.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Protocols) != 2 || got.ProtocolNamed("vnc") == nil {
		t.Fatalf("protocols must round-trip, got %+v", got.Protocols)
	}

	// Connect on the NON-default endpoint.
	res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{Protocol: "vnc"})
	if err != nil {
		t.Fatalf("connect vnc: %v", err)
	}
	if res.Protocol != "vnc" {
		t.Fatalf("expected vnc session, got %s", res.Protocol)
	}
	info, err := f.workspace.ConnectionInfo(ctx, res.SessionID)
	if err != nil {
		t.Fatalf("connection info: %v", err)
	}
	if info.Protocol != "vnc" || info.Port != 5900 {
		t.Fatalf("resolver must dial the chosen endpoint, got %s:%d", info.Protocol, info.Port)
	}
	if info.Params["color-depth"] != "16" {
		t.Fatalf("resolver must use the chosen endpoint's params, got %v", info.Params)
	}
	// Remote machines are outside the waas-core-images contract: the resolver
	// must never default their username to the cluster's waas_user.
	if info.Username == "waas_user" {
		t.Fatal("remote vnc must not inherit the cluster desktop username default")
	}

	// An undeclared protocol falls back to the default, without its params;
	// an invalid param is dropped, the others apply.
	for _, tc := range []struct {
		in   ConnectInput
		kept string
	}{
		{ConnectInput{Protocol: "rdp", Params: map[string]string{"font-size": "16"}}, ""},
		{ConnectInput{Params: map[string]string{"font-size": "16", "gone-param": "1"}}, "16"},
	} {
		res, err := f.remote.Connect(ctx, actor, rw.ID, tc.in)
		if err != nil {
			t.Fatalf("connect %+v: %v", tc.in, err)
		}
		session, err := f.sessionsDB.FindByID(ctx, res.SessionID)
		if err != nil {
			t.Fatal(err)
		}
		if res.Protocol != "ssh" || session.Params["font-size"] != tc.kept || session.Params["gone-param"] != "" || len(res.Warnings) != 1 {
			t.Fatalf("connect %+v: protocol = %s, params = %v, warnings = %q", tc.in, res.Protocol, session.Params, res.Warnings)
		}
	}

	// Duplicate names and multiple defaults are rejected.
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "dup", Hostname: "h",
		Protocols: []RemoteProtocolInput{{Name: "ssh", Port: 22}, {Name: "ssh", Port: 2222}},
	}); err == nil {
		t.Fatal("duplicate protocol names must be rejected")
	}
}

// Legacy single-protocol input (older clients) still works and yields
// one synthesized endpoint.
func TestRemoteWorkspaceLegacyInputCompat(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1"}

	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "old-shape", Hostname: "203.0.113.11", Port: 3389, Protocol: "rdp",
		Params: map[string]string{"color-depth": "24"},
	})
	if err != nil {
		t.Fatalf("legacy create: %v", err)
	}
	protos := rw.EffectiveProtocols()
	if len(protos) != 1 || protos[0].Name != "rdp" || protos[0].Port != 3389 || !protos[0].Default {
		t.Fatalf("legacy input must synthesize one default endpoint, got %+v", protos)
	}
	if protos[0].Params["color-depth"] != "24" {
		t.Fatalf("legacy params must land on the endpoint, got %+v", protos[0].Params)
	}

	// Connect without protocol choice → default endpoint.
	res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{})
	if err != nil {
		t.Fatal(err)
	}
	if res.Protocol != "rdp" {
		t.Fatalf("expected default rdp, got %s", res.Protocol)
	}
}

// The remote protocol gate accepts a registry protocol iff it is
// RemoteAllowed; the refusals keep today's wording, and the allowed list
// its order.
func TestValidateRemoteProtocolNameFollowsTheRegistry(t *testing.T) {
	want := map[string]string{
		"telnet": "protocol must be one of [vnc rdp ssh]",
		"":       "protocol must be one of [vnc rdp ssh]",
	}
	for _, p := range protocol.All() {
		want[p.Name] = ""
		if !p.RemoteAllowed {
			want[p.Name] = p.Name + " is not supported for remote workspaces"
		}
	}
	for name, msg := range want {
		err := validateRemoteProtocolName(name)
		switch {
		case msg == "" && err != nil:
			t.Errorf("%q must be accepted, got %v", name, err)
		case msg != "" && (!apierror.IsBadRequest(err) || !strings.Contains(err.Error(), msg)):
			t.Errorf("%q: got %v, want a 400 containing %q", name, err, msg)
		}
	}
}

// Files (SFTP) is an opt-in of the endpoint: without it, or on a protocol
// that has no SFTP, a remote session carries no file grant whatever the
// policy says, and the resolver never asks wwt for SFTP.
func TestRemoteWorkspaceFilesOptIn(t *testing.T) {
	ctx := context.Background()
	limit := int64(1 << 20)
	pol := remotePolicy(true)
	pol.Spec.FileTransfer = &waasv1alpha2.FileTransferPolicy{Upload: true, MaxUploadBytes: &limit}
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{pol})
	actor := Actor{ID: "u1", Username: "u1"}

	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "no-sftp", Hostname: "203.0.113.11",
		Protocols: []RemoteProtocolInput{{Name: "rdp", Port: 3389, Files: true}},
	}); !apierror.IsBadRequest(err) {
		t.Fatalf("files on a protocol without SFTP must be rejected, got %v", err)
	}

	for _, optIn := range []bool{false, true} {
		rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
			Name: fmt.Sprintf("box-%t", optIn), Hostname: "203.0.113.10",
			Protocols: []RemoteProtocolInput{{Name: "ssh", Port: 22, Files: optIn}},
		})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		claims, err := auth.VerifyConnectionToken(res.ConnectionToken, "waas-test", f.signer.Public())
		if err != nil {
			t.Fatal(err)
		}
		want := auth.FileTransferGrant{}
		if optIn {
			want = auth.FileTransferGrant{Upload: true, MaxUploadBytes: 1 << 20}
		}
		if claims.FileTransfer != want {
			t.Fatalf("optIn=%t: token grant = %+v, want %+v", optIn, claims.FileTransfer, want)
		}
		if c := res.Capabilities; c.FileUpload != optIn || c.FileDownload || c.FileUploadMaxBytes != want.MaxUploadBytes {
			t.Fatalf("optIn=%t: capabilities = %+v", optIn, c)
		}
		info, err := f.workspace.ConnectionInfo(ctx, res.SessionID)
		if err != nil {
			t.Fatal(err)
		}
		if info.SFTP != optIn {
			t.Fatalf("optIn=%t: connection info sftp = %t", optIn, info.SFTP)
		}
	}
}

// On vnc the SSH login of the files is not the screen's: the endpoint
// serves files only once a username and a password or key are stored
// under the sftp- keys, which never come back in a response, and the
// resolver hands wwt that login, never the VNC password.
func TestRemoteVNCFilesNeedAnSSHLogin(t *testing.T) {
	ctx := context.Background()
	pol := remotePolicy(true)
	pol.Spec.FileTransfer = &waasv1alpha2.FileTransferPolicy{Upload: true, Download: true}
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{pol})
	actor := Actor{ID: "u1", Username: "u1"}
	str := func(s string) *string { return &s }
	const hostKey = "203.0.113.20 ssh-ed25519 AAAA"

	in := RemoteWorkspaceInput{
		Name: "desk", Hostname: "203.0.113.20",
		Protocols:   []RemoteProtocolInput{{Name: "vnc", Port: 5900, Files: true, SFTP: &model.RemoteSFTP{Port: 2222, HostKey: " " + hostKey + " "}}},
		Credentials: &RemoteCredentialsInput{Password: str("vnc-secret"), SFTPUsername: str("ops")},
	}
	rw, err := f.remote.Create(ctx, actor, in)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if got := rw.Protocols[0].SFTP; got == nil || got.Port != 2222 || got.HostKey != hostKey {
		t.Fatalf("stored sftp = %+v", got)
	}

	connect := func() (*ConnectResult, *internalapi.ConnectionInfo) {
		t.Helper()
		res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		info, err := f.workspace.ConnectionInfo(ctx, res.SessionID)
		if err != nil {
			t.Fatal(err)
		}
		return res, info
	}

	// A username alone is no login: fail closed, and say so.
	res, info := connect()
	if c := res.Capabilities; c.FileUpload || c.FileDownload || info.SFTP || info.SFTPLogin != nil {
		t.Fatalf("no SSH login: capabilities %+v, info sftp=%t login=%+v", c, info.SFTP, info.SFTPLogin)
	}
	if len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0], "Files (SFTP)") {
		t.Fatalf("warnings = %v", res.Warnings)
	}

	in.Credentials = &RemoteCredentialsInput{SFTPPassword: str("ssh-secret")}
	if rw, err = f.remote.Update(ctx, actor, rw.ID, in); err != nil {
		t.Fatalf("update: %v", err)
	}
	if want := []string{"password", "sftp-password", "sftp-username"}; !slices.Equal(rw.CredentialKeys, want) {
		t.Fatalf("credential keys = %v, want %v", rw.CredentialKeys, want)
	}
	res, info = connect()
	if c := res.Capabilities; !c.FileUpload || !c.FileDownload || len(res.Warnings) != 0 {
		t.Fatalf("with a login: capabilities %+v, warnings %v", c, res.Warnings)
	}
	want := internalapi.SFTPLogin{Port: 2222, HostKey: hostKey, Username: "ops", Password: "ssh-secret"}
	if !info.SFTP || info.SFTPLogin == nil || *info.SFTPLogin != want || info.Password != "vnc-secret" {
		t.Fatalf("info sftp=%t login=%+v password=%q", info.SFTP, info.SFTPLogin, info.Password)
	}

	// Clearing the password takes the files away again.
	in.Credentials = &RemoteCredentialsInput{SFTPPassword: str("")}
	if _, err = f.remote.Update(ctx, actor, rw.ID, in); err != nil {
		t.Fatalf("update: %v", err)
	}
	if _, info = connect(); info.SFTP || info.SFTPLogin != nil {
		t.Fatalf("cleared login: info sftp=%t login=%+v", info.SFTP, info.SFTPLogin)
	}
}

// Stored secrets are for one server: moving the machine drops every one the
// same request does not supply again (the username stays), moving its SSH
// port only the sftp-* keys, and a refused rename writes nothing.
func TestRemoteSecretsDroppedWhenTargetMoves(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}}, []waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1"}
	str := func(s string) *string { return &s }
	input := func(host string, port int32, creds *RemoteCredentialsInput) RemoteWorkspaceInput {
		return RemoteWorkspaceInput{
			Name: "desk", Hostname: host,
			Protocols:   []RemoteProtocolInput{{Name: "vnc", Port: 5900, Files: true, SFTP: &model.RemoteSFTP{Port: port}}},
			Credentials: creds,
		}
	}
	login := func() *RemoteCredentialsInput {
		return &RemoteCredentialsInput{SFTPUsername: str("ops"), SFTPPassword: str("ssh-secret")}
	}
	screen := []string{"passphrase", "password", "private-key", "username"}
	stored := []string{"passphrase", "password", "private-key", "sftp-password", "sftp-username", "username"}
	full := func() *RemoteCredentialsInput {
		creds := login()
		creds.Username, creds.Password = str("u"), str("vnc-secret")
		creds.PrivateKey, creds.Passphrase = str("key"), str("phrase")
		return creds
	}

	rw, err := f.remote.Create(ctx, actor, input("host.example.com", 0, full()))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{Name: "other", Hostname: "203.0.113.21", Protocol: "ssh", Port: 22}); err != nil {
		t.Fatalf("create other: %v", err)
	}

	// Port 22 spelled out, another case or stray spaces: the same server.
	if rw, err = f.remote.Update(ctx, actor, rw.ID, input(" Host.Example.COM ", 22, nil)); err != nil || !slices.Equal(rw.CredentialKeys, stored) {
		t.Fatalf("same target: %+v, err %v", rw, err)
	}

	// A duplicate name is refused before the Secret is touched.
	dup := input("203.0.113.99", 0, &RemoteCredentialsInput{Password: str("new")})
	dup.Name = "other"
	if _, err := f.remote.Update(ctx, actor, rw.ID, dup); err == nil {
		t.Fatal("duplicate name accepted")
	}
	info := &internalapi.ConnectionInfo{}
	if _, err := f.workspace.applyCredentialsSecret(ctx, rw.SecretName, info); err != nil || info.Password != "vnc-secret" {
		t.Fatalf("refused rename wrote the secret: password %q, err %v", info.Password, err)
	}

	for _, tc := range []struct {
		in   RemoteWorkspaceInput
		want []string
	}{
		{input("host.example.com", 2222, nil), screen},
		{input("203.0.113.30", 0, nil), []string{"username"}},
		{input("203.0.113.31", 0, &RemoteCredentialsInput{Password: str("typed-again"), SFTPPassword: str("typed-again")}), []string{"password", "sftp-password", "username"}},
	} {
		if rw, err = f.remote.Update(ctx, actor, rw.ID, input("host.example.com", 0, full())); err != nil {
			t.Fatalf("storing the credentials again: %v", err)
		}
		if rw, err = f.remote.Update(ctx, actor, rw.ID, tc.in); err != nil {
			t.Fatalf("update: %v", err)
		}
		if !slices.Equal(rw.CredentialKeys, tc.want) {
			t.Fatalf("moved to %s: keys %v, want %v", tc.in.Hostname, rw.CredentialKeys, tc.want)
		}
	}
}

func TestRemoteSFTPHostKeyIsAKnownHostsLine(t *testing.T) {
	for key, ok := range map[string]bool{
		"":                                   true,
		"203.0.113.20 ssh-ed25519 AAAA":      true,
		"@cert-authority * ssh-ed25519 AAAA": true,
		"AAAA":                               false,
		"ssh-ed25519 AAAA":                   false,
		"@revoked ssh-ed25519 AAAA":          false,
		"h ssh-ed25519 AAAA\nh ssh-rsa BBBB": false,
	} {
		_, err := normalizeRemoteProtocols(RemoteWorkspaceInput{Protocols: []RemoteProtocolInput{{Name: "vnc", Port: 5900, Files: true, SFTP: &model.RemoteSFTP{HostKey: key}}}})
		if (err == nil) != ok {
			t.Errorf("hostKey %q: err %v, want ok=%t", key, err, ok)
		}
	}
}

// A machine name follows the rules of a display name; one stored before
// them is judged only when it changes.
func TestRemoteWorkspaceNameRules(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}},
		[]waasv1alpha2.WorkspacePolicy{remotePolicy(true)})
	actor := Actor{ID: "u1", Username: "u1", Role: "user"}
	in := func(name string) RemoteWorkspaceInput {
		return RemoteWorkspaceInput{Name: name, Hostname: "192.168.1.50", Port: 22, Protocol: "ssh"}
	}

	for _, name := range []string{"", " \u200b ", "lab\nserver", "lab\x00", "lab\u202e", strings.Repeat("é", 101)} {
		if _, err := f.remote.Create(ctx, actor, in(name)); !apierror.IsBadRequest(err) {
			t.Fatalf("name %q: want 400, got %v", name, err)
		}
	}
	rw, err := f.remote.Create(ctx, actor, in("  Lab server  "))
	if err != nil || rw.Name != "Lab server" {
		t.Fatalf("creating: %v %+v", err, rw)
	}
	logs, _, err := f.auditSvc.List(ctx, repository.AuditFilter{Action: "remote_workspace.created"}, 1, 10)
	if err != nil || len(logs) != 1 || logs[0].Detail != `name="Lab server" target=192.168.1.50:22 protocol=ssh` {
		t.Fatalf("audit of the creation: %+v (%v)", logs, err)
	}

	old := "old\nname"
	rw.Name = old
	if err := f.remotes.Update(ctx, rw); err != nil {
		t.Fatal(err)
	}
	if _, err := f.remote.Update(ctx, actor, rw.ID, in(old)); err != nil {
		t.Fatalf("unchanged name: %v", err)
	}
	if _, err := f.remote.Update(ctx, actor, rw.ID, in("new\nname")); !apierror.IsBadRequest(err) {
		t.Fatalf("a changed invalid name must be rejected, got %v", err)
	}
}

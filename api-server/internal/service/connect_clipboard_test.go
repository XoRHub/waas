package service

// Clipboard governance at connect time: the policy grant
// (WorkspacePolicy.spec.clipboard) is clamped by the session's effective
// disable-copy/disable-paste params — template-locked values overlaid
// with the vetted connect-time overrides, the same precedence guacd
// sees. Params can only restrict the policy, never override a denial.
// The clamped grant feeds BOTH the signed connection token (what wwt
// enforces) and ConnectResult.Capabilities (what the session menu
// shows), so every case asserts the two stay identical.

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// clipboardPolicy grants/denies the two clipboard directions and opens
// protocolParams overrides (so connect-time disable-* tweaks pass the
// rights gate). RemoteWorkspaces is on for the remote-connect tests.
func clipboardPolicy(copyFrom, pasteTo bool) waasv1alpha2.WorkspacePolicy {
	return waasv1alpha2.WorkspacePolicy{
		ObjectMeta: metav1.ObjectMeta{Name: "clipboard"},
		Spec: waasv1alpha2.WorkspacePolicySpec{
			RemoteWorkspaces: true,
			Clipboard:        &waasv1alpha2.ClipboardPolicy{CopyFromWorkspace: &copyFrom, PasteToWorkspace: &pasteTo},
			Overrides: &waasv1alpha2.PolicyOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
			},
		},
	}
}

// clipboardTemplate locks the given params on its vnc entry and
// delegates the two clipboard names to connect-time overrides.
func clipboardTemplate(locked map[string]string) *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "xfce", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux, Image: "reg/xfce:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true,
					Params:     locked,
					UserParams: []string{"disable-copy", "disable-paste"}},
			},
			Overrides: &waasv1alpha2.TemplateOverrides{
				AllowedFields: []waasv1alpha2.OverridableField{waasv1alpha2.FieldProtocolParams},
			},
		},
	}
}

// assertClipboard checks the capabilities AND the signed token carry the
// same clamped grant — a divergence between the two is the original bug
// (menu says allowed, wwt lets it through / or the reverse). Lock fields
// must name the denying gate so the overlay never mislabels the user's
// own disable-* setting as a policy denial.
func assertClipboard(t *testing.T, f *remoteFixture, res *ConnectResult, wantCopy, wantPaste bool,
	wantCopyLock, wantPasteLock model.ClipboardLock) {
	t.Helper()
	if res.Capabilities.ClipboardCopy != wantCopy || res.Capabilities.ClipboardPaste != wantPaste {
		t.Fatalf("capabilities copy=%t paste=%t, want copy=%t paste=%t",
			res.Capabilities.ClipboardCopy, res.Capabilities.ClipboardPaste, wantCopy, wantPaste)
	}
	if res.Capabilities.ClipboardCopyLock != wantCopyLock || res.Capabilities.ClipboardPasteLock != wantPasteLock {
		t.Fatalf("locks copy=%q paste=%q, want copy=%q paste=%q",
			res.Capabilities.ClipboardCopyLock, res.Capabilities.ClipboardPasteLock, wantCopyLock, wantPasteLock)
	}
	claims, err := auth.VerifyConnectionToken(res.ConnectionToken, "waas-test", f.signer.Public())
	if err != nil {
		t.Fatalf("verifying connection token: %v", err)
	}
	if claims.Clipboard.Copy != wantCopy || claims.Clipboard.Paste != wantPaste {
		t.Fatalf("token clipboard copy=%t paste=%t diverges from capabilities copy=%t paste=%t",
			claims.Clipboard.Copy, claims.Clipboard.Paste, wantCopy, wantPaste)
	}
}

func TestConnectClipboardClampedByParams(t *testing.T) {
	cases := []struct {
		name                        string
		policyCopy, policyPaste     bool
		locked                      map[string]string
		overrides                   map[string]string
		wantCopy, wantPaste         bool
		wantCopyLock, wantPasteLock model.ClipboardLock
	}{
		{name: "policy alone decides when params are absent",
			policyCopy: true, policyPaste: true,
			wantCopy: true, wantPaste: true},
		{name: "policy denial holds when params are absent",
			policyCopy: false, policyPaste: false,
			wantCopy: false, wantPaste: false,
			wantCopyLock: model.ClipboardLockPolicy, wantPasteLock: model.ClipboardLockPolicy},
		{name: "template-locked disable-copy blocks on a plain connect",
			policyCopy: true, policyPaste: true,
			locked:   map[string]string{"disable-copy": "true"},
			wantCopy: false, wantPaste: true,
			wantCopyLock: model.ClipboardLockParams},
		{name: "connect-time disable-paste blocks despite the policy grant",
			policyCopy: true, policyPaste: true,
			overrides: map[string]string{"disable-paste": "true"},
			wantCopy:  true, wantPaste: false,
			wantPasteLock: model.ClipboardLockParams},
		{name: "false params never override a policy denial",
			policyCopy: false, policyPaste: false,
			locked:    map[string]string{"disable-copy": "false"},
			overrides: map[string]string{"disable-paste": "false"},
			wantCopy:  false, wantPaste: false,
			wantCopyLock: model.ClipboardLockPolicy, wantPasteLock: model.ClipboardLockPolicy},
		{name: "param true and policy denial both block, policy wins the label",
			policyCopy: false, policyPaste: true,
			locked:   map[string]string{"disable-copy": "true"},
			wantCopy: false, wantPaste: true,
			wantCopyLock: model.ClipboardLockPolicy},
		{name: "malformed override never lifts a template lock",
			policyCopy: true, policyPaste: true,
			locked:    map[string]string{"disable-copy": "true"},
			overrides: map[string]string{"disable-copy": "definitely"},
			wantCopy:  false, wantPaste: true,
			wantCopyLock: model.ClipboardLockParams},
		{name: "malformed template value fails closed",
			policyCopy: true, policyPaste: true,
			locked:   map[string]string{"disable-copy": "definitely"},
			wantCopy: false, wantPaste: true,
			wantCopyLock: model.ClipboardLockParams},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}},
				[]waasv1alpha2.WorkspacePolicy{clipboardPolicy(tc.policyCopy, tc.policyPaste)})
			seedRunningWorkspace(t, f, "uid-1", clipboardTemplate(tc.locked))
			res, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)},
				"uid-1", ConnectInput{Params: tc.overrides})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			assertClipboard(t, f, res, tc.wantCopy, tc.wantPaste, tc.wantCopyLock, tc.wantPasteLock)
		})
	}
}

// A dropped permissive value leaves the template's lock in force.
func TestConnectDroppedParamKeepsTheTemplateLock(t *testing.T) {
	pol := clipboardPolicy(true, true)
	pol.Spec.Overrides.AllowedFields = nil
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{pol})
	seedRunningWorkspace(t, f, "uid-1", clipboardTemplate(map[string]string{"disable-copy": "true"}))
	res, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)},
		"uid-1", ConnectInput{Params: map[string]string{"disable-copy": "false"}})
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	assertClipboard(t, f, res, false, true, model.ClipboardLockParams, "")
}

func TestRemoteConnectClipboardClampedByParams(t *testing.T) {
	ctx := context.Background()
	f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "u1"}},
		[]waasv1alpha2.WorkspacePolicy{clipboardPolicy(true, true)})
	actor := Actor{ID: "u1", Username: "u1", Role: string(auth.RoleUser)}
	rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{
		Name: "lab", Hostname: "10.0.0.5", Port: 3389, Protocol: "rdp",
		Params: map[string]string{"disable-copy": "true"},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	// The stored registration param alone clamps copy — no tweak given.
	res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{})
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	assertClipboard(t, f, res, false, true, model.ClipboardLockParams, "")

	// A connect-time tweak clamps paste on top of the stored param.
	res, err = f.remote.Connect(ctx, actor, rw.ID,
		ConnectInput{Params: map[string]string{"disable-paste": "true"}})
	if err != nil {
		t.Fatalf("connect with tweak: %v", err)
	}
	assertClipboard(t, f, res, false, false, model.ClipboardLockParams, model.ClipboardLockParams)
}

// File transfer and audio are opt-in and policy-only: the grant lands
// identically in the token (what the waas-agent routes enforce) and the
// capabilities (what the session menu shows); no policy block means both
// denied.
func TestConnectFileTransferGrant(t *testing.T) {
	for _, tc := range []struct {
		name                     string
		files                    *waasv1alpha2.FileTransferPolicy
		audio                    *waasv1alpha2.AudioPolicy
		wantUpload, wantDownload bool
		wantPlayback, wantMic    bool
	}{
		{"absent blocks deny all", nil, nil, false, false, false, false},
		{"download only", &waasv1alpha2.FileTransferPolicy{Download: true}, nil, false, true, false, false},
		{"both granted", &waasv1alpha2.FileTransferPolicy{Upload: true, Download: true}, nil, true, true, false, false},
		{"playback only", nil, &waasv1alpha2.AudioPolicy{Playback: true}, false, false, true, false},
		{"playback and microphone", nil, &waasv1alpha2.AudioPolicy{Playback: true, Microphone: true}, false, false, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pol := clipboardPolicy(true, true)
			pol.Spec.FileTransfer = tc.files
			pol.Spec.Audio = tc.audio
			f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{pol})
			// The waas-agent serves the files of a vnc desktop, once declared
			// and running in its pod.
			tpl := clipboardTemplate(nil)
			tpl.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
			seedRunningWorkspace(t, f, "uid-1", tpl)
			seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "waas-agent")
			res, err := f.workspace.Connect(context.Background(), Actor{ID: "u1", Role: string(auth.RoleUser)}, "uid-1", ConnectInput{})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			if res.Capabilities.FileUpload != tc.wantUpload || res.Capabilities.FileDownload != tc.wantDownload {
				t.Fatalf("capabilities upload=%t download=%t, want %t/%t",
					res.Capabilities.FileUpload, res.Capabilities.FileDownload, tc.wantUpload, tc.wantDownload)
			}
			claims, err := auth.VerifyConnectionToken(res.ConnectionToken, "waas-test", f.signer.Public())
			if err != nil {
				t.Fatalf("verifying connection token: %v", err)
			}
			if claims.FileTransfer.Upload != tc.wantUpload || claims.FileTransfer.Download != tc.wantDownload {
				t.Fatalf("token fileTransfer %+v diverges from capabilities", claims.FileTransfer)
			}
			if res.Capabilities.AudioPlayback != tc.wantPlayback || res.Capabilities.Microphone != tc.wantMic ||
				claims.Audio.Playback != tc.wantPlayback || claims.Audio.Microphone != tc.wantMic {
				t.Fatalf("capabilities audio %v/%v, token %+v, want %v/%v",
					res.Capabilities.AudioPlayback, res.Capabilities.Microphone, claims.Audio, tc.wantPlayback, tc.wantMic)
			}
		})
	}
}

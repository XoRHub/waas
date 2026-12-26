package service

// The whole /connect capability payload per protocol: every pre-existing
// field at once, next to the token that carries the same grants. The
// per-gate cases live in connect_clipboard_test.go.

import (
	"context"
	"slices"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/auth"
)

// capsView is the capability fields that predate the driver layer, as one
// comparable value.
type capsView struct {
	copy, paste         bool
	copyLock, pasteLock model.ClipboardLock
	upload, download    bool
	playback, mic       bool
	sidebar             string
}

func viewOf(c *model.SessionCapabilities) capsView {
	return capsView{
		copy: c.ClipboardCopy, paste: c.ClipboardPaste,
		copyLock: c.ClipboardCopyLock, pasteLock: c.ClipboardPasteLock,
		upload: c.FileUpload, download: c.FileDownload,
		playback: c.AudioPlayback, mic: c.Microphone,
		sidebar: c.Extras["showSidebar"],
	}
}

// assertConnect checks the capabilities and that the token carries the
// same grants.
func assertConnect(t *testing.T, f *remoteFixture, res *ConnectResult, want capsView) {
	t.Helper()
	if got := viewOf(res.Capabilities); got != want {
		t.Fatalf("capabilities\n got %+v\nwant %+v", got, want)
	}
	claims, err := auth.VerifyConnectionToken(res.ConnectionToken, "waas-test", f.signer.Public())
	if err != nil {
		t.Fatalf("verifying connection token: %v", err)
	}
	if claims.Clipboard != (auth.ClipboardGrant{Copy: want.copy, Paste: want.paste}) ||
		claims.FileTransfer != (auth.FileTransferGrant{Upload: want.upload, Download: want.download}) ||
		claims.Audio != (auth.AudioGrant{Playback: want.playback, Microphone: want.mic}) {
		t.Fatalf("token grants %+v %+v %+v diverge from the capabilities %+v",
			claims.Clipboard, claims.FileTransfer, claims.Audio, want)
	}
}

// mixedPolicy grants copy, upload and playback and denies paste, download
// and the microphone: one granted and one denied direction per capability.
func mixedPolicy() waasv1alpha2.WorkspacePolicy {
	pol := clipboardPolicy(true, false)
	pol.Spec.FileTransfer = &waasv1alpha2.FileTransferPolicy{Upload: true}
	pol.Spec.Audio = &waasv1alpha2.AudioPolicy{Playback: true}
	return pol
}

// grandfatheredTemplate mixes kasmvnc with vnc (admission refuses it now,
// older templates still carry it) and shows the KasmVNC sidebar.
func grandfatheredTemplate() *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "mixed", Namespace: testNS},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			OS: waasv1alpha2.OSLinux, Image: "reg/kasm:1",
			Protocols: []waasv1alpha2.WorkspaceProtocol{
				{Name: "vnc", Port: 5901, Default: true, Params: map[string]string{"disable-copy": "true"}},
				{Name: "kasmvnc", Port: 6901, Options: map[string]string{"showSidebar": "true"}},
			},
		},
	}
}

func TestConnectCapabilitiesByProtocol(t *testing.T) {
	ctx := context.Background()
	actor := Actor{ID: "u1", Username: "alice", Role: string(auth.RoleUser)}
	granted := capsView{copy: true, pasteLock: model.ClipboardLockPolicy, upload: true, playback: true}

	t.Run("vnc", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		// The template locks disable-copy on vnc; the sidebar is not vnc's.
		want := granted
		want.copy, want.copyLock = false, model.ClipboardLockParams
		assertConnect(t, f, res, want)
	})

	t.Run("kasmvnc", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		want := granted
		want.sidebar = "true"
		assertConnect(t, f, res, want)
	})

	// The template turns the waas-agent off: nothing serves file transfer
	// nor audio on kasmvnc, whatever the policy grants, on the connect
	// token as on a refreshed one. The vnc entry of the same template is
	// untouched.
	t.Run("kasmvnc without its agent", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols[1].Agent = &waasv1alpha2.ProtocolAgent{Enabled: ptr.To(false)}
		seedRunningWorkspace(t, f, "uid-1", tpl)
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		want := capsView{copy: true, pasteLock: model.ClipboardLockPolicy, sidebar: "true"}
		assertConnect(t, f, res, want)
		if res, err = f.workspace.RefreshConnectionToken(ctx, actor, "uid-1", res.SessionID); err != nil {
			t.Fatalf("refresh: %v", err)
		}
		assertConnect(t, f, res, want)

		if res, err = f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{}); err != nil {
			t.Fatalf("connect vnc: %v", err)
		}
		vnc := granted
		vnc.copy, vnc.copyLock = false, model.ClipboardLockParams
		assertConnect(t, f, res, vnc)
	})

	// The policy's upload cap rides the token, on a refreshed one too, and
	// the capabilities carry it on kasmvnc only (the gateway applies it
	// there); the template's own cap is larger here.
	t.Run("kasmvnc upload cap", func(t *testing.T) {
		pol := mixedPolicy()
		pol.Spec.FileTransfer.MaxUploadBytes = ptr.To[int64](4096)
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{pol})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		capOf := func(res *ConnectResult) (token, shown int64) {
			t.Helper()
			claims, err := auth.VerifyConnectionToken(res.ConnectionToken, "waas-test", f.signer.Public())
			if err != nil {
				t.Fatalf("verifying connection token: %v", err)
			}
			return claims.FileTransfer.MaxUploadBytes, res.Capabilities.FileUploadMaxBytes
		}
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		if token, shown := capOf(res); token != 4096 || shown != 4096 {
			t.Fatalf("connect: token cap %d, capability %d, want 4096 both", token, shown)
		}
		if res, err = f.workspace.RefreshConnectionToken(ctx, actor, "uid-1", res.SessionID); err != nil {
			t.Fatalf("refresh: %v", err)
		}
		if token, shown := capOf(res); token != 4096 || shown != 4096 {
			t.Fatalf("refresh: token cap %d, capability %d, want 4096 both", token, shown)
		}
		if res, err = f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{}); err != nil {
			t.Fatalf("connect vnc: %v", err)
		}
		if _, shown := capOf(res); shown != 0 {
			t.Fatalf("vnc applies no upload cap, the capabilities carry %d", shown)
		}
	})

	t.Run("remote rdp", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{Name: "lab", Hostname: "10.0.0.5", Port: 3389, Protocol: "rdp"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		assertConnect(t, f, res, granted)
	})

	// The template is gone: the session still opens, every right is denied
	// and no template preference is read.
	t.Run("unresolved template fails closed", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		seedRunningWorkspace(t, f, "uid-1", tpl)
		if err := f.kube.Delete(ctx, tpl); err != nil {
			t.Fatal(err)
		}
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		assertConnect(t, f, res, capsView{copyLock: model.ClipboardLockPolicy, pasteLock: model.ClipboardLockPolicy})
	})
}

// A denied right the session's protocol does not apply is surfaced in the
// /connect payload (ADR 0005 § 4.2), on both connect paths, when the
// session's merged params leave it switched on: vnc plays sound only with
// enable-audio, rdp plays it unless disable-audio and carries a
// microphone only with enable-audio-input, kasmvnc gates both at wwt.
// mixedPolicy grants playback and denies the microphone.
func TestConnectSurfacesUnenforcedDenials(t *testing.T) {
	ctx := context.Background()
	actor := Actor{ID: "u1", Username: "alice", Role: string(auth.RoleUser)}
	users := []model.User{{ID: "u1", Username: "alice"}}
	noAudio := clipboardPolicy(true, true)
	audio := []string{"audio"}
	withAudio := func() *waasv1alpha2.WorkspaceTemplate {
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols[0].Params["enable-audio"] = "true"
		return tpl
	}

	for _, tc := range []struct {
		name     string
		policy   waasv1alpha2.WorkspacePolicy
		tpl      *waasv1alpha2.WorkspaceTemplate
		protocol string
		want     []string
	}{
		{"vnc, playback denied, audio off by default", noAudio, grandfatheredTemplate(), "", nil},
		{"vnc, playback denied, enable-audio", noAudio, withAudio(), "", audio},
		{"vnc, playback granted", mixedPolicy(), withAudio(), "", nil},
		{"kasmvnc, audio denied", noAudio, withAudio(), "kasmvnc", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newRemoteFixture(t, users, []waasv1alpha2.WorkspacePolicy{tc.policy})
			seedRunningWorkspace(t, f, "uid-1", tc.tpl)
			res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: tc.protocol})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			if got := res.Capabilities.UnenforcedDenials; !slices.Equal(got, tc.want) {
				t.Fatalf("unenforced denials %v, want %v", got, tc.want)
			}
		})
	}

	// The template is gone, and the session's params with it: nothing
	// shows the sound is off, so the denial stays flagged.
	t.Run("vnc, unresolved template", func(t *testing.T) {
		f := newRemoteFixture(t, users, []waasv1alpha2.WorkspacePolicy{noAudio})
		tpl := grandfatheredTemplate()
		seedRunningWorkspace(t, f, "uid-1", tpl)
		if err := f.kube.Delete(ctx, tpl); err != nil {
			t.Fatal(err)
		}
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		if got := res.Capabilities.UnenforcedDenials; !slices.Equal(got, audio) {
			t.Fatalf("unenforced denials %v, want %v", got, audio)
		}
	})

	for _, tc := range []struct {
		name   string
		policy waasv1alpha2.WorkspacePolicy
		stored map[string]string
		params map[string]string
		want   []string
	}{
		{"remote rdp, playback denied, audio on by default", noAudio, nil, nil, audio},
		{"remote rdp, playback denied, disable-audio stored", noAudio, map[string]string{"disable-audio": "true"}, nil, nil},
		{"remote rdp, playback denied, disable-audio at connect", noAudio, nil, map[string]string{"disable-audio": "true"}, nil},
		{"remote rdp, microphone denied, off by default", mixedPolicy(), nil, nil, nil},
		{"remote rdp, microphone denied, enable-audio-input", mixedPolicy(), nil, map[string]string{"enable-audio-input": "true"}, audio},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newRemoteFixture(t, users, []waasv1alpha2.WorkspacePolicy{tc.policy})
			rw, err := f.remote.Create(ctx, actor, RemoteWorkspaceInput{Name: "lab", Hostname: "10.0.0.5", Port: 3389, Protocol: "rdp", Params: tc.stored})
			if err != nil {
				t.Fatalf("create: %v", err)
			}
			res, err := f.remote.Connect(ctx, actor, rw.ID, ConnectInput{Params: tc.params})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			if got := res.Capabilities.UnenforcedDenials; !slices.Equal(got, tc.want) {
				t.Fatalf("unenforced denials %v, want %v", got, tc.want)
			}
		})
	}
}

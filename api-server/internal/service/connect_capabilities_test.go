package service

// The whole /connect capability payload per protocol: every pre-existing
// field at once, next to the token that carries the same grants. The
// per-gate cases live in connect_clipboard_test.go.

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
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
		// The template locks disable-copy on vnc; the sidebar is not vnc's,
		// nor is the kasmvnc entry's agent: no files without declaring one.
		want := granted
		want.copy, want.copyLock, want.upload = false, model.ClipboardLockParams, false
		assertConnect(t, f, res, want)
	})

	// The vnc entry declares the agent: the file grant is kept, on a
	// refreshed token too. Audio stays guacd's.
	t.Run("vnc with the agent declared", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols = tpl.Spec.Protocols[:1]
		tpl.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
		seedRunningWorkspace(t, f, "uid-1", tpl)
		// Declared, but the pod runs without the sidecar: no file right.
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		want := granted
		want.copy, want.copyLock, want.upload = false, model.ClipboardLockParams, false
		assertConnect(t, f, res, want)

		seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "waas-agent")
		if res, err = f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{}); err != nil {
			t.Fatalf("connect: %v", err)
		}
		want.upload = true
		assertConnect(t, f, res, want)
		if res, err = f.workspace.RefreshConnectionToken(ctx, actor, "uid-1", res.SessionID); err != nil {
			t.Fatalf("refresh: %v", err)
		}
		assertConnect(t, f, res, want)
	})

	// The desktops' own hostname is told with every connection, and not
	// at all without one: the portal then stays on its own origin.
	t.Run("desktops host", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		for _, host := range []string{"", "desktops.example.com"} {
			f.workspace.WithDesktopsHost(host)
			res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
			if err != nil {
				t.Fatalf("connect: %v", err)
			}
			body, _ := json.Marshal(res)
			if res.DesktopsHost != host || strings.Contains(string(body), "desktopsHost") != (host != "") {
				t.Errorf("host %q: got %s", host, body)
			}
		}
	})

	// An annex protocol's page on the portal's own origin is served only
	// once the platform accepted it; the guacd protocols never ask.
	t.Run("shared origin", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols = append(tpl.Spec.Protocols, waasv1alpha2.WorkspaceProtocol{Name: "selkies", Port: 3000})
		seedRunningWorkspace(t, f, "uid-1", tpl)
		annexes := []string{"kasmvnc", "selkies"}
		open := map[string]string{}
		for _, protocol := range annexes {
			res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: protocol})
			if err != nil {
				t.Fatalf("%s with the origin accepted: %v", protocol, err)
			}
			open[protocol] = res.SessionID
		}
		before, err := f.sessionsDB.Activity(ctx)
		if err != nil {
			t.Fatal(err)
		}

		f.workspace.WithSharedOrigin(false)
		for _, protocol := range annexes {
			_, connectErr := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: protocol})
			_, refreshErr := f.workspace.RefreshConnectionToken(ctx, actor, "uid-1", open[protocol])
			for what, err := range map[string]error{"connect": connectErr, "refresh": refreshErr} {
				if !apierror.IsConflict(err) || !strings.Contains(err.Error(), protocol) || !strings.Contains(err.Error(), "desktops.host") || !strings.Contains(err.Error(), "desktops.allowSharedOrigin") {
					t.Errorf("%s %s: want a conflict naming the protocol and both settings, got %v", protocol, what, err)
				}
			}
		}
		if after, err := f.sessionsDB.Activity(ctx); err != nil || !reflect.DeepEqual(after, before) {
			t.Errorf("a refused connect must record no session: %+v, then %+v (%v)", before, after, err)
		}
		if _, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "vnc"}); err != nil {
			t.Errorf("vnc: %v", err)
		}

		f.workspace.WithDesktopsHost("desktops.example.com")
		for _, protocol := range annexes {
			if _, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: protocol}); err != nil {
				t.Errorf("%s with a desktops host: %v", protocol, err)
			}
		}
	})

	// The origin is checked on the protocol the session ends up with, not
	// on the one asked: the workspace's default, or the fallback to it.
	t.Run("shared origin on the default protocol", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols = tpl.Spec.Protocols[1:]
		seedRunningWorkspace(t, f, "uid-1", tpl)
		ws := &waasv1alpha2.Workspace{}
		if err := f.kube.Get(ctx, client.ObjectKey{Namespace: testNS, Name: "w1"}, ws); err != nil {
			t.Fatal(err)
		}
		ws.Status.Protocol, ws.Status.Port = "kasmvnc", 6901
		ws.Status.Protocols = []waasv1alpha2.WorkspaceProtocolStatus{{Name: "kasmvnc", Port: 6901, Default: true}}
		if err := f.kube.Status().Update(ctx, ws); err != nil {
			t.Fatal(err)
		}
		for what, asked := range map[string]string{"empty": "", "no longer offered": "vnc"} {
			f.workspace.WithSharedOrigin(true)
			if res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: asked}); err != nil || res.Protocol != "kasmvnc" {
				t.Errorf("%s, origin accepted: want a kasmvnc session, got %+v (%v)", what, res, err)
			}
			f.workspace.WithSharedOrigin(false)
			if _, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: asked}); !apierror.IsConflict(err) || !strings.Contains(err.Error(), "desktops.host") {
				t.Errorf("%s: want the origin conflict, got %v", what, err)
			}
		}
	})

	// The sidecar's v0.8.0 name is kasmvnc's alone: vnc had no agent then.
	t.Run("vnc next to a v0.8.0 sidecar", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		tpl.Spec.Protocols = tpl.Spec.Protocols[:1]
		tpl.Spec.Protocols[0].Agent = &waasv1alpha2.ProtocolAgent{}
		seedRunningWorkspace(t, f, "uid-1", tpl)
		seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "kasmvnc-sidecar")
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		want := granted
		want.copy, want.copyLock, want.upload = false, model.ClipboardLockParams, false
		assertConnect(t, f, res, want)
	})

	// A desktop started by v0.8.0 keeps its sidecar under the former
	// name: files and audio stay served until it restarts.
	t.Run("kasmvnc next to a v0.8.0 sidecar", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "kasmvnc-sidecar")
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		want := granted
		want.sidebar = "true"
		assertConnect(t, f, res, want)
	})

	t.Run("kasmvnc", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		seedRunningWorkspace(t, f, "uid-1", grandfatheredTemplate())
		// The agent is on by default, but the pod runs without the sidecar
		// (started before the agent existed): neither files nor audio.
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		assertConnect(t, f, res, capsView{copy: true, pasteLock: model.ClipboardLockPolicy, sidebar: "true"})

		seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "waas-agent")
		if res, err = f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{Protocol: "kasmvnc"}); err != nil {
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
		vnc.copy, vnc.copyLock, vnc.upload = false, model.ClipboardLockParams, false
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
		seedPod(t, f.kube, "w1", corev1.PodRunning, "desktop", "waas-agent")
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
		// A remote machine has no waas-agent: no file right in the token
		// nor the capabilities, and the gateway is never pointed at it.
		want := granted
		want.upload = false
		assertConnect(t, f, res, want)
		if info, err := f.workspace.ConnectionInfo(ctx, res.SessionID); err != nil || info.Agent {
			t.Fatalf("a remote session must never be marked as served by the agent, got %+v (%v)", info, err)
		}
	})

	// Deleted before the workspace left Running: the session still opens,
	// every right is denied and no template preference is read.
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

	// The pod still serves vnc, but its locked params are no longer known.
	t.Run("running protocol removed from the template fails closed", func(t *testing.T) {
		f := newRemoteFixture(t, []model.User{{ID: "u1", Username: "alice"}}, []waasv1alpha2.WorkspacePolicy{mixedPolicy()})
		tpl := grandfatheredTemplate()
		seedRunningWorkspace(t, f, "uid-1", tpl)
		tpl.Spec.Protocols = []waasv1alpha2.WorkspaceProtocol{{Name: "rdp", Port: 3389, Default: true}}
		if err := f.kube.Update(ctx, tpl); err != nil {
			t.Fatal(err)
		}
		res, err := f.workspace.Connect(ctx, actor, "uid-1", ConnectInput{})
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		assertConnect(t, f, res, capsView{copyLock: model.ClipboardLockPolicy, pasteLock: model.ClipboardLockPolicy})
	})
}

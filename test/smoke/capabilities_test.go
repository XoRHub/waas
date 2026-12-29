package smoke

import (
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/xorhub/waas/shared/protocol"
)

// proof is how a capability of a protocol is proven to work: check or
// elsewhere, or pending. A check that proves a part only comes with a
// pending that says what is left.
type proof struct {
	// check runs against the deployment, once the protocol's own session
	// was proven.
	check func(*client, *testing.T)
	// elsewhere is the test that proves it, when a live session would
	// prove nothing more.
	elsewhere testRef
	// pending says what no test proves yet.
	pending string
}

// testRef is a test of this repository: its file, from the root, and its
// name as that file spells it.
type testRef struct{ file, name string }

var (
	portalKeyRemap       = proof{elsewhere: testRef{"frontend/src/components/DesktopPane.test.tsx", "DesktopPane key remap"}}
	portalIdleDisconnect = proof{elsewhere: testRef{"frontend/src/components/DesktopPane.test.tsx", "DesktopPane idle disconnect"}}
	guacdClipboard       = proof{pending: "a copy and a paste through a live desktop (wwt/internal/guac/clipboard_test.go covers the grant's filter only)"}
)

// proofs has one entry per capability a protocol offers (the shared
// protocol registry is the list): TestEveryCapabilityHasAProof fails on a
// missing one.
var proofs = map[string]map[protocol.CapabilityName]proof{
	"vnc": {
		protocol.Clipboard:      guacdClipboard,
		protocol.FileTransfer:   {check: checkVNCFiles},
		protocol.Audio:          {check: checkVNCAudio, pending: "sound reaching the browser (the check proves the path to the PulseAudio port only)"},
		protocol.KeyRemap:       portalKeyRemap,
		protocol.Resize:         {pending: "POST /workspaces/{id}/resize changing a live desktop's size (frontend/src/hooks/useSessionResize.test.ts covers the portal's half)"},
		protocol.UploadLimit:    {elsewhere: testRef{"wwt/internal/agent/kasmvnc_test.go", "TestUploadCappedByTheGrant"}}, // the /p/agent/ route vnc shares
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
	// The smoke test has neither a windows VM nor a remote machine to serve
	// rdp and ssh.
	"rdp": {
		protocol.Clipboard:      guacdClipboard,
		protocol.Audio:          {pending: "needs a windows template (wwt/internal/proxy/proxy_test.go, TestHandshakeCarriesTheAudioGrant covers the grant only)"},
		protocol.KeyRemap:       portalKeyRemap,
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
	"ssh": {
		protocol.Clipboard:      guacdClipboard,
		protocol.FileTransfer:   {pending: "needs a remote machine (wwt/internal/guac/files_test.go covers the grant's filter only)"},
		protocol.KeyRemap:       portalKeyRemap,
		protocol.UploadLimit:    {elsewhere: testRef{"wwt/internal/guac/files_test.go", "TestFilesUploadCap"}},
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
	"kasmvnc": {
		protocol.Clipboard:      {check: checkKasmClipboard, pending: "a copy and a paste through a live desktop (the check reads the options Xvnc runs with)"},
		protocol.FileTransfer:   {check: checkKasmFiles},
		protocol.Audio:          {check: checkKasmAudio, pending: "the browser's side (the check follows the sound between the desktop and the browser's WebSocket)"},
		protocol.KeyRemap:       {elsewhere: testRef{"frontend/src/components/viewers/wrapperPage.test.ts", "the user's key remap (KasmVNC key messages)"}},
		protocol.Resize:         {pending: "manual: the KasmVNC client resizes the desktop to its window (resize=remote, set by the portal), which needs a browser; no policy decision to check"},
		protocol.Watermark:      {check: checkKasmWatermark, pending: "the text on screen (the check reads the options Xvnc runs with)"},
		protocol.Printing:       {check: checkKasmPrinting, pending: "a print job reaching the browser (the check reads the printer toggle and Xvnc's relay)"},
		protocol.ClipboardLimit: {check: checkKasmClipboardLimit, pending: "a transfer over the limit dropped (the check reads the options Xvnc runs with)"},
		protocol.UploadLimit:    {check: checkKasmUploadLimit},
		protocol.IdleDisconnect: {elsewhere: testRef{"frontend/src/components/DesktopPane.test.tsx", "counts the input the wrapper page reports as activity"}},
	},
	// The operator's selkies driver_test.go (TestPolicyEnv) covers the env
	// it stamps, not what the image does with it.
	"selkies": {
		protocol.Clipboard:      {pending: "Selkies checks"},
		protocol.FileTransfer:   {pending: "Selkies checks"},
		protocol.Audio:          {pending: "Selkies checks"},
		protocol.Resize:         {pending: "Selkies checks"},
		protocol.Printing:       {pending: "Selkies checks"},
		protocol.IdleDisconnect: {pending: "Selkies checks"},
	},
}

// TestEveryCapabilityHasAProof needs no deployment, so CI runs it: a
// capability added to a protocol must say how it is proven, and one
// withdrawn must leave the table. A test named as a proof must exist.
func TestEveryCapabilityHasAProof(t *testing.T) {
	for name := range proofs {
		if _, known := protocol.Lookup(name); !known {
			t.Errorf("proofs lists %q, which is not a protocol", name)
		}
	}
	for _, info := range protocol.All() {
		for _, c := range info.Capabilities {
			p, listed := proofs[info.Name][c.Name]
			offered := c.State != protocol.StateUnavailable
			if listed != offered {
				t.Errorf("%s %s: offered by the protocol: %v, listed in proofs: %v", info.Name, c.Name, offered, listed)
				continue
			}
			if !listed {
				continue
			}
			if (p.elsewhere != testRef{}) == (p.check != nil || p.pending != "") {
				t.Errorf("%s %s: set either elsewhere, or check and/or pending", info.Name, c.Name)
			}
			if p.elsewhere != (testRef{}) {
				src, err := os.ReadFile("../../" + p.elsewhere.file)
				if err != nil {
					t.Errorf("%s %s: %v", info.Name, c.Name, err)
				} else if p.elsewhere.name == "" || !strings.Contains(string(src), p.elsewhere.name) {
					t.Errorf("%s %s: no test named %q in %s", info.Name, c.Name, p.elsewhere.name, p.elsewhere.file)
				}
			}
		}
	}
}

// runCapabilityChecks runs the protocol's checks, each as a
// <protocol>-<capability> subtest, and logs what they leave unproven.
func (c *client) runCapabilityChecks(t *testing.T, name string) {
	info, _ := protocol.Lookup(name)
	for _, capability := range info.Capabilities {
		p := proofs[name][capability.Name]
		if p.pending != "" {
			t.Logf("%s %s: not proven yet: %s", name, capability.Name, p.pending)
		}
		if p.check == nil {
			continue
		}
		t.Run(name+"-"+string(capability.Name), func(t *testing.T) {
			sub := *c
			sub.t = t
			p.check(&sub, t)
		})
	}
}

// Audio port path (exposeAudioPort): "the session is up" proves
// nothing about the PulseAudio port — guacd dials it separately, and
// a Service missing the port fails silently (no audio, session fine).
// So once the VNC session is live, dial <service>:4713 from the
// platform namespace: exactly guacd's path, NetworkPolicy included. It
// proves that path only, not that any sound is heard.
func checkVNCAudio(c *client, t *testing.T) {
	tpl := c.audioTemplate()
	if tpl == "" {
		t.Skip("no template exposes the audio port — seed ubuntu-firefox (hack/dev/templates-dev.yaml) to cover it")
	}
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl not in PATH — the audio port is ClusterIP-only and needs an in-cluster probe")
	}
	c.connectOnce(t, tpl, "vnc", verifyAudioPort)
}

// File transfer on vnc (protocols[].agent): the session's files are
// served by the waas-agent sidecar through wwt's /p/agent/ route, a
// path the guacd stream proves nothing about (ingress route, Service
// port, NetworkPolicy, the sidecar's credential).
func checkVNCFiles(c *client, t *testing.T) {
	tpl := c.filesTemplate()
	if tpl == "" {
		t.Skip("no vnc template declares the waas-agent — seed ubuntu-xfce (hack/dev/templates-dev.yaml) to cover it")
	}
	c.connectOnce(t, tpl, "vnc", c.verifyFiles)
}

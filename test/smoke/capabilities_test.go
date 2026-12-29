package smoke

import (
	"os/exec"
	"testing"

	"github.com/xorhub/waas/shared/protocol"
)

// proof is how a capability of a protocol is proven to work. Exactly one
// field is set.
type proof struct {
	// check runs against the deployment, once the protocol's own session
	// was proven.
	check func(*client, *testing.T)
	// elsewhere names the test that proves it, when a live session would
	// prove nothing more.
	elsewhere string
	// pending says what no test proves yet.
	pending string
}

var (
	portalKeyRemap       = proof{elsewhere: "frontend/src/components/DesktopPane.test.tsx, 'DesktopPane key remap'"}
	portalIdleDisconnect = proof{elsewhere: "frontend/src/components/DesktopPane.test.tsx, 'DesktopPane idle disconnect'"}
	guacdClipboard       = proof{pending: "a copy and a paste through a live desktop (wwt/internal/guac/clipboard_test.go covers the grant's filter only)"}
)

// proofs has one entry per capability a protocol offers (the shared
// protocol registry is the list): TestEveryCapabilityHasAProof fails on a
// missing one.
var proofs = map[string]map[protocol.CapabilityName]proof{
	"vnc": {
		protocol.Clipboard:      guacdClipboard,
		protocol.FileTransfer:   {check: checkVNCFiles},
		protocol.Audio:          {check: checkVNCAudio},
		protocol.KeyRemap:       portalKeyRemap,
		protocol.Resize:         {pending: "POST /workspaces/{id}/resize changing a live desktop's size (frontend/src/hooks/useSessionResize.test.ts covers the portal's half)"},
		protocol.UploadLimit:    {elsewhere: "wwt/internal/agent/kasmvnc_test.go, TestUploadCappedByTheGrant (the /p/agent/ route vnc shares)"},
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
		protocol.UploadLimit:    {elsewhere: "wwt/internal/guac/files_test.go, TestFilesUploadCap"},
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
	"kasmvnc": {
		protocol.Clipboard:      {pending: "KasmVNC checks"},
		protocol.FileTransfer:   {pending: "KasmVNC checks"},
		protocol.Audio:          {pending: "KasmVNC checks"},
		protocol.KeyRemap:       {elsewhere: "frontend/src/components/viewers/wrapperPage.test.ts, \"the user's key remap (KasmVNC key messages)\""},
		protocol.Resize:         {pending: "KasmVNC checks"},
		protocol.Watermark:      {pending: "KasmVNC checks"},
		protocol.Printing:       {pending: "KasmVNC checks"},
		protocol.ClipboardLimit: {pending: "KasmVNC checks"},
		protocol.UploadLimit:    {pending: "KasmVNC checks"},
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
	// The operator's selkies driver_test.go (TestPolicyEnv) covers the env
	// it stamps, not what the image does with it.
	"selkies": {
		protocol.Clipboard:      {pending: "Selkies checks"},
		protocol.FileTransfer:   {pending: "Selkies checks"},
		protocol.Audio:          {pending: "Selkies checks"},
		protocol.Resize:         {pending: "Selkies checks"},
		protocol.Printing:       {pending: "Selkies checks"},
		protocol.IdleDisconnect: portalIdleDisconnect,
	},
}

// TestEveryCapabilityHasAProof needs no deployment, so CI runs it: a
// capability added to a protocol must say how it is proven, and one
// withdrawn must leave the table.
func TestEveryCapabilityHasAProof(t *testing.T) {
	for _, info := range protocol.All() {
		for _, c := range info.Capabilities {
			p, listed := proofs[info.Name][c.Name]
			offered := c.State != protocol.StateUnavailable
			if listed != offered {
				t.Errorf("%s %s: offered by the protocol: %v, listed in proofs: %v", info.Name, c.Name, offered, listed)
				continue
			}
			set := 0
			for _, isSet := range []bool{p.check != nil, p.elsewhere != "", p.pending != ""} {
				if isSet {
					set++
				}
			}
			if listed && set != 1 {
				t.Errorf("%s %s: set exactly one of check, elsewhere and pending", info.Name, c.Name)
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
// platform namespace: exactly guacd's path, NetworkPolicy included.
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

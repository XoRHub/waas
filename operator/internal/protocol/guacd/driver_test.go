package guacd

import (
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/protocoltest"
)

func template(os waasv1alpha1.OSType, protocols ...waasv1alpha1.WorkspaceProtocol) *waasv1alpha1.WorkspaceTemplate {
	return &waasv1alpha1.WorkspaceTemplate{Spec: waasv1alpha1.WorkspaceTemplateSpec{OS: os, Protocols: protocols}}
}

var (
	vnc  = waasv1alpha1.WorkspaceProtocol{Name: "vnc", Port: 5901, Default: true}
	rdp  = waasv1alpha1.WorkspaceProtocol{Name: "rdp", Port: 3389}
	kasm = waasv1alpha1.WorkspaceProtocol{Name: "kasmvnc", Port: 6901}
)

func workspace() *waasv1alpha1.Workspace {
	ws := &waasv1alpha1.Workspace{}
	ws.Name = "marc"
	return ws
}

func input(tpl *waasv1alpha1.WorkspaceTemplate) protocol.BuildInput {
	return protocol.BuildInput{
		Workspace:    workspace(),
		Template:     tpl,
		WorkloadName: "ws-marc",
		Mounts:       []corev1.VolumeMount{{Name: protocol.HomeVolumeName, MountPath: "/home/waas_user"}},
	}
}

func TestConformance(t *testing.T) {
	legacy := template(waasv1alpha1.OSLinux) // no protocols block: vnc is synthesized
	protocoltest.Conformance(t, New("vnc"), input(template(waasv1alpha1.OSLinux, vnc)), input(template(waasv1alpha1.OSLinux, vnc, rdp)), input(legacy))
	protocoltest.Conformance(t, New("rdp"), input(template(waasv1alpha1.OSLinux, vnc, rdp)), input(template(waasv1alpha1.OSWindows)))
}

// Each instance serves its own name, read from the EFFECTIVE protocols:
// a legacy template with no protocols block is a vnc (linux) or an rdp
// (windows) one.
func TestEnabled(t *testing.T) {
	for name, tc := range map[string]struct {
		tpl      *waasv1alpha1.WorkspaceTemplate
		vnc, rdp bool
	}{
		"vnc":            {template(waasv1alpha1.OSLinux, vnc), true, false},
		"vnc+rdp":        {template(waasv1alpha1.OSLinux, vnc, rdp), true, true},
		"legacy linux":   {template(waasv1alpha1.OSLinux), true, false},
		"legacy windows": {template(waasv1alpha1.OSWindows), false, true},
		"kasmvnc":        {template(waasv1alpha1.OSLinux, kasm), false, false},
	} {
		if got := New("vnc").Enabled(tc.tpl); got != tc.vnc {
			t.Errorf("%s: vnc Enabled = %v", name, got)
		}
		if got := New("rdp").Enabled(tc.tpl); got != tc.rdp {
			t.Errorf("%s: rdp Enabled = %v", name, got)
		}
	}
}

// The container has ONE session password for vnc and rdp, so both
// instances give the same answer for the whole template; the per-shape
// cases live in the controller's credentialCases.
func TestCredentialsIsTheSameForBothInstances(t *testing.T) {
	withRef := func(p waasv1alpha1.WorkspaceProtocol) waasv1alpha1.WorkspaceProtocol {
		p.CredentialsSecretRef = "my-creds"
		return p
	}
	want := protocol.Credential{Generated: true, SecretName: "waas-desktop-marc", EnvName: "WAAS_DESKTOP_PASSWORD", Label: "desktop"}
	for name, tc := range map[string]struct {
		tpl       *waasv1alpha1.WorkspaceTemplate
		generated bool
	}{
		"vnc+rdp":             {template(waasv1alpha1.OSLinux, vnc, rdp), true},
		"secret ref on vnc":   {template(waasv1alpha1.OSLinux, withRef(vnc), rdp), true},
		"secret ref on both":  {template(waasv1alpha1.OSLinux, withRef(vnc), withRef(rdp)), false},
		"windows":             {template(waasv1alpha1.OSWindows, rdp), false},
		"kasmvnc only":        {template(waasv1alpha1.OSLinux, kasm), false},
		"kasmvnc+vnc (mixed)": {template(waasv1alpha1.OSLinux, kasm, vnc), true},
	} {
		want := want
		want.Generated = tc.generated
		for _, d := range []protocol.Driver{New("vnc"), New("rdp")} {
			if got := d.Credentials(workspace(), tc.tpl); got != want {
				t.Errorf("%s: %s Credentials = %+v, want %+v", name, d.Name(), got, want)
			}
		}
	}
}

// guacd connects INTO the desktop: the protocol's own port is all the
// pod needs.
func TestContributesNothing(t *testing.T) {
	d := New("vnc")
	in := input(template(waasv1alpha1.OSLinux, vnc))
	got := d.Contribute(in)
	config, err := d.RenderConfig(in.Template, protocol.PolicyDecision{})
	if !reflect.DeepEqual(got, protocol.PodContribution{}) || config != nil || err != nil ||
		d.ServicePorts(in.Workspace, in.Template) != nil || d.ManagedEnv() != nil || d.NeedsPolicy() {
		t.Fatalf("a guacd driver adds nothing: contribution %+v, config %v (%v)", got, config, err)
	}
}

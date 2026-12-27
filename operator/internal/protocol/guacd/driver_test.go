package guacd

import (
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/protocoltest"
	"github.com/xorhub/waas/shared/waasagent"
)

func template(os waasv1alpha2.OSType, protocols ...waasv1alpha2.WorkspaceProtocol) *waasv1alpha2.WorkspaceTemplate {
	return &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{OS: os, Protocols: protocols}}
}

var (
	vnc  = waasv1alpha2.WorkspaceProtocol{Name: "vnc", Port: 5901, Default: true}
	rdp  = waasv1alpha2.WorkspaceProtocol{Name: "rdp", Port: 3389}
	kasm = waasv1alpha2.WorkspaceProtocol{Name: "kasmvnc", Port: 6901}
)

func workspace() *waasv1alpha2.Workspace {
	ws := &waasv1alpha2.Workspace{}
	ws.Name = "marc"
	return ws
}

func input(tpl *waasv1alpha2.WorkspaceTemplate) protocol.BuildInput {
	return protocol.BuildInput{
		Workspace:    workspace(),
		Template:     tpl,
		WorkloadName: "ws-marc",
		Mounts:       []corev1.VolumeMount{{Name: waasv1alpha2.HomePodVolumeName, MountPath: "/home/waas_user"}},
	}
}

func TestConformance(t *testing.T) {
	protocoltest.Conformance(t, New("vnc", testAgent), input(template(waasv1alpha2.OSLinux, vnc)), input(template(waasv1alpha2.OSLinux, declared(vnc))))
	protocoltest.Conformance(t, New("rdp", protocol.AgentConfig{}), input(template(waasv1alpha2.OSLinux, vnc, rdp)), input(template(waasv1alpha2.OSWindows, rdp)))
}

// Each instance serves its own name and nothing is synthesized: a template
// declaring no protocol (stored before admission required one) enables
// neither.
func TestEnabled(t *testing.T) {
	for name, tc := range map[string]struct {
		tpl      *waasv1alpha2.WorkspaceTemplate
		vnc, rdp bool
	}{
		"vnc":            {template(waasv1alpha2.OSLinux, vnc), true, false},
		"vnc+rdp":        {template(waasv1alpha2.OSLinux, vnc, rdp), true, true},
		"rdp on windows": {template(waasv1alpha2.OSWindows, rdp), false, true},
		"no protocols":   {template(waasv1alpha2.OSWindows), false, false},
		"kasmvnc":        {template(waasv1alpha2.OSLinux, kasm), false, false},
	} {
		if got := New("vnc", protocol.AgentConfig{}).Enabled(tc.tpl); got != tc.vnc {
			t.Errorf("%s: vnc Enabled = %v", name, got)
		}
		if got := New("rdp", protocol.AgentConfig{}).Enabled(tc.tpl); got != tc.rdp {
			t.Errorf("%s: rdp Enabled = %v", name, got)
		}
	}
}

// The container has ONE session password for vnc and rdp, so both
// instances give the same answer for the whole template; the per-shape
// cases live in the controller's credentialCases.
func TestCredentialsIsTheSameForBothInstances(t *testing.T) {
	withRef := func(p waasv1alpha2.WorkspaceProtocol) waasv1alpha2.WorkspaceProtocol {
		p.CredentialsSecretRef = "my-creds"
		return p
	}
	want := protocol.Credential{Generated: true, SecretName: "waas-desktop-marc", EnvName: "WAAS_DESKTOP_PASSWORD", Label: "desktop"}
	for name, tc := range map[string]struct {
		tpl       *waasv1alpha2.WorkspaceTemplate
		generated bool
	}{
		"vnc+rdp":             {template(waasv1alpha2.OSLinux, vnc, rdp), true},
		"secret ref on vnc":   {template(waasv1alpha2.OSLinux, withRef(vnc), rdp), true},
		"secret ref on both":  {template(waasv1alpha2.OSLinux, withRef(vnc), withRef(rdp)), false},
		"windows":             {template(waasv1alpha2.OSWindows, rdp), false},
		"kasmvnc only":        {template(waasv1alpha2.OSLinux, kasm), false},
		"kasmvnc+vnc (mixed)": {template(waasv1alpha2.OSLinux, kasm, vnc), true},
	} {
		want := want
		want.Generated = tc.generated
		for _, d := range []protocol.Driver{New("vnc", protocol.AgentConfig{}), New("rdp", protocol.AgentConfig{})} {
			if got := d.Credentials(workspace(), tc.tpl); got != want {
				t.Errorf("%s: %s Credentials = %+v, want %+v", name, d.Name(), got, want)
			}
		}
	}
}

// guacd connects INTO the desktop: the protocol's own port is all the
// pod needs, whatever the operator's agent image, until the template
// declares the agent.
func TestContributesNothingUndeclared(t *testing.T) {
	d := New("vnc", testAgent)
	in := input(template(waasv1alpha2.OSLinux, vnc))
	in.Env = []corev1.EnvVar{{Name: passwordEnv, Value: "x"}}
	got := d.Contribute(in)
	config, err := d.RenderConfig(in.Template, protocol.PolicyDecision{})
	if !reflect.DeepEqual(got, protocol.PodContribution{}) || config != nil || err != nil ||
		d.ServicePorts(in.Workspace, in.Template) != nil || d.ManagedEnv() != nil || d.NeedsPolicy() {
		t.Fatalf("a guacd driver adds nothing: contribution %+v, config %v (%v)", got, config, err)
	}
}

var testAgent = protocol.AgentConfig{Image: "ghcr.io/xorhub/waas/waas-agent:test"}

func declared(p waasv1alpha2.WorkspaceProtocol) waasv1alpha2.WorkspaceProtocol {
	p.Agent = &waasv1alpha2.ProtocolAgent{}
	return p
}

// A declared agent block on vnc: ONE files-only sidecar for the desktop,
// from the vnc instance, authenticating with the desktop's own session
// password under the name the agent reads. rdp has no agent.
func TestAgentOnDeclaration(t *testing.T) {
	generated := corev1.EnvVar{Name: passwordEnv, ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{Key: "password"}}}
	tpl := template(waasv1alpha2.OSLinux, declared(vnc), declared(rdp))
	in := input(tpl)
	in.Env = []corev1.EnvVar{generated}

	if got := New("rdp", testAgent).Contribute(in); len(got.Sidecars) != 0 || New("rdp", testAgent).ServicePorts(in.Workspace, tpl) != nil {
		t.Fatalf("the rdp instance never injects the sidecar, it added %+v", got)
	}
	d := New("vnc", testAgent)
	got := d.Contribute(in)
	if len(got.Sidecars) != 1 || len(got.Volumes)+len(got.Mounts)+len(got.Env) != 0 {
		t.Fatalf("expected the sidecar alone, got %+v", got)
	}
	agent := got.Sidecars[0]
	env := map[string]corev1.EnvVar{}
	for _, e := range agent.Env {
		env[e.Name] = e
	}
	if pw := env[waasagent.EnvPassword]; !reflect.DeepEqual(pw.ValueFrom, generated.ValueFrom) || len(env) != 4 ||
		env["HOME"].Value != "/home/waas_user" || env[waasagent.EnvFilesOnly].Value != "true" {
		t.Errorf("sidecar env = %+v", agent.Env)
	}
	if len(agent.VolumeMounts) != 1 || agent.VolumeMounts[0].Name != waasv1alpha2.HomePodVolumeName || agent.VolumeMounts[0].MountPath != "/home/waas_user" {
		t.Errorf("the sidecar mounts the home alone, got %+v", agent.VolumeMounts)
	}
	if sc := agent.SecurityContext; *sc.RunAsUser != 1000 || *sc.RunAsGroup != 1000 {
		t.Errorf("the sidecar runs as the waas-core-images user, got %+v", sc)
	}
	if ports := d.ServicePorts(in.Workspace, tpl); len(ports) != 1 || ports[0].Port != waasagent.Port {
		t.Errorf("service ports = %+v", ports)
	}

	// No sidecar without the image, on a windows VM, nor when the password
	// reaches the desktop some way the sidecar cannot read.
	secretOnly := declared(vnc)
	secretOnly.CredentialsSecretRef = "my-creds"
	for name, tc := range map[string]struct {
		d   protocol.Driver
		tpl *waasv1alpha2.WorkspaceTemplate
	}{
		"no image":                   {New("vnc", protocol.AgentConfig{}), tpl},
		"windows":                    {New("vnc", testAgent), template(waasv1alpha2.OSWindows, declared(vnc))},
		"credentials Secret, no env": {New("vnc", testAgent), template(waasv1alpha2.OSLinux, secretOnly)},
	} {
		if got := tc.d.Contribute(input(tc.tpl)); len(got.Sidecars) != 0 || tc.d.ServicePorts(workspace(), tc.tpl) != nil {
			t.Errorf("%s: expected no sidecar and no port, got %+v", name, got)
		}
	}
}

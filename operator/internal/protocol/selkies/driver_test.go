package selkies

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/protocoltest"
	"github.com/xorhub/waas/operator/pkg/selkiescfg"
)

func template(mut ...func(*waasv1alpha2.WorkspaceTemplate)) *waasv1alpha2.WorkspaceTemplate {
	tpl := &waasv1alpha2.WorkspaceTemplate{Spec: waasv1alpha2.WorkspaceTemplateSpec{
		OS:        waasv1alpha2.OSLinux,
		Protocols: []waasv1alpha2.WorkspaceProtocol{{Name: "selkies", Port: 3000, Default: true}},
	}}
	for _, m := range mut {
		m(tpl)
	}
	return tpl
}

func password(tpl *waasv1alpha2.WorkspaceTemplate) {
	tpl.Spec.Env = append(tpl.Spec.Env, corev1.EnvVar{Name: selkiescfg.EnvPassword, Value: "static-pw"})
}

func secretRef(tpl *waasv1alpha2.WorkspaceTemplate) {
	tpl.Spec.Protocols[0].CredentialsSecretRef = "my-creds"
}

func workspace() *waasv1alpha2.Workspace {
	ws := &waasv1alpha2.Workspace{}
	ws.Name = "marc"
	return ws
}

func input(tpl *waasv1alpha2.WorkspaceTemplate, pol protocol.PolicyDecision) protocol.BuildInput {
	return protocol.BuildInput{
		Workspace:    workspace(),
		Template:     tpl,
		WorkloadName: "ws-marc",
		Policy:       pol,
		Env:          protocol.MergedEnv(workspace(), tpl),
		Mounts:       []corev1.VolumeMount{{Name: waasv1alpha2.HomePodVolumeName, MountPath: tpl.Spec.EffectiveHomeMountPath()}},
	}
}

var allow = protocol.PolicyDecision{ClipboardCopy: true, ClipboardPaste: true, Upload: true, Download: true, AudioPlayback: true, Microphone: true}

func TestConformance(t *testing.T) {
	withShm := input(template(), allow)
	withShm.Mounts = append(withShm.Mounts, corev1.VolumeMount{Name: "dshm", MountPath: "/dev/shm/"})
	protocoltest.Conformance(t, New(),
		input(template(), protocol.PolicyDecision{}),
		input(template(password), allow),
		input(template(secretRef), allow),
		withShm,
	)
}

func TestCatalogueIsStamped(t *testing.T) {
	protocoltest.Catalogue(t, protocolName, policyValues, New().Contribute(input(template(), allow)).Env)
}

// The owner's policy reaches Selkies as its own settings, each direction
// on its own; the zero decision (no policy resolved) closes everything.
// The clipboard and file-transfer values carry no "|locked": they are
// server policies no client setting can widen, and Selkies only knows the
// suffix on booleans. Whatever the policy, Selkies' own session sharing
// is off, and a sidebar section is hidden with the right it serves.
func TestPolicyEnv(t *testing.T) {
	for name, tc := range map[string]struct {
		policy protocol.PolicyDecision
		want   string
		// The sidebar's clipboard, files and audio sections.
		sections [3]bool
	}{
		"fail-closed zero value": {protocol.PolicyDecision{},
			"SELKIES_ENABLE_CLIPBOARD=false SELKIES_FILE_TRANSFERS=none SELKIES_AUDIO_ENABLED=false|locked SELKIES_MICROPHONE_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false|locked",
			[3]bool{}},
		"everything allowed": {allow,
			"SELKIES_ENABLE_CLIPBOARD=true SELKIES_FILE_TRANSFERS=upload,download SELKIES_AUDIO_ENABLED=true|locked SELKIES_MICROPHONE_ENABLED=true|locked SELKIES_PRINTING_ENABLED=true|locked",
			[3]bool{true, true, true}},
		// "out" is session to browser (copy), "in" browser to session (paste).
		"copy and download only": {protocol.PolicyDecision{ClipboardCopy: true, Download: true},
			"SELKIES_ENABLE_CLIPBOARD=out SELKIES_FILE_TRANSFERS=download SELKIES_AUDIO_ENABLED=false|locked SELKIES_MICROPHONE_ENABLED=false|locked SELKIES_PRINTING_ENABLED=true|locked",
			[3]bool{true, true, false}},
		"paste and upload only": {protocol.PolicyDecision{ClipboardPaste: true, Upload: true},
			"SELKIES_ENABLE_CLIPBOARD=in SELKIES_FILE_TRANSFERS=upload SELKIES_AUDIO_ENABLED=false|locked SELKIES_MICROPHONE_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false|locked",
			[3]bool{true, true, false}},
		// Selkies carries no microphone without audio.
		"microphone without playback": {protocol.PolicyDecision{Microphone: true},
			"SELKIES_ENABLE_CLIPBOARD=false SELKIES_FILE_TRANSFERS=none SELKIES_AUDIO_ENABLED=false|locked SELKIES_MICROPHONE_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false|locked",
			[3]bool{}},
		"playback only": {protocol.PolicyDecision{AudioPlayback: true},
			"SELKIES_ENABLE_CLIPBOARD=false SELKIES_FILE_TRANSFERS=none SELKIES_AUDIO_ENABLED=true|locked SELKIES_MICROPHONE_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false|locked",
			[3]bool{false, false, true}},
	} {
		want := tc.want + " SELKIES_ENABLE_SHARING=false|locked" +
			" SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD=" + locked(tc.sections[0]) +
			" SELKIES_UI_SIDEBAR_SHOW_FILES=" + locked(tc.sections[1]) +
			" SELKIES_UI_SIDEBAR_SHOW_AUDIO_SETTINGS=" + locked(tc.sections[2]) +
			" SELKIES_UI_SIDEBAR_SHOW_SHARING=false|locked"
		var got []string
		for _, e := range New().Contribute(input(template(), tc.policy)).Env {
			got = append(got, e.Name+"="+e.Value)
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%s:\n got  %s\n want %s", name, strings.Join(got, " "), want)
		}
	}
}

// Browsers outgrow the runtime's 64Mi /dev/shm; an admin mount there
// wins. Nothing else is added to the pod: no sidecar, no config file.
func TestShm(t *testing.T) {
	got := New().Contribute(input(template(), allow))
	if len(got.Volumes) != 1 || got.Volumes[0].Name != ShmVolume || got.Volumes[0].EmptyDir.SizeLimit.String() != "1Gi" ||
		got.Volumes[0].EmptyDir.Medium != corev1.StorageMediumMemory ||
		len(got.Mounts) != 1 || got.Mounts[0].Name != ShmVolume || got.Mounts[0].MountPath != "/dev/shm" {
		t.Errorf("volumes %+v, mounts %+v", got.Volumes, got.Mounts)
	}
	in := input(template(), allow)
	in.Mounts = append(in.Mounts, corev1.VolumeMount{Name: "dshm", MountPath: "/dev/shm/"})
	if got := New().Contribute(in); len(got.Volumes) != 0 || len(got.Mounts) != 0 || len(got.Sidecars) != 0 || len(got.Annotations) != 0 {
		t.Errorf("an admin /dev/shm must win and nothing else is added, got %+v", got)
	}
}

// Without a password the web endpoint is open: one is generated unless the
// template brings its own (env or credentials Secret).
func TestCredentials(t *testing.T) {
	d := New()
	got := d.Credentials(workspace(), template())
	if want := (protocol.Credential{Generated: true, SecretName: "waas-selkies-marc", EnvName: "PASSWORD", Label: "selkies"}); got != want {
		t.Errorf("Credentials() = %+v, want %+v", got, want)
	}
	for name, tpl := range map[string]*waasv1alpha2.WorkspaceTemplate{"template env": template(password), "credentialsSecretRef": template(secretRef)} {
		if d.Credentials(workspace(), tpl).Generated {
			t.Errorf("%s: an explicit source must not get a generated password", name)
		}
	}
	vnc := template(func(tpl *waasv1alpha2.WorkspaceTemplate) { tpl.Spec.Protocols[0].Name = "vnc" })
	if d.Enabled(vnc) || d.Credentials(workspace(), vnc).Generated || !d.Enabled(template()) {
		t.Error("the driver is enabled on selkies templates only")
	}
	if d.ServicePorts(workspace(), template()) != nil {
		t.Error("selkies needs no extra Service port")
	}
	if config, err := d.RenderConfig(template(), allow); config != nil || err != nil {
		t.Errorf("selkies has no config file, got %v, %v", config, err)
	}
}

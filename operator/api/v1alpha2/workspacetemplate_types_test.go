package v1alpha2

import "testing"

func TestEffectiveHomeMountPath(t *testing.T) {
	kasm := WorkspaceProtocol{Name: string(ProtocolKasmVNC), Port: 6901, Default: true}
	vnc := WorkspaceProtocol{Name: "vnc", Port: 5901}
	for name, tc := range map[string]struct {
		spec WorkspaceTemplateSpec
		want string
	}{
		"legacy linux":          {WorkspaceTemplateSpec{OS: OSLinux}, "/home/waas_user"},
		"vnc":                   {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{vnc}}, "/home/waas_user"},
		"kasmvnc":               {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm}}, "/home/kasm-user"},
		"grandfathered kasmvnc": {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm, vnc}}, "/home/kasm-user"},
		"explicit on kasmvnc":   {WorkspaceTemplateSpec{OS: OSLinux, HomeMountPath: "/home/waas_user", Protocols: []WorkspaceProtocol{kasm}}, "/home/waas_user"},
		"explicit on vnc":       {WorkspaceTemplateSpec{OS: OSLinux, HomeMountPath: "/data", Protocols: []WorkspaceProtocol{vnc}}, "/data"},
	} {
		if got := tc.spec.EffectiveHomeMountPath(); got != tc.want {
			t.Errorf("%s: EffectiveHomeMountPath() = %q, want %q", name, got, tc.want)
		}
	}
}

package catalog

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
)

func TestParseFull(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
    os: linux
    app: ubuntu-xfce
    version: "1.1.0"
    icon: linux
    displayName: "Ubuntu 24.04 — XFCE"
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def
    os: linux
    app: firefox
    version: "1.0.0"
    icon: firefox
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if len(f.Images) != 2 {
		t.Fatalf("images = %d, want 2", len(f.Images))
	}
	first := f.Images[0]
	if first.DisplayName != "Ubuntu 24.04 — XFCE" || first.App != "ubuntu-xfce" || first.Version != "1.1.0" {
		t.Errorf("first entry mismatch: %+v", first)
	}
	if f.Images[1].DisplayName != "" {
		t.Errorf("absent displayName should stay zero, got %q", f.Images[1].DisplayName)
	}
}

func TestParseOptionalFieldsAbsent(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: docker.io/kasmweb/terminal:1.19.0
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	e := f.Images[0]
	if e.OS != "" || e.App != "" || e.Version != "" || e.Icon != "" || e.DisplayName != "" {
		t.Errorf("optional fields should be zero values: %+v", e)
	}
	if e.Profile != "" || e.Recommended != nil || e.KasmVNC != nil {
		t.Errorf("profile/recommended/kasmvnc should be zero values: %+v", e)
	}
	if e.Architectures != nil {
		t.Errorf("absent architectures should stay nil: %+v", e)
	}
}

func TestParseArchitectures(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:def
    architectures: [amd64]
  - image: ghcr.io/xorhub/waas-workspace-images/terminal:1.2.0@sha256:abc
    architectures: [amd64, arm64]
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got := f.Images[0].Architectures; len(got) != 1 || got[0] != "amd64" {
		t.Errorf("architectures = %v, want [amd64]", got)
	}
	if got := f.Images[1].Architectures; len(got) != 2 {
		t.Errorf("architectures = %v, want [amd64 arm64]", got)
	}
}

func TestParseRecommendation(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-xfce:1.1.0@sha256:abc
    profile: hardened
    recommended:
      podSecurityContext:
        runAsUser: 1000
        runAsNonRoot: true
      securityContext:
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      volumes:
        - name: tmp
          mountPath: /tmp
        - name: run
          mountPath: /run
          readOnly: true
      env:
        - name: WAAS_AUDIO_ENABLED
          description: "Enable the PulseAudio sidecar"
          protocols: [vnc]
          default: "0"
          requires: [WAAS_AUDIO_SINK]
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	e := f.Images[0]
	if e.Profile != "hardened" {
		t.Errorf("profile = %q, want hardened", e.Profile)
	}
	if e.Recommended == nil {
		t.Fatal("recommended = nil, want populated")
	}
	psc := e.Recommended.PodSecurityContext
	if psc == nil || psc.RunAsUser == nil || *psc.RunAsUser != 1000 || psc.RunAsNonRoot == nil || !*psc.RunAsNonRoot {
		t.Errorf("podSecurityContext mismatch: %+v", psc)
	}
	sc := e.Recommended.SecurityContext
	if sc == nil || sc.ReadOnlyRootFilesystem == nil || !*sc.ReadOnlyRootFilesystem {
		t.Errorf("securityContext.readOnlyRootFilesystem mismatch: %+v", sc)
	}
	if sc.Capabilities == nil || len(sc.Capabilities.Drop) != 1 || sc.Capabilities.Drop[0] != corev1.Capability("ALL") {
		t.Errorf("securityContext.capabilities.drop mismatch: %+v", sc.Capabilities)
	}
	if len(e.Recommended.Volumes) != 2 || e.Recommended.Volumes[0] != (RecommendedVolume{Name: "tmp", MountPath: "/tmp"}) {
		t.Errorf("volumes mismatch: %+v", e.Recommended.Volumes)
	}
	if len(e.Recommended.Env) != 1 {
		t.Fatalf("env = %d entries, want 1", len(e.Recommended.Env))
	}
	env := e.Recommended.Env[0]
	if env.Name != "WAAS_AUDIO_ENABLED" || len(env.Protocols) != 1 || env.Protocols[0] != "vnc" || len(env.Requires) != 1 || env.Requires[0] != "WAAS_AUDIO_SINK" {
		t.Errorf("env hint mismatch: %+v", env)
	}
}

func TestParseKasmVNC(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: docker.io/kasmweb/terminal:1.19.0
    kasmvnc:
      version: "1.5.1"
      defaults: |
        ---
        desktop:
          resolution:
            width: 1024
        # Mouse, trackpad, etc.
        pointer:
          game_mode: false
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	k := f.Images[0].KasmVNC
	if k == nil || k.Version != "1.5.1" {
		t.Fatalf("kasmvnc = %+v, want version 1.5.1", k)
	}
	// Verbatim, comments included: the form shows them as hints.
	if !strings.HasPrefix(k.Defaults, "---\ndesktop:\n") || !strings.Contains(k.Defaults, "# Mouse, trackpad, etc.\n") {
		t.Errorf("defaults not carried verbatim: %q", k.Defaults)
	}
}

func TestParseUnknownAPIVersion(t *testing.T) {
	_, err := Parse([]byte("apiVersion: waas.xorhub.io/catalog/v2\nimages: []\n"))
	if err == nil || !strings.Contains(err.Error(), "unsupported catalog apiVersion") {
		t.Fatalf("want unsupported-apiVersion error, got %v", err)
	}
}

func TestParseMalformedYAML(t *testing.T) {
	_, err := Parse([]byte("{images: ["))
	if err == nil {
		t.Fatal("want parse error on malformed YAML")
	}
}

// A versioned catalog.json (JSON is YAML) with fields this parser does
// not know yet: additive-only contract, unknown fields are ignored.
func TestParseVersions(t *testing.T) {
	f, err := Parse([]byte(`{
  "apiVersion": "waas.xorhub.io/catalog/v1",
  "name": "XorHub workspace images",
  "homepage": "https://example.org/catalog",
  "updated": "2026-12-24T10:00:00Z",
  "futureTopLevel": {"x": 1},
  "images": [{
    "image": "ghcr.io/xorhub/waas-workspace-images/firefox:1.1.0@sha256:bbb",
    "app": "firefox",
    "version": "1.1.0",
    "categories": ["browser"],
    "protocols": ["vnc", "rdp"],
    "futureEntryField": true,
    "versions": [
      {"version": "1.2.0-rc1", "image": "ghcr.io/xorhub/waas-workspace-images/firefox:1.2.0-rc1@sha256:ccc",
       "digest": "sha256:ccc", "waas": ">=0.9", "channel": "edge", "releasedAt": "2026-12-20",
       "architectures": ["amd64"], "futureVersionField": "y"},
      {"version": "1.1.0", "image": "ghcr.io/xorhub/waas-workspace-images/firefox:1.1.0@sha256:bbb",
       "waas": ">=0.8 <1.0", "channel": "stable"},
      {"version": "1.0.0", "image": "ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:aaa",
       "deprecated": true}
    ]
  }]
}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if f.Name != "XorHub workspace images" || f.Homepage != "https://example.org/catalog" || f.Updated != "2026-12-24T10:00:00Z" {
		t.Errorf("file metadata mismatch: %+v", f)
	}
	e := f.Images[0]
	if len(e.Categories) != 1 || e.Categories[0] != "browser" || len(e.Protocols) != 2 {
		t.Errorf("categories/protocols mismatch: %+v", e)
	}
	if len(e.Versions) != 3 {
		t.Fatalf("versions = %d, want 3", len(e.Versions))
	}
	edge := e.Versions[0]
	if edge.Version != "1.2.0-rc1" || edge.Digest != "sha256:ccc" || edge.Waas != ">=0.9" || edge.Channel != "edge" ||
		edge.ReleasedAt != "2026-12-20" || edge.Deprecated || len(edge.Architectures) != 1 || edge.Architectures[0] != "amd64" {
		t.Errorf("edge version mismatch: %+v", edge)
	}
	if e.Versions[1].Image != e.Image {
		t.Errorf("default version should carry the entry image: %+v", e.Versions[1])
	}
	if !e.Versions[2].Deprecated || e.Versions[2].Waas != "" {
		t.Errorf("deprecated version mismatch: %+v", e.Versions[2])
	}
}

// A pre-versions manifest parses exactly as before: the new optional
// fields are all zero values.
func TestParseWithoutVersionsUnchanged(t *testing.T) {
	f, err := Parse([]byte(`
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: docker.io/kasmweb/terminal:1.19.0
    version: "1.19.0"
`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if f.Name != "" || f.Homepage != "" || f.Updated != "" {
		t.Errorf("file metadata should be zero values: %+v", f)
	}
	e := f.Images[0]
	if e.Image != "docker.io/kasmweb/terminal:1.19.0" || e.Version != "1.19.0" {
		t.Errorf("entry mismatch: %+v", e)
	}
	if e.Versions != nil || e.Categories != nil || e.Protocols != nil {
		t.Errorf("versions/categories/protocols should stay nil: %+v", e)
	}
}

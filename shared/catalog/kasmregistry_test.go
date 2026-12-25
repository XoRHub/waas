package catalog

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

const kasmListURL = "https://registry.kasmweb.com/1.1/list.json"

// kasmFixture is a real registry listing reduced to four workspaces, in
// this order: Alpine 3.19 (dropped after 1.18, so absent from the
// default 1.19 channel), Terminal, AlmaLinux 8, and Blender (declared
// on kcr.kasmweb.com: a bare kasmweb/blender since 1.18, a
// kcr.kasmweb.com/kasmweb/blender reference before).
func kasmFixture(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/kasm-list.json")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func entryImages(f *File) []string {
	out := make([]string, 0, len(f.Images))
	for _, e := range f.Images {
		out = append(out, e.Image)
	}
	return out
}

func TestParseKasmRegistryDefaultChannel(t *testing.T) {
	f, err := ParseKasmRegistry(kasmFixture(t), "", kasmListURL)
	if err != nil {
		t.Fatalf("ParseKasmRegistry: %v", err)
	}
	if f.APIVersion != APIVersion {
		t.Errorf("apiVersion = %q", f.APIVersion)
	}
	// Sorted by image (the listing has Terminal first), without the
	// workspace that lacks the channel. Blender's bare repository is on
	// Docker Hub whatever docker_registry it declares.
	want := []string{
		"docker.io/kasmweb/almalinux-8-desktop:1.19.0-rolling-weekly",
		"docker.io/kasmweb/blender:1.19.0-rolling-weekly",
		"docker.io/kasmweb/terminal:1.19.0-rolling-weekly",
	}
	if got := entryImages(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("images = %v, want %v", got, want)
	}

	term := f.Images[2]
	if term.OS != "linux" || term.App != "terminal" || term.DisplayName != "Terminal" ||
		term.Version != "1.19.0-rolling-weekly" || term.Description == "" {
		t.Errorf("terminal entry mismatch: %+v", term)
	}
	if !reflect.DeepEqual(term.Architectures, []string{"amd64", "arm64"}) {
		t.Errorf("architectures = %v", term.Architectures)
	}
	if term.Icon != "https://registry.kasmweb.com/1.1/icons/terminal.png" {
		t.Errorf("icon = %q", term.Icon)
	}
	if term.Profile != "" || term.Recommended != nil || term.KasmVNC != nil {
		t.Errorf("the registry has no hints to map: %+v", term)
	}
	wantVersions := []Version{
		{Version: "1.19.0-rolling-weekly", Image: "docker.io/kasmweb/terminal:1.19.0-rolling-weekly"},
		{Version: "1.19.0", Image: "docker.io/kasmweb/terminal:1.19.0"},
	}
	if !reflect.DeepEqual(term.Versions, wantVersions) {
		t.Errorf("versions = %+v, want %+v", term.Versions, wantVersions)
	}

	again, err := ParseKasmRegistry(kasmFixture(t), "", kasmListURL)
	if err != nil || !reflect.DeepEqual(f, again) {
		t.Errorf("two parses of one listing must be identical (err %v)", err)
	}
}

func TestParseKasmRegistryExplicitChannel(t *testing.T) {
	// 1.17.0-rolling-weekly is published by both the 1.16.x and the
	// 1.17.0 compatibility entries: the newest one wins, so the release
	// listed next to it is 1.17.0, not 1.16.1. Blender's newest entry on
	// that channel names kcr.kasmweb.com in its repository: skipped.
	f, err := ParseKasmRegistry(kasmFixture(t), "1.17.0-rolling-weekly", kasmListURL)
	if err != nil {
		t.Fatalf("ParseKasmRegistry: %v", err)
	}
	want := []string{
		"docker.io/kasmweb/almalinux-8-desktop:1.17.0-rolling-weekly",
		"docker.io/kasmweb/alpine-319-desktop:1.17.0-rolling-weekly",
		"docker.io/kasmweb/terminal:1.17.0-rolling-weekly",
	}
	if got := entryImages(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("images = %v, want %v", got, want)
	}
	if v := f.Images[2].Versions; len(v) != 2 || v[1].Image != "docker.io/kasmweb/terminal:1.17.0" || v[1].Waas != "" {
		t.Errorf("versions = %+v", v)
	}
}

func TestParseKasmRegistryChannelWithoutRelease(t *testing.T) {
	f, err := ParseKasmRegistry(kasmFixture(t), "develop", kasmListURL)
	if err != nil {
		t.Fatalf("ParseKasmRegistry: %v", err)
	}
	// develop rolls from no release, so no entry lists one — not even
	// Alpine, whose newest entry publishing develop (1.18.x) has 1.18.0.
	if alpine := f.Images[1]; alpine.Image != "docker.io/kasmweb/alpine-319-desktop:develop" || alpine.Versions != nil {
		t.Errorf("alpine = %+v", alpine)
	}
	// A channel that is itself a release needs no second version.
	f, err = ParseKasmRegistry(kasmFixture(t), "1.19.0", kasmListURL)
	if err != nil {
		t.Fatalf("ParseKasmRegistry: %v", err)
	}
	if e := f.Images[0]; e.Version != "1.19.0" || e.Versions != nil {
		t.Errorf("release channel entry = %+v", e)
	}
}

func TestParseKasmRegistryErrors(t *testing.T) {
	cases := map[string]struct {
		data, channel, want string
	}{
		"unknown channel":    {string(kasmFixture(t)), "9.9.9", `channel "9.9.9" is not published`},
		"not json":           {"<html>", "", "parsing kasm registry listing"},
		"no default channel": {`{"channels":["develop"]}`, "", "no default_channel"},
		"illegal channel":    {`{"channels":["a b"],"default_channel":"a b"}`, "", "is not published"},
		"nothing matches":    {`{"channels":["develop"],"workspaces":[]}`, "develop", "no kasm registry workspace publishes"},
	}
	for name, tc := range cases {
		if _, err := ParseKasmRegistry([]byte(tc.data), tc.channel, kasmListURL); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", name, err, tc.want)
		}
	}
}

func TestParseKasmRegistrySkipsMalformedWorkspaces(t *testing.T) {
	ws := func(registry, image string) string {
		return `{"friendly_name":"X","docker_registry":"` + registry + `","compatibility":[{"image":"` + image + `","available_tags":["develop"]}]}`
	}
	data := `{"channels":["develop"],"default_channel":"develop","workspaces":[
		42,
		{"friendly_name":7},
		{"friendly_name":"no compatibility"},
		` + ws("", "Kasm Web/evil:develop") + `,
		` + ws("", "kasmweb/evil@sha256:develop") + `,
		` + ws("https://kcr.kasmweb.com/v1/", "kcr.kasmweb.com/kasmweb/elsewhere:develop") + `,
		` + ws("", "localhost:5000/kasmweb/elsewhere:develop") + `,
		` + ws("https://kcr.kasmweb.com/v1/", "kasmweb/bare:develop") + `,
		` + ws("", "kasmweb/"+strings.Repeat("a", 256)+":develop") + `,
		` + ws("", "kasmweb/untagged") + `,
		` + ws("", "kasmweb/good:develop") + `,
		{"friendly_name":"Duplicate","compatibility":[{"image":"kasmweb/good:1.0.0","available_tags":["develop"]}]}
	]}`
	f, err := ParseKasmRegistry([]byte(data), "", kasmListURL)
	if err != nil {
		t.Fatalf("ParseKasmRegistry: %v", err)
	}
	want := []string{"docker.io/kasmweb/bare:develop", "docker.io/kasmweb/good:develop", "docker.io/kasmweb/untagged:develop"}
	if got := entryImages(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("images = %v, want %v", got, want)
	}
	// Two workspaces yielding one image: the first in the listing wins.
	if f.Images[1].DisplayName != "X" {
		t.Errorf("duplicate image kept the wrong workspace: %+v", f.Images[1])
	}
}

func TestParseKasmRegistryIcons(t *testing.T) {
	const mirror = "https://mirror.example/kasm/list.json"
	cases := map[string]struct{ listURL, src, want string }{
		"mirror":              {mirror, "a.svg", "https://mirror.example/kasm/icons/a.svg"},
		"escaped":             {mirror, "a b?#%2e.png", "https://mirror.example/kasm/icons/a%20b%3F%23%252e.png"},
		"credentials dropped": {"https://u:p@mirror.example/list.json?t=1", "a.svg", "https://mirror.example/icons/a.svg"},
		"http listing":        {"http://mirror.example/list.json", "a.svg", ""},
		"empty":               {mirror, "", ""},
		"slash":               {mirror, "x/a.svg", ""},
		"backslash":           {mirror, `x\\a.svg`, ""},
		"dot":                 {mirror, ".", ""},
		"dot dot":             {mirror, "..", ""},
		"absolute URL":        {mirror, "https://evil.example/a.svg", ""},
		"too long":            {mirror, strings.Repeat("a", maxIconURL), ""},
	}
	for name, tc := range cases {
		data := `{"channels":["develop"],"workspaces":[{"image_src":"` + tc.src +
			`","compatibility":[{"image":"kasmweb/a","available_tags":["develop"]}]}]}`
		f, err := ParseKasmRegistry([]byte(data), "develop", tc.listURL)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := f.Images[0].Icon; got != tc.want {
			t.Errorf("%s: icon = %q, want %q", name, got, tc.want)
		}
	}
}

package catalog

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// linuxserverFixture is a real api/v1/images?include_config=true listing
// reduced to webtop (22 tags), hedgedoc (port 3000 only), firefox and
// sonarr (neither port), followed by hand-made firefox copies: olddesk
// (deprecated), betadesk (unstable), "Bad Name!", noconfig (no config
// block) and devonly (only a `dev` tag, an http logo, an riscv64 arch).
func linuxserverFixture(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/linuxserver-images.json")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestParseLinuxserverRegistryDefaultTag(t *testing.T) {
	f, err := ParseLinuxserverRegistry(linuxserverFixture(t), "")
	if err != nil {
		t.Fatalf("ParseLinuxserverRegistry: %v", err)
	}
	// Only the stable 3000+3001 images publishing `latest`, sorted.
	want := []string{"lscr.io/linuxserver/firefox:latest", "lscr.io/linuxserver/webtop:latest"}
	if got := entryImages(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("images = %v, want %v", got, want)
	}

	ff := f.Images[0]
	if ff.OS != "linux" || ff.App != "firefox" || ff.DisplayName != "Firefox" || ff.Version != "latest" ||
		ff.Description == "" || ff.Versions != nil {
		t.Errorf("firefox entry mismatch: %+v", ff)
	}
	if !strings.HasPrefix(ff.Icon, "https://raw.githubusercontent.com/") {
		t.Errorf("icon = %q", ff.Icon)
	}
	if !reflect.DeepEqual(ff.Architectures, []string{"amd64", "arm64"}) ||
		!reflect.DeepEqual(ff.Categories, []string{"web browser"}) ||
		!reflect.DeepEqual(ff.Protocols, []string{"selkies"}) {
		t.Errorf("firefox lists mismatch: %+v", ff)
	}
	// PUID/PGID/TZ are baseimage noise: only the image's own var is kept.
	if ff.Recommended == nil || len(ff.Recommended.Env) != 1 || ff.Recommended.Env[0].Name != "FIREFOX_CLI" ||
		ff.Recommended.Env[0].Default != "" || ff.Recommended.Env[0].Description == "" {
		t.Errorf("firefox env hints = %+v", ff.Recommended)
	}
	if f.Images[1].Recommended != nil {
		t.Errorf("webtop has no env var of its own: %+v", f.Images[1].Recommended)
	}

	again, err := ParseLinuxserverRegistry(linuxserverFixture(t), "")
	if err != nil || !reflect.DeepEqual(f, again) {
		t.Errorf("two parses of one listing must be identical (err %v)", err)
	}
}

func TestParseLinuxserverRegistryExplicitTag(t *testing.T) {
	f, err := ParseLinuxserverRegistry(linuxserverFixture(t), "ubuntu-xfce")
	if err != nil {
		t.Fatalf("ParseLinuxserverRegistry: %v", err)
	}
	if got := entryImages(f); !reflect.DeepEqual(got, []string{"lscr.io/linuxserver/webtop:ubuntu-xfce"}) {
		t.Fatalf("images = %v", got)
	}
	// devonly: an http logo is dropped, an unknown arch too.
	f, err = ParseLinuxserverRegistry(linuxserverFixture(t), "dev")
	if err != nil {
		t.Fatalf("ParseLinuxserverRegistry: %v", err)
	}
	want := []string{"lscr.io/linuxserver/devonly:dev", "lscr.io/linuxserver/webtop:dev"}
	if got := entryImages(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("images = %v, want %v", got, want)
	}
	if dev := f.Images[0]; dev.Icon != "" || !reflect.DeepEqual(dev.Architectures, []string{"amd64"}) {
		t.Errorf("devonly = %+v", dev)
	}
}

func TestParseLinuxserverRegistryErrors(t *testing.T) {
	cases := map[string]struct {
		data, tag, want string
	}{
		"not json":                             {"<html>", "", "parsing linuxserver registry listing"},
		"illegal tag":                          {string(linuxserverFixture(t)), "a b", "not a legal image tag"},
		"no such tag":                          {string(linuxserverFixture(t)), "9.9.9", `publishing tag "9.9.9"`},
		"empty listing":                        {`{"data":{"repositories":{"linuxserver":[]}}}`, "", "no linuxserver registry image"},
		"without config":                       {`{"data":{"repositories":{"linuxserver":[{"name":"webtop","stable":true,"tags":[{"tag":"latest"}]}]}}}`, "", "use include_config=true"},
		"web app only":                         {`{"data":{"repositories":{"linuxserver":[{"name":"hedgedoc","stable":true,"tags":[{"tag":"latest"}],"config":{"ports":[{"internal":"3000"}]}}]}}}`, "", "no linuxserver registry image"},
		"ports all unparsable, config present": {`{"data":{"repositories":{"linuxserver":[{"name":"x","stable":true,"tags":[{"tag":"latest"}],"config":{"ports":[42,"a",{"internal":[]}]}}]}}}`, "", "no linuxserver registry image"},
		"malformed image":                      {`{"data":{"repositories":{"linuxserver":[42,{"name":"sonarr","config":{}}]}}}`, "", "no linuxserver registry image"},
	}
	for name, tc := range cases {
		if _, err := ParseLinuxserverRegistry([]byte(tc.data), tc.tag); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", name, err, tc.want)
		}
	}
}

func TestLinuxserverEnvBounds(t *testing.T) {
	vars := []string{`{"name":"TZ","value":"Etc/UTC"}`, `{"name":"BAD NAME"}`, `{"name":"BIG","desc":"` + strings.Repeat("x", 1025) + `"}`,
		`42`, `{"name":"NUM","value":5}`}
	for range 40 {
		vars = append(vars, `{"name":"OK","value":"1"}`)
	}
	var img linuxserverImage
	if err := json.Unmarshal([]byte(`{"config":{"env_vars":[`+strings.Join(vars, ",")+`]}}`), &img); err != nil {
		t.Fatal(err)
	}
	// BIG (1 KB+ description) and the non-object entry are dropped; a
	// numeric value does not matter, values are not read.
	if env := linuxserverEnv(&img); len(env) != 32 || env[0].Name != "NUM" || env[1].Name != "OK" {
		t.Errorf("env = %d hints, first %+v", len(env), env[:2])
	}
}

func lsListing(images ...string) []byte {
	return []byte(`{"data":{"repositories":{"linuxserver":[` + strings.Join(images, ",") + `]}}}`)
}

func lsImage(name, ports, extra string) string {
	return `{"name":"` + name + `","stable":true,"tags":[{"tag":"latest"}],` + extra + `"config":{"ports":` + ports + `}}`
}

func TestParseLinuxserverRegistryTolerantTypes(t *testing.T) {
	// Numeric ports, a numeric env value and a non-object env entry:
	// the image is still selected.
	img := lsImage("numeric", `[{"internal":3000},{"internal":"3001"}]`, "") // ports as number and string
	img = strings.Replace(img, `"ports"`, `"env_vars":[{"name":"A","value":1},7],"ports"`, 1)
	f, err := ParseLinuxserverRegistry(lsListing(img), "")
	if err != nil {
		t.Fatalf("ParseLinuxserverRegistry: %v", err)
	}
	if len(f.Images) != 1 || f.Images[0].Recommended == nil || len(f.Images[0].Recommended.Env) != 1 {
		t.Errorf("images = %+v", f.Images)
	}
}

func TestParseLinuxserverRegistryNameAndIconBounds(t *testing.T) {
	ports := `[{"internal":"3000"},{"internal":"3001"}]`
	long := strings.Repeat("a", 256)
	bigLogo := `"project_logo":"https://x/` + strings.Repeat("a", 2048) + `",`
	f, err := ParseLinuxserverRegistry(lsListing(
		lsImage("foo/bar", ports, ""), lsImage(long, ports, ""), lsImage("logo", ports, bigLogo)), "")
	if err != nil {
		t.Fatalf("ParseLinuxserverRegistry: %v", err)
	}
	// "foo/bar" passes repoRE but is not a single image name; the 256
	// byte name is over Docker's limit; the long icon costs the icon only.
	if got := entryImages(f); !reflect.DeepEqual(got, []string{"lscr.io/linuxserver/logo:latest"}) || f.Images[0].Icon != "" {
		t.Errorf("images = %v, entries %+v", got, f.Images)
	}
}

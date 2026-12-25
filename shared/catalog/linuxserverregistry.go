package catalog

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// linuxserverRegistry is the part of the linuxserver.io images API
// listing (api/v1/images) the adapter reads. Images stay raw so one
// malformed image is skipped instead of failing the whole listing.
type linuxserverRegistry struct {
	Data struct {
		Repositories struct {
			Linuxserver []json.RawMessage `json:"linuxserver"`
		} `json:"repositories"`
	} `json:"data"`
}

type linuxserverImage struct {
	Name          string           `json:"name"`
	Description   string           `json:"description"`
	Category      string           `json:"category"`
	Stable        bool             `json:"stable"`
	Deprecated    bool             `json:"deprecated"`
	ProjectLogo   string           `json:"project_logo"`
	Tags          []linuxserverTag `json:"tags"`
	Architectures []struct {
		Arch string `json:"arch"`
	} `json:"architectures"`
	// Only present when the listing is requested with include_config=true.
	// Ports and env vars stay raw: upstream types are not guaranteed
	// (a number where a string is documented), and one odd entry must
	// cost that entry, not the image.
	Config *struct {
		Ports   []json.RawMessage `json:"ports"`
		EnvVars []json.RawMessage `json:"env_vars"`
	} `json:"config"`
}

type linuxserverTag struct {
	Tag string `json:"tag"`
}

var (
	envNameRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	// The listing's architecture names, mapped to the catalog enum; any
	// other one is dropped.
	linuxserverArchs = map[string]string{"x86_64": "amd64", "arm64": "arm64"}
	// Env vars every linuxserver.io image documents (its baseimage's user
	// mapping and timezone): no hint about the image itself.
	linuxserverBaseEnv = []string{"PUID", "PGID", "TZ"}
)

// maxIconURL bounds the icon URL; a longer one drops the icon only.
const maxIconURL = 2048

// ParseLinuxserverRegistry converts a linuxserver.io images API listing
// into a catalog File, so the sync pipeline consumes it like any
// manifest. Every image that passes linuxserverSelkies, is stable, not
// deprecated and publishes tag ("latest" when empty) is referenced as
// lscr.io/linuxserver/<name>:<tag>; the others are skipped. The listing
// only names moving tags (the pinned `<version>-ls<N>` form is not part
// of it), so entries carry no `versions`.
//
// Without its config blocks (a url lacking include_config=true) no image
// can pass the Selkies heuristic: that is an error, not an empty
// success. The order and the result rules are registryFile's.
func ParseLinuxserverRegistry(data []byte, tag string) (*File, error) {
	var reg linuxserverRegistry
	if err := json.Unmarshal(data, &reg); err != nil {
		return nil, fmt.Errorf("parsing linuxserver registry listing: %w", err)
	}
	if tag == "" {
		tag = "latest"
	}
	if !tagRE.MatchString(tag) {
		return nil, fmt.Errorf("tag %q is not a legal image tag", tag)
	}

	var entries []Entry
	configured := false
	for _, raw := range reg.Data.Repositories.Linuxserver {
		// Independent of the image decoding below, so the include_config
		// error stays truthful when every image is otherwise unparsable.
		var probe struct {
			Config json.RawMessage `json:"config"`
		}
		if json.Unmarshal(raw, &probe) == nil {
			configured = configured || bytes.HasPrefix(bytes.TrimSpace(probe.Config), []byte("{"))
		}
		var img linuxserverImage
		if json.Unmarshal(raw, &img) != nil {
			continue
		}
		if entry, ok := linuxserverEntry(&img, tag); ok {
			entries = append(entries, entry)
		}
	}
	if !configured && len(reg.Data.Repositories.Linuxserver) > 0 {
		return nil, fmt.Errorf("the linuxserver registry listing carries no ports: use include_config=true")
	}
	return registryFile(entries, fmt.Errorf("no linuxserver registry image is a selkies desktop publishing tag %q", tag))
}

// linuxserverSelkies is a HEURISTIC: the API has no base-image field and
// lists no SELKIES_* env, so an image counts as Selkies-based when it
// publishes the Selkies baseimage's HTTP/HTTPS port pair, 3000 and 3001.
// A web app that serves on 3000 alone is not one.
func linuxserverSelkies(img *linuxserverImage) bool {
	if img.Config == nil {
		return false
	}
	var http, https bool
	for _, p := range img.Config.Ports {
		port := linuxserverPort(p)
		http = http || port == "3000"
		https = https || port == "3001"
	}
	return http && https
}

// linuxserverPort is a port entry's `internal`, whether the listing
// sends it as a JSON string or a number; "" when it is neither.
func linuxserverPort(raw json.RawMessage) string {
	var p struct {
		Internal json.RawMessage `json:"internal"`
	}
	if json.Unmarshal(raw, &p) != nil {
		return ""
	}
	return strings.Trim(string(p.Internal), `"`)
}

// linuxserverEntry maps one image, or reports false when it is not a
// stable Selkies desktop publishing tag under a legal name.
func linuxserverEntry(img *linuxserverImage, tag string) (Entry, bool) {
	if img.Deprecated || !img.Stable || !linuxserverSelkies(img) ||
		!legalRepo(img.Name) || strings.Contains(img.Name, "/") ||
		!slices.Contains(img.Tags, linuxserverTag{Tag: tag}) {
		return Entry{}, false
	}
	entry := Entry{
		Image:       "lscr.io/linuxserver/" + img.Name + ":" + tag,
		OS:          "linux",
		App:         img.Name,
		Version:     tag,
		DisplayName: linuxserverDisplayName(img.Name),
		Description: img.Description,
		Protocols:   []string{"selkies"},
	}
	if strings.HasPrefix(img.ProjectLogo, "https://") && len(img.ProjectLogo) <= maxIconURL {
		entry.Icon = img.ProjectLogo
	}
	for c := range strings.SplitSeq(img.Category, ",") {
		if c = strings.ToLower(strings.TrimSpace(c)); c != "" && !slices.Contains(entry.Categories, c) {
			entry.Categories = append(entry.Categories, c)
		}
	}
	for _, a := range img.Architectures {
		if arch, ok := linuxserverArchs[a.Arch]; ok && !slices.Contains(entry.Architectures, arch) {
			entry.Architectures = append(entry.Architectures, arch)
		}
	}
	if env := linuxserverEnv(img); len(env) > 0 {
		entry.Recommended = &Recommendation{Env: env}
	}
	return entry, true
}

// linuxserverEnv lists the image's documented env vars as prefill hints,
// minus the baseimage ones. The listing's `value` is the docker-compose
// example, not the image default, so a hint carries no Default (it is
// only offered). Bounded like any untrusted hint: an undecodable entry
// or one with an illegal name or an oversized description is dropped,
// and at most maxHints are kept.
func linuxserverEnv(img *linuxserverImage) []EnvHint {
	const maxHints, maxDesc = 32, 1024
	var out []EnvHint
	for _, raw := range img.Config.EnvVars {
		if len(out) == maxHints {
			break
		}
		var e struct{ Name, Desc string }
		if json.Unmarshal(raw, &e) != nil || !envNameRE.MatchString(e.Name) ||
			slices.Contains(linuxserverBaseEnv, e.Name) || len(e.Desc) > maxDesc {
			continue
		}
		out = append(out, EnvHint{Name: e.Name, Description: e.Desc})
	}
	return out
}

// linuxserverDisplayName title-cases a hyphenated image name
// ("visual-studio-code" -> "Visual Studio Code").
func linuxserverDisplayName(name string) string {
	words := strings.Split(name, "-")
	for i, w := range words {
		words[i] = strings.ToUpper(w[:1]) + w[1:]
	}
	return strings.Join(words, " ")
}

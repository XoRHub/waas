package catalog

import (
	"encoding/json"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
)

// kasmRegistry is the part of a Kasm workspace registry listing
// (list.json, schema 1.1) the adapter reads. Workspaces stay raw so one
// malformed workspace is skipped instead of failing the whole listing.
// The listing's `signature` is deliberately not read: nothing here
// verifies it, the transport (TLS) is the only integrity guarantee.
type kasmRegistry struct {
	Channels       []string          `json:"channels"`
	DefaultChannel string            `json:"default_channel"`
	Workspaces     []json.RawMessage `json:"workspaces"`
}

type kasmWorkspace struct {
	FriendlyName  string   `json:"friendly_name"`
	Description   string   `json:"description"`
	Architecture  []string `json:"architecture"`
	ImageSrc      string   `json:"image_src"`
	Compatibility []struct {
		Image         string   `json:"image"`
		AvailableTags []string `json:"available_tags"`
	} `json:"compatibility"`
}

// A plain release tag, as opposed to a moving one (develop,
// X.Y.Z-rolling-weekly).
var kasmReleaseRE = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

// ParseKasmRegistry converts a Kasm workspace registry listing into a
// catalog File, so the sync pipeline consumes it like any manifest.
//
// The listing names a MOVING tag per workspace and leaves the channel
// choice to its client (the server ignores any channel parameter), so
// the substitution a Kasm client does happens here: each workspace is
// referenced at `channel` — the listing's default_channel when empty —
// taken from the newest compatibility entry that publishes it; a
// workspace no entry publishes it for is skipped. Next to that default,
// an entry lists the X.Y.Z release the channel rolls from when the same
// compatibility entry publishes it, without a `waas` range: Kasm
// release numbers say nothing about WaaS versions.
//
// References are emitted under docker.io, where every bare kasmweb/<app>
// repository is published whatever docker_registry its workspace
// declares; a repository that names its own registry host is skipped.
//
// A workspace's image_src names its icon, served under icons/ next to the
// listing: listURL, where data was fetched from, so a mirror serves its
// own. The listing carries no profile, recommended or kasmvnc hint, so
// the entries have none. The order and the result rules are registryFile's.
func ParseKasmRegistry(data []byte, channel, listURL string) (*File, error) {
	base, err := url.Parse(listURL)
	if err != nil {
		return nil, fmt.Errorf("parsing kasm registry listing URL: %w", err)
	}
	var reg kasmRegistry
	if err := json.Unmarshal(data, &reg); err != nil {
		return nil, fmt.Errorf("parsing kasm registry listing: %w", err)
	}
	if channel == "" {
		channel = reg.DefaultChannel
	}
	if channel == "" {
		return nil, fmt.Errorf("kasm registry listing has no default_channel and no channel is configured")
	}
	if !slices.Contains(reg.Channels, channel) || !tagRE.MatchString(channel) {
		return nil, fmt.Errorf("channel %q is not published by the kasm registry", channel)
	}

	var entries []Entry
	for _, raw := range reg.Workspaces {
		var ws kasmWorkspace
		if json.Unmarshal(raw, &ws) != nil {
			continue
		}
		if entry, ok := kasmEntry(&ws, channel); ok {
			entry.Icon = kasmIcon(base, ws.ImageSrc)
			entries = append(entries, entry)
		}
	}
	return registryFile(entries, fmt.Errorf("no kasm registry workspace publishes channel %q", channel))
}

// kasmEntry maps one workspace, or reports false when it does not
// publish channel or names an illegal or host-qualified repository.
func kasmEntry(ws *kasmWorkspace, channel string) (Entry, bool) {
	for i := len(ws.Compatibility) - 1; i >= 0; i-- {
		compat := ws.Compatibility[i]
		if !slices.Contains(compat.AvailableTags, channel) {
			continue
		}
		repo := compat.Image
		// Cut the tag only: a colon before the last slash is a port.
		if colon := strings.LastIndex(repo, ":"); colon > strings.LastIndex(repo, "/") {
			repo = repo[:colon]
		}
		// A dotted first segment is a registry host, which a Docker Hub
		// repository never carries.
		if host, _, _ := strings.Cut(repo, "/"); !legalRepo(repo) || strings.Contains(host, ".") {
			return Entry{}, false
		}
		ref := "docker.io/" + repo + ":"
		entry := Entry{
			Image:         ref + channel,
			OS:            "linux",
			App:           path.Base(repo),
			Version:       channel,
			DisplayName:   ws.FriendlyName,
			Description:   ws.Description,
			Architectures: ws.Architecture,
		}
		if release := kasmRelease(compat.AvailableTags, channel); release != "" {
			entry.Versions = []Version{
				{Version: channel, Image: entry.Image},
				{Version: release, Image: ref + release},
			}
		}
		return entry, true
	}
	return Entry{}, false
}

// kasmIcon is the URL of the icon file names, "" when it is not a bare
// file name (the listing is untrusted).
func kasmIcon(base *url.URL, file string) string {
	if file == "" || file == "." || strings.Contains(file, "..") || strings.ContainsAny(file, `/\`) {
		return ""
	}
	icon := base.ResolveReference(&url.URL{Path: "icons/" + file})
	icon.User = nil // a mirror's credentials never reach the browser
	return boundedIcon(icon.String())
}

// kasmRelease is the release channel rolls from ("1.19.0" for
// "1.19.0-rolling-weekly") when tags lists it. Empty otherwise, or when
// channel is itself that release.
func kasmRelease(tags []string, channel string) string {
	release, _, _ := strings.Cut(channel, "-")
	if release == channel || !kasmReleaseRE.MatchString(release) || !slices.Contains(tags, release) {
		return ""
	}
	return release
}

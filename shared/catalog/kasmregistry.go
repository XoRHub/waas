package catalog

import (
	"encoding/json"
	"fmt"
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
	Compatibility []struct {
		Image         string   `json:"image"`
		AvailableTags []string `json:"available_tags"`
	} `json:"compatibility"`
}

var (
	// The listing is untrusted: only a repository and a tag that are
	// legal in an image reference are ever assembled into one.
	kasmRepoRE = regexp.MustCompile(`^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$`)
	kasmTagRE  = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
	// A plain release tag, as opposed to a moving one (develop,
	// X.Y.Z-rolling-weekly).
	kasmReleaseRE = regexp.MustCompile(`^\d+\.\d+\.\d+$`)
)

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
// The listing carries no directly usable icon and no profile,
// recommended or kasmvnc hint, so the entries have none. Their order is
// stable (sorted by image) and an image two workspaces yield is kept
// once (the first in the listing wins), so an unchanged listing never
// churns the synced rows.
func ParseKasmRegistry(data []byte, channel string) (*File, error) {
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
	if !slices.Contains(reg.Channels, channel) || !kasmTagRE.MatchString(channel) {
		return nil, fmt.Errorf("channel %q is not published by the kasm registry", channel)
	}

	file := &File{APIVersion: APIVersion}
	for _, raw := range reg.Workspaces {
		var ws kasmWorkspace
		if json.Unmarshal(raw, &ws) != nil {
			continue
		}
		entry, ok := kasmEntry(&ws, channel)
		if ok && !slices.ContainsFunc(file.Images, func(e Entry) bool { return e.Image == entry.Image }) {
			file.Images = append(file.Images, entry)
		}
	}
	if len(file.Images) == 0 {
		// An empty catalog would replace (wipe) the synced entries; a
		// listing no workspace matches is a failed sync instead.
		return nil, fmt.Errorf("no kasm registry workspace publishes channel %q", channel)
	}
	slices.SortStableFunc(file.Images, func(a, b Entry) int { return strings.Compare(a.Image, b.Image) })
	return file, nil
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
		if host, _, _ := strings.Cut(repo, "/"); !kasmRepoRE.MatchString(repo) || strings.Contains(host, ".") {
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

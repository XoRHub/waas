package service

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/xorhub/waas/api-server/internal/repository"
	"github.com/xorhub/waas/shared/catalog"
)

func TestCatalogRows(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	const (
		img10 = "ghcr.io/x/firefox:1.0.0@sha256:aaa"
		img11 = "ghcr.io/x/firefox:1.1.0@sha256:bbb"
		img12 = "ghcr.io/x/firefox:1.2.0-rc1@sha256:ccc"
	)
	// The display fields every row of one entry inherits.
	base := catalog.Entry{
		Image: img11, OS: "linux", App: "firefox", Version: "1.1.0", Icon: "firefox",
		DisplayName: "Firefox", Description: "  A browser.  ", Profile: "hardened",
		Architectures: []string{"amd64", "arm64"},
		Recommended:   &catalog.Recommendation{Env: []catalog.EnvHint{{Name: "X"}}},
		KasmVNC:       &catalog.KasmVNCInfo{Version: "1.5.1"},
	}
	inherited := func(r repository.CatalogEntry) repository.CatalogEntry {
		r.OS, r.App, r.Icon, r.DisplayName, r.Description, r.Profile = "linux", "firefox", "firefox", "Firefox", "A browser.", "hardened"
		r.Recommended = marshalHint(base.Recommended)
		// KasmVNC describes the default image only: other versions of a
		// group do not inherit it.
		if r.DefaultImage == "" || r.Image == r.DefaultImage {
			r.KasmVNC = marshalHint(base.KasmVNC)
		}
		if r.Architectures == nil {
			r.Architectures = []string{"amd64", "arm64"}
		}
		r.SyncedAt = now
		return r
	}
	withVersions := func(image string, vs ...catalog.Version) catalog.Entry {
		e := base
		e.Image, e.Versions = image, vs
		return e
	}

	noKasmVNC := func(r repository.CatalogEntry) repository.CatalogEntry {
		r.KasmVNC = nil
		return r
	}

	cases := []struct {
		name  string
		entry catalog.Entry
		want  []repository.CatalogEntry
	}{
		{
			name:  "no versions: today's single row, never grouped",
			entry: base,
			want:  []repository.CatalogEntry{inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0"})},
		},
		{
			name: "versions with the default present",
			entry: withVersions(img11,
				catalog.Version{Version: "1.2.0-rc1", Image: img12, Channel: "edge", Waas: " >=0.9 ", ReleasedAt: " 2026-12-20 "},
				catalog.Version{Version: "1.1.0", Image: img11, Channel: "stable", Waas: ">=0.8 <1.0"},
				catalog.Version{Version: "1.0.0", Image: img10, Deprecated: true},
			),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img12, Version: "1.2.0-rc1", Channel: "edge", WaasRange: ">=0.9", ReleasedAt: "2026-12-20", DefaultImage: img11}),
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", WaasRange: ">=0.8 <1.0", DefaultImage: img11}),
				inherited(repository.CatalogEntry{Image: img10, Version: "1.0.0", Channel: "stable", Deprecated: true, DefaultImage: img11}),
			},
		},
		{
			name:  "default absent from versions: synthesized from the entry",
			entry: withVersions(img11, catalog.Version{Version: "1.0.0", Image: img10}),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img10, Version: "1.0.0", Channel: "stable", DefaultImage: img11}),
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			name: "duplicate image in versions: first wins",
			entry: withVersions(img11,
				catalog.Version{Version: "1.1.0", Image: img11},
				catalog.Version{Version: "1.1.0-dup", Image: img11, Channel: "edge"},
			),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			name:  "invalid channel degrades to stable",
			entry: withVersions(img11, catalog.Version{Version: "1.1.0", Image: img11, Channel: "nightly"}),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			name: "per-version architectures override the entry's, normalized",
			entry: withVersions(img11,
				catalog.Version{Version: "1.1.0", Image: img11, Architectures: []string{"arm64", "riscv"}},
				catalog.Version{Version: "1.0.0", Image: img10, Architectures: []string{"riscv"}},
			),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11, Architectures: []string{"arm64"}}),
				// Nothing valid left in the override: the entry's list applies.
				inherited(repository.CatalogEntry{Image: img10, Version: "1.0.0", Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			name: "version with an empty image is skipped",
			entry: withVersions(img11,
				catalog.Version{Version: "0.0.1"},
				catalog.Version{Version: "1.1.0", Image: img11},
			),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			name: "waas range and releasedAt are capped",
			entry: withVersions(img11,
				catalog.Version{Version: "1.1.0", Image: img11, Waas: strings.Repeat("a", 300), ReleasedAt: strings.Repeat("9", 100)},
			),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: "1.1.0", Channel: "stable", DefaultImage: img11,
					WaasRange: strings.Repeat("a", 128), ReleasedAt: strings.Repeat("9", 32)}),
			},
		},
		{
			name:  "empty version falls back to the image reference",
			entry: withVersions(img11, catalog.Version{Image: img11}),
			want: []repository.CatalogEntry{
				inherited(repository.CatalogEntry{Image: img11, Version: img11, Channel: "stable", DefaultImage: img11}),
			},
		},
		{
			// Not groupable: no default image, so the rows carry an empty
			// DefaultImage and (being non-default) no KasmVNC hint.
			name:  "versions with an empty entry image: ungrouped rows, no synthesized default",
			entry: withVersions("", catalog.Version{Version: "1.0.0", Image: img10}),
			want: []repository.CatalogEntry{
				noKasmVNC(inherited(repository.CatalogEntry{Image: img10, Version: "1.0.0", Channel: "stable"})),
			},
		},
		{
			name:  "versions all without an image and no entry image: zero rows",
			entry: withVersions("", catalog.Version{Version: "1.0.0"}, catalog.Version{Version: "1.1.0"}),
			want:  nil,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := catalogRows(tc.entry, now, map[string]bool{})
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("catalogRows() mismatch\n got: %+v\nwant: %+v", got, tc.want)
			}
		})
	}
}

// A hostile manifest cannot multiply the entry's hints (KasmVNC
// defaults, recommended, description) by an unbounded versions list.
func TestCatalogRowsCapsVersionsPerEntry(t *testing.T) {
	e := catalog.Entry{Image: "x:default"}
	for i := range maxVersionsPerEntry + 10 {
		e.Versions = append(e.Versions, catalog.Version{Image: fmt.Sprintf("x:%d", i)})
	}
	rows := catalogRows(e, time.Now(), map[string]bool{})
	// The cap, plus the synthesized default row.
	if len(rows) != maxVersionsPerEntry+1 {
		t.Fatalf("got %d rows, want %d", len(rows), maxVersionsPerEntry+1)
	}
	if last := rows[len(rows)-1]; last.Image != "x:default" || last.DefaultImage != "x:default" {
		t.Fatalf("last row must be the synthesized default: %+v", last)
	}
}

// An image is one row per WorkspaceImage (primary key): the first entry
// producing it wins, with or without versions, instead of failing the
// whole sync on the duplicate.
func TestCatalogRowsDropsImagesSharedAcrossEntries(t *testing.T) {
	seen := map[string]bool{}
	now := time.Now()
	first := catalogRows(catalog.Entry{Image: "shared", App: "first"}, now, seen)
	plain := catalogRows(catalog.Entry{Image: "shared", App: "second"}, now, seen)
	versioned := catalogRows(catalog.Entry{Image: "own", App: "third", Versions: []catalog.Version{
		{Version: "1", Image: "shared"}, {Version: "2", Image: "own"},
	}}, now, seen)
	if len(first) != 1 || first[0].App != "first" {
		t.Fatalf("first entry must keep its row: %+v", first)
	}
	if len(plain) != 0 {
		t.Fatalf("duplicate entry must be dropped: %+v", plain)
	}
	if len(versioned) != 1 || versioned[0].Image != "own" {
		t.Fatalf("only the unshared version must remain: %+v", versioned)
	}
}

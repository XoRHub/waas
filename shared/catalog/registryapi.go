package catalog

import (
	"regexp"
	"slices"
	"strings"
)

// Shared by the registry API adapters (kasm, linuxserver).
var (
	// A registry listing is untrusted: only a repository and a tag that
	// are legal in an image reference are ever assembled into one.
	repoRE = regexp.MustCompile(`^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$`)
	tagRE  = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
)

// registryFile wraps the entries an adapter converted, in listing order,
// into a catalog File: an image two entries yield is kept once (the
// first in the listing wins) and the result is sorted by image, so an
// unchanged listing never churns the synced rows. No entry at all is
// the error none: an empty catalog would replace (wipe) the synced
// entries, a listing nothing matches is a failed sync instead.
func registryFile(entries []Entry, none error) (*File, error) {
	file := &File{APIVersion: APIVersion}
	for _, e := range entries {
		if !slices.ContainsFunc(file.Images, func(k Entry) bool { return k.Image == e.Image }) {
			file.Images = append(file.Images, e)
		}
	}
	if len(file.Images) == 0 {
		return nil, none
	}
	slices.SortStableFunc(file.Images, func(a, b Entry) int { return strings.Compare(a.Image, b.Image) })
	return file, nil
}

// maxRepoLen is Docker's limit for a repository path.
const maxRepoLen = 255

// legalRepo reports whether repo is a repository path legal in an image
// reference and short enough to be a catalog entry key.
func legalRepo(repo string) bool {
	return len(repo) <= maxRepoLen && repoRE.MatchString(repo)
}

// maxIconURL bounds the icon URL; a longer one drops the icon only.
const maxIconURL = 2048

// boundedIcon keeps an https icon URL within maxIconURL, "" otherwise.
func boundedIcon(u string) string {
	if !strings.HasPrefix(u, "https://") || len(u) > maxIconURL {
		return ""
	}
	return u
}

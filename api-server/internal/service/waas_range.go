package service

import (
	"regexp"
	"strings"

	"k8s.io/apimachinery/pkg/util/version"
)

// waasComparatorRE is one comparator of a catalog `waas` range: an
// optional operator (none means "=") and MAJOR.MINOR[.PATCH] with an
// optional leading "v".
var waasComparatorRE = regexp.MustCompile(`^(>=|>|<=|<|=)?(v?[0-9]+\.[0-9]+(?:\.[0-9]+)?)$`)

// waasCompatible evaluates a catalog version's `waas` range (see
// shared/catalog.Version.Waas) against the running platform version.
// The range is space-separated comparators that must ALL hold, e.g.
// ">=0.8 <1.0".
//
// The result is tri-state: nil means UNKNOWN — the range is empty or
// does not parse, or the platform version is empty or unparseable. It
// is a display hint about untrusted catalog content, so it never
// errors and never blocks anything.
//
// Limitation: pre-releases are not refined. Versions are compared as
// util/version "generic" versions, so a pre-release/build suffix on the
// platform version is ignored (0.9.0-rc1 counts as 0.9.0) and a range
// cannot name one.
func waasCompatible(rng, platform string) *bool {
	comparators := strings.Fields(rng)
	if len(comparators) == 0 {
		return nil
	}
	p, err := version.ParseGeneric(platform)
	if err != nil {
		return nil
	}
	ok := true
	for _, c := range comparators {
		m := waasComparatorRE.FindStringSubmatch(c)
		if m == nil {
			return nil
		}
		cmp, err := p.Compare(m[2])
		if err != nil {
			return nil
		}
		switch m[1] {
		case ">=":
			ok = ok && cmp >= 0
		case ">":
			ok = ok && cmp > 0
		case "<=":
			ok = ok && cmp <= 0
		case "<":
			ok = ok && cmp < 0
		default:
			ok = ok && cmp == 0
		}
	}
	return &ok
}

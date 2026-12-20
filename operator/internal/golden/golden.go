// Package golden compares test output with checked-in fixture files.
// Run the tests with UPDATE_GOLDEN=1 to rewrite the fixtures, then review
// the fixture diff like any other change: a golden update IS the change.
package golden

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/util/diff"
)

// Assert fails t when got differs from the fixture at path, with a
// line-oriented diff (-golden +got).
func Assert(t testing.TB, path string, got []byte) {
	t.Helper()
	if os.Getenv("UPDATE_GOLDEN") == "1" {
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatalf("creating golden dir: %v", err)
		}
		if err := os.WriteFile(path, got, 0o600); err != nil {
			t.Fatalf("writing golden %s: %v", path, err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading golden %s (UPDATE_GOLDEN=1 creates it): %v", path, err)
	}
	if !bytes.Equal(want, got) {
		t.Errorf("%s drifted (-golden +got); if intended, rerun with UPDATE_GOLDEN=1 and review the fixture diff:\n%s",
			path, diff.Diff(strings.Split(string(want), "\n"), strings.Split(string(got), "\n")))
	}
}

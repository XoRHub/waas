package drivers

import (
	"slices"
	"testing"

	"github.com/xorhub/waas/operator/internal/protocol/kasmvnc"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// Every protocol a template may declare has its driver, and kasmvnc comes
// first: its generated password wins on a grandfathered mixed template
// (selkies, exclusive too, has no grandfathered mix).
func TestNewRegistersEveryInClusterProtocol(t *testing.T) {
	var got []string
	for _, d := range New(kasmvnc.SidecarConfig{}).All() {
		got = append(got, d.Name())
	}
	if want := []string{"kasmvnc", "selkies", "vnc", "rdp"}; !slices.Equal(got, want) {
		t.Fatalf("drivers = %v, want %v", got, want)
	}
	want := sharedprotocol.InClusterNames()
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("drivers %v do not cover the in-cluster protocols %v", got, want)
	}
}

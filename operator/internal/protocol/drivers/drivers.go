// Package drivers assembles the operator's protocol drivers: the one
// place that knows which driver serves which protocol.
package drivers

import (
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/internal/protocol/guacd"
	"github.com/xorhub/waas/operator/internal/protocol/kasmvnc"
	"github.com/xorhub/waas/operator/internal/protocol/selkies"
	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// New returns the registry of every in-cluster protocol's driver: one
// guacd driver per guacd protocol of the shared registry, kasmvnc and
// selkies.
func New(sidecar kasmvnc.SidecarConfig) *protocol.Registry {
	all := []protocol.Driver{kasmvnc.New(sidecar), selkies.New()}
	for _, info := range sharedprotocol.All() {
		if info.Class == sharedprotocol.ClassGuacd && info.InCluster() {
			all = append(all, guacd.New(info.Name))
		}
	}
	r, err := protocol.NewRegistry(all...)
	if err != nil {
		// Unreachable: the names come from the shared registry itself.
		panic(err)
	}
	return r
}

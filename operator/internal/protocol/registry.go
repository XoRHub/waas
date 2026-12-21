package protocol

import (
	"fmt"
	"slices"

	sharedprotocol "github.com/xorhub/waas/shared/protocol"
)

// Registry holds the operator's drivers, one per protocol name.
type Registry struct {
	drivers []Driver
}

// NewRegistry refuses a driver whose name is not an in-cluster protocol
// of the shared registry (the names the CRD enums accept), or that is
// registered twice.
func NewRegistry(drivers ...Driver) (*Registry, error) {
	byName := map[string]Driver{}
	for _, d := range drivers {
		name := d.Name()
		info, known := sharedprotocol.Lookup(name)
		switch {
		case !known:
			return nil, fmt.Errorf("protocol driver %q is not in the shared protocol registry", name)
		case !info.InCluster():
			return nil, fmt.Errorf("protocol driver %q is not an in-cluster protocol", name)
		case byName[name] != nil:
			return nil, fmt.Errorf("protocol driver %q is registered twice", name)
		}
		byName[name] = d
	}
	order := sharedprotocol.All()
	slices.SortStableFunc(order, func(a, b sharedprotocol.Info) int {
		switch {
		case a.Exclusive == b.Exclusive:
			return 0
		case a.Exclusive:
			return -1
		}
		return 1
	})
	r := &Registry{}
	for _, info := range order {
		if d := byName[info.Name]; d != nil {
			r.drivers = append(r.drivers, d)
		}
	}
	return r, nil
}

// Get finds the driver of a protocol.
func (r *Registry) Get(name string) (Driver, bool) {
	for _, d := range r.drivers {
		if d.Name() == name {
			return d, true
		}
	}
	return nil, false
}

// All returns the drivers in a fixed order: the exclusive protocols
// first, then the shared registry's order. Exclusive first, because a
// template stored before the exclusivity rule can still mix kasmvnc with
// vnc, and kasmvnc's generated password must keep winning there.
func (r *Registry) All() []Driver { return slices.Clone(r.drivers) }

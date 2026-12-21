package handler

import (
	"encoding/json"
	"maps"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/xorhub/waas/shared/protocol"
)

// The params field is an API contract: ALWAYS an array. A nil Go slice
// serialized as null once crashed every frontend param form the moment a
// kasmvnc template was selected (kasmvnc has no registry entries).
func TestMetaProtocolsParamsNeverNull(t *testing.T) {
	h := NewMetaHandler()
	rec := httptest.NewRecorder()
	h.Protocols(rec, httptest.NewRequest("GET", "/api/v1/meta/protocols", nil))

	if strings.Contains(rec.Body.String(), `"params":null`) {
		t.Fatalf("params must never be null: %s", rec.Body.String())
	}
	var payload struct {
		Data []struct {
			Name   string            `json:"name"`
			Params []json.RawMessage `json:"params"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(payload.Data))
	for _, entry := range payload.Data {
		got = append(got, entry.Name)
		if entry.Params == nil {
			t.Fatalf("protocol %q has null params", entry.Name)
		}
	}
	// Every registry protocol, in registry order (pinned by
	// shared/protocol's TestNamesKeepTheirOrder): the portal renders its
	// tabs and forms in this order.
	if want := protocol.Names(); !slices.Equal(got, want) {
		t.Fatalf("protocols = %v, want %v", got, want)
	}
}

// The response shape is an API contract (ADR 0005 § 9, lot 2): each
// protocol carries exactly name, class, params and its static
// capabilities; every capability exactly name, state, handler, reason
// and enforcement, the registry's values, in its order. class and
// capabilities are never null; an unavailable capability says why.
func TestMetaProtocolsShape(t *testing.T) {
	h := NewMetaHandler()
	rec := httptest.NewRecorder()
	h.Protocols(rec, httptest.NewRequest("GET", "/api/v1/meta/protocols", nil))

	var payload struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	registry := protocol.All()
	if len(payload.Data) != len(registry) {
		t.Fatalf("got %d protocols, want %d", len(payload.Data), len(registry))
	}
	for i, entry := range payload.Data {
		want := registry[i]
		if got := slices.Sorted(maps.Keys(entry)); !slices.Equal(got, []string{"capabilities", "class", "name", "params"}) {
			t.Fatalf("%s: fields %v", want.Name, got)
		}
		var name, class string
		var caps []map[string]string
		for field, dst := range map[string]any{"name": &name, "class": &class, "capabilities": &caps} {
			if string(entry[field]) == "null" {
				t.Fatalf("%s: %s is null", want.Name, field)
			}
			if err := json.Unmarshal(entry[field], dst); err != nil {
				t.Fatalf("%s: %s: %v", want.Name, field, err)
			}
		}
		if name != want.Name || class != string(want.Class) {
			t.Errorf("entry %d = %s/%s, want %s/%s", i, name, class, want.Name, want.Class)
		}
		if len(caps) != len(want.Capabilities) {
			t.Fatalf("%s: %d capabilities, want %d", name, len(caps), len(want.Capabilities))
		}
		for j, c := range caps {
			w := want.Capabilities[j]
			exp := map[string]string{"name": string(w.Name), "state": string(w.State), "handler": string(w.Handler), "reason": w.Reason, "enforcement": string(w.Enforcement)}
			if !maps.Equal(c, exp) {
				t.Errorf("%s capability %d = %v, want %v", name, j, c, exp)
			}
			if c["state"] == string(protocol.StateUnavailable) && c["reason"] == "" {
				t.Errorf("%s/%s: unavailable without a reason", name, c["name"])
			}
		}
	}
}

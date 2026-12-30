package handler

import (
	"encoding/json"
	"maps"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"

	"github.com/xorhub/waas/operator/pkg/golden"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

// The params field is an API contract: ALWAYS an array. A nil Go slice
// serialized as null once crashed every frontend param form the moment a
// kasmvnc template was selected (kasmvnc has no registry entries).
func TestMetaProtocolsParamsNeverNull(t *testing.T) {
	h := NewMetaHandler("")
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

// The portal's /meta/protocols fixture is this payload, params and
// settings emptied (they have their own tests): a matrix change here turns this test red
// until the fixture is regenerated (UPDATE_GOLDEN=1), so the frontend
// tests can never run against a stale hand copy.
func TestMetaProtocolsFrontendFixture(t *testing.T) {
	rec := httptest.NewRecorder()
	NewMetaHandler("").Protocols(rec, httptest.NewRequest("GET", "/api/v1/meta/protocols", nil))
	var payload struct {
		Data []protocolMeta `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	for i := range payload.Data {
		payload.Data[i].Params = []params.Param{}
		payload.Data[i].Settings = []params.Param{}
	}
	got, err := json.MarshalIndent(payload.Data, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	for _, portal := range []string{"frontend", "frontend-next"} {
		golden.Assert(t, "../../../"+portal+"/src/test/protocolMeta.json", append(got, '\n'))
	}
}

// The response shape is an API contract (ADR 0005 § 9, lot 2): each
// protocol carries exactly name, class, params, its static capabilities
// and managedConfigKeys, then (lot 4) the registry's placement rules
// exclusive, remoteAllowed, inClusterOs and its templateDefaultPort and
// remoteDefaultPort (0 where the protocol cannot be declared), then
// (lot 5) configAllowed and optionKeys (never null); every
// capability exactly name, state, handler, reason and enforcement, the
// registry's values, in its order; then the image-profile identity facts
// defaultUser (empty when the protocol has none),
// readsProfileIdentity and homeDir (empty for the platform default); then
// settings, the delegable settings of the catalogue (never null, empty
// off kasmvnc); then experimental, the registry's flag. class, capabilities, managedConfigKeys
// and inClusterOs are never null; an unavailable capability says why.
// managedConfigKeys is kasmcfg.ManagedKeyPaths in dotted form on kasmvnc,
// and an empty array on every other protocol.
func TestMetaProtocolsShape(t *testing.T) {
	h := NewMetaHandler("")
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
		// agentDefaults is served only with an agent.
		var defaults struct {
			Resources     corev1.ResourceRequirements `json:"resources"`
			MaxUploadSize string                      `json:"maxUploadSize"`
		}
		if raw, served := entry["agentDefaults"]; served != (len(want.AgentFeatures) > 0) {
			t.Fatalf("%s: agentDefaults served=%t", want.Name, served)
		} else if served {
			if err := json.Unmarshal(raw, &defaults); err != nil || defaults.MaxUploadSize != "1Gi" ||
				defaults.Resources.Requests.Cpu().String() != waasagent.CPURequest || defaults.Resources.Limits.Memory().String() != waasagent.MemoryLimit {
				t.Fatalf("%s: agentDefaults %s (%v)", want.Name, raw, err)
			}
			delete(entry, "agentDefaults")
		}
		if got := slices.Sorted(maps.Keys(entry)); !slices.Equal(got, []string{"agentFeatures", "agentOptIn", "capabilities", "class", "configAllowed", "defaultUser", "exclusive", "experimental", "homeDir", "inClusterOs", "managedConfigKeys", "name", "optionKeys", "params", "readsProfileIdentity", "remoteAllowed", "remoteDefaultPort", "remoteSftp", "remoteSftpLogin", "settings", "templateDefaultPort"}) {
			t.Fatalf("%s: fields %v", want.Name, got)
		}
		// The settings a template may open to its users, described as the
		// params are, and only where the catalogue has some: the editors
		// hold no copy of the list.
		var settings []params.Param
		if err := json.Unmarshal(entry["settings"], &settings); err != nil || settings == nil {
			t.Fatalf("%s: settings %s (%v)", want.Name, entry["settings"], err)
		}
		if delegable := params.DelegableSettings(want.Name); len(settings) != len(delegable) || (want.Name == "kasmvnc") != (len(settings) > 0) {
			t.Errorf("%s: settings = %v, want %v", want.Name, settings, delegable)
		}
		for _, s := range settings {
			if s.Name == "" || s.Kind == "" || s.Category == "" || s.Description == "" || params.Lookup(want.Name, s.Name) != nil {
				t.Errorf("%s: incomplete setting %+v", want.Name, s)
			}
		}
		var name, class, defaultUser, homeDir string
		var caps []map[string]string
		var managed, inClusterOs, optionKeys, agentFeatures []string
		var exclusive, remoteAllowed, configAllowed, readsProfileIdentity, experimental bool
		var templateDefaultPort, remoteDefaultPort int
		for field, dst := range map[string]any{
			"name": &name, "class": &class, "capabilities": &caps, "managedConfigKeys": &managed,
			"exclusive": &exclusive, "remoteAllowed": &remoteAllowed, "inClusterOs": &inClusterOs,
			"templateDefaultPort": &templateDefaultPort, "remoteDefaultPort": &remoteDefaultPort,
			"configAllowed": &configAllowed, "optionKeys": &optionKeys, "agentFeatures": &agentFeatures,
			"defaultUser": &defaultUser, "readsProfileIdentity": &readsProfileIdentity, "homeDir": &homeDir,
			"experimental": &experimental,
		} {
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
		if exclusive != want.Exclusive || remoteAllowed != want.RemoteAllowed || !slices.Equal(inClusterOs, append([]string{}, want.InClusterOS...)) ||
			templateDefaultPort != want.TemplateDefaultPort || remoteDefaultPort != want.RemoteDefaultPort {
			t.Errorf("%s: rules exclusive=%t remoteAllowed=%t inClusterOs=%v ports=%d/%d, want exclusive=%t remoteAllowed=%t inClusterOs=%v ports=%d/%d", name, exclusive, remoteAllowed, inClusterOs, templateDefaultPort, remoteDefaultPort, want.Exclusive, want.RemoteAllowed, want.InClusterOS, want.TemplateDefaultPort, want.RemoteDefaultPort)
		}
		if configAllowed != want.ConfigAllowed || !slices.Equal(optionKeys, append([]string{}, want.OptionKeys...)) {
			t.Errorf("%s: configAllowed=%t optionKeys=%v, want %t %v", name, configAllowed, optionKeys, want.ConfigAllowed, want.OptionKeys)
		}
		if len(agentFeatures) != len(want.AgentFeatures) || want.HasAgent(protocol.AgentFiles) != slices.Contains(agentFeatures, "files") {
			t.Errorf("%s: agentFeatures=%v, want %v", name, agentFeatures, want.AgentFeatures)
		}
		if experimental != want.Experimental {
			t.Errorf("%s: experimental=%t, want %t", name, experimental, want.Experimental)
		}
		if homeDir != want.HomeDir {
			t.Errorf("%s: homeDir=%q, want %q", name, homeDir, want.HomeDir)
		}
		if defaultUser != want.DefaultUser || readsProfileIdentity != want.ReadsProfileIdentity {
			t.Errorf("%s: defaultUser=%q readsProfileIdentity=%t, want %q %t", name, defaultUser, readsProfileIdentity, want.DefaultUser, want.ReadsProfileIdentity)
		}
		wantManaged := []string{}
		if name == "kasmvnc" {
			for _, path := range kasmcfg.ManagedKeyPaths {
				wantManaged = append(wantManaged, strings.Join(path, "."))
			}
			if len(wantManaged) == 0 {
				t.Fatal("kasmcfg.ManagedKeyPaths is empty")
			}
		}
		if !slices.Equal(managed, wantManaged) {
			t.Errorf("%s: managedConfigKeys = %v, want %v", name, managed, wantManaged)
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

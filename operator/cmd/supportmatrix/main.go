// supportmatrix renders crd-schemas/support-matrix.json: per protocol,
// what is supported, governed by the WorkspacePolicy or unavailable, what
// WaaS writes or refuses and what a template may open to its users, from
// the protocol registry and capability matrix (shared/protocol) and the
// settings catalogue (operator/pkg/params). The website renders its
// support table from this file, so that table cannot drift from the code.
// Run via `make crd-schemas`.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"slices"

	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

type capabilityDoc struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Description string `json:"description"`
	// PolicyField is empty when no WorkspacePolicy field decides it.
	PolicyField string `json:"policyField"`
}

// cell mirrors the /meta/protocols capability entry, plus Note: the
// caveat the state alone hides (protocol.NoteOf), empty when none.
type cell struct {
	Name        string `json:"name"`
	State       string `json:"state"`
	Handler     string `json:"handler"`
	Reason      string `json:"reason"`
	Enforcement string `json:"enforcement"`
	Note        string `json:"note"`
}

// platformRule is a setting WaaS writes whatever the template and the
// policy say. Target param is a guacd connection parameter.
type platformRule struct {
	Target  string `json:"target"`
	Setting string `json:"setting"`
	// Value is null when it is computed per workspace (its address, its
	// credentials); Reason then says where it comes from.
	Value  any    `json:"value"`
	Reason string `json:"reason"`
	// Condition is empty when the rule always applies.
	Condition string `json:"condition"`
}

// refusal is a setting no template may set and WaaS does not write.
type refusal struct {
	Target string `json:"target"`
	// Setting ends with * when it matches every name with that prefix.
	Setting string `json:"setting"`
	Reason  string `json:"reason"`
	// Allowed are the values the setting is still accepted with.
	Allowed []any `json:"allowed"`
}

type userSetting struct {
	Name     string `json:"name"`
	Category string `json:"category"`
	// Note says when setting it changes nothing; empty otherwise.
	Note string `json:"note"`
}

type protocolEntry struct {
	Name         string `json:"name"`
	Class        string `json:"class"`
	Experimental bool   `json:"experimental"`
	// Unverified: the cells follow the code, no CI nor live session.
	Unverified bool `json:"unverified"`
	// RemoteAllowed: a remote workspace may declare it. InClusterOS: the
	// template OSes that may; empty for a remote-only protocol.
	RemoteAllowed bool     `json:"remoteAllowed"`
	InClusterOS   []string `json:"inClusterOs"`
	Capabilities  []cell   `json:"capabilities"`
	// PlatformRules: what WaaS writes (the catalogue's forced lines, the
	// guacd parameters of writtenParams).
	PlatformRules []platformRule `json:"platformRules"`
	// Refused: what no template may set (the catalogue's forbidden lines,
	// the other platform-tier guacd parameters).
	Refused []refusal `json:"refused"`
	// UserSettings: what a template may open to its users (userParams).
	UserSettings []userSetting `json:"userSettings"`
	// UserSettingsNote qualifies the list as a whole; empty otherwise.
	UserSettingsNote string `json:"userSettingsNote"`
}

type matrix struct {
	Capabilities []capabilityDoc `json:"capabilities"`
	Protocols    []protocolEntry `json:"protocols"`
}

// writtenParams are the guacd parameters the platform sends itself:
// hostname, port and audio-servername in wwt's paramValue
// (wwt/internal/guac/handshake.go), the credentials from the protocol's
// Secret (api-server applyCredentialsSecret). The other platform-tier
// parameters are only refused.
var writtenParams = []string{"hostname", "port", "username", "password", "private-key", "passphrase", "audio-servername"}

// inertParams: registered, so a template may set and delegate them, but
// nothing reads the value today.
var inertParams = map[string]string{
	"vnc/audio-servername":   "no effect: the gateway always sends the workspace's own hostname",
	"rdp/resize-method":      "no effect: the portal never sends guacd a size instruction",
	"rdp/enable-audio-input": "no effect in the portal, which opens no microphone stream",
}

// condition is when a forced line is written; empty for always.
func condition(s params.Setting) string {
	switch {
	case s.IfSet:
		return "only where the template's config already sets the key"
	case s.Name == waasagent.EnvPulseServer:
		// The kasmvnc driver drops it without the sidecar.
		return "only with the waas-agent sidecar"
	}
	return ""
}

func build() matrix {
	var m matrix
	for _, n := range protocol.CapabilityNames() {
		d := protocol.DocOf(n)
		m.Capabilities = append(m.Capabilities, capabilityDoc{string(n), d.Label, d.Description, d.PolicyField})
	}
	for _, p := range protocol.All() {
		e := protocolEntry{Name: p.Name, Class: string(p.Class), Experimental: p.Experimental, Unverified: p.Unverified,
			RemoteAllowed: p.RemoteAllowed, InClusterOS: append([]string{}, p.InClusterOS...),
			PlatformRules: []platformRule{}, Refused: []refusal{}, UserSettings: []userSetting{}}
		if !p.InCluster() {
			e.UserSettingsNote = "remote workspaces only: no template declares " + p.Name + ", these are the parameters the owner of a remote workspace sets on it"
		}
		for _, c := range p.Capabilities {
			e.Capabilities = append(e.Capabilities, cell{string(c.Name), string(c.State), string(c.Handler), c.Reason, string(c.Enforcement), protocol.NoteOf(p.Name, c)})
		}
		for _, prm := range params.ForProtocol(p.Name) {
			switch {
			case slices.Contains(writtenParams, prm.Name):
				e.PlatformRules = append(e.PlatformRules, platformRule{"param", prm.Name, nil, prm.Description, ""})
			case prm.Tier == params.TierPlatform:
				e.Refused = append(e.Refused, refusal{"param", prm.Name, prm.Description, []any{}})
			}
		}
		for _, t := range []params.Target{params.TargetConfig, params.TargetEnv} {
			for _, s := range params.SettingsFor(p.Name, t) {
				switch s.Status {
				case params.StatusForced:
					e.PlatformRules = append(e.PlatformRules, platformRule{string(t), s.Name, s.Value, s.Reason, condition(s)})
				case params.StatusForbidden:
					name := s.Name
					if s.Prefix {
						name += "*"
					}
					e.Refused = append(e.Refused, refusal{string(t), name, s.Reason, append([]any{}, s.Allowed...)})
				}
			}
		}
		for _, prm := range append(params.ForProtocol(p.Name), params.DelegableSettings(p.Name)...) {
			if prm.Tier != params.TierPlatform {
				e.UserSettings = append(e.UserSettings, userSetting{prm.Name, string(prm.Category), inertParams[p.Name+"/"+prm.Name]})
			}
		}
		m.Protocols = append(m.Protocols, e)
	}
	return m
}

func main() {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(build()); err != nil {
		fmt.Fprintln(os.Stderr, "encoding:", err)
		os.Exit(1)
	}
	path := "../crd-schemas/support-matrix.json"
	if len(os.Args) > 1 {
		path = os.Args[1]
	}
	if err := os.WriteFile(path, b.Bytes(), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "writing matrix:", err)
		os.Exit(1)
	}
	fmt.Println("wrote", path)
}

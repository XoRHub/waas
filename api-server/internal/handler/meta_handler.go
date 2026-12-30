package handler

import (
	"net/http"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/kasmcfg"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/params"
	"github.com/xorhub/waas/shared/protocol"
)

// MetaHandler serves platform metadata the frontend derives its forms
// from. The payload is the operator's parameter registry verbatim: the
// forms, the admission webhook and the docs all read the same table.
type MetaHandler struct{ version string }

// NewMetaHandler takes the platform version GET /meta/version reports.
func NewMetaHandler(version string) *MetaHandler { return &MetaHandler{version: version} }

// Version handles GET /api/v1/meta/version.
// No Cache-Control: the value must change right after an upgrade.
func (h *MetaHandler) Version(w http.ResponseWriter, _ *http.Request) {
	ok(w, model.VersionInfo{Version: h.version})
}

type protocolMeta struct {
	Name   string         `json:"name"`
	Class  string         `json:"class"`
	Params []params.Param `json:"params"`
	// Settings are the protocol's own settings a template may open to its
	// users (userParams) for their workspace's protocolSettings, described
	// as params are. Never a key of a template's params or of a connect.
	Settings     []params.Param             `json:"settings"`
	Capabilities []model.ProtocolCapability `json:"capabilities"`
	// ManagedConfigKeys are the dotted keys of the protocol's config the
	// operator owns (policy-derived or forced) over a template's own
	// (kasmvnc: kasmcfg.ManagedKeyPaths, the same list the template
	// validation rejects). The template editor shows them locked, from
	// this single source rather than its own copy.
	ManagedConfigKeys []string `json:"managedConfigKeys"`
	// The registry's placement rules and default ports (shared/protocol
	// Info), so the editors stop hard-coding them. A 0 port means the
	// protocol cannot be declared there.
	Exclusive     bool `json:"exclusive"`
	RemoteAllowed bool `json:"remoteAllowed"`
	// RemoteSFTP: a remote endpoint of the protocol may enable Files (SFTP).
	RemoteSFTP bool `json:"remoteSftp"`
	// RemoteSFTPLogin: that SFTP needs its own SSH port, host key and
	// credentials (the protocol's login is not SSH's).
	RemoteSFTPLogin     bool     `json:"remoteSftpLogin"`
	InClusterOS         []string `json:"inClusterOs"`
	TemplateDefaultPort int      `json:"templateDefaultPort"`
	RemoteDefaultPort   int      `json:"remoteDefaultPort"`
	// Whether a template entry may carry a config file, and the viewer
	// options it may set (shared/protocol Info; ADR 0005 § 6, Q7).
	ConfigAllowed bool     `json:"configAllowed"`
	OptionKeys    []string `json:"optionKeys"`
	// AgentFeatures are what the waas-agent serves on the protocol
	// (shared/protocol Info); empty when it has no agent, and a template
	// entry then takes no agent block.
	AgentFeatures []protocol.AgentFeature `json:"agentFeatures"`
	// AgentOptIn: the agent only runs once a template entry declares the
	// block (an empty one included); otherwise it runs unless turned off.
	AgentOptIn bool `json:"agentOptIn"`
	// AgentDefaults are what an entry's agent block falls back on, for the
	// editor's placeholders; absent without an agent.
	AgentDefaults *agentDefaults `json:"agentDefaults,omitempty"`
	// The image-profile identity facts the admission webhook gates
	// imageProfile on (shared/protocol Info): the template editor reads
	// them instead of hard-coding protocol names.
	DefaultUser          string `json:"defaultUser"`
	ReadsProfileIdentity bool   `json:"readsProfileIdentity"`
	// HomeDir is where a template's home volume is mounted by default when
	// it serves the protocol; empty for the platform default.
	HomeDir string `json:"homeDir"`
	// Experimental: may change without a migration path (shared/protocol Info).
	Experimental bool `json:"experimental"`
}

// agentDefaults is the waas-agent's configuration when a template sets
// none, read off the CR type's own fallbacks.
type agentDefaults struct {
	Resources corev1.ResourceRequirements `json:"resources"`
	// MaxUploadSize is empty when the agent serves no file transfer.
	MaxUploadSize string `json:"maxUploadSize"`
}

func agentDefaultsOf(info protocol.Info) *agentDefaults {
	if len(info.AgentFeatures) == 0 {
		return nil
	}
	var unset *waasv1alpha2.ProtocolAgent
	out := &agentDefaults{Resources: unset.EffectiveResources()}
	if info.HasAgent(protocol.AgentFiles) {
		out.MaxUploadSize = resource.NewQuantity(unset.MaxUploadBytes(), resource.BinarySI).String()
	}
	return out
}

// Protocols handles GET /api/v1/meta/protocols: the shared registry's
// protocols, in its order, with the guacd parameters, the static
// capability matrix and the operator-managed config keys of each.
func (h *MetaHandler) Protocols(w http.ResponseWriter, _ *http.Request) {
	all := protocol.All()
	out := make([]protocolMeta, 0, len(all))
	for _, proto := range all {
		// Contract: params is ALWAYS an array. kasmvnc has no registry
		// entries and ForProtocol returns a nil slice, which Go would
		// serialize as null — that null crashed every param form
		// (`entry.params.filter`).
		list := params.ForProtocol(proto.Name)
		if list == nil {
			list = []params.Param{}
		}
		// Same contract: an array for every protocol.
		settings := append([]params.Param{}, params.DelegableSettings(proto.Name)...)
		caps := make([]model.ProtocolCapability, 0, len(proto.Capabilities))
		for _, c := range proto.Capabilities {
			caps = append(caps, model.ProtocolCapability{Name: string(c.Name), State: string(c.State), Handler: string(c.Handler), Reason: c.Reason, Enforcement: string(c.Enforcement)})
		}
		// Same contract as params: an array for every protocol, never null.
		managed := []string{}
		if proto.Name == string(waasv1alpha2.ProtocolKasmVNC) {
			for _, path := range kasmcfg.ManagedKeyPaths {
				managed = append(managed, strings.Join(path, "."))
			}
		}
		out = append(out, protocolMeta{
			Name: proto.Name, Class: string(proto.Class), Params: list, Settings: settings, Capabilities: caps, ManagedConfigKeys: managed,
			Exclusive: proto.Exclusive, RemoteAllowed: proto.RemoteAllowed, RemoteSFTP: proto.RemoteSFTP, RemoteSFTPLogin: proto.RemoteSFTPLogin,
			// Same contract again: ssh (remote-only) has no in-cluster OS.
			InClusterOS:         append([]string{}, proto.InClusterOS...),
			TemplateDefaultPort: proto.TemplateDefaultPort, RemoteDefaultPort: proto.RemoteDefaultPort,
			ConfigAllowed: proto.ConfigAllowed, OptionKeys: append([]string{}, proto.OptionKeys...),
			AgentFeatures: append([]protocol.AgentFeature{}, proto.AgentFeatures...), AgentOptIn: proto.AgentOptIn, AgentDefaults: agentDefaultsOf(proto),
			DefaultUser: proto.DefaultUser, ReadsProfileIdentity: proto.ReadsProfileIdentity, HomeDir: proto.HomeDir,
			Experimental: proto.Experimental,
		})
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	ok(w, out)
}

// Placeholders handles GET /api/v1/meta/placeholders: the namespace
// pattern tokens with their sources, straight from the naming engine —
// the pattern editor's contextual help can never drift from the code.
func (h *MetaHandler) Placeholders(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "private, max-age=3600")
	ok(w, naming.Placeholders())
}

type overrideFieldMeta struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// OverrideFields handles GET /api/v1/meta/override-fields: the canonical
// list of governable override fields with their semantics. The policy
// and template editors derive their choices and validation from it, so
// the frontend never carries its own copy of the list (the drift that
// once made "schedule" un-editable from the UI).
func (h *MetaHandler) OverrideFields(w http.ResponseWriter, _ *http.Request) {
	desc := waasv1alpha2.OverridableFieldDescriptions()
	out := make([]overrideFieldMeta, 0, len(waasv1alpha2.AllOverridableFields()))
	for _, f := range waasv1alpha2.AllOverridableFields() {
		out = append(out, overrideFieldMeta{Name: string(f), Description: desc[f]})
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	ok(w, out)
}

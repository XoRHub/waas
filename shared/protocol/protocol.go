// Package protocol is the single source of the connection protocols
// WaaS knows: their names, class and placement rules (ADR 0005 § 2).
// It is metadata only, with no WaaS or Kubernetes import: the operator,
// the api-server and wwt live in separate Go modules and all read this
// one table. The
// per-component behavior of a protocol lives in that component's driver
// (operator/internal/protocol for the operator face).
package protocol

import "slices"

// Class is how a protocol reaches the browser.
type Class string

const (
	// ClassGuacd protocols are brokered by guacd: WaaS owns their menus
	// and their parameter registry (operator/pkg/params).
	ClassGuacd Class = "guacd"
	// ClassAnnex protocols bring their own web client, reverse-proxied by
	// wwt.
	ClassAnnex Class = "annex"
)

// Template OS values, the same strings as the WorkspaceTemplate CRD's
// spec.os (this package cannot import the operator's API types).
const (
	OSLinux   = "linux"
	OSWindows = "windows"
)

// Info describes one protocol.
type Info struct {
	Name  string
	Class Class
	// Experimental: the protocol may change without a migration path;
	// the documentation says so wherever it presents it.
	Experimental bool
	// Unverified: the capability cells follow the code paths; neither CI
	// nor a live session exercises the protocol.
	Unverified bool
	// Exclusive: a template that declares this protocol declares no
	// other one.
	Exclusive bool
	// RemoteAllowed: a remote workspace (an off-cluster machine) may
	// declare it.
	RemoteAllowed bool
	// InClusterOS lists the template OSes whose templates the admission
	// webhook accepts with this protocol (accepts, not serves well: a
	// windows vnc template is admitted although the docs reach Windows
	// over rdp). Empty means the protocol only exists for remote workspaces, so it
	// is absent from the CRD protocol enums.
	InClusterOS []string
	// DefaultUser is the image profile's user (ADR 0005 § 5): the fixed
	// account the in-cluster images of this protocol run, used when a
	// workspace's credentials name none. Empty when there is no such
	// account. Never applied to a remote workspace, whose machine is
	// outside the image contract.
	DefaultUser string
	// HomeDir is the home of the protocol's in-cluster images, where a
	// template's home volume is mounted unless it says otherwise. Empty
	// means the waas-core-images convention (/home/waas_user).
	HomeDir string
	// TemplateDefaultPort is the port a new template entry starts with: the one
	// the in-cluster images serve. 0 when no template can declare it.
	TemplateDefaultPort int
	// RemoteDefaultPort is the port a new remote-workspace entry starts
	// with: the protocol's standard port on an ordinary machine, which
	// can differ from the images' (vnc: 5900 vs display :1's 5901). 0
	// when no remote workspace can declare it.
	RemoteDefaultPort int
	// ConfigAllowed: a template's entry of this protocol may carry
	// `config`, the content of the protocol's own config file (ADR 0005
	// § 6). The guacd protocols take their settings as `params` instead.
	ConfigAllowed bool
	// OptionKeys are the viewer options (`options`, Q7) a template's
	// entry of this protocol may set; every option is a "true"/"false"
	// flag. Empty when the protocol has none.
	OptionKeys []string
	// ReadsProfileIdentity: the protocol's sidecar reads the image
	// profile's uid/gid (its fallback identity), so a template may set
	// them only when it declares such a protocol.
	ReadsProfileIdentity bool
	// RemoteSFTP: a remote workspace's endpoint of this protocol may opt
	// in to guacd's SFTP file transfer (off unless the endpoint declares
	// it); wwt sets the parameters from the connecting user's grant.
	RemoteSFTP bool
	// RemoteSFTPLogin: the protocol's own login is not an SSH one, so its
	// SFTP needs an SSH port, host key and credentials of its own, stored
	// with the endpoint. Without them the endpoint serves no files.
	RemoteSFTPLogin bool
	// AgentFeatures are what the waas-agent serves next to a workload of
	// this protocol. Empty: the protocol has no agent, and a template
	// entry may carry no `agent` block.
	AgentFeatures []AgentFeature
	// AgentOptIn: the agent runs only when a template's entry of this
	// protocol declares an `agent` block (nothing is enabled unless
	// declared); otherwise it runs unless the block turns it off.
	AgentOptIn bool
	// Capabilities: one entry per CapabilityNames(), in that order.
	Capabilities []Capability
}

// AgentFeature is one feature of the waas-agent.
type AgentFeature string

const (
	// AgentFiles: the file transfer routes (list, download, upload).
	AgentFiles AgentFeature = "files"
	// AgentAudio: audio playback and the microphone. Not on the guacd
	// protocols: guacd carries their sound.
	AgentAudio AgentFeature = "audio"
)

// HasAgent reports whether the waas-agent serves the feature on this
// protocol.
func (i Info) HasAgent(f AgentFeature) bool { return slices.Contains(i.AgentFeatures, f) }

// InCluster reports whether a WorkspaceTemplate may declare the protocol,
// i.e. whether the CRD protocol enums carry it.
func (i Info) InCluster() bool { return len(i.InClusterOS) > 0 }

// The order is part of the contract: GET /api/v1/meta/protocols and the
// image catalog's canonical protocol order follow it.
var registry = []Info{
	// waas_user is the waas-core-images system account.
	{Name: "vnc", Class: ClassGuacd, RemoteAllowed: true, InClusterOS: []string{OSLinux, OSWindows}, DefaultUser: "waas_user", TemplateDefaultPort: 5901, RemoteDefaultPort: 5900, RemoteSFTP: true, RemoteSFTPLogin: true, AgentFeatures: []AgentFeature{AgentFiles}, AgentOptIn: true, Capabilities: vncCapabilities},
	// In-cluster RDP is only served by the KubeVirt Windows VMs, which
	// have no waas_user: the credentials Secret is the only source.
	{Name: "rdp", Class: ClassGuacd, Unverified: true, RemoteAllowed: true, InClusterOS: []string{OSWindows}, TemplateDefaultPort: 3389, RemoteDefaultPort: 3389, Capabilities: rdpCapabilities},
	{Name: "ssh", Class: ClassGuacd, RemoteAllowed: true, RemoteDefaultPort: 22, RemoteSFTP: true, Capabilities: sshCapabilities},
	// The web endpoint of the Linux kasmweb images; wwt proxies a server
	// co-located in the cluster, so there is no remote equivalent. The
	// kasmweb images authenticate HTTP Basic as the fixed kasm_user.
	{Name: "kasmvnc", Class: ClassAnnex, Experimental: true, Exclusive: true, InClusterOS: []string{OSLinux}, DefaultUser: "kasm_user", HomeDir: "/home/kasm-user", TemplateDefaultPort: 6901, ConfigAllowed: true, OptionKeys: []string{"showSidebar"}, ReadsProfileIdentity: true, AgentFeatures: []AgentFeature{AgentFiles, AgentAudio}, Capabilities: kasmvncCapabilities},
	// The native web endpoint of the linuxserver.io Selkies images
	// (plain HTTP on CUSTOM_PORT), reverse-proxied by wwt like kasmvnc.
	// They authenticate HTTP Basic as CUSTOM_USER (abc) once PASSWORD is
	// set, and keep the user's files under /config.
	{Name: "selkies", Class: ClassAnnex, Experimental: true, Exclusive: true, InClusterOS: []string{OSLinux}, DefaultUser: "abc", HomeDir: "/config", TemplateDefaultPort: 3000, Capabilities: selkiesCapabilities},
}

func clone(i Info) Info {
	i.InClusterOS = slices.Clone(i.InClusterOS)
	i.OptionKeys = slices.Clone(i.OptionKeys)
	i.AgentFeatures = slices.Clone(i.AgentFeatures)
	i.Capabilities = slices.Clone(i.Capabilities)
	return i
}

// All returns every protocol, in registry order.
func All() []Info {
	out := make([]Info, 0, len(registry))
	for _, i := range registry {
		out = append(out, clone(i))
	}
	return out
}

// Names returns every protocol name, in registry order.
func Names() []string {
	out := make([]string, 0, len(registry))
	for _, i := range registry {
		out = append(out, i.Name)
	}
	return out
}

// InClusterNames returns the names a WorkspaceTemplate or WorkspaceImage
// may declare (the CRD protocol enums), in registry order.
func InClusterNames() []string {
	var out []string
	for _, i := range registry {
		if i.InCluster() {
			out = append(out, i.Name)
		}
	}
	return out
}

// Lookup finds a protocol by name.
func Lookup(name string) (Info, bool) {
	for _, i := range registry {
		if i.Name == name {
			return clone(i), true
		}
	}
	return Info{}, false
}

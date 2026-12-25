// Package catalog is the wire-format of the published image-catalog
// manifest (catalog.yaml) shared with the waas-workspace-images repo. It is
// deliberately DISTINCT from api/v1alpha2.DiscoveredImage: the two
// types have different compatibility cadences — this one follows an
// inter-repo file contract, the CRD type follows the v1alpha2/ADR 0002
// cycle. This single struct definition has two consumers (the catalog
// reconciler's parser and hack/gen-catalog-schema) so the published
// JSON Schema can never silently diverge from what the parser accepts.
package catalog

import (
	"fmt"

	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/yaml"
)

// APIVersion is the only wire-format version this parser understands.
// A new version gets a new schema file (v2.schema.json) and explicit
// parser support — published versions are frozen, additive-only.
const APIVersion = "waas.xorhub.io/catalog/v1"

// ProfileHardened and ProfileNormal are the only non-empty Entry.Profile
// values a consumer keeps; anything else is degraded to "" at the sync
// boundary (see CatalogSyncWorker's normalizeProfile), the same
// enum-safe treatment OS gets.
const (
	ProfileHardened = "hardened"
	ProfileNormal   = "normal"
)

// ChannelStable and ChannelEdge are the only Version.Channel values;
// empty means stable. Anything else is normalized to stable at the trust
// boundary (see CatalogSyncWorker's normalizeChannel).
const (
	ChannelStable = "stable"
	ChannelEdge   = "edge"
)

// File is one catalog manifest (catalog.yaml or catalog.json — JSON is
// read by the same YAML parser).
//
// Contract: a published schema version is frozen and additive-only —
// fields are only ever ADDED, never renamed, retyped or removed, and
// consumers ignore the fields they do not know. That is what lets one
// file serve old and new consumers alike.
type File struct {
	// APIVersion must be exactly APIVersion above.
	APIVersion string `json:"apiVersion" jsonschema:"required,enum=waas.xorhub.io/catalog/v1"`
	// Name is the human-facing name of the catalog.
	Name string `json:"name,omitempty"`
	// Homepage is a URL describing the catalog (its browsable site).
	Homepage string `json:"homepage,omitempty"`
	// Updated is when the file was generated (RFC 3339 timestamp).
	Updated string `json:"updated,omitempty"`
	// Images are the published entries. Optional fields left empty are
	// zero values, never an error (an empty os is treated as linux by
	// the frontend).
	Images []Entry `json:"images,omitempty"`
}

// Entry is one published image with its display metadata.
type Entry struct {
	// Image is the exact, pinned reference (digest recommended). It is
	// the DEFAULT version of the entry — the newest stable one — and
	// the only reference a consumer predating `versions` reads. When
	// `versions` is present, Image should equal one of
	// `versions[].image`: the producer's CI validates it, the parser
	// does not reject a file that breaks the rule.
	Image string `json:"image" jsonschema:"required"`
	// OS is the operating-system family ("linux" or "windows"); empty
	// is treated as linux by the consumer.
	OS string `json:"os,omitempty" jsonschema:"enum=,enum=linux,enum=windows"`
	// App is a logical grouping slug (e.g. "firefox", "ubuntu-xfce").
	App string `json:"app,omitempty"`
	// Version is the human-facing version of the entry.
	Version string `json:"version,omitempty"`
	// Icon is an icon reference: an absolute https URL, a
	// `file:<path>` path internal to the frontend, or a
	// dashboard-icons slug (e.g. "firefox") — see
	// docs/image-catalog.md.
	Icon string `json:"icon,omitempty"`
	// DisplayName is the human-facing name; empty falls back to App.
	DisplayName string `json:"displayName,omitempty"`
	// Description is the full human-facing description of the image —
	// a display/prefill hint for the admin template form's description
	// field. Purely cosmetic — never read by enforce() or
	// podTemplate.
	Description string `json:"description,omitempty"`
	// Profile is a display badge ("hardened" or "normal"); empty means
	// no badge is shown. Purely cosmetic — never read by enforce() or
	// podTemplate.
	Profile string `json:"profile,omitempty" jsonschema:"enum=,enum=hardened,enum=normal"`
	// Architectures this exact image is published for (amd64/arm64) —
	// PER IMAGE, unlike WorkspaceImage.spec.architectures which covers
	// the whole registry entry. A prefill hint for the admin template
	// form (nodeSelector kubernetes.io/arch when exactly one is listed);
	// never read by the operator's archAffinity, which stays entry-level.
	// Empty = unknown, no hint.
	Architectures []string `json:"architectures,omitempty" jsonschema:"enum=amd64,enum=arm64"`
	// Recommended is an optional deployment-prefill hint for the admin
	// template form — never merged into a built pod, never validated by
	// a webhook. See docs/image-catalog.md.
	Recommended *Recommendation `json:"recommended,omitempty"`
	// KasmVNC describes the KasmVNC server bundled in a kasmweb/* image:
	// its version and its own defaults file, which the admin template
	// form reads to offer the image's options with their real defaults.
	// A display/prefill hint like
	// Recommended — never read at reconcile.
	KasmVNC *KasmVNCInfo `json:"kasmvnc,omitempty"`
	// Categories are free-form grouping tags for a catalog browser
	// (e.g. "browser", "desktop"). Display only.
	Categories []string `json:"categories,omitempty"`
	// Protocols the image serves. Display only — the WorkspaceImage's
	// spec.protocols stays the enforcement boundary.
	Protocols []string `json:"protocols,omitempty" jsonschema:"enum=vnc,enum=rdp,enum=kasmvnc,enum=selkies"`
	// Versions lists every published version of this image, the default
	// one (Image) included. Absent = a single-version entry, described
	// by Image and Version alone. Display hints only, like the rest of
	// the entry — never read by enforce() or podTemplate.
	Versions []Version `json:"versions,omitempty"`
}

// Version is one published version of a catalog Entry. Everything it
// does not carry (os, icon, description, recommended, ...) is inherited
// from its Entry.
type Version struct {
	// Version is the human-facing version (e.g. "1.2.0").
	Version string `json:"version" jsonschema:"required"`
	// Image is the exact, pinned reference of this version (digest
	// recommended).
	Image string `json:"image" jsonschema:"required"`
	// Digest is the image digest (e.g. "sha256:..."), informational.
	Digest string `json:"digest,omitempty"`
	// Waas is the range of WaaS platform versions this image version is
	// known to work with: space-separated comparators (>=, >, <=, <, =;
	// a bare version means =), each followed by MAJOR.MINOR[.PATCH],
	// all of which must hold (e.g. ">=0.8 <1.0"). Empty = unknown. A
	// display hint: an incompatible version is flagged, never blocked.
	Waas string `json:"waas,omitempty"`
	// Channel is "stable" or "edge" (pre-release); empty means stable.
	Channel string `json:"channel,omitempty" jsonschema:"enum=,enum=stable,enum=edge"`
	// ReleasedAt is the release date of this version (RFC 3339 date,
	// e.g. "2026-12-24").
	ReleasedAt string `json:"releasedAt,omitempty"`
	// Deprecated marks a version that should no longer be picked for
	// new templates.
	Deprecated bool `json:"deprecated,omitempty"`
	// Architectures this version is published for (amd64/arm64);
	// overrides the Entry value when set.
	Architectures []string `json:"architectures,omitempty" jsonschema:"enum=amd64,enum=arm64"`
}

// KasmVNCInfo is the KasmVNC server shipped by one catalog Entry, as
// read from the image itself by the producer.
type KasmVNCInfo struct {
	// Version reported by `Xvnc -version` (e.g. "1.5.1").
	Version string `json:"version,omitempty"`
	// Defaults is the image's /usr/share/kasmvnc/kasmvnc_defaults.yaml,
	// verbatim (comments included — the form shows them as hints).
	Defaults string `json:"defaults,omitempty"`
}

// Recommendation is a display/prefill hint attached to one catalog
// Entry: what the admin template form can offer to copy into a
// WorkspaceTemplate's Workload on explicit request. Never read at
// reconcile time.
type Recommendation struct {
	PodSecurityContext *corev1.PodSecurityContext `json:"podSecurityContext,omitempty"`
	SecurityContext    *corev1.SecurityContext    `json:"securityContext,omitempty"`
	Volumes            []RecommendedVolume        `json:"volumes,omitempty"`
	Env                []EnvHint                  `json:"env,omitempty"`
}

// RecommendedVolume is deliberately NOT a corev1.Volume+corev1.VolumeMount
// pair by name: the only case HARDENING.md actually documents is a
// plain emptyDir mounted at a fixed path (the /tmp+/run pair needed
// when readOnlyRootFilesystem is recommended) — one name+mountPath
// entry says that without repeating the volume/mount boilerplate twice
// per entry, and removes any risk of an unpaired volume/mount by
// construction. Never covers configMap/secret-backed mounts (e.g. an
// init.d script volume): those stay entirely the admin's call via the
// free-form WorkspaceWorkload.Volumes/VolumeMounts override at
// template-edit time, never suggested by the catalog.
type RecommendedVolume struct {
	Name      string `json:"name"`
	MountPath string `json:"mountPath"`
	ReadOnly  bool   `json:"readOnly,omitempty"`
}

// EnvHint is a display/prefill hint for one recommended env var. No
// Kind field, deliberately: an EnvVar's value is always a string
// wire-side (corev1.EnvVar.Value) regardless of what it "means" — a
// bool/int/enum classification would never drive a different widget
// in this feature, so it stays out. The one real structural
// distinction that exists — literal Value vs ValueFrom.SecretKeyRef —
// is left to Description text rather than a new field.
type EnvHint struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	// Protocols this hint applies to; empty means all protocols. The
	// enum is the WorkspaceImage one: in-cluster desktops only, ssh is
	// a remote-workspace protocol and has no image to describe.
	Protocols []string `json:"protocols,omitempty" jsonschema:"enum=vnc,enum=rdp,enum=kasmvnc,enum=selkies"`
	// Requires names other Env[].Name entries of the SAME recommendation
	// that make no sense without this one (e.g. a WAAS_*_ENABLED switch
	// requiring its WAAS_*_FILE path). Purely descriptive: lets the
	// prefill UI group/warn together, never validated, never enforced.
	Requires []string `json:"requires,omitempty"`
	Default  string   `json:"default,omitempty"`
}

// Parse decodes one catalog manifest. Unknown apiVersion is a clean
// error (a sync failure for the caller, never a crash); absent
// optional fields are zero values.
func Parse(data []byte) (*File, error) {
	var f File
	if err := yaml.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("parsing catalog manifest: %w", err)
	}
	if f.APIVersion != APIVersion {
		return nil, fmt.Errorf("unsupported catalog apiVersion %q (want %q)", f.APIVersion, APIVersion)
	}
	return &f, nil
}

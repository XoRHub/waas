# ADR 0005 — Protocol driver contract and the move to `v1alpha2`

> **Rename note:** the `kasmvnc-sidecar` component is now `waas-agent` (it is not
> tied to KasmVNC): `shared/kasmvncsidecar` is `shared/waasagent`, the Helm key
> `operator.kasmvncSidecar.*` is gone (the agent is configured per template,
> `protocols[].agent`: `enabled`, `resources`, `files.maxUploadSize`; the operator
> only keeps `WAAS_AGENT_IMAGE`), and the `KASMVNC_SIDECAR_*` envs of the
> component are `WAAS_AGENT_*`. The text below keeps the names of its time.

**Status**: accepted (2026-12-20). **Decider**: platform owner, on the
lot 0 restitution of the protocol-driver refactor. Amends ADR 0002 § 2:
the next version is `v1alpha2` (not `v1beta1`). `v1alpha1` stays the
shipped version until 0.8.0. **Decided (Q12):** in 0.8.0 `v1alpha2`
**replaces** `v1alpha1` as the only served and stored version — no
conversion webhook, no double-serve — which deliberately bypasses
ADR 0002 § 2's "double-serve for at least one release, then switch the
storage version" for this alpha; the user migrates with a documented
procedure (§ 7). ADR 0002 §§ 1, 3 and 4 stand. All questions raised
during the restitution are answered (§ Resolved questions).
**Amended** 2026-12-21 with the lot 1 implementation findings
(§ Lot 1 amendments) and, through lot 5, with each lot's amendments;
the § Before/after matrix is final for 0.8.0.

## Context

Protocol-specific code is scattered across every component. On main,
`kasmvnc` appears in 130+ files; the hot spots are
`operator/internal/controller` (`workload.go`, `kasmvnc_sidecar.go`,
`kasm_config.go`, and `kasm_credentials.go` /
`desktop_credentials.go`, two near-duplicates of ~190 lines each),
`operator/internal/webhook/v1alpha1/workspacetemplate_webhook.go`,
`operator/pkg/{params,policy,kasmcfg}`, `api-server/internal/service`
(workspace, template, governance and remote-workspace services),
`wwt/internal/{proxy,kasm}`, and the frontend (`DesktopPane`,
`SessionOverlay`, `ProtocolTabs`, `TemplateDialog`,
`KasmVNCConfigFieldset`). This is the state before lot 1, which moved
the operator hot spots behind the drivers (§ 3, § Lot 1 amendments).

The CRDs carry protocol-specific fields on shared types
(`kasmvncConfig`, `kasmvncShowSidebar` on `WorkspaceTemplateSpec`), and
the protocol enum `vnc;rdp;kasmvnc` is closed on both
`WorkspaceProtocol.Name` and the `WorkspaceImage` protocol.
`params.Protocols()` hard-codes `{vnc, rdp, ssh, kasmvnc}` and is shared
at compile time by the api-server.

A second annex protocol — Selkies, from external contributor PR #343,
which will never be merged and stays open only as an implementation
example — showed what a driver contract must cover. Each item below is
something the PR hard-coded or got wrong:

- a per-session wildcard host + TLS, which the contract replaces with
  the path prefix `/p/<protocol>/<session>` (§ 3, Gateway);
- the embedding model and its bootstrap kind (token, POST grant,
  cookie);
- the full portal origin **including the port** (the PR assumed none and
  broke behind a non-443 ingress);
- driver-supplied readiness instead of the operator's TCP probe;
- confirmed, idempotent revocation;
- driver-declared NetworkPolicy and ports (the PR hard-coded 8080/5901,
  UIDs 1000-1001 and peer labels);
- optional exclusive-control fencing;
- a per-protocol config catalog;
- a capability matrix surfaced to users (the PR silently locked audio,
  clipboard and files off).

## Decision

### 1. `v1alpha2`, a breaking change owned by the user

- `v1alpha1` stays the shipped version until the next release, 0.8.0
  (Q6). Nothing is released from main while the refactor is in
  progress.
- **Decided (Q12):** a new API version `v1alpha2` **replaces**
  `v1alpha1` in 0.8.0 as the single served and stored version. No
  conversion webhook, no double-serve: the operator webhook stays
  optional (`operator.webhook.enabled`) as today.
- **Alternative considered and rejected for the alpha:** double-serve
  `v1alpha1` + `v1alpha2` with a conversion webhook, as ADR 0002 § 2
  prescribes. Rejected because the conversion webhook must be always
  on (a hard dependency of every CRD read, and its downtime blocks
  list/get), the `caBundle` and Service name cannot be templated in the
  Helm `crds/` directory, round trips must be lossless, and a
  `storedVersions` migration is needed before `v1alpha1` is dropped.
  To revisit once the API reaches beta.
- **Migration is the user's responsibility.** A migration guide and a
  small offline converter script ship with 0.8.0; the procedure is in
  § 7.
- The REST API stays `/api/v1`; its breaking changes land in the lot
  that touches each field (§ 8) and ship together in 0.8.0.
- Database: `sessions.protocol` and `remote_workspaces.protocol` are
  plain `TEXT` — no migration.
- The image catalog schema and coupling stay `v1`. Known limit: its
  `protocols` enum is closed (`vnc`, `rdp`, `kasmvnc` in
  `shared/catalog/schema/v1.schema.json`), so a future annex image
  (Selkies) needs a schema evolution.

### 2. Driver registry, two classes

A neutral shared package, `shared/protocol` (lot 1), replaces
`operator/pkg/params.Protocols()` (removed) as the **single source** of
protocol names, classes and placement rules: `Info{Name, Class,
Exclusive, RemoteAllowed, InClusterOS}`. Capabilities joined it in lot
2a (`Info.Capabilities`, § Capability matrix).
The default ports joined it in lot 4 (`Info.TemplateDefaultPort`,
`Info.RemoteDefaultPort`; served as `templateDefaultPort` /
`remoteDefaultPort`).

- **`guacd`** — `vnc`, `rdp`, `ssh` (`ssh` exists only for remote
  workspaces). The privileged path: WaaS owns the menus, the parameter
  registry and the image config. Kept as today, behind **one** guacd
  driver type, instantiated per in-cluster guacd protocol (`vnc`,
  `rdp`).
- **`annex`** — `kasmvnc`, later `selkies`. They bring their own native
  UI and plug in through the contract.

The kubebuilder `Enum` markers on `WorkspaceProtocol.Name` and the
`WorkspaceImage` protocol stay static copies (a marker cannot be
computed). The existing exhaustiveness guard
`operator/pkg/params/protocols_sync_test.go`
(`TestCRDProtocolEnumsMatchTheRegistry`) was re-pointed at the new
registry in lot 1: it compares the generated CRD enums with
`protocol.InClusterNames()`, the entries with a non-empty
`InClusterOS` (today: all but `ssh`), so a registry entry without its
enum copy, or the reverse, stays a red build.

### 3. Driver faces

The signatures are **sketches**, fixed in the lot that implements each
face; the operator face was fixed in lot 1.

**Operator** (`operator/internal/protocol/driver.go`). `Name()`;
`Enabled(tpl)`; `NeedsPolicy()`; `Credentials(ws, tpl) → Credential`;
`RenderConfig(tpl, PolicyDecision)`; `Contribute(BuildInput) →
PodContribution{Volumes, Mounts, Env, Sidecars, Annotations}`;
`ServicePorts(ws, tpl)`; `ManagedEnv()`.

- A driver is pure (no `ctx`): the controller
  (`operator/internal/controller/protocols.go`) does the I/O and
  assembles the pod. It resolves the owner's policy once per reconcile,
  and only when an Enabled driver `NeedsPolicy()` (kasmvnc; never for a
  guacd template), renders each config once and hands it to
  `Contribute` through `BuildInput.Config`, so the ConfigMap and the
  config-hash annotation cannot disagree.
- Class and exclusivity are registry data (`Info.Class`,
  `Info.Exclusive`), not driver methods. `ExtraResources`, `Ready` and
  `ImageProfile` are deferred to the lot that needs them. There is no
  admission method (below).
- `Enabled`: the kasmvnc driver delegates to
  `policy.TemplateHasKasmVNC`, which stays in `operator/pkg/policy` as
  the one kasmvnc predicate (since #382 the quota math reads
  `WorkspaceTemplateSpec.AgentEntry` instead) and reads the raw `spec.protocols`. The guacd driver reads
  `EffectiveProtocols()`, so a legacy template with no `protocols` block
  is covered (superseded by the Explicit protocols amendment).
- **Registry order** (`Registry.All`): exclusive protocols first, then
  the shared registry's order (`operator/internal/protocol/drivers`
  builds it). It orders every contribution and sets the credential
  priority: a workspace gets at most one generated password, the one of
  the first Enabled driver whose `Credentials` asks for it (one
  controller mechanism, `generatedCredential` / `ensureCredential` in
  `controller/credentials.go`). On a grandfathered kasmvnc+vnc template
  kasmvnc's `VNC_PW` therefore keeps winning; both guacd instances
  report the same `WAAS_DESKTOP_PASSWORD`.
- **Desktop env order** (part of the pod hash): the merged template env
  under the admitted, sanitized overrides (`protocol.MergedEnv`); every
  entry named in an Enabled driver's `ManagedEnv()` dropped, on a copy;
  each Enabled driver's `PodContribution.Env`, in registry order; the
  generated credential env last. Pinned by `TestDesktopEnvOrder` and
  the goldens.

**API.** `Schema()` (user params + config schema, exposed through
`/meta/protocols`); `RemoteAllowed()` (false for annex drivers — the
door to annex remote workspaces stays open, no work now);
`InClusterAllowed(os)`; `ValidateConfig`; `ValidateUserParams`;
`Capabilities(grants, cfg)`; `Connect/ResolveConnection`; an optional
heartbeat grace; `Extras` (e.g. the effective config).
`SessionCapabilities` replaces the kasmvnc-only `kasmvncShowSidebar`
bool with a generic extras map.

**One validation, two callers.** Admission is not a driver face. The
admission webhook and the api-server's template service call **one**
template-level function, `protocolrules.ValidateTemplate(spec)
*Violation`, in `operator/pkg/protocolrules` (under `operator/pkg`: the
api-server cannot import `operator/internal/...`); the API face's
`ValidateConfig` (lot 2) builds on it. Before lot 1 the api-server
re-implemented the webhook's guards in `template_service.go`, sharing
only the `params.Validate*` calls and `kasmcfg.PolicyManagedKeys` /
`ManagedEnvNames`; that copy is gone. The webhook's order is the
reference, pinned by its golden
(`operator/internal/webhook/v1alpha2/testdata/golden/template-rejections.json`)
and documented in the package doc; the API's first reported error
changed for some doubly-invalid inputs (§ Before/after matrix). The
exclusivity rule loops over `Info.Exclusive`, but its message keeps the
kasmvnc wording ("cannot be combined with vnc/rdp: it bypasses guacd"),
pinned by that golden. Since lot 5 a protocol entry's `config` and
`options` are checked against the registry's `Info.ConfigAllowed` and
`Info.OptionKeys` (§ 6), which replaced the two "`kasmvncConfig` /
`kasmvncShowSidebar` requires a kasmvnc protocol entry" checks along
with those fields. Admission must refuse every name in a driver's
`ManagedEnv()` (checked by the conformance suite, § 9). Since 0.8.0 the
two callers call `protocolrules.ValidateSpec`, which runs
`ValidateTemplate` first (§ Shared spec validation amendment).

**Gateway (wwt).** Annex handlers are mounted by prefix behind a common
mux (`wwt/internal/gateway`) that does token validation, session match
and `ConnectionInfo` resolution once. An annex is `Protocol() string`,
`Prefix() string`,
`Authorize(claims *auth.ConnectionClaims, info *proxy.ConnectionInfo) (status int, msg string)`
and `ServeHTTP(w, r, claims, info, sid, rest)`. `Heartbeat` did not
become an optional interface: it stays a required method of wwt's
`proxy.APIClient`, which the kasmvnc annex calls from its own
`ServeHTTP` while a desktop stream is open; the mux knows nothing of
it. Every annex protocol mounts under
**`/p/<protocol>/<session>`**, KasmVNC included — replacing the
hard-coded `/kasm` in `helm/waas/templates/ingress.yaml` and
`httproute.yaml`; the session cookie `Path` and every frontend URL
follow. Lot 3 switched wwt, Helm and all frontend URLs straight to
`/p/kasmvnc/<session>`, with no `/kasm/` alias (§ 8; Q1, answered).
What the generic mux must preserve from
`wwt/internal/kasm` is listed under Verified facts (d).

**Frontend.** A viewer-driver registry: `id`, `kind`, `Viewer`
component, `nativeCapabilities`, `menu(caps)`, `ConfigEditor` /
`ConfigView`, `defaultPort`, `osRules`, `exclusive`, `serverResize`,
`sidecarOverhead`. In addition, and **beyond the validated decisions**
(assigned to lot 4): the session menu's protocol comes from the
`/connect` result, not from the user preference, fixing the latent
mismatch in Verified facts (g).

### 4. Principles

1. **The driver applies rights, it never decides them.** It is the link
   between WaaS and the protocol. Policy decisions (clipboard,
   file transfer, audio, watermark) stay centralized in the platform
   (`operator/pkg/policy`: `ClipboardOf`, `FileTransferOf`, `AudioOf`,
   `WatermarkOf`). There are **two policy subjects**, deliberately
   carried by different types so they cannot be mixed up (Verified
   facts (h), § Lot 2b amendments):
   - **session grants**, for the **connecting user**, resolved live and
     uncached by the API at `/connect` and stamped into the token. They
     travel to wwt as `auth.ConnectionClaims` (the per-capability grant
     types of `shared/auth`), and inside the API as `driver.Grants`,
     which aggregates the same types for the API face;
   - **config-baked enforcement** (kasmvnc DLP, watermark, printing),
     for the **workspace owner**, resolved by the operator at reconcile
     time; it rolls the workload on a policy edit.

   The driver's `RenderConfig` receives the owner's reconcile-time
   decision as input and does not re-derive it; it does not see the
   connecting user's grants. That input is `PolicyDecision` (lot 1):
   the clipboard and download rights, the policy's raw watermark
   template and the owner's username, resolved by the controller
   (fail-closed zero value); rendering the watermark text is the
   kasmvnc driver's. For a shared workspace the two subjects
   differ: the driver applies the owner's policy, at reconcile time.
2. **A denial the driver cannot enforce is surfaced**, by blocking or
   warning; it is never presented as protected.
3. **Two families of features.** Protocol-specific menus (quality,
   display settings, native sidebars, the Selkies sidebar) stay with
   the protocol and are **not** modeled by the contract. *Centralizable
   capabilities* are defined by the platform — validated list:
   clipboard, file transfer, audio, key remap. Resize, gamepad,
   multi-screen, watermark and printing are classified per Q10 (§
   Resolved questions). For each capability, the driver declares the
   handlers it offers: `native`, `waas` (WaaS delegated, when the driver
   exposes the hook) or `unavailable(reason)`. The admin picks native
   vs WaaS only among the offered handlers; the choice is stored per
   protocol entry of the template (Q8). Deferred at lot 5: no
   capability offers two handlers yet, so the field lands with the
   first driver that does (§ Before/after matrix).
4. **Capability states surfaced to admin and user**: `supported`,
   `enforced-by-policy`, `unavailable(reason)`. Key remap stays a
   frontend feature; today it is guacd-only and the session menu hides
   it on kasmvnc silently, against `SessionOverlay`'s own "never
   silently different" rule (Verified facts (a)).
5. **Permissions and obligations have opposite polarity.** A permission
   grant (clipboard, files, audio) fails closed on its zero value:
   absent means denied. An obligation (watermark) does not: a new
   `watermark` grant key whose zero value means "no watermark" fails
   **open** when an older issuer omits it. Obligations therefore either
   stay reconcile-baked and out of the token, or get a key whose zero
   value means "obligation applies". Decided (Q9): reconcile-baked.

### 5. Image profile

An `imageProfile` block — user name, home path, uid/gid (within
bounds), credential env var name. **Shipped reduced at lot 5**: user
name and uid/gid only; the home path is the existing `homeMountPath`,
the credential env var is deferred (see Lot 5 amendments).

**Rule: lots 1-4 reproduce today's resolved values exactly; changes to
the defaults are accepted but land only in lot 5**, each listed in
§ Before/after matrix and visible as a reviewed update of the lot 1
golden fixtures — never hidden inside the refactor (Q2). Today's
values, which lots 1-4 keep:

| | user | home (empty `homeMountPath`) | uid/gid | credential env |
|---|---|---|---|---|
| guacd / waas-core-images | `waas_user` (vnc only; rdp: none) | `/home/waas_user` | none — no `runAsUser` set | `WAAS_DESKTOP_PASSWORD` |
| kasmvnc (kasmweb) | `kasm_user` | `/home/waas_user` in 0.7 (`EffectiveHomeMountPath()`, every protocol); `/home/kasm-user` since lot 5 (see Lot 5 amendments) | none on the desktop; 1000/1000 **only** as the sidecar's fallback identity | `VNC_PW` |

- 0.7 state (superseded by the Lot 5 amendments): `EffectiveHomeMountPath()`
  returned `/home/waas_user` for every protocol
  (`operator/api/v1alpha1/workspacetemplate_types.go:450-455` at tag
  `v0.7.0`); a kasmvnc template that left `homeMountPath` empty mounted
  there. A kasmvnc default of `/home/kasm-user` re-mounts the home and
  rolls every such workspace.
- WaaS sets no UID on the desktop (Verified facts (b)). A profile
  uid/gid is never set on the desktop container or the pod-level
  `securityContext` (the kasmvnc sidecar container's own
  `securityContext` is what it replaces); 1000/1000 is only the sidecar
  identity's fallback (`sidecarIdentity`,
  `operator/internal/protocol/kasmvnc/sidecar.go:128-151`).
- The `kasm_user` fallback lived in two places: the api-server
  (`api-server/internal/service/workspace_service.go`) and wwt
  (`wwt/internal/kasm/kasm.go`). Since lot 2b both read
  `protocol.Info.DefaultUser` (`shared/protocol`), as does the vnc
  `waas_user` default.
- A deviation from these values (e.g. a kasmvnc home default of
  `/home/kasm-user`) is a lot-5 item of § Before/after matrix.

Resolution order: **driver default → template override**. A third
tier, an image catalog hint, is **not in this plan**: the catalog
schema stays unchanged (§ 1; Q3). The template-level `imageProfile`
field lands in `v1alpha2` at lot 5; lot 2 uses driver defaults plus the
existing `homeMountPath` (Q4). A profile uid/gid ranks below the
workspace override `securityContext`/`podSecurityContext`, the template
`workload.securityContext`/`podSecurityContext`, and above the image
`USER`; it never stamps a `runAsUser` by itself, it only replaces the
sidecar's 1000/1000 fallback; bounds are `1..2147483647` and not a
driver-owned UID (Q5; no driver owns a UID yet, so that rule is not
implemented, see Lot 5 amendments).

Some fields are **driver-owned and not overridable** for security (e.g.
a separate streamer UID, credentials never mounted into the desktop
container). Out of scope: an operator-delivered bundle (a layout
contract such as Selkies' `/opt/waas-selkies/bundle`) — a Selkies-phase
topic.

### 6. Per-protocol config

A YAML **string** in the protocol entry, `spec.protocols[].config`, as
a first step: the same shape as the former `kasmvncConfig`, so the
converter (or a conversion webhook, in the alternative) copies it
verbatim. Structured objects may come later. `kasmvncConfig`
moved there (lot 5). `config` is the content of the protocol's own file
(`kasmvnc.yaml`), so `kasmvncShowSidebar` — a WaaS viewer boolean, not
a KasmVNC setting — must **not** go into it: it became a per-protocol
viewer-options map next to `config`,
`spec.protocols[].options: {showSidebar: "true"}` (Q7). Which protocol
takes a `config` and which option keys is registry data
(`Info.ConfigAllowed`, `Info.OptionKeys`, served by `/meta/protocols` as
`configAllowed` / `optionKeys`); every option is a `"true"`/`"false"`
flag.

### 7. CRD delivery and migration mechanics

Helm installs `crds/` but never upgrades it. Lot 5 added a
`crds-apply` Makefile target (server-side apply) that `dev-deploy` now
uses; nothing else upgrades CRDs.
Lot 5 delivers:

- a documented `kubectl apply --server-side --force-conflicts -f` step
  and a Makefile target running it. The workspaces and
  workspacetemplates CRDs are ~3,100 lines / ~200 KB each, close to
  the 256 KiB `last-applied-configuration` annotation of a client-side
  apply. `--force-conflicts` is required: the existing CRD objects are
  owned by Helm's or `kubectl apply`'s client-side field manager, and a
  server-side apply over them otherwise fails on field conflicts;
- a clear operator startup error when the installed CRD is too old
  (`operator/cmd/crdcheck.go`; messages in § Before/after matrix).

**Kubernetes constraint.** The API server rejects a CRD update whose
`spec.versions` no longer lists a version still recorded in
`status.storedVersions` (validation: every stored version must appear
in `spec.versions`). A version leaves `storedVersions` only through a
patch of the CRD's status subresource, which is safe only once no
object is still stored at that version — or when the CRD is deleted
and recreated. So the 0.8.0 CRDs (only `v1alpha2`) cannot be applied
over the 0.7 CRDs (`storedVersions: [v1alpha1]`) in place.

**Decided: single-version replacement (Q12).** The procedure is written
up in the 0.8 upgrade guide, with a converter script. The converter is
offline and best-effort: it never talks to the cluster, and it reports
each finding as `converted`, `check` or `must-fix` (exit 0, 2 when
must-fix items remain, 1 on a usage, IO or parse error). The procedure:

1. With the 0.7.x operator still running, export every WaaS CR
   (`workspaces`, `workspacetemplates`, `workspacepolicies`,
   `workspaceimages`).
2. Convert the export offline with the converter script
   (`v1alpha1` → `v1alpha2`: `kasmvncConfig` into
   `spec.protocols[].config`, `kasmvncShowSidebar` into
   `spec.protocols[].options`; the template's `homeSize`,
   `storageClassName`, `homeMountPath` and `homeVolume` metadata into
   the `spec.homeVolume` block, § Before/after matrix, "Template home
   volume").
   A template with `kasmvncConfig` but no kasmvnc protocol entry
   (possible while the webhook is off) cannot be represented in
   `v1alpha2`: the converter drops the field and reports it (`check`).
   A template with no `protocols` entry is refused at step 6
   (§ Explicit protocols amendment): the converter adds the entry 0.7
   synthesized, `vnc` on 5901 for linux and `rdp` on 3389 for windows,
   marked `default`, with the template's `spec.port` as its port when
   one was set, and reports it (`check`). `spec.port` no longer exists: the
   converter removes it from every template (0.7 ignored it on a
   template that declared protocols).
   A template whose `storageClassName` is an explicit `""` is refused
   at step 6 (§ Home volume claim amendment): the converter drops the
   empty value, which leaves the class unset (the cluster's default
   class), and reports it (`check`) rather than re-applying it. Under 0.7 such a
   template only produced homes that bound a pre-provisioned,
   class-less volume: check the reported templates before re-applying.
   The converter also reports the CRs that admission refuses at step 6
   (stored under 0.7 before a guard, or while the webhook was off): a
   Workspace override env using `valueFrom`; a template combining
   kasmvnc with vnc or rdp; a kasmvnc template whose `env` sets an
   operator-managed name (e.g. `KASM_SVC_AUDIO`; the converter's list is
   best-effort, the 0.8 webhook is the authority); a protocol outside
   the `v1alpha2` enum (e.g. `ssh`). These are `must-fix`: reported, not
   fixed. The user fixes them before re-applying, or disables
   `operator.webhook.enabled` for the duration of the migration. A
   kasmvnc template whose empty `homeMountPath` now resolves to
   `/home/kasm-user` is reported as `check`.
3. Delete the Workspaces while the 0.7.x operator still runs: its
   teardown finalizer **retains** each home PVC (Verified facts (i)),
   whatever the template's `placement.cleanup`. That policy is frozen
   in the `waas.xorhub.io/cleanup` namespace label at the namespace's
   creation, and the janitor only reclaims a `DeleteWhenEmpty`
   namespace that holds no waas-managed object, a retained home PVC
   included: editing a template changes nothing for existing
   namespaces, and the converter preserves `placement.cleanup` without
   a warning. Do not delete a target namespace by hand: it takes the
   retained PVCs with it.
   No Workspace may carry `waas.xorhub.io/delete-home: "true"`, and the
   converted file must not carry it either (the converter removes it).
   Remove it, or accept the loss of that home. The converter reports such a
   Workspace as `must-fix`, but removing the annotation from its output
   does not touch the live object: the user removes it on the **live**
   Workspace before deleting (the script prints the `kubectl annotate`
   command). Then delete the other CRs, and wait until their dependent
   objects (Deployments, Services, Secrets, ConfigMaps in the target
   namespaces) have disappeared.
4. Delete the four CRDs; this drops `storedVersions` with them. Only
   do it after step 3 has settled: once `v1alpha1` is no longer served,
   the garbage collector cannot resolve the `ownerReferences`
   (`apiVersion` `v1alpha1`) of surviving dependents, which then linger
   orphaned.
5. Apply the 0.8.0 CRDs and upgrade the release.
6. Apply the converted CRs. A Workspace re-created with the same
   `workloadName` (or name), `targetNamespace` and owner re-adopts its
   retained PVC by name (Verified facts (i)); workloads are recreated,
   so open sessions end and the portal has no workspaces between steps
   3 and 6.
   Every CR is a CREATE, admitted by the operator webhook, which is on
   by default (`operator.webhook.enabled: true`,
   `helm/waas/values.yaml:320`). The template webhook runs
   `protocolrules.ValidateTemplate` for every caller
   (`operator/internal/webhook/v1alpha2/workspacetemplate_webhook.go:53`):
   it refuses kasmvnc combined with vnc/rdp
   (`operator/pkg/protocolrules/protocolrules.go:124-130`) and
   operator-managed env names on a kasmvnc template (`:150-155`). The
   Workspace webhook refuses an override env with `valueFrom` for every
   caller (`workspace_webhook.go:143`, `:272-279`); it also requires
   `spec.owner` to match the caller (`:226-232`) and re-checks the
   owner's policy (the grandfathering of `:151` covers updates only),
   unless the caller is in `operator.policyBypass` (default
   `system:masters`, `values.yaml:364`; `workspace_webhook.go:187`). So
   the Workspaces are applied by such a caller (a cluster admin), and
   the CRs the converter reported at step 2 are refused unless fixed
   first or applied with the webhook off.

The api-server's DB rows that reference a deleted and re-created
Workspace survive the round-trip (read in code, not exercised live):
`sessions.workspace_id` is the Workspace's UID with no foreign key, and
`audit_logs` has none either. The re-created Workspace gets a new UID,
so its past session rows keep the old one and no longer point at a
live workspace.

**Rehearsal amendments (0.8 release).** Two rehearsals on throwaway k3d
clusters (0.7.0 to the 0.8 tree) ran the procedure end to end with every
Workspace paused: the retained home PVCs were re-adopted with unchanged
UIDs and the converted CRs were accepted with the webhook on. They did
not start a desktop session on a re-adopted volume. They found what the
steps above do not say:

- **Helm release record.** The 0.7 chart itself creates WaaS objects:
  WorkspacePolicy `default` and `admins`, WorkspaceImage `waas-images`
  and `kasm`, gated by `defaultPolicy.enabled`, `adminPolicy.enabled`,
  `catalogs.waasImages.enabled` and `catalogs.kasm.enabled`. Helm
  records them as `v1alpha1` in the release history, so once the 0.7
  CRDs are deleted the next `helm upgrade` fails with `unable to build
  kubernetes objects from current release manifest ... no matches for
  kind ... in version waas.xorhub.io/v1alpha1`. The fix is one last
  `helm upgrade` of the currently installed chart with those four values
  set to `false`, after the Workspaces are deleted and before deleting
  the other resources and the CRDs, then the upgrade to 0.8 with the
  **original** values, neither `--reuse-values` nor no values at all
  (both reuse the fix's four `false`, and the 0.8 chart would not
  recreate the `default` policy and the catalog). The same applies to
  any Helm release that holds WaaS objects; GitOps rendering with
  `helm template` is not affected.
- **Freeze and re-export.** A Workspace created or changed between the
  export and the deletion is lost. User access is stopped (the 0.7
  operator keeps running) and the export and conversion are redone just
  before the deletion.
- **Helm-owned objects.** The converter reports objects a Helm release
  owns (`check`) and never drops them; the user removes them from the
  converted file if their chart recreates them (a kept `waas-images`
  copy still points at the 0.7 catalog URL).
- **Backup.** Back up before the first destructive step (step 3): the
  raw, unconverted export from the last export, the home volumes' data
  by the cluster's own means, and the api-server's PostgreSQL database,
  although 0.8 needs no database migration.

**Alternative considered and rejected for the alpha: double-serve with
conversion** (§ 1). It would have needed: `v1alpha2` as storage version
(`+kubebuilder:storageversion`, none today) with `v1alpha1` served; an
always-on conversion webhook; `spec.conversion` naming a Service and a
`caBundle` that the untemplated `crds/` cannot carry (Q11, moot); an
operator RBAC grant on `customresourcedefinitions` (none today);
webhook markers re-pointed (they are pinned to `versions=v1alpha1`);
a CRD roughly twice the size; a `storedVersions` migration; a
lossless-conversion answer for a template with `kasmvncConfig` but no
kasmvnc protocol entry; and round-trip plus envtest coverage.

### 8. Lots

Each lot runs restitution → code → review → correction in fresh
subagents, on its own branch and worktree from local `main`. Nothing is
released from main until the whole refactor is complete and functional
(0.8.0), so a lot need not be non-breaking nor releasable on its own.
**Criterion after each lot**: main stays CI-green (`make check`) and
the dev stack stays functional. No transitional shims: a lot replaces
old fields directly instead of adding the new ones alongside. The lot 1
golden tests stay the refactor's safety net: they prove the refactor
itself changes nothing, and every later deliberate change shows up as a
reviewed update of those fixtures.

| Lot | Scope | Tier |
|---|---|---|
| 0 | This ADR (accepted), with the capability matrix and the before/after matrix | — |
| 1 | Shared registry + operator driver; KasmVNC and guacd behind it; credentials de-duplicated. **Success criterion**: the produced pods, ConfigMaps, Secrets and Services stay byte-identical, and so do the KubeVirt `VirtualMachine`s for rdp (§ 9, lot 1), except a legacy shape whose old output the API server rejected (§ Before/after matrix); existing tests green | complex |
| 2 | API driver; generic capabilities **replace** the kasmvnc-only REST / `SessionCapabilities` fields (frontend readers updated in the same lot); image profile replaces the hard-coded user names, with today's values (§ 5) | medium |
| 3 | Gateway annex handlers + generalized `/p/<protocol>/` prefix; wwt, Helm and **all** frontend kasmvnc URLs switched to `/p/kasmvnc/<session>` in the same lot, no alias (done; list below) | medium |
| 4 | Frontend viewer registry + capability-driven menu. Tests to port: the protocol-dependent `SessionOverlay` describe blocks (clipboard by protocol, kasmvnc effective config, image quality, keyboard remap, files, audio), the kasmvnc block of `DesktopPane.test.tsx` (15 tests, `describe` at `:190`), the `sessionResize` / `ProtocolParamsForm` / `TemplateDialog` / `CreateWorkspaceDialog` pins | medium |
| 5 | `v1alpha2` types (replacing `v1alpha1`, Q12) + CRD delivery (§ 7) + the § Before/after matrix items that touch produced objects (reviewed golden updates) + docs (list in Verified facts (f)). The former lot 6 (removal of old fields) merged into lot 5: with no release in between, no old field had to survive. **Done in this repo**: `v1alpha2` as the only version, `make crds-apply` and the operator's startup CRD check (`operator/cmd/crdcheck.go`); `protocols[].config` / `.options`; the kasmvnc home default; `imageProfile`, **reduced** to `user` / `uid` / `gid` (§ 5, § Lot 5 amendments); the legacy `valueFrom` password fix, in its own `fix(operator)` commit (now also a matrix row); the `AudioPolicy` CRD comment aligned with the policy scaffold (kasmvnc only); the finalized before/after matrix. **Moot**: the stale `applyPolicy` reference in the `kasmvncConfig` doc comment went with the field itself. **Deferred**: the native / WaaS handler field (Q8): no capability offers two handlers today; it lands with the first driver that does, likely Selkies. **Release notes**: the summary `feat(operator)!:` commit changes this ADR and the chart README's "Upgrading from 0.7 to 0.8" and carries a single footer linking the upgrade guide, so it reaches both changelogs (§ Before/after matrix, "Release notes"). **Shipped alongside**: the migration guide and the converter script (§ 7) | complex |

**Lot 3, places that carried `/kasm`**: all switched in the lot
(branch `feat/gateway-protocol-prefix`, PR #387). `/kasm/` now answers 404, pinned on the real route table by
`TestMuxRoutesKasmvncUnderItsProtocolPrefix` (`wwt/cmd/main_test.go`).

- wwt: `routePrefix` in `wwt/internal/kasm/kasm.go`, the only Go
  literal — the mux registration, the cookie `Path` and the path split
  read the annex's `Prefix()` (`wwt/internal/gateway/gateway.go`); the
  route table is `newMux` (`wwt/cmd/main.go`); the `/ws` refusal message
  for kasmvnc sessions (`wwt/internal/proxy/proxy.go`); tests
  `kasm_test.go` and `metrics_test.go`.
- Helm: `helm/waas/templates/ingress.yaml` and `httproute.yaml`, one
  prefix-match rule on `/p/kasmvnc` (a further annex protocol adds its
  own rule).
- Frontend: `vite.config.ts` (dev proxy); `components/DesktopPane.tsx`
  (iframe URL, and the client's desktop WebSocket `path` query setting,
  written `kasm/…` with no leading slash and missed by a first pass);
  `lib/annexCookie.ts` (cookie refresh `/waas/session`);
  `lib/kasmAudio.ts` (audio/mic WebSockets);
  `components/SessionFiles.tsx` (Files routes). Those four `src`
  files now build the prefix from `lib/kasmvncPath.ts`; tests
  `DesktopPane.test.tsx`, `SessionOverlay.test.tsx`,
  `SessionFiles.test.tsx`, `lib/annexCookie.test.ts`,
  `lib/kasmAudio.test.ts`.
- Smoke: `test/smoke/smoke_test.go` (WebSocket dial URL).
- Comment: `shared/kasmvncsidecar/kasmvncsidecar.go`.
- Docs: the path itself was updated in this lot, ahead of the lot-5
  list of Verified facts (f), `docs/smoke-connections.md` among them.

### 9. Development approach: test-driven

Every code phase writes the failing test first (red), then the minimal
change (green), then refactors, and reports the red-then-green evidence.
Reviews check that the tests pin behavior and were not weakened. First
tests per lot:

- **Lot 1** — before any refactor, characterization (golden) tests
  capturing what main produces today: pods, ConfigMaps, Secrets and
  Services for vnc and kasmvnc templates, the KubeVirt
  `VirtualMachine` for rdp, with and without a policy. The goldens
  assert:
  - the `waas.xorhub.io/pod-template-hash` annotation value
    (`operator/internal/controller/workload.go:29`) —
    `podTemplateFingerprint` hashes the `json.Marshal` of the pod
    template (`:35-39`), so a reordered list or a nil-vs-empty
    difference changes it and becomes `TemplateDrifted` and a roll at
    next resume. The rdp `VirtualMachine` has no such drift detection:
    its golden is the only guard;
  - the `waas.xorhub.io/kasmvnc-config-hash` annotation value
    (`operator/internal/protocol/kasmvnc/config.go:50`, set by the
    kasmvnc driver's `Contribute`);
  - the Service ports from `desiredServicePorts`
    (`workspace_controller.go:915-936`): one per protocol, the
    `audio` port when `AudioPortExposed()`, then each Enabled driver's
    `ServicePorts` (the sidecar port 4800, `kasmvncsidecar.Port`, when
    the sidecar is injected).

  Fixture matrix: kasmvnc with the sidecar on and off; explicit
  `VNC_PW` (no generated password, sidecar kept: it copies that entry);
  `credentialsSecretRef` (no generated password, no sidecar);
  `securityContext` / `podSecurityContext` overrides (sidecar identity
  follows); a legacy template with no `protocols` block (superseded by
  the Explicit protocols amendment); a
  grandfathered template mixing kasmvnc with vnc (kasmvnc's generated
  password wins, now through the registry order, § 3). Contracts lot 1
  must keep: the Secret names shared with the api-server through
  `v1alpha2.KasmSecretName` / `DesktopSecretName` (`waas-kasm-`,
  `waas-desktop-`, `operator/api/v1alpha2/credential_secrets.go:15-19`)
  and the env names `VNC_PW` / `WAAS_DESKTOP_PASSWORD`.

  Plus a shared driver-conformance suite every driver must pass,
  `protocoltest.Conformance(t, d, inputs...)`
  (`operator/internal/protocol/protocoltest`), on `BuildInput`s the
  driver is Enabled on: the driver's name is a registered in-cluster
  protocol (the CRD enum, § 2); `Contribute` is deterministic (ten
  calls marshal identically) and does not mutate its input; every env
  name it sets is in `ManagedEnv()`; admission
  (`protocolrules.ValidateTemplate`) refuses each `ManagedEnv()` name
  on the inputs it accepts, and at least one input must be accepted,
  because the real drivers' fixtures deliberately include old templates
  admission now refuses but the operator still reconciles; its Service
  port names are unique and not reserved (`audio` and the protocol
  names) and their numbers collide with no entry port nor the
  PulseAudio port; a generated `Credential` names its Secret, env and
  label; a driver with `NeedsPolicy() == false` produces the same
  output under another policy. The refusal of policy-managed config
  keys is tested where it lives
  (`TestValidateTemplateRefusesEverythingKasmVNCOwns`, `protocolrules`).
  "Every capability declared `unavailable` carries a reason" joins the
  suite in lot 2, with the capabilities.
- **Lot 2** — a driver unable to enforce a denial is surfaced, not
  reported as protected (§ 4.2); the session grants the API face
  reports (`driver.Grants`, API-internal) are the ones the token
  carries to wwt (the per-capability `shared/auth` types); a
  `/meta/protocols` schema contract test (shape and protocol list,
  next to `handler/meta_handler_params_test.go`); `RemoteAllowed`
  preserves today's kasmvnc remote refusal
  (`remote_workspace_service.go:173-182`); the image profile keeps the
  vnc-only `waas_user` default and no rdp default
  (`connection_info_test.go:144-145`, `:178-199`) and today's home
  path and uid/gid behavior (§ 5).
- **Lot 3** — gateway mux tests first: token validation, session/claims
  mismatch, 409 on the wrong protocol, `/p/<protocol>/<session>`
  routing, the session cookie `Path` = `/p/kasmvnc/<session>`; the 15
  existing `wwt/internal/kasm` tests (`kasm_test.go`) and
  `metrics_test.go` ported through the registry.
- **Lot 4** — pure `menu(caps)` function tests first, then the pinned
  `SessionOverlay` / `DesktopPane` tests ported.
- **Lot 5** — each § Before/after matrix item that touches a produced
  object lands as a reviewed update of the lot 1 golden fixtures, one
  item at a time; the operator's startup error when the installed CRD
  is too old; the converter script's tests on the
  fixture templates (a template with `kasmvncConfig` and no kasmvnc
  entry, the grandfathered kasmvnc+vnc template, a legacy template with
  no `protocols` block, superseded by the Explicit protocols
  amendment).

### 10. Out of scope (not prerequisites)

Taking KasmVNC out of "experimental" (separate task); the Selkies
driver (PR #343 is reference only); remote workspaces for annex
protocols (door left open only); the operator-delivered bundle.

## Capability matrix

Verified in code at lot 2a (main @ `5516f1b`); the data is
`shared/protocol` (`capability.go`), served by `GET
/api/v1/meta/protocols` as each protocol's `capabilities`, and pinned by
its shape and consistency tests and `TestUnenforcedDecisions`. It gives
the state, the default handler and the **enforcement**: how the
policy decision reaches the session — `gateway` (wwt applies the
connecting user's grant), `config` (the operator bakes the owner's
decision into the workload; soft against the occupant), `portal` (the
portal's page applies the connecting user's decision; soft against a
client that bypasses it), `param` (the
guacd parameter registry refuses the parameter that would enable it, for
everyone), `none` (a decision exists and nothing applies it: see
§ Unenforced decisions), `n/a` (no decision to apply). Cells read
*state · handler · enforcement*. `enforcement` is the single source of
truth for whether a denial is applied: `supported` together with `none`
means "ungoverned on this protocol, a denial is not applied", and the
per-session capabilities of lot 2b surface such a denial explicitly,
never as `supported`. The rdp column follows the code paths:
it is neither exercised by CI nor checked in a live session.

| Capability | vnc | rdp | ssh | kasmvnc |
|---|---|---|---|---|
| Clipboard | enforced-by-policy · `waas` · gateway: wwt's `StreamFilter` on every guacd tunnel (`wwt/internal/proxy/proxy.go:144`) | same as vnc | same as vnc | enforced-by-policy · `native` · config: Xvnc DLP in `kasmvnc.yaml` from the **owner's** policy (`operator/internal/protocol/kasmvnc/config.go:81-82`); the connecting user's grant only gates the session menu's manual exchange (`docs/clipboard.md` § Resolution chain — `kasmvnc`) |
| File transfer | enforced-by-policy · `waas` · gateway: the waas-agent's file routes under `/p/agent/{session}`, gated on the token (`wwt/internal/agent`), for an in-cluster linux desktop whose template declares the agent (§ waas-agent on vnc amendment); on a remote machine, `native`: guacd's SFTP as on ssh, to the same host with the SSH login stored for the endpoint, where it enables Files (SFTP) (§ Remote SFTP amendment); unavailable elsewhere (an undeclared template, an endpoint without Files or without a stored SSH login). `enable-sftp` stays `TierPlatform` | unavailable · param: `enable-sftp` / `enable-drive` are `TierPlatform`; in-cluster rdp is a windows VM, which has no agent | enforced-by-policy · `native` · gateway: guacd's SFTP with the session's host and credentials (a second SSH connection), on a remote endpoint that enables Files (SFTP); wwt sets `enable-sftp` and `sftp-disable-upload` / `sftp-disable-download` in the handshake from the connecting user's grant and its `StreamFilter` drops the file instructions of a denied direction (§ Remote SFTP amendment). `enable-sftp` stays `TierPlatform` | enforced-by-policy · `waas` · gateway: the sidecar routes gated on the token (`routeStatus`, `wwt/internal/agent/agent.go`); KasmVNC's own downloads blocked outright (`wwt/internal/kasm/kasm.go`) |
| Audio | enforced-by-policy · `native` · gateway: wwt sends `enable-audio=false` in the handshake when `audio.playback` is denied; no microphone | enforced-by-policy · `native` · gateway: `disable-audio=true` when `audio.playback` is denied, `enable-audio-input=false` when `audio.microphone` is | unavailable · n/a: guacd's ssh has no audio | enforced-by-policy · `waas` · gateway: the sidecar's `/audio` and `/mic` gated per direction (same `routeStatus`) |
| Key remap | supported · `waas` · n/a: the portal remaps before `sendKeyEvent` (`frontend/src/components/DesktopPane.tsx:399-414`) | same as vnc | same as vnc | unavailable · n/a: the session menu hides it on kasmvnc (`SessionOverlay.tsx:325-326`); `waas` feasible through the same-origin iframe, unverified (Verified facts (a)) |
| Resize (Q10: centralizable) | supported · `waas` · n/a: pod-exec `waas-resize`, in-cluster vnc only (`frontend/src/lib/sessionResize.ts:28`) | unavailable · n/a: no pod to exec into; guacd's `resize-method` unverified | unavailable · n/a: the size is sent once, at the handshake (`wwt/internal/guac/handshake.go:73`); the portal never calls `sendSize` | supported · `native` · n/a: the client's `resize=remote` (`DesktopPane.tsx:285`) |
| Watermark (Q10: obligation, § 4.5) | unavailable · **none**: guacd draws none, so a policy watermark is not applied | same as vnc | same as vnc | enforced-by-policy · `native` · config: rendered by Xvnc from `kasmvnc.yaml` (`config.go:84-85`), owner's policy, soft |
| Printing (Q10: permission) | unavailable · n/a: guacd's vnc has no printing | unavailable · param: `enable-printing` is not registered and the registry refuses unknown names (`params.go:598-605`) | unavailable · n/a | enforced-by-policy · `native` · config: `KASM_SVC_PRINTER` on when the owner's policy allows `download` (`operator/internal/protocol/kasmvnc/driver.go:146-153`), soft |
| Clipboard size limit (obligation, like the watermark) | unavailable · **none**: wwt's `StreamFilter` does not measure a stream, so a policy limit is not applied | same as vnc | same as vnc | enforced-by-policy · `native` · config: Xvnc's DLP `size` keys in `kasmvnc.yaml`, owner's policy, soft |
| Upload size limit (obligation) | enforced-by-policy · `waas` · gateway: as kasmvnc through the agent, as ssh over a remote endpoint's SFTP, wherever the file transfer cell applies | unavailable · **none**: no route of an rdp session reads the grant, so a policy limit is not applied | enforced-by-policy · `waas` · gateway: wwt's `StreamFilter` counts the bytes of each upload stream and ends the one that passes `fileTransfer.maxUploadBytes` (per file) | enforced-by-policy · `waas` · gateway: wwt caps the body of the sidecar's upload route on the connecting user's grant (`fileTransfer.maxUploadBytes` in the token), under the template's cap the agent applies |
| Idle disconnect (obligation) | enforced-by-policy · `waas` · portal: `/connect` sends `lifecycle.idleDisconnectAfter` as `capabilities.idleDisconnectSeconds` on every protocol (`api-server/internal/driver/driver.go`, `common.Capabilities`) and the session pane runs the one timer whatever the viewer (`frontend/src/components/DesktopPane.tsx`), soft | same as vnc | same as vnc | same as vnc |

The same data, with each capability's label and policy field, the
protocols' experimental and unverified markers and where they run
(remote, in-cluster OS), each cell's caveat, the settings WaaS writes
or refuses and those a template may open to its users, is exported to
`crd-schemas/support-matrix.json` (`make crd-schemas`, drift-checked):
the website renders its support table from that file.

Not modeled (Q10, protocol-specific until verified in a live session):
multi-screen (kasmvnc: an upstream client capability, unverified through
the iframe) and gamepad. The Selkies-only column of the provisional
matrix (from PR #343: clipboard, file transfer and audio locked off, key
remap to verify, resize fixed 1920x1080 or dual, multi-screen dual on
the Plasma profile, printing to classify) waits for its driver.

### Unenforced decisions (lot 2a)

Cells with enforcement `none`: a policy decision exists and nothing
applies it on that protocol. Lot 2b surfaces the denied grants among
them in `/connect`'s `capabilities.unenforcedDenials` (§ 4.2, § Lot 2b
amendments); this list and `TestUnenforcedDecisions` (`shared/protocol`)
change together.

Audio on guacd vnc and rdp was on this list until the gateway enforced
it: `wwt` imposes the connecting user's denials on the handshake
(`wwt/internal/guac/handshake.go`, `paramValue`) over the template's and
the user's parameters, on in-cluster and remote workspaces alike; a
granted direction forces nothing. No capability a session grant decides
is on the list today, so `unenforcedDenials` is currently never set.

- **Watermark on vnc, rdp, ssh and selkies.** An obligation (§ 4.5): a
  policy watermark is rendered only on kasmvnc; the same user's guacd
  and selkies sessions carry none (selkies: § Lot S-A amendment).
- **Clipboard size limit on vnc, rdp, ssh and selkies.** An obligation
  too: `clipboard.maxCopyBytes` / `maxPasteBytes` are applied only on
  kasmvnc; the other protocols transfer any size in an allowed
  direction.
- **Upload size limit on rdp and selkies.** An obligation too:
  `fileTransfer.maxUploadBytes` is applied by wwt on the waas-agent's
  upload route (kasmvnc; vnc where the agent serves it) and on the
  upload streams of a remote ssh or vnc endpoint's SFTP. Selkies uploads any
  size once `upload` is allowed; rdp has no file transfer to cap while
  guacd's parameters stay platform-blocked there.

Weaker than they look, though not `none`: every `config` cell holds
against the KasmVNC web client, not against the session's own occupant,
who owns Xvnc and can restart it (`docs/kasmvnc-internals.md` § Threat
model: soft vs governed); and kasmvnc's clipboard follows the **owner's** policy, so on
a workspace shared with a stricter guest the client's seamless clipboard
is bounded by the owner's policy, not the guest's (`docs/clipboard.md`
§ Resolution chain — `kasmvnc`).

## Verified facts (main @ `36cf0a7`)

Lot 1 moved the operator code; the file:line references below are as of
`36cf0a7` and are not rewritten.

**(a) Keyboard hook on the KasmVNC iframe.** The iframe is same-origin:
wwt serves the client under `/kasm/{session}`
(`frontend/src/components/DesktopPane.tsx:306`, `:147-150`). On load,
the pane binds a **capture-phase `keydown` listener on the iframe's
window** (`DesktopPane.tsx:502`) that replays each event on the portal
window (`forwardKey`, `:38-43`) and, if a portal handler called
`preventDefault`, stops it before KasmVNC's own handler; pinned by
`DesktopPane.test.tsx:499-529`. `onKasmMessage` (`:203-239`) only
handles `connection_state`, `idle_session_timeout`, `fullscreen` and
`clipboardrx` from the client — **no key message**. The remap itself
(`remapKeysym`, `frontend/src/lib/keyboard.ts:77`) runs only in the
guacd path (`Guacamole.Keyboard` `onkeydown/onkeyup`,
`DesktopPane.tsx:399-414`). `SessionOverlay.tsx:325-326` hides the remap
editor when `protocol === 'kasmvnc'`, while its header comment
(`:57`) says "never silently different". **What a WaaS remap on
kasmvnc would take**: the hook point exists (same-origin capture
listener), but (1) `keyup` is not intercepted today; (2) the remap table
is keysym-keyed while the iframe yields DOM `KeyboardEvent`s, so a
DOM→keysym mapping is needed; (3) the remapped key must be injected into
the client — either a synthetic `KeyboardEvent` inside the iframe
(untrusted event; whether KasmVNC's noVNC-derived keyboard handler
accepts it is unverified) or a call into the client's internals through
`contentWindow` (no stable API; the client's `postMessage` API exposes
no key action as far as WaaS uses it). Hence "to verify".

**(b) Container UID / securityContext.** WaaS sets **no default
UID, `runAsUser` or `fsGroup`** for the desktop: the operator passes the
template's `workload.securityContext` / `workload.podSecurityContext`
(`operator/api/v1alpha2/workspacetemplate_types.go:159-165`) to the pod
verbatim, each replaced wholesale by the workspace override when set
(`operator/internal/controller/workload.go:182-189`, `:208`, `:255`;
`workspace_types.go:110-116`). Unset, the image's own `USER` applies.
Overriding them is gated by `overrides.allowedFields`
(`securityContext`, `podSecurityContext`,
`workspacetemplate_types.go:30-36`), intersected with the policy's
`overrides.allowedFields` (`workspacepolicy_types.go:114-125`); platform
admins bypass both. The chart's default policy allows both fields
(`helm/waas/values.yaml:193-199`). The only hard-coded identity is the
**sidecar's fallback 1000/1000** when neither context sets one
(`kasmvncSidecarIdentity`,
`operator/internal/controller/kasmvnc_sidecar.go:158-176`). The image
catalog's `recommended.{podSecurityContext,securityContext}`
(`shared/catalog/catalog.go:95-105`) is a prefill hint copied into a
template only on explicit admin request, never read at reconcile time.
User names: `kasm_user` / `waas_user` are hard-coded in
`api-server/internal/service/workspace_service.go:864-886`, and
`kasm_user` again as wwt's upstream Basic-auth fallback
(`wwt/internal/kasm/kasm.go:320-323`); the `waas_user` default applies
to **vnc only** (in-cluster rdp is a Windows VM: no default user),
pinned by `connection_info_test.go:144-145` and `:178-199`.
In 0.7, `homeMountPath` defaulted to `/home/waas_user` for every
protocol (`workspacetemplate_types.go:354-361`, `:444-454`); lot 5
changes it for kasmvnc (Lot 5 amendments).

**(c) `/kasm` in Helm tests.** No test under `helm/waas/tests` pins the
`/kasm` route: the `kasm` hits are image/catalog values
(`operator_test.yaml:113`, `image_catalogs_test.yaml:74-87`) and the
kasmvnc upload body-size annotation (`ingress_test.yaml:68-87`). The
literal lives only in the templates (`ingress.yaml:19`, `:58-59`;
`httproute.yaml:50-53`). No test asserts route counts or paths.

**(d) What a generic annex handler must preserve**
(`wwt/internal/kasm/kasm.go`):

- reject NUL in the decoded path (`:128-131`);
- refuse a cross-origin WebSocket upgrade; absent `Origin` passes
  (`:138-142`, `sameOrigin` `:397-404` — compares host **with port**);
- token from `?token=` first, else the session cookie; validated by the
  shared validator; `claims.SessionID` must equal the path session
  (`:146-164`);
- `ConnectionInfo` cached 20 s, evicting expired entries on write since
  they hold the Basic password (`:66-70`, `:352-376`);
- protocol guard: the session's protocol must be the handler's
  (`:176-179`);
- session cookie set only on a query-token hit, `HttpOnly`,
  `SameSite=Strict`, `Secure` behind TLS or `X-Forwarded-Proto: https`;
  its `Path` is `routePrefix + sid` = `/kasm/<sid>`, **no trailing
  slash** (`routePrefix` `:53`, cookie `:181-192`);
- a WaaS-owned subtree (`/waas`) distinct from the protocol's: the
  cookie-refresh `/waas/session` (204, nothing upstream) and the sidecar
  routes gated by `agentRouteStatus` — fail-closed, 404 on unknown
  route, one method per route, list needs either file direction
  (`:200-215`, `:272-297`); sidecar unreachable = 503, not 502;
- protocol-specific deny-list before the proxy (the downloads block,
  `:231-234`, `isDownloadsPath` `:385-393`);
- heartbeat only on the desktop stream upgrade, not on assets nor on the
  audio WebSockets; gauge + heartbeat joined in a `defer` so a panic
  leaks neither (`:238-261`, `heartbeat` `:303-313`);
- upstream: strip `Cookie` and `token`, inject the Basic pair
  (`kasm_user` fallback), set `Origin` when absent, flush every write
  (`:319-350`).

The sidecar contract (port, env, route names, heartbeat interval,
reconnect grace) is in `shared/kasmvncsidecar`.

**(e) `ConnectionClaims` and a general `Grants`.** Today
(`shared/auth/claims.go:75-82`) the claims carry three flat objects —
`clipboard{copy,paste}`, `fileTransfer{upload,download}`,
`audio{playback,microphone}` — each fail-closed on its zero value.
wwt validates through `auth.VerifyConnectionToken`
(`wwt/internal/proxy/proxy.go:186`, `shared/auth/keys.go:114-128`):
`jwt.ParseWithClaims` (golang-jwt v5) with only
`WithValidMethods`, `WithIssuer`, `WithAudience` and
`WithExpirationRequired`. No strict decoding: neither `shared/auth` nor
wwt uses `DisallowUnknownFields` or a strict parser option, so unknown
claim keys are ignored.

- **Additive (no token break):** a Go `Grants` struct **embedded
  anonymously** in `ConnectionClaims` keeps the exact JSON keys
  (`encoding/json` flattens embedded structs); new optional
  **permission** keys (e.g. `keyRemap`) — an older wwt ignores them, a
  newer wwt reading an older token sees the zero value, i.e. denied,
  which is safe given the short token TTL. This holds for permissions
  only: an **obligation** key such as `watermark` reads its zero value
  as "no watermark", which fails open (§ 4.5, Q9).
- **Not additive:** nesting grants under a new `grants` key, renaming a
  key, or changing a bool to a tri-state/enum — old validators would
  read every grant as denied (fail-closed, but a behavior break during
  a rolling upgrade). `NewConnectionClaims`' positional signature
  (`claims.go:105`) is a Go API change only (2 production callers,
  ~15 test callers), not a wire change.

**(f) Docs to update at lot 5** (kasmvnc-specific fields or the `/kasm`
path): `docs/clipboard.md`, `docs/smoke-connections.md`,
`docs/image-catalog.md` (the catalog's `kasmvnc.defaults` drives the
template editor's `kasmvncConfig` section). ADRs 0001-0004 are history
and are not rewritten.

**(g) Session-menu protocol mismatch.** The overlay derives its protocol
from the user's preference (`SessionOverlay.tsx:148`,
`protoSwitch.active`), the pane from the server's answer
(`DesktopPane.tsx:276`, `result.protocol`).

**(h) Where policy is evaluated, and for whom.**
- At `/connect` by the api-server, for the **connecting user**:
  `resolvePolicyGrants` resolves the policy of the actor
  (`workspace_service.go:663-682`, `policy.Resolve` at `:672`, grants
  at `:677-679`), stamped into the token.
- At reconcile time by the operator, for the **workspace owner**:
  `kasmPolicyOf` (`operator/internal/controller/kasm_config.go:85-104`,
  `policy.IdentityOf(ws)` at `:95`) bakes DLP, watermark and printing
  into the kasmvnc config, whose hash rides the pod annotations so a
  policy edit rolls the workload (`workload.go:191-201`).

**(i) Deleting a Workspace CR retains its home PVC** (the migration
procedure in § 7 depends on it). Every Workspace carries the teardown
finalizer (`workspace_controller.go:157-166`); on deletion it runs
`finalizeHomeVolume` (`:141-145`, `:553-602`). The PVC has no owner
reference, so it is not garbage-collected; unless the Workspace carries
`waas.xorhub.io/delete-home: "true"` (`AnnotationDeleteHome`,
`operator/api/v1alpha2/identity.go:38`; stamped only by a portal
deletion that chose "delete", never by kubectl/GitOps), the PVC is labeled
`waas.xorhub.io/retained: "true"` and keeps its name, owner label and
quota charge. The api-server lists such PVCs through that label
(`ListRetainedVolumes`, `api-server/internal/service/volume_service.go:22-30`).
A Workspace (re)created with the same effective home PVC name —
`spec.homeVolumeName`, else `<EffectiveWorkloadName>-home`, where the
workload name is the frozen `spec.workloadName` or `ws-<CR name>`
(`workspace_types.go:247-255`, `homePVCName` `workspace_controller.go:546-551`)
— and the same owner re-adopts it (`ensureHomePVC`, `:622-677`;
another owner's PVC is refused, `:640-642`). Retention needs the
operator running while the CR is deleted: the finalizer, not
Kubernetes, does it.

**(j) Release setup.** The tags `v0.7.0` and `chart-0.7.0` exist. No
maintenance branch exists. `release-please-config.json` has two
packages (`.` → tag `vX.Y.Z`, `helm/waas` → tag `chart-X.Y.Z`) and
`bump-minor-pre-major: true`; `.github/workflows/ci.yml` runs
`release-please-action` (`:391-423`) on `push` to `main` only
(`:55`), with no `target-branch`.

**Others.** `params.Protocols()` at
`operator/pkg/params/params.go:499`; CRD enums at
`workspacetemplate_types.go:235` and `workspaceimage_types.go:12`;
`kasmvncConfig` / `kasmvncShowSidebar` at
`workspacetemplate_types.go:392`, `:398`; `kasmvncShowSidebar` in
`SessionCapabilities` at `api-server/internal/model/model.go:750-764`;
TCP readiness/liveness probe for every protocol at `workload.go:210-228`;
annex remote refusal at
`api-server/internal/service/remote_workspace_service.go:173-182`.

## Before/after matrix

The **single source of truth** for every change a user, an admin or an
API client sees between 0.7.x (`v1alpha1`) and 0.8.0 (`v1alpha2`). It
replaces the former "Deliberate behavior changes" list: items that
change a produced object landed in lot 5 as reviewed updates of the lot 1
golden fixtures, never inside the refactor lots (one lot 1 exception:
a legacy pod template the API server rejected before). **Finalized at
lot 5** (main @ `d9df7ba`): every "After" states what 0.8.0 ships.
"Before" references are as of tag `v0.7.0`, "After" references as of
`d9df7ba`. The matrix is published twice (§ Release notes below).

| Area | Before (0.7.x, `v1alpha1`) | After (0.8.0, `v1alpha2`) | User action | Lot |
|---|---|---|---|---|
| CRD version and delivery | `waas.xorhub.io/v1alpha1`, the only version, installed from the chart's `crds/` (Helm never upgrades it) | `v1alpha2` is the only served and stored version (`operator/api/v1alpha2`); no conversion webhook, no double-serve. The four CRDs stay in `helm/waas/crds/` and are applied with `make crds-apply`, i.e. `kubectl apply --server-side --force-conflicts -f helm/waas/crds/` (`dev-deploy` runs it). At startup the operator checks discovery (`operator/cmd/crdcheck.go`) and exits with a clear error: "API waas.xorhub.io/v1alpha2 is not served: the WaaS CRDs are missing or too old; apply them with: kubectl apply --server-side --force-conflicts -f <chart>/crds/"; "API waas.xorhub.io/v1alpha2 does not serve [<kinds>] …" when some kinds are missing; and, whenever the group still serves `v1alpha1` (a half-migrated cluster included), "old v1alpha1 WaaS CRDs are installed: they cannot be upgraded in place; export, convert and delete the CRs, then recreate the CRDs (0.8 migration procedure)" | Migrate (§ 7): export the CRs, convert them, delete the CRs then the four CRDs, apply the 0.8.0 CRDs (`make crds-apply` from a checkout, or the `kubectl` line on the chart's `crds/`) and upgrade the release, re-apply the converted CRs. Update the `apiVersion` of manifests you own (GitOps, policies, templates). A k3d dev cluster: `make dev-reset dev-bootstrap` (recreates the cluster; its data is lost) | 5 |
| Upgrade window | Helm upgrade | Workspaces are deleted and re-created: workloads are recreated, open sessions end, the portal has no workspaces between steps 3 and 6 of § 7. Home PVCs are retained, then re-adopted by name and owner (Verified facts (i)), only if the 0.7.x operator runs during the deletion (its finalizer detaches the PVC), no CR carries `waas.xorhub.io/delete-home: "true"` and no target namespace is deleted by hand. `spec.placement.cleanup` does not matter: it is frozen in the namespace label at creation and the janitor never reclaims a namespace holding a retained PVC. A re-created Workspace gets a new UID: the database's session rows (keyed by the old UID, no foreign key) and audit rows stay, but past sessions no longer point at a live workspace | Follow the order of § 7 and plan the window. **Before** deleting any Workspace, check that none carries `waas.xorhub.io/delete-home: "true"` (remove it, or accept the loss of that home) and that the 0.7.x operator is running: a plain `kubectl delete workspace` retains the home. Wait until the dependents (Deployments, Services, Secrets, ConfigMaps) have disappeared **before** deleting the CRDs, or they stay orphaned. Convert **before** re-applying: `kubectl` requests strict field validation by default and refuses a `v1alpha2` CR that still carries `kasmvncConfig` / `kasmvncShowSidebar` (`strict decoding error: unknown field "spec.kasmvncConfig"`; server-side apply: `field not declared in schema`); only `--validate=false` (or `warn`), or a client that does not request strict validation, stores the object and the API server silently prunes the field. With the webhook on (the default), apply the Workspaces as a caller in `operator.policyBypass` and fix first the CRs the converter reports (§ 7 steps 2 and 6) | 5 |
| Protocol name | Closed kubebuilder enum `vnc;rdp;kasmvnc` on `WorkspaceProtocol.Name` and on the `WorkspaceImage` protocol (`workspacetemplate_types.go:235`, `workspaceimage_types.go:12`); `params.Protocols()` hard-codes the names | Names come from the shared registry (`shared/protocol`), the single source; one shared validation (`protocolrules.ValidateTemplate`) for the admission webhook and the API. The CRD enum remains a static, sync-tested copy of the registry (§ 2), so a new protocol still needs a CRD regeneration | None: `vnc`, `rdp`, `kasmvnc` keep their names | 1 |
| REST: template validation, first reported error | The api-server ran its own copy of the protocol rules, in its own order | The webhook's order (§ 3). Messages, and the set of accepted and refused inputs, are unchanged; only the FIRST error reported for a doubly-invalid template changes, in three classes: (1) a PulseAudio port collision plus two `default` entries, on either OS (e.g. windows `vnc{exposeAudioPort, default}` + `rdp{port: 4713, default}`): was "at most one protocol may be marked default", now "protocols[rdp].port: 4713 collides with the exposed PulseAudio port"; (2) a PulseAudio port collision plus kasmvnc exclusivity, linux only since kasmvnc on windows fails its per-entry OS rule first (e.g. `kasmvnc{port: 4713}` + `vnc{exposeAudioPort}`): was the exclusivity message, now the collision message; (3) an entry with an empty name or a port ≤ 0 after an earlier entry breaking any per-entry rule (e.g. `[vnc, vnc, {}]`): was that per-entry message ("protocol \"vnc\" is declared twice"), now "each protocol needs a name and a port" (the API-only name/port check runs over all entries first) | API clients that match on the error text of such templates. Reordered again after 0.8.0 (§ Shared spec validation amendment) | 1 |
| Pod template, legacy kasmvnc template listing an operator-managed env | A kasmvnc template whose `env` lists an operator-managed name (e.g. `KASM_SVC_AUDIO`; stored before the guard), with the sidecar configured and no literal workspace override env: the managed-env drop edited the template's env slice in place, and the pod got an env var with an EMPTY name, which the Kubernetes API rejects: the workload could not be created or updated | The drop works on a copy; the pod gets the documented env order (§ 3); its pod template and hash differ from the old, never-applied one (`TestDesktopEnvOrder`). Such a template is refused at re-apply while the webhook is on (operator-managed env names on kasmvnc, § 7 step 6), so the fix matters only for a cluster that keeps the template without going through the webhook (applied with `operator.webhook.enabled: false`) | Reported by the converter; remove the managed name before re-applying, or disable `operator.webhook.enabled` for the duration of the migration. A kept template's workload now reconciles | 1 |
| Legacy `valueFrom` desktop password | A workspace override setting `VNC_PW` / `WAAS_DESKTOP_PASSWORD` through `valueFrom` (stored before the literal-only guard; the webhook and the API refuse it today) counted as an explicit password, yet was stripped from the pod: the desktop got no password env, and a kasmvnc workspace no sidecar | Such an override counts as absent: the operator generates the password Secret and env as for any workspace, and the kasmvnc sidecar follows it (`fix(operator)` `2307aa7`; § Lot 1 amendments). Such a Workspace is refused at re-apply while the webhook is on, for every caller (§ 7 step 6), so the fix matters only for a cluster that keeps it without going through the webhook | Reported by the converter; replace the `valueFrom` with a literal or drop the override before re-applying, or disable `operator.webhook.enabled` for the duration of the migration. A kept Workspace rolls once, at its next resume, and uses the generated password, not the referenced Secret | 5 |
| KasmVNC config | `spec.kasmvncConfig`, a YAML string on the template (`operator/api/v1alpha1/workspacetemplate_types.go:392`) | `spec.protocols[].config` on the kasmvnc entry, a YAML string with the same content (that of `kasmvnc.yaml`); the policy-managed keys stay refused inside it. Admission (webhook and API, `protocolrules`) refuses a `config` on an entry whose protocol reads none, per the registry's `ConfigAllowed`: "protocols[vnc].config: the vnc protocol reads no config file; set its guacd connection parameters in protocols[vnc].params" | Convert (the converter script moves it verbatim). A template with `kasmvncConfig` but no kasmvnc protocol entry cannot be represented and is reported by the converter (§ 7) | 5 |
| KasmVNC sidebar | `spec.kasmvncShowSidebar`, a bool on the template (`:398`) | `spec.protocols[].options: {showSidebar: "true"}` on the kasmvnc entry, a per-protocol viewer-options map (Q7). Every option is a string flag, `"true"` or `"false"`: quote it in YAML, since an unquoted `true` is a boolean and the CRD schema refuses it. Unknown keys are refused ("protocols[kasmvnc].options: unknown option … (allowed: showSidebar)"), and so is any option on a protocol that takes none (registry `OptionKeys`) | Convert (converter script); quote the value in hand-written manifests | 5 |
| Native vs WaaS handler | Fixed per protocol; no admin choice | Unchanged: each capability's handler is served read-only (`capabilities[].handler` in `/meta/protocols`) and no template field stores a choice. **Deferred**: no capability offers two handlers today, so there is nothing to choose; the field (Q8) lands with the first driver that offers both, likely Selkies | None | 2 (served handler); field deferred |
| `imageProfile` | New. User names `kasm_user` / `waas_user` hard-coded in the api-server and wwt; sidecar identity falls back to 1000/1000 (§ 5) | Optional `spec.imageProfile`, **reduced** to `user`, `uid`, `gid` (§ Lot 5 amendments); templates without it produce byte-identical objects. `user` replaces the default user (vnc `waas_user`, kasmvnc `kasm_user`; rdp and ssh have none) of the protocol a connection resolves to, below a credentials Secret's username, never on a remote workspace; on kasmvnc it is the HTTP Basic user wwt injects. `uid`/`gid` replace only the kasmvnc sidecar's 1000/1000 fallback, below every workspace and template `securityContext` / `podSecurityContext`, and are never set on the desktop container or the pod-level `securityContext` (the kasmvnc sidecar container's own `securityContext` is what they replace). Refused (webhook and API): a `user` that is not 1 to 64 printable characters without whitespace or `:`; a `uid`/`gid` outside `1..2147483647`; `uid`/`gid` without a kasmvnc entry; `user` without a protocol that has a default user. The home path is `homeVolume.mountPath` (row below); `credentialEnv` is deferred | None. Set it only when the image's user or uid differs from the driver default; WaaS creates no account, so the image must already register that user (with the injected `VNC_PW` on kasmvnc), or every connection gets a 401 | 2 (driver defaults, today's values), 5 (field) |
| KasmVNC home default | Empty `homeMountPath` mounts `/home/waas_user` for every protocol (`EffectiveHomeMountPath()`, `operator/api/v1alpha1/workspacetemplate_types.go:450`) | Empty `homeVolume.mountPath` (the former `homeMountPath`, row below) mounts `/home/kasm-user` on a template with a kasmvnc entry, `/home/waas_user` otherwise (a grandfathered kasmvnc + vnc template counts as kasmvnc, but admission refuses it at re-apply while the webhook is on, § 7 step 6); an explicit value wins (`EffectiveHomeMountPath`, `operator/api/v1alpha2/workspacetemplate_types.go`). `/home/kasm-user` is the `HOME` of `kasmweb/terminal:1.19.0` (uid/gid 1000, verified). The pod template changes: such workspaces roll at their next resume (`TemplateDrifted` meanwhile; a migration recreates them anyway). No data is removed: the same PVC appears at the new path, and the Files panel now shows the desktop's real home | Set `homeVolume.mountPath: /home/waas_user` explicitly to keep the old mount; otherwise expect the roll and the files under the new path | 5 |
| Template home volume | Four loose fields on `WorkspaceTemplate.spec`: `homeSize`, `storageClassName`, `homeMountPath`, and `homeVolume.labels` / `.annotations`; the PVC is always `ReadWriteOnce`; nothing constrains a later edit of the size or the class (existing PVCs ignore both) | One block, no alias for the old fields: `spec.homeVolume.mountPath` (same defaults and pattern as `homeMountPath`) and `spec.homeVolume.volumeClaimTemplate` with `metadata` (labels and annotations only; same in-place sync, ledger and reserved-key refusals as before, now reported under `homeVolume.volumeClaimTemplate.metadata.labels` / `.annotations`) and `spec`, a Kubernetes `PersistentVolumeClaimSpec` passed as is to a home volume at its creation, defaulted to `accessModes: [ReadWriteOnce]` and a 10Gi storage request. The produced objects are the same for a converted template: the pods are byte-identical (controller goldens unchanged), the PVC has the same spec (unit-tested, no golden covers it). Refused by the template webhook on UPDATE only (and by the API as a 400): a `storageClassName` change once it is set (unset to set is admitted), and a smaller `resources.requests.storage` (absent counts as 10Gi). Refused on CREATE and UPDATE: `volumeMode: Block` (the home is mounted as a filesystem), and an explicit `storageClassName: ""` (Kubernetes reads it as "no class, static binding", not as the default class; an update keeping a `""` the template already stores is admitted, and `""` counts as unset for the immutability rule). Not vetted, the cluster's to control: `volumeName`, `selector`, `dataSource`, `dataSourceRef`. On an existing PVC only a larger size is followed: the workspace's own volume is expanded in place, grow-only, when the storage class allows it, a refusal being a Warning event; its other claim fields are not rewritten. The REST template shape follows (row "REST: template home volume") | Move the fields in every template manifest: `homeSize` to `homeVolume.volumeClaimTemplate.spec.resources.requests.storage`, `storageClassName` to `homeVolume.volumeClaimTemplate.spec.storageClassName`, `homeMountPath` to `homeVolume.mountPath`, `homeVolume.labels` / `.annotations` under `homeVolume.volumeClaimTemplate.metadata`. The old fields no longer exist in the CRD: `kubectl`'s default strict field validation refuses a manifest that still sets them, and a client that does not validate has them pruned silently (a 10Gi volume of the default class at the default path). The migration re-apply is a CREATE (§ 7 step 6), so the UPDATE refusals do not apply to it; a re-created Workspace re-adopts its retained PVC, which is then grown to the template's size if the template asks for more. A 0.7 template carrying `storageClassName: ""` would be refused at that re-apply; the converter drops the empty value and reports it (§ 7 step 2) | post-5 (home volume claim) |
| REST: template home volume | The template view and input carry flat `homeSize`, `storageClassName`, `homeMountPath`, and `homeVolume{labels,annotations}`; the portal's General tab edits the first three, a Workspace sub-tab the metadata | The CR block under the same names, no alias: `homeVolume{mountPath, volumeClaimTemplate{metadata{labels,annotations}, spec}}`, `spec` being the whole `PersistentVolumeClaimSpec`, passed through (`restHomeVolume`, `specFromInput` in `api-server/internal/service/template_service.go`). Same refusals as the webhook, as 400s naming the same paths; a malformed quantity fails the body's decoding (400 `invalid JSON body: homeVolume.volumeClaimTemplate.spec.resources.requests.storage must be a valid quantity (e.g. 10Gi)`; the `invalid JSON body: <reason>` form is new on every endpoint). A create or update still sending `homeSize`, `storageClassName` or `homeMountPath` with a value gets a 400 naming the new place, and so does a non-empty `labels` / `annotations` directly under `homeVolume` (`homeVolume.labels moved to homeVolume.volumeClaimTemplate.metadata.labels`: ignoring them would wipe the block, and the operator would remove those keys from existing volumes); their empty values are ignored. An empty storage class is unset in both directions: never written, and a CR holding `""` is served without it. The portal edits the same three keys in a "Home volume" frame of the General tab and the metadata in its sub-tab, and sends the block back whole, so the claim fields it has no control for survive an edit | API clients that read or write those fields: read and write the nested block | post-5 (home volume claim) |
| Pod identity | WaaS sets no `runAsUser` / `runAsGroup` / `fsGroup` on the desktop (Verified facts (b)) | Unchanged: `imageProfile.uid`/`gid` are never set on the desktop container or the pod-level `securityContext` (the kasmvnc sidecar container's own `securityContext` is what they replace) | None | none |
| KasmVNC session URL | `/kasm/<sid>/...`: iframe `vnc.html` (`DesktopPane.tsx:306`), session cookie `Path` `/kasm/<sid>`, Files routes, audio and mic WebSockets, cookie refresh `/waas/session` | `/p/kasmvnc/<sid>/...`: every one of those follows (§ 8, lot 3 list); no `/kasm/` alias, `/kasm/` answers 404; open sessions end at upgrade | None for portal users, who reconnect. Bookmarks, external proxies and WAF or path allow-lists on `/kasm` must be updated | 3 |
| wwt annex session cookie | `waas_kasm`, the gateway's session cookie for every annex protocol (the name predates the mux) | `waas_annex` (`cookieName` in `wwt/internal/gateway/gateway.go`), same attributes and `Path`; no alias | None: open sessions end at upgrade anyway. A proxy or WAF that matches the cookie by name must be updated | post-5 (annex naming) |
| Ingress / HTTPRoute | A `/kasm` path rule (`ingress.yaml:58-59`, `httproute.yaml:50-53`) routes to wwt | A prefix-match rule on `/p/kasmvnc` (one rule per annex protocol), same backend | None with the chart's Ingress or HTTPRoute. Custom ingress or gateway objects not rendered by the chart: replace the `/kasm` rule | 3 |
| Chart-internal API references | The chart's own CRs (`admin-policy.yaml`, `default-policy.yaml`, `image-catalogs.yaml`, `NOTES.txt`) and the `ValidatingWebhookConfiguration` (`operator/webhook.yaml:61-81`, `apiVersions: [v1alpha1]`) use `v1alpha1` | They use `v1alpha2`; no `v1alpha1` is left under `helm/waas/templates` or `helm/waas/crds` | None | 5 |
| Helm values and env names | `operator.kasmvncSidecar.*`, `operator.webhook.enabled`, `VNC_PW`, `WAAS_DESKTOP_PASSWORD`, Secret prefixes `waas-kasm-` / `waas-desktop-` | **Unchanged.** No rename; `operator.webhook.enabled` keeps its meaning, since there is no conversion webhook | None | none |
| REST: quota status sidecar overhead | `QuotaStatus.kasmvncSidecarOverhead`, a kasmvnc-named field for a generic concept (`api-server/internal/model/model.go`) | Renamed `sidecarOverhead`, same shape (`{cpu, memory}`) and same value: the cpu/memory a protocol sidecar adds on top of the desktop sizing (the name § 3 gives the planned viewer registry field). No alias | API clients that read `kasmvncSidecarOverhead` read `sidecarOverhead`. Since moved, no alias, to each template's `sidecarOverhead` (#386: it depends on the template's own sidecars) | post-5 (annex naming) |
| REST: session capabilities | `SessionCapabilities.kasmvncShowSidebar`, a kasmvnc-only field (`api-server/internal/model/model.go:763`) | `kasmvncShowSidebar` is gone: the generic `extras` map (`model.go:766-769`) carries `showSidebar: "true"` when the template's kasmvnc entry opts in (`options.showSidebar`). New: `unenforcedDenials` (lot 2b), the capabilities whose denial the session's protocol does not apply | API clients that read `kasmvncShowSidebar` read `extras.showSidebar` | 2 |
| REST: template DTO | Template carries `kasmvncConfig` and `kasmvncShowSidebar` (`model.go:362-370`) | The same data under each protocol entry's `config` and `options` (`model.go:343-351`), validated as above. A create or update still sending `kasmvncConfig` or `kasmvncShowSidebar` with data gets a 400 naming the new place ("kasmvncConfig moved to protocols[].config: …"); an absent field, JSON `null` and the empty values (`""` / `false`), which a pre-upgrade portal still sends, are accepted and ignored (`specFromInput` in `api-server/internal/service/template_service.go`). New, additive: `imageProfile` (`user`, `uid`, `gid`, the CR block verbatim; `model.go:401-403`) | API clients that read or write those fields | 5 |
| REST: kasmvnc routes | `GET /api/v1/workspaces/{id}/kasmvnc-config` (`workspace_handler.go:247`), `GET /api/v1/meta/kasmvnc-managed-keys` (`meta_handler.go:71`) | Both removed. `GET /api/v1/workspaces/{id}/protocols/{protocol}/config` (`api-server/internal/server/router.go:123`; 404 when the workspace's template does not declare the protocol or it has no config); the managed keys are each entry's `managedConfigKeys` in `GET /api/v1/meta/protocols` | API clients that call them | 2 |
| REST: `/meta/protocols` | `GET /api/v1/meta/protocols`: each protocol's `name` and guacd `params` | Each entry keeps `name` and `params` and gains (`protocolMeta` in `api-server/internal/handler/meta_handler.go`): `class` and `capabilities[{name,state,handler,reason,enforcement}]` (lot 2a); `managedConfigKeys` (lot 2c); `exclusive`, `remoteAllowed`, `inClusterOs`, `templateDefaultPort`, `remoteDefaultPort` (lot 4; a port is 0 where the protocol cannot be declared); `configAllowed`, `optionKeys` (lot 5); `defaultUser` (empty where the protocol has none), `readsProfileIdentity` (after lot 5: the facts the webhook gates `imageProfile` on, read by the template editor). Every list is an array, never `null`. The sketched per-driver `Schema()` (user parameters and config schema) never landed: `params` stays the guacd parameter registry and `config` has no served schema. Pinned by `TestMetaProtocolsShape` and the portal's fixture. The body is cached one hour (`Cache-Control`), so a browser may read a pre-upgrade body for up to an hour (§ Lot 4 amendments) | API clients that read it (the portal reads the new fields) | 2, 4, 5 |
| Session menu protocol | Derived from the user's preference (`SessionOverlay.tsx:148`), while the pane follows the server's answer (`DesktopPane.tsx:276`): the two can disagree | The protocol `/connect` answered (`frontend/src/pages/ConnectPage.tsx:262` passes it, `SessionOverlay.tsx:139`); the preference only until `/connect` answers | None | 4 |
| Policy, grants, capability states | Policy decisions in `operator/pkg/policy`; kasmvnc silently hides the key remap | Same decisions, same package, same token keys (permissions only, additive; no wire break). Each protocol's capability states (`supported`, `enforced-by-policy`, `unavailable` with a reason) are served by `/meta/protocols`, and the session menu is derived from them (`frontend/src/lib/viewers/menu.ts`): key remap on kasmvnc shows as unavailable with its reason instead of disappearing, and a denial the protocol does not enforce shows a warning, never as protected. No admin screen lists the states: admins read them from `/meta/protocols` | None | 2, 4 |
| Placed-namespace NetworkPolicy | The operator's `waas-default-ingress` NetworkPolicy in an operator-created (placed) namespace admits ingress from the CR namespace and the platform namespace on every port | Same peers, but only on the TCP ports the workspace Services of the namespace expose (protocol ports, the PulseAudio port when exposed, the kasmvnc sidecar port; `namespaceIngressPorts`, `operator/internal/controller/placement.go:236-273`) | None with the chart; anything else that reached a desktop port no Service exposes from those namespaces must go through a Service port | none (PR #379) |
| guacd `audio-servername` | A template or user value of the vnc `audio-servername` connection parameter overrode the default (the session host) | Platform-managed, like `hostname` and `port`: vnc always gets the session host, other protocols get none; a template or user value is ignored (`wwt/internal/guac/handshake.go:117-125`); the registry still accepts the parameter and says it has no effect (`operator/pkg/params/params.go:158-161`) | Templates that set it: remove it (it is ignored) | none (PR #379) |
| `AudioPolicy` scope | The `AudioPolicy` CRD comment read as a gate for every protocol, while the policy scaffold said kasmvnc only | Both say it: enforced on kasmvnc only (`operator/api/v1alpha2/workspacepolicy_types.go:80-87`, `api-server/internal/scaffold/scaffold.go:67-68`), where wwt gates the sidecar's `/audio` and `/mic`. On guacd vnc and rdp nothing applies the decision: a denial the session switches on is surfaced in `capabilities.unenforcedDenials` and as a session-menu warning (§ Unenforced decisions) | None; know that `audio` denies nothing on guacd sessions | 2 (surfacing), 5 (CRD text) |
| guacd audio enforcement | `audio.playback` / `audio.microphone` had no effect on vnc and rdp sessions | The gateway switches a denied direction off; a policy without an `audio` block mutes vnc and rdp (superseding the row above) | Grant `audio.playback` in the policies whose users need sound | none |
| No change: REST API version | `/api/v1` | `/api/v1` (only the fields above change) | None | none |
| No change: database | `sessions.protocol`, `remote_workspaces.protocol` are plain `TEXT` | Unchanged, no migration | None | none |
| No change: image catalog | Schema and coupling `v1`, closed `protocols` enum | Unchanged (a future annex image needs a schema evolution) | None | none |
| No change: guacd (`vnc`, `rdp`, `ssh`) | One guacd path with the parameter registry | Same behavior, behind one guacd driver type; pods, ConfigMaps, Secrets and Services stay byte-identical (lot 1 goldens), rdp KubeVirt `VirtualMachine`s too, except for the owner references' `apiVersion` (`v1alpha2`) and the legacy `valueFrom` row above | None | 1 |
| Template protocols | `spec.protocols` is optional. A template declaring none gets one synthesized entry (`EffectiveProtocols()`): `vnc` on 5901 for linux, `rdp` on 3389 for windows, marked default; `spec.port` overrides only that port and is ignored once `protocols` is set. The REST template view and input carry a top-level `port`, and the portal's editor saves a template with no protocol | `spec.protocols` is required with at least one entry and nothing is synthesized: the operator, the api-server and the portal read the declared list only (§ Explicit protocols amendment). `spec.port` is removed, no alias. A template without protocols is refused by the CRD schema (`spec.protocols: Required value`; an empty list: `should have at least 1 items`), then by the template webhook and the REST API with the same words, `protocols: a template must declare at least one protocol` (a 400 on create and update). A manifest still setting `spec.port` is refused by `kubectl`'s default strict field validation (`unknown field "spec.port"`), or has it pruned silently by a client that does not validate. The REST template view and input lose the top-level `port`: each entry of `protocols` carries its own; a body still sending it has it ignored. A template that declares its protocols produces the same objects (controller goldens unchanged). The portal's editor starts a new template with no protocol (picking a catalog image fills it) and holds a save while the list is empty | Declare the protocol in every template manifest that has none (`vnc` 5901 on linux, `rdp` 3389 on windows, or the port `spec.port` gave) and drop `spec.port`; the converter does both and reports the templates it completed (§ 7 step 2). API clients that create or update templates: always send `protocols` (a body without it now gets a 400), and read the port from its entries | post-5 (explicit protocols) |
| Template webhook refusal reason | Every refusal of a WorkspaceTemplate carried the reason `[InvalidProtocolParams]`, whatever the rule (a schedule or a storage class refusal included) | One reason for every template refusal, `[InvalidTemplate]` (`deny` in `operator/internal/webhook/v1alpha2/workspacetemplate_webhook.go`); the messages after it are unchanged | Scripts or alerts that match the old `[InvalidProtocolParams]` text: match `[InvalidTemplate]` | none |
| No change: `vnc` / `rdp` templates that declare their protocols | Template fields unchanged | Same fields, minus `spec.port` (row "Template protocols"); the `apiVersion` moves (converter) | Convert | 5 |
| No change: connection token | `clipboard`, `fileTransfer`, `audio` claims, fail-closed on the zero value | Same JSON keys; new keys, if any, are optional permissions | None | none |

### Release notes

The ADR section above is the source. It reaches the three audiences
as follows:

1. **ADR 0005**: this matrix, finalized at lot 5.
2. **Migration guide** (with the converter script): the § 7 procedure
   and the changes grouped by audience; it links this matrix as the
   exhaustive list.
3. **Release notes**: generated by release-please from Conventional
   Commits, not written by hand. The breaking commits since `v0.7.0`
   are `feat(operator)!:`, `refactor(api-server)!:` and
   `refactor(wwt)!:`. Three carry a short prose `BREAKING CHANGE:`
   footer (`995b5fd` the kasmvnc home default, `235170e` the `v1alpha2`
   rename, `a74b1cf` `/p/kasmvnc`); the others render their subject
   only, including `fb0ee92` (the kasmvnc config and sidebar moved into
   the protocol entry), which changes the CRDs, and the three
   `refactor(api-server)!:` commits (`0bcf27b`, `a8ed226`, `c2f1afc`).
   A summary `feat(operator)!:` commit covers the footerless ones: it
   changes this ADR and the chart README ("Upgrading from 0.7 to
   0.8"), so it reaches both changelogs, and carries one
   `BREAKING CHANGE:` footer linking the upgrade guide.

What `release-please-config.json` and `.github/workflows/ci.yml`
configure, and how release-please 17.13.1 (the version
`release-please-action` v5.0.4 depends on) renders it:

- `"bump-minor-pre-major": true` (top level): a breaking change bumps
  the minor while the version is below 1.0, so 0.7.x becomes 0.8.0.
- Two packages with separate release PRs
  (`"separate-pull-requests": true`): `.` (`release-type: simple`,
  `"exclude-paths": ["helm/waas/"]`, changelog `CHANGELOG.md`) and
  `helm/waas` (`release-type: helm`, `"changelog-sections"`: `feat` to
  Features, `fix` to Bug Fixes, `chore` to Chores). A commit appears in
  the package whose paths it touches, so a breaking commit touching only
  `helm/` lands in the chart's changelog, not the root's; one touching
  both (the CRDs live in `helm/waas/crds/`) lands in both. A commit that
  touches no file lands only in the chart package: the root package's
  `exclude-paths` keeps a commit only if one of its files is outside
  `helm/waas/`. A summary commit therefore changes real files under
  both packages.
- No `changelog-sections` is set for the root package, and none lists a
  breaking-changes section for the chart package. Both changelogs still
  render a `### ⚠ BREAKING CHANGES` section (`CHANGELOG.md:6`, `:130`,
  `:148`, `:168`, `:244`; `helm/waas/CHANGELOG.md:6`, `:76`, `:101`,
  `:132`, `:170`), one bullet per breaking commit, prefixed by the
  scope when the commit has one; for commits with a `BREAKING CHANGE:`
  footer the bullet carries the footer text (for example
  `CHANGELOG.md:8`, from a `fix(api-server)!:` commit, and `:170`, from
  a `feat(frontend)!:` one). Of several footers in one commit only the
  last is rendered, so a summary commit carries a single footer. A `!`
  commit with no `BREAKING CHANGE:` footer renders its
  subject only (`CHANGELOG.md:9`, `:132`, unscoped; `:172`, from
  `aa76c9a`, a `feat(operator)!:` whose body has prose but no footer). A multi-line footer is flowed into
  one bullet, so tables do not survive. The mechanism is
  release-please's default, not something this repository configures.
- `refactor(...)!:` commits are listed twice: under the breaking
  section and under "Code Refactoring" (root) or a lowercase `refactor`
  section (chart, whose `changelog-sections` does not list the type).
- Merge commits (`Merge pull request #…`) do not parse; a conventional
  line in their body without `!` becomes an extra entry (0.8.0 lists the
  `imageProfile` feature and the `valueFrom` fix twice), one with `!`
  is dropped.
- `ci.yml` runs `googleapis/release-please-action` (v5.0.4) on
  `push` to `main` with `config-file` and `manifest-file` only. The
  GitHub Release body is the changelog section; the `promote` job
  appends a digest table to it (guarded by `grep '^## Images'` against
  a replay).

## Resolved questions

All questions raised during the lot 0 restitution are answered
(2026-12-20); none is open. Q1, Q2 and Q6 were answered earlier in the
restitution; Q3-Q5, Q7-Q10 were accepted as proposed; Q11 is moot.

| Id | Question | Decision |
|---|---|---|
| Q1 | Lot 3 sequencing of the `/p/kasmvnc/` switch | No `/kasm/` alias: main is not released until the refactor is complete, so lot 3 switches wwt, Helm and all frontend URLs at once (§ 8) |
| Q2 | Image-profile defaults that differ from today | Accepted as deliberate breaks, listed in § Before/after matrix, landing in lot 5 as reviewed golden updates |
| Q3 | Image catalog hint tier | Left out of this plan; if a need appears, reuse the existing prefill hints (`recommended`, `kasmvnc.defaults`) as an admin-side prefill, never read at reconcile time. The catalog stays `v1` |
| Q4 | Where the template-level profile field lands | `v1alpha2` only, at lot 5; lot 2 uses driver defaults plus the existing `homeMountPath` |
| Q5 | Profile uid/gid precedence and bounds | Precedence, highest first: workspace override `securityContext` / `podSecurityContext`, template `workload.securityContext` / `podSecurityContext`, profile uid/gid, image `USER`. The profile never stamps a `runAsUser`; it only replaces the sidecar's 1000/1000 fallback. Bounds: `1..2147483647`, and not a driver-owned UID; the driver-owned-UID rule is not implemented (no driver owns a UID today) |
| Q6 | How long `v1alpha1` is shipped | Until 0.8.0 |
| Q7 | `v1alpha2` location of `kasmvncShowSidebar` | `spec.protocols[].options`, a per-protocol viewer-options map next to `config`; not inside `config` |
| Q8 | Where the admin's `native` / `waas` handler choice is stored | On the template's protocol entry (`v1alpha2`), the driver's default handler applying until then. Not shipped in 0.8.0: no capability offers two handlers yet (§ Lot 5 amendments) |
| Q9 | Obligations (watermark) in the token | Stay reconcile-baked and out of the token |
| Q10 | Classification of resize, gamepad, multi-screen, watermark, printing | Watermark and printing centralizable as policy-baked obligations or permissions; resize centralizable; gamepad and multi-screen protocol-specific until verified in a live session |
| Q11 | Conversion Service and CA wiring for an untemplated `crds/` | Moot: no conversion webhook under Q12; kept only for the rejected alternative (§ 7) |
| Q12 | `v1alpha2` delivery | Single-version replacement in 0.8.0: no conversion webhook, no double-serve; migration is the user's, with a documented procedure and a converter script (§ 1, § 7) |
| Q13 | The 0.7 maintenance branch | None now. If a 0.7.x fix is needed: branch from the tag (`v0.7.0` or the latest 0.7.x), fix there, backport to `main` if necessary. Nothing is configured for maintenance branches today (Consequences) |

## Lot 1 amendments (2026-12-21)

Deviations from the accepted text found while implementing lot 1. The
details live in the amended sections; this list records what changed
and why.

- **No `Validate` on the driver.** The sketched `Validate(tpl, entry)`
  was split, then removed: nothing called it, since the webhook and the
  api-server call `protocolrules.ValidateTemplate` directly (§ 3).
- **Shared validation under `operator/pkg/protocolrules`**, one
  template-level function rather than one per driver: the api-server
  cannot import `operator/internal/...`. The webhook's order won; the
  API's first reported error changed for three classes of input
  (§ Before/after matrix). Later widened to the whole spec
  (§ Shared spec validation amendment).
- **`NeedsPolicy()` added**, so a guacd reconcile does not list
  WorkspacePolicies; a kasmvnc reconcile now lists them once (was
  twice). **`Contribute` takes no `ctx`**: drivers are pure.
- **`policy.TemplateHasKasmVNC` stays**: the kasmvnc driver's `Enabled`
  delegates to it instead of replacing it (`policy.LoadOf` reads
  `AgentEntry` since #382).
- **Env order and registry order are contracts** (§ 3): the env order is
  hashed into the pod template; the registry order (exclusive first)
  replaces the `desktopPasswordGenerated` yield rule for credential
  priority. The managed-env drop now works on a copy, which fixes the
  legacy empty-name env var (§ Before/after matrix).
- **Code moved to `operator/internal/protocol`**: the driver interface,
  the env helpers (`env.go`), the conformance suite (`protocoltest`),
  the drivers (`kasmvnc`, `guacd`) and the registry constructor
  (`drivers`); the controller keeps the I/O (`protocols.go`,
  `credentials.go`). `kasm_config.go`, `kasmvnc_sidecar.go`,
  `kasm_credentials.go` and `desktop_credentials.go` are gone.
- **ConfigMap error texts** "… kasmvnc config …" became "… protocol
  config …" (the render error keeps "building kasmvnc config"). Not in
  the matrix: they are returned by the reconcile and only reach the
  operator log, no Event or status condition.
- **Remnant `KasmVNCSidecar` reconciler field**: kept because the frozen
  `golden_test.go` assigns it; the controller builds the registry from
  it on each reconcile. Follow-up, once that test may change: a
  `Drivers *protocol.Registry` field built in `operator/cmd/main.go`.
- **Legacy `valueFrom` password override, fixed in lot 5**: the
  drivers' `Credentials` decide "explicit password" from the sanitized
  env the pod gets (`protocol.MergedEnv`), so a legacy `valueFrom`
  override of `VNC_PW` / `WAAS_DESKTOP_PASSWORD` counts as absent and the
  password is generated (the kasmvnc sidecar follows it). Pinned by
  `credentialCases` in `credentials_test.go` and
  `TestSidecarFollowsThePassword`.

## Lot 2b amendments (2026-12-21)

What the API face is after lot 2b, against the § 3 sketch. No REST
field is replaced yet (lot 2c).

- **API face** (`api-server/internal/driver`): `For(name) Driver`, with
  `Capabilities(Grants, params) *SessionCapabilities` and
  `Extras(tpl, caps)`, the two things `/connect` consumes. One implementation serves every
  guacd protocol; kasmvnc adds its sidebar extra, still written to
  `kasmvncShowSidebar`. `RemoteAllowed` and `InClusterAllowed` stay
  registry data (as class and exclusivity did in lot 1); `Schema`,
  `ValidateConfig`, `ValidateUserParams`, connection resolution and the
  heartbeat grace wait for a call site.
- **`Grants`** lives with that face, not in `shared`: only the API
  builds it. It carries the connecting user's effective clipboard
  right (what the token carries), the policy's clipboard right (which
  names the lock), file transfer and audio. The operator face keeps its
  own `PolicyDecision` (the owner's), so the two subjects cannot be
  mixed up.
- **Unenforced denials are surfaced** in a new `/connect` field,
  `capabilities.unenforcedDenials`: the capability names whose cell is
  `none` and on which the grants deny a direction. No cell feeds it today:
  lot 2b flagged guacd audio, reading the session's merged connection
  parameters, until the gateway enforced it (§ Unenforced decisions). Not
  surfaced there: the watermark on guacd (an obligation, not a grant:
  `/connect` does not resolve it), and the `config` cells for a guest
  stricter than the owner (kasmvnc clipboard), because `/connect` is
  strictly owner-only (`WorkspaceService.fetchByID`), so the two subjects
  are the same user today. The portal did not read the field before lot 4.
- **Image profile**: only the user name is data so far
  (`protocol.Info.DefaultUser`), read by the api-server
  (`profileDefaults`) and by wwt's fallback. Since lot 5 the template's
  profile also carries uid/gid, read by the kasmvnc sidecar
  (`protocol.Info.ReadsProfileIdentity`); the home path (see Lot 5
  amendments) and the credential env stay where lot 1 left them until
  something reads them from a profile. The default is never applied to a remote workspace,
  whose machine is outside the image contract.
- **Protocol names left in the api-server**: the two generated-credential
  lookups in `ConnectionInfo` (kasmvnc; vnc and rdp), which belong to
  the connection-resolution method above.

## Lot 2c follow-ups (2026-12-21)

Two review findings on the generic protocol-config route (§ Before/after
matrix, "REST: kasmvnc routes"), accepted as-is for this api-server/
frontend-only sub-lot and tracked here rather than fixed in it.

- **Orphaned-template 404**: a workspace whose `WorkspaceTemplate` was
  deleted out-of-band (`kubectl`/GitOps only — the API's
  `TemplateService.Delete` refuses while any workspace still references
  it, `template_service.go`) now gets the route's ordinary 404
  instead of the old handler's last-reconciled config. A minor, accepted
  behavior change for an already-degraded state, not a regression.
- **`kasmvnc.yaml` key duplicated** (resolved): the api-server driver's
  `ConfigMapKey()` repeated the literal that also lived as
  `operator/internal/protocol/kasmvnc.ConfigKey`, unreachable from
  api-server (Go's internal package visibility). The key is now the one
  constant `operator/pkg/kasmcfg.ConfigKey`, which both use.

## Lot 4 amendments (2026-12-21)

- **`/meta/protocols` serves the placement rules**: each entry now also
  carries `exclusive`, `remoteAllowed`, `inClusterOs`, `templateDefaultPort` and
  `remoteDefaultPort`, straight from `shared/protocol.Info` (appended
  after the existing fields, pinned by `TestMetaProtocolsShape` and the
  portal's golden fixture), so the template and remote-workspace editors
  can stop hard-coding them.
- **Two default ports, not one**: the portal's tables disagreed on vnc
  (`DEFAULT_PORTS` 5901, the waas images' display :1; `REMOTE_DEFAULT_PORTS`
  5900, a standard remote VNC server). `Info` keeps both, as today, the
  first named `TemplateDefaultPort`:
  vnc 5901/5900, rdp 3389/3389, ssh none/22, kasmvnc 6901/none.
- **`OS_PROTOCOLS` discrepancy**: the template editor offers vnc on linux
  only, while the registry (and the admission webhook it drives) admits
  vnc on linux and windows. The editor is the narrower side; whether it
  adopts `inClusterOs` as-is or keeps hiding windows vnc is a lot-4
  frontend decision. Decided at 4d-2: `OS_PROTOCOLS` stays an explicit
  editor choice (windows vnc is admitted but unproven, so not offered);
  a test pins that every protocol it offers for an OS is in the served
  `inClusterOs` of that OS, so the editor can offer less, never more.
- **4d-2: the portal reads the served registry.** `DEFAULT_PORTS` and
  `REMOTE_DEFAULT_PORTS` are gone: new template and remote entries take
  `templateDefaultPort`/`remoteDefaultPort` (`defaultPort` in
  `lib/viewers/registry.ts`); the template editor's exclusivity rule reads
  `exclusive`; the remote dialog's protocol menu is the served protocols
  with `remoteAllowed`. The read-only config view, the kasmvnc
  connection-settings config fetch and the creation dialog's sidecar
  room are gated on the viewer registry (`hasNativeConfig`, `viewerFor`)
  instead of the `kasmvnc` name. A browser-cached pre-lot-4 body lacks
  the new fields: they read as 0 / false, so for up to an hour after an
  upgrade the remote menu is empty, new entries need a typed port, and
  the editor does not stop a kasmvnc+vnc combination (the webhook does).
  While the metadata loads or fails, the dialogs stay usable: existing
  entries keep their ports, a new remote's seeded port fills in once
  the metadata arrives, and applying a catalog recommendation adds no
  protocol while the metadata is absent (its env hints then follow the
  protocols the editor offers for the template's OS). From a stale
  cached body it does add the protocol, with port 0 for the admin to type.
- **Left literal after 4d-2, on purpose**: the new remote machine's `ssh`
  seed and the `ssh`-only private-key credential fields
  (`RemoteWorkspaceDialog.tsx`); `OS_PROTOCOLS` (above); the v1alpha1
  kasmvnc fields that move in lot 5 (`KASM_HOME` default, the
  `kasmvncConfig`/`kasmvncShowSidebar` reset and fieldset in
  `TemplateDialog.tsx`, `KasmVNCConfigFieldset.tsx`); the vnc-only
  `exposeAudioPort` gate (`audioEnabled` in `ProtocolTabs.tsx`); the
  legacy `vnc` label fallback in `ConnectionSettingsDialog.tsx`; and
  `sessionResize.ts`, which keeps `protocol === 'vnc'` rather than
  reading the served `resize` handler (no such registry helper is kept):
  the resizer is built at attach time, and the
  ResizeObserver's first report (the initial size) would be dropped if
  the metadata had not loaded yet, with nothing re-sending it until the
  next resize.
- **4c (done): `DesktopPane` mounts a viewer.** The guacamole and
  kasmvnc branches are now `components/viewers/GuacViewer.tsx` and
  `KasmVNCViewer.tsx`, behind one `ViewerHandle`
  (`components/viewers/types.ts`): `disconnect`, `sendClipboard`, and
  the optional `setClipboard` and `readSessionId`, which the
  pane's own handle delegates to. A viewer is mounted per `/connect`
  answer and rendered only for the attempt that mounted it, so it
  unmounts in the very commit that re-runs the connection effect.
  Changed order: on a kasmvnc reconnect, the old iframe (and its
  WebSocket) is now gone before the new `/connect` POST, as the guac
  tunnel already was. Under dev StrictMode the guac viewer is mounted
  twice and opens one throwaway extra tunnel, closed silently (a
  teardown no longer reports `disconnected`); production is unaffected.
  The component of each viewer kind is picked by `viewerComponentFor`
  (`frontend/src/components/viewers/viewerComponents.ts`, a table checked exhaustive over
  `ViewerKind` at compile time) from `viewerFor`'s kind, kept apart from
  `registry.ts` so the dialogs and the session menu that read the
  registry do not import the viewer clients (true of the module graph
  only: the app builds as a single chunk, so the bundle still ships
  them). Known follow-ups seen in live checks, predating this
  lot: Apply & reconnect sends two `/connect` POSTs (the profile save
  re-runs the connection effect, then `reconnect()` runs it again), and
  a guac tunnel closed client-side without a guacd error leaves the
  pane `connected`.

## Cross-repo follow-ups (lot 5)

The `v1alpha1` to `v1alpha2` rename, the home volume fields rename
(§ Home volume claim amendment) and the explicit `protocols` rule had
to reach other repos. **In progress**:
`waas-workspace-images/examples/workspacetemplate-xfce.yaml`, still on
`v1alpha1` on `main`, is handled in `XoRHub/waas-workspace-images#37`
(draft, to be merged for the 0.8 release). Any editor config
pointing at `crd-schemas/..._v1alpha1.json` needs the new file name.

## Lot 5 amendments

- **KasmVNC home default.** An empty `homeMountPath` now resolves to
  `/home/kasm-user` when the template has a kasmvnc entry and to
  `/home/waas_user` otherwise; an explicit value always wins. A
  grandfathered kasmvnc + vnc template counts as kasmvnc, but admission
  refuses it at re-apply while the webhook is on (§ 7 step 6): it
  survives only on a cluster that re-applies with the webhook off. Verified: `HOME` of
  `kasmweb/terminal:1.19.0` is `/home/kasm-user`, uid/gid 1000. The
  rule lives in `EffectiveHomeMountPath` (`operator/api/v1alpha2`).
- **No registry `DefaultHome`.** A field next to `DefaultUser` was
  considered and set aside: the image profile no longer carries a
  `home` field (it is the existing `homeMountPath`), and the types
  package does not import `shared/protocol`.
- **Migration impact.** Such workspaces roll at their next resume
  (`TemplateDrifted` meanwhile). No data is removed: the PVC simply
  appears at the new path, and the Files panel now matches the
  desktop's real home. Set `homeMountPath: /home/waas_user` to keep the
  old mount.
- **`spec.imageProfile` (template level, optional): `user`, `uid`,
  `gid` only.** Not a breaking change (a new optional field; templates
  without it produce byte-identical objects, pinned by the unchanged
  controller goldens).
  - `user` replaces `protocol.Info.DefaultUser` of the protocol the
    connection resolves to, only when that protocol has one (vnc
    `waas_user`, kasmvnc `kasm_user`; rdp/ssh have none and get none).
    Read by the api-server's `profileDefaults` (a credentials Secret's
    username still wins; never applied to a remote workspace). For
    kasmvnc it is KasmVNC's HTTP Basic user that wwt injects, not a
    unix account. wwt is unchanged: the API always sends a kasmvnc
    username, its `DefaultUser` fallback only serves an older API.
  - `uid`/`gid` replace only the kasmvnc sidecar's 1000/1000 fallback
    (`sidecarIdentity`). Precedence, highest first: workspace override
    `securityContext`/`podSecurityContext`, template
    `workload.securityContext`/`podSecurityContext`, `imageProfile`,
    1000/1000. Never set on the desktop container or the pod-level
    `securityContext`; the kasmvnc sidecar container's own
    `securityContext` is what they replace (golden
    `kasmvnc-image-profile.json`).
  - **Validation**, in `protocolrules.ValidateTemplate` (webhook and
    api-server), after the managed env: `user` 1 to 64 printable
    characters, no whitespace, no `:` (it lands in a Basic pair); `uid`
    then `gid` within `1..2147483647` (also CRD `Minimum`/`Maximum`);
    then the field must be read by something: `uid`/`gid` need a
    kasmvnc entry, `user` a protocol with a default user. Refused rather
    than accepted-and-inert, as `config`, `options` and
    `exposeAudioPort` are on a protocol that does not read them.
  - **Deferred**: `home` (it is `homeMountPath`, no second field);
    `credentialEnv` (the kasmweb images and the sidecar binary read
    `VNC_PW` literally, waas-core-images read `WAAS_DESKTOP_PASSWORD`:
    renaming it is a driver/image contract change, not a template
    knob); the Q5 "not a driver-owned UID" rule (no driver owns a UID
    today, e.g. no separate streamer UID: the rule lands with the first
    driver that owns one); the handler choice.

## Home volume claim amendment

After lot 5, still inside the 0.8 window (no release in between, so no
alias and no conversion, as for the other `v1alpha2` changes): the
template's `homeSize`, `storageClassName`, `homeMountPath` and
`homeVolume.labels` / `.annotations` became the single
`spec.homeVolume` block (`mountPath` + `volumeClaimTemplate`, § Before/
after matrix, "Template home volume"). Wherever this ADR says
`homeMountPath`, read `homeVolume.mountPath`: the lot 5 text is kept as
written.

- **PVC semantics on update**, in `HomeClaimUpdateViolation`
  (`operator/api/v1alpha2`, shared by the template webhook and the
  api-server): the storage class is immutable once set, the size only
  grows. They hold the template to what a bound claim can follow.
- **Unvetted fields.** `volumeName`, `selector`, `dataSource` and
  `dataSourceRef` pass through: templates are admin-managed, and what a
  claim may bind or clone is the cluster's to control, not a judgment
  WaaS re-implements.
- **`volumeMode: Block` is refused**, on create and update, in
  `HomeClaimViolation` (same package, same two callers). Not a judgment
  on the cluster: the workload mounts the home through `volumeMounts`,
  a Block claim needs `volumeDevices`, so every workspace of such a
  template would fail to start. `Filesystem` and unset are admitted.
- **Expansion of existing volumes** (follow-up, same window), in
  `expandHomePVC` (`operator/internal/controller`): when the template's
  size exceeds what a workspace's own bound home PVC requests, the
  reconciler raises that request, and nothing else. Grow-only. Not
  expanded: a volume attached through `spec.homeVolumeName` (the quota
  counts it at its real size, so growing it would under-count) and a
  retained one no workspace holds; a volume a workspace reclaims by its
  derived name is expanded the pass after the takeover. The operator
  reads no StorageClass (no RBAC added): it asks, and a Forbidden or
  Invalid answer (storage class, ResourceQuota, LimitRange, RBAC) is a
  `HomeVolumeExpansionRefused` Warning event, not a failed reconcile,
  retried at the next reconcile of the workspace (no timer, no watch on
  PVCs or classes). Quota math is unchanged: it already counts the template's
  size, which the volume converges to.
- **An explicit empty storage class is refused**, on create and
  update, in `HomeClaimViolation`: on a PVC `""` means "no class", not
  the default class: no dynamic provisioning, only a pre-provisioned
  class-less volume can bind (a `selector` is likewise incompatible with
  dynamic provisioning), which the home volume does not support.
  Grandfathered: an update keeping the `""` its
  template already stores is admitted, so such an object is never
  wedged (finalizers, metadata, a deletion in progress). For the
  immutability rule `""` counts as unset, so it can be removed or
  replaced by a class.
- **The REST / portal shape follows the CR** (same window, breaking for
  API clients, no alias): the template view and input carry the
  `homeVolume` block as is (§ Before/after matrix, "REST: template home
  volume"). An empty storage class is unset at that boundary, in both
  directions.
- The default size (10Gi) is one constant, `DefaultHomeSize`
  (`operator/api/v1alpha2`), read by the reconciler and the quota math.

## Explicit protocols amendment

After lot 5, still inside the 0.8 window (no release in between, so no
alias and no conversion): `spec.protocols` is required with at least
one entry and `spec.port` is removed (§ Before/after matrix, "Template
protocols"). Wherever this ADR mentions `EffectiveProtocols()` or "a
legacy template with no `protocols` block" (§ 3, § 9), read: that
function and that template shape no longer exist; the earlier text is
kept as written.

- **One path.** `WorkspaceTemplateSpec.EffectiveProtocols()` and its
  hard-coded 5901 / 3389 are deleted; every caller reads
  `spec.protocols` (operator workload, Service and status, the guacd
  driver's `Enabled` and `Credentials`, `policy.CheckProtocol`,
  `protocolrules`, the api-server projections). `DesktopPort()` and
  `Protocol()` had no caller left and went with it.
- **Refusal, three layers, one message.** The CRD schema (`required`,
  `minItems: 1`) answers first for `kubectl`.
  `protocolrules.ValidateTemplate` refuses an empty list before any
  other rule (`protocols: a template must declare at least one
  protocol`), for the webhook and for the API's 400 alike.
- **Goldens.** The controller goldens of templates that declare their
  protocols are byte-identical. `legacy-linux.json` is deleted with the
  fallback it pinned; `legacy-windows-resources.json` is renamed
  `rdp-windows-resources.json`, same bytes, its input now declaring
  `rdp` 3389.
- **A template stored without protocols** (admission never re-checks a
  stored object; the 0.8 migration re-applies every CR, so none
  survives it, but a cluster that applied the new CRD over an earlier
  unreleased `v1alpha2` can hold one): `DefaultProtocol()` returns the
  zero entry instead of panicking, no guacd driver is enabled and the
  REST view lists no protocol. The workspace reconcile stops right
  after fetching the template, before any object is built: the
  workspace is `Failed` with the `Ready` condition's reason
  `TemplateInvalid` (`template "<name>" declares no protocol`), a
  running one included, and its Deployment and Service are left as they
  are; the template watch reconciles it again once a protocol is
  declared (`TestReconcileTemplateWithoutProtocolsFailsLoudly`). The
  template webhook does not ratchet: it refuses every update of such a
  template, a metadata-only one included, until a protocol is added,
  where the CRD schema's own ratcheting would let an unchanged spec through.
- **Portal.** The editor used to start a new template with an empty
  list and rely on the fallback. It started with `vnc` 5901 for a
  while; it now starts with an empty list again, and holds a save while
  the list is empty. Picking a catalog image sets the image's protocols
  on a new template that has none; applying its recommendation does so
  on any template that has none. Changing the OS never swaps a protocol
  (the server admits `vnc` on a windows template, so a kept entry would
  be saved): an entry the editor does not offer for the OS is named in
  a warning, and the admin removes it.
- **Out of scope: remote workspaces.**
  `RemoteWorkspace.EffectiveProtocols()`
  (`api-server/internal/model/model.go`) is a different legacy:
  database rows written before the `add_remote_protocols` migration
  have no protocols list, and their single endpoint is synthesized on
  read from the row's own `port` / `protocol` columns. Removing it
  needs a data migration, not a schema rule; unchanged.

## Lot S-A amendment: the selkies driver

`selkies` is the second annex protocol: the native web endpoint of the
linuxserver.io Selkies images, with no sidecar and no image of ours. It
landed as the contract says, a driver in each face plus a registry entry
(`shared/protocol`: annex, exclusive, linux, default user `abc`, port
3000), and it supersedes the provisional Selkies column of the capability
matrix: the real cells are in `shared/protocol/capability.go` and
`docs/selkies.md`. Decisions taken:

- **Subpath: wwt strips the prefix, the pod gets no `SUBFOLDER`.** The
  session ID in `/p/selkies/<session>/` only exists at connect time, and
  the pod is built long before, so a per-session `SUBFOLDER` is
  impossible. It is also unnecessary: upstream Selkies only strips the
  prefix server-side, and its client reads its prefix from the URL it
  was loaded from. So the annex proxies to the upstream root, as the
  kasmvnc one does, and `SUBFOLDER` / `SELKIES_SUBFOLDER` are refused in
  a selkies template (they would break the route).
- **Credential.** The images have no authentication unless `PASSWORD` is
  set. The operator generates one per workspace through the one
  credential mechanism (`waas-selkies-<name>`, env `PASSWORD`), wwt
  injects HTTP Basic. The api-server no longer names a protocol to find
  a generated Secret: the API face gained `GeneratedSecretName`. A
  template bringing its own credentials must set a non-empty `PASSWORD`
  env (admission refuses it otherwise): nothing copies an entry's
  `credentialsSecretRef` into the pod, and the image would serve the
  desktop unauthenticated.
- **Policy: config-baked, the owner's.** `PolicyDecision` gained
  `Upload`, `AudioPlayback` and `Microphone`; the driver stamps
  `SELKIES_ENABLE_CLIPBOARD`, `SELKIES_FILE_TRANSFERS`,
  `SELKIES_AUDIO_ENABLED`, `SELKIES_MICROPHONE_ENABLED` and
  `SELKIES_PRINTING_ENABLED` (printing follows `download`, as on
  kasmvnc: Selkies hands print jobs to the browser, on by default).
  The booleans carry `|locked`; the clipboard and file-transfer values
  cannot (the suffix only exists on booleans) and do not need it: they
  are server policies no client setting widens (checked on a live
  image). Soft, like every `config` cell: the occupant has passwordless
  sudo, and hardening the pod against them is the admin's
  (`docs/selkies.md`). The watermark is a new unenforced decision (list
  above): Selkies takes an image file, not a text.
- **What WaaS does not govern is closed or hidden.** Selkies' own
  session sharing is always off (`SELKIES_ENABLE_SHARING`): a WaaS
  session is shared through the portal. The sidebar sections of a
  denied right (clipboard, files, audio) and the sharing one are hidden
  (`SELKIES_UI_SIDEBAR_SHOW_*`).
- **Home at `/config`.** A protocol's home default became registry data
  (`Info.HomeDir`, served as `homeDir`), replacing the kasmvnc special
  case in `EffectiveHomeMountPath` and in the template editor.
- **Gateway.** What the two annexes share moved to `wwt/internal/gateway`
  (`Upstream`, `ServeStream`, and the `/waas/session` cookie refresh,
  now answered by the mux for every annex); the guacd tunnel refuses
  every annex protocol off the registry class. The selkies annex also
  keeps the browser's `Host` and drops upstream `Set-Cookie`.
- **Annex content is same-origin with the portal.** A desktop's pages
  run on the portal's origin, under their session path. `Upstream`
  therefore drops `Service-Worker-Allowed` and `WWW-Authenticate` from
  every annex answer (a worker scope past the session path, a Basic
  prompt on the portal's origin). The "separate origin as the long-term
  answer" this entry ended on is superseded by ADR 0008
  (`docs/adr/0008-desktops-hostname.md`): the chart's optional
  `desktops.host`; without it annex sessions are refused, unless
  `desktops.allowSharedOrigin` accepts one origin.
- **Not done.** The standalone image catalog schema (`shared/catalog`,
  § 1, closed `protocols` enum) still has no `selkies`; the
  `WorkspaceImage` CRD enum does.

## Assumptions

- The Selkies column and the PR #343 failure list come from the
  contributor PR, not from code on main.
- KasmVNC multi-screen is an upstream client capability not verified
  through the WaaS iframe (same wording as the current-state matrix).
- The 256 KiB annotation estimate for the CRDs is extrapolated from
  today's single-version size, not measured.
- Interface signatures in § 3 are sketches, except the operator face,
  fixed in lot 1.

## Consequences

- Adding an annex protocol becomes a driver in each face plus a registry
  entry, not a sweep of 130 files; guacd protocols keep one driver type
  and the parameter registry.
- Lot 1 must not change any produced object: a byte-level change to a
  pod template rolls every workspace at its next resume (ADR 0001), and
  an rdp `VirtualMachine` change has no drift detection to catch it.
- Upgrading to 0.8.0 is a migration, not a Helm upgrade: CRs are
  exported, converted, deleted and re-created; home volumes survive
  through retention (Verified facts (i)) only if the 0.7.x operator
  runs during the deletion; workloads are recreated and the portal has
  no workspaces during the window.
- KasmVNC session URLs move from `/kasm/<session>` to
  `/p/kasmvnc/<session>` at lot 3; on an upgrade, open sessions end.
- **`main` is assumed broken or unstable during the refactor.** No
  release is cut until the refactor is complete and functional
  (0.8.0). The per-lot criterion stays: `make check` green and the dev
  stack functional.
- **No maintenance branch now (Q13).** If a 0.7.x fix is ever needed:
  branch from the tag (`v0.7.0`, or the latest 0.7.x), apply the fix
  there, backport to `main` if necessary. `v0.7.0` and `chart-0.7.0`
  exist (Verified facts (j)). Nothing is configured for maintenance
  branches today (CI trigger, release-please `target-branch`,
  patch-only bump); to be handled if the case arises.
- The image catalog stays `v1`; the first non-guacd/non-kasmvnc image
  forces a catalog schema evolution.

## Optional home volume amendment (#436)

`v1alpha2` gains two optional fields, no conversion:
`homeVolume.enabled` (`*bool`, no CRD default so stored objects do not
change; absent = true) and `homeVolume.emptyDir`, the core
`EmptyDirVolumeSource` passed to the pod as is. With `enabled: false`
the pod's `home` volume is that `emptyDir`, same mount path.

`enabled` is mutable. Turning it off permanently deletes the workspaces'
own home PVCs, each once no workload mounts it (docs/adr/0001
boundaries); retained volumes are never touched. A volume still
awaiting deletion stays in `status.pvcName`, and deleting its workspace
follows the usual keep/delete choice. It is refused on
windows (the VM boots with the claim), including an update turning a
windows template into an ephemeral one of another OS (create a new
template instead), counts 0 in storage quotas, and
a claim declared beside it is ignored. `sizeLimit` is not a quota or
policy input.

## waas-agent on vnc amendment

File transfer (browse the home, upload, download) reaches the in-cluster
linux desktops used through guacd's vnc by the same waas-agent sidecar
as kasmvnc. No SFTP, no sshd in the images: guacd's `enable-sftp` stays
platform-blocked.

- **Opt-in.** The registry marks vnc `AgentFeatures: [files]` with
  `AgentOptIn`: the agent runs only when the template's vnc entry
  declares an `agent` block, an empty one included (nothing is enabled
  unless declared). kasmvnc keeps its default (on unless turned off).
  `WorkspaceTemplateSpec.AgentEntry` stays the one predicate behind the
  pod, the quota footprint and the session grants; it answers nil on a
  windows template, and admission refuses the block there (a VM has no
  pod to run a sidecar in). No `AgentAudio`: guacd carries the sound.
- **Not rdp.** In-cluster rdp only exists on windows templates
  (`InClusterOS`), KubeVirt VMs with no pod for a sidecar, and the linux
  images ship no xrdp: rdp has no agent, admission refuses the block on
  it, and its file transfer and upload limit cells stay unavailable.
- **Port.** The sidecar listens on 4800 in the desktop's network
  namespace. A template that runs the agent may not put a protocol
  entry nor a workload container on that port (admission).
- **Credential.** The sidecar accepts one password (`VNC_PW`). The guacd
  driver copies the desktop's `WAAS_DESKTOP_PASSWORD` entry, whatever
  its source, under that name: the password a vnc session resolves. No
  password env on the desktop, no sidecar (same rule as kasmvnc).
  `WAAS_AGENT_FILES_ONLY=true` keeps the agent from starting PulseAudio
  and from serving the audio routes.
- **Gateway.** A guacd session's only route is the `/ws` WebSocket, so
  wwt serves the agent's three file routes, and the cookie refresh,
  under `/p/agent/{session}/waas/…`, an annex of the same mux (JWT,
  session pinning) sharing the grant gate and the upload cap with the
  kasmvnc mount (`wwt/internal/agent`). It only serves a guacd-class
  session whose `ConnectionInfo` carries `agent: true`, which the
  api-server sets for a pod of this cluster whose template runs the
  agent, never for a remote workspace: wwt cannot be made to send a
  session password to port 4800 of a remote machine. The answers of the
  agent routes lose any `Set-Cookie` and carry `nosniff` and a
  sandboxing `Content-Security-Policy`: a user's file opened on the
  portal's origin cannot script it.
- **The pod, not only the template.** A template may declare the agent
  while a workspace's pod runs without the sidecar (started before the
  declaration, no agent image on the operator, a password the sidecar
  cannot read). The api-server therefore marks a vnc session, and keeps
  its `fileTransfer` grant in the token and the capabilities, only when
  every running pod of the workspace carries the `waas-agent` container;
  it fails closed. kasmvnc keeps following its template alone.
- **Remote workspaces.** They have no sidecar. Their connection token
  and capabilities carried the policy's `fileTransfer` grant although no
  route could honor it; the api-server now drops it (kept since on an
  endpoint that enables SFTP, § Remote SFTP amendment). A remote kasmvnc
  session cannot exist (the registry's `RemoteAllowed`), so no kasmvnc
  path ever reached a remote port 4800.
- **Not covered.** `imageProfile.uid`/`gid` stay kasmvnc-only: a vnc
  image that does not run as 1000:1000 sets the template's
  `securityContext.runAsUser`/`runAsGroup`, which the sidecar follows.

## Remote SFTP amendment

File transfer reaches the remote workspaces (machines outside the
cluster, which have no waas-agent) through guacd's own SFTP. First
protocol: ssh, where SFTP uses the terminal's host, port and
credentials. guacd opens a second SSH connection for it: a machine that
asks for a one-time password or limits the connections of an account
may refuse it, and guacd then ends the whole session. Second protocol:
vnc, with an SSH login of its own (last point below); rdp is not covered.

- **Opt-in per endpoint.** A remote endpoint carries `files` (the form's
  "Files (SFTP)" box), off by default: nothing is enabled unless
  declared. The registry says which protocols may set it
  (`Info.RemoteSFTP`, served as `remoteSftp` by `/meta/protocols`); the
  api-server refuses it elsewhere. It is stored in the endpoint's entry
  of the existing `protocols` JSON column: no migration, and a row
  written before reads as off.
- **Rights.** The connecting user's `WorkspacePolicy.fileTransfer`, as
  everywhere. The api-server keeps the grant in a remote session's token
  and capabilities only for an endpoint that opted in, and marks the
  session's `ConnectionInfo` `sftp: true`; never an in-cluster session.
- **Parameters are the gateway's alone.** `enable-sftp` stays
  `TierPlatform` and the rest of the `sftp-*` family unregistered: no
  template, owner or user sets them. In the handshake wwt sends
  `enable-sftp` (true only with `sftp` and at least one granted
  direction), `sftp-disable-upload` and `sftp-disable-download` from the
  grant, and leaves every other `sftp-*` parameter empty (but the SSH
  login of a vnc endpoint, last point below), over whatever
  the resolved parameters hold (`wwt/internal/guac/handshake.go`,
  `paramValue`). It fails closed: without `sftp`, a granted token (an
  in-cluster session's, meant for the agent) enables nothing.
- **On the wire too.** wwt's stream filter (`wwt/internal/guac`,
  `StreamFilter`: the clipboard filter, extended) applies the same
  grant to the instructions of guacd's filesystem object, whatever
  guacd was told: an upload (`put`, `file` from the browser) is refused
  with an error `ack` when upload is denied, a download (`body` other
  than a directory listing, `file` from guacd) is dropped when download
  is denied, and with no direction granted the `filesystem` object and
  every `get` are dropped. A directory listing passes with either
  direction: the browser needs it to choose where a file goes.
- **Same reading as guacd.** The filter only holds if guacd reads what
  it read. A browser message is refused whole, which closes the tunnel,
  when guacd could read it otherwise: one that is not whole instructions
  (guacd reads a byte stream; the portal's tunnel sends one instruction
  per message), a NUL (guacd compares opcodes and reads indices as C
  strings), invalid UTF-8, or a stream index not written as guacd writes
  it, from 0 to 63 (guacd's `atoi` also takes `03` or ` 3`). The filter's
  tables are keyed on that index, so a browser cannot grow them. This
  covers the clipboard's paste filter too.
- **Upload size limit.** guacd has none. The filter counts the decoded
  bytes of each upload stream against `fileTransfer.maxUploadBytes`; the
  blob that passes it is dropped, guacd is sent the stream's `end` (it
  closes the truncated file, which stays on the machine), the browser
  gets an error `ack` and the rest of the stream goes nowhere. The cap
  is therefore per file here, per request through the agent. The portal
  refuses a file over the cap before sending it.
- **Host key.** guacd verifies the SSH server only against the `host-key`
  parameter, which the endpoint's owner already sets among the ssh
  parameters. Without it the server's identity is not verified, for the
  terminal and the files alike; the form says so when Files is on.
- **Portal.** The guacd viewer takes the filesystem object
  (`client.onfilesystem`) and exposes it as a transport of the session
  menu's one Files section (`frontend/src/lib/sftpFiles.ts`, next to the
  agent's `sessionFiles.ts`): listing, download, upload into the folder
  shown. The root is the machine's `/` as the SSH account sees it
  (`sftp-root-directory` is left to guacd's default).
- **Limits.** A download is held in the page's memory before the browser
  saves it. An upload sends one blob per acknowledgement (guacd's flow
  control), so its speed follows the round trip to the machine. An
  upload replaces a file of the same name; the portal asks first when
  the name is in the folder it shows. An upload cut by the size limit,
  or by anything else, leaves its first bytes on the machine. The
  protocol carries no file size: a download guacd ends early is saved
  truncated without a warning (one that stops coming fails after 15 s
  without data). A download started from the remote shell (`guacctl`) is
  not handled by the portal.
- **Not a data boundary on its own.** The grant bounds guacd's file
  transfer, not the session: a user with a shell can still move data
  through the terminal (type or paste encoded content into a pipe, print
  a file and read or copy it) and from the machine itself (`scp`, `curl`).
  The clipboard grant bounds pasting and copying only.
- **vnc: an SSH login apart from the screen's.** The VNC password is not
  an SSH credential, and guacd's vnc does not reuse it: without a login
  it would attempt SSH with an empty username and password and abort the
  whole session. So a vnc endpoint's SFTP has
  its own login (`Info.RemoteSFTPLogin`, served as `remoteSftpLogin`):
  - the SSH port (22 when unset) and optional host key are stored with
    the endpoint (`sftp` in its entry of the `protocols` column, no
    migration); the form warns when the host key is empty;
  - the SSH username, password, private key and passphrase are stored
    write-only in the machine's credentials Secret under `sftp-username`,
    `sftp-password`, `sftp-private-key`, `sftp-passphrase`, with the
    same keep / replace / delete rule as the others; a response only
    names the stored keys (`credentialKeys`);
  - a stored secret is never sent to a server it was not typed for: an
    update that changes the hostname (case aside) deletes the password,
    private key, passphrase and `sftp-*` keys it does not supply again
    (the username stays); a changed SSH port deletes the `sftp-*` keys;
  - it fails closed: without a stored username and a password or key the
    endpoint serves no files (no grant in the token, `sftp` unset, a
    connect warning says why), and wwt enables no SFTP on such a
    protocol without the login, whatever the token grants;
  - the api-server resolves the login into `ConnectionInfo.sftpLogin`
    and wwt alone writes guacd's parameters from it: `sftp-hostname` is
    always the session's own host (the registered machine, behind the
    host guard), `sftp-port`, `sftp-host-key` and the four credentials
    come from the login, and every other `sftp-*` stays empty. The
    resolved parameters are still ignored for the whole family.

  The rest is as on ssh: same grant, same stream filter and per-file
  cap, same portal transport (guacd's vnc exposes the same filesystem
  object, rooted at `/`). A failed SSH connection ends the vnc session
  too.

## Shared spec validation amendment

After 0.8.0. The webhook and the api-server now call one function for
the whole template spec, `protocolrules.ValidateSpec(old, spec)`: the
protocol rules, then the schedule, the placement pattern, the workload
containers, the home claim and the reserved metadata keys. The rules
about an update (`HomeClaimUpdateViolation`) stay with the callers.

That is the webhook's order, unchanged. Messages, and the set of
accepted and refused inputs, are unchanged too; only the FIRST error the
REST API reports for a doubly-invalid template changes:

- the home claim and reserved claim metadata refusals now come after
  those on quantities, protocol name/port, protocol rules, overridable
  fields, schedule, placement pattern and workload containers;
- an unknown overridable field is now reported before the protocol
  rules;
- the reserved keys of the placement and workload metadata maps are now
  reported after the workload containers and the home claim.

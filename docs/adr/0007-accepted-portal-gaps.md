# ADR 0007 — Accepted portal gaps (API-yes, portal-no)

**Status**: accepted (2026-07-18). Each entry stays closed until its
revisit trigger fires.

## Context

The portal mirrors server-side rights; it is never the enforcement
point. The admission webhook judges every request the same way whether
it comes from the portal, `curl` or `kubectl`. A few delegated rights
and identity rules therefore exist server-side with no portal UI, and
the omission must read as a decision, not an oversight.

## Decision

The gaps below are accepted. Until an entry's revisit trigger fires, do
not build its UI.

### 1. Advanced overrides: `securityContext` / `podSecurityContext` / `volumes`

Creation-time only (`WorkspaceOverrides` in
`operator/api/v1alpha2/workspace_types.go`; absent from
`UpdateOverridesInput`), no portal editor.

**Why accepted.** The fields are pod-spec-shaped: a form would either
fake safety or reimplement the pod schema. A delegated `securityContext`
right covers the whole struct, `privileged: true` included, and the
friction of writing the API call is part of the risk profile. WaaS does
not validate the content of these fields: Pod Security Admission does
not cover it (`restricted` permits `secret` and `projected` volumes),
and a parallel policy engine over a `VolumeSource` union that grows
every Kubernetes release would sit in the wrong place. Constraining
usage is a cluster-administration decision (ValidatingAdmissionPolicy,
Kyverno, Gatekeeper).

What a delegation actually grants, since the allow-list gates the
*field*, never its *content*:

- `volumes` accepts any `corev1.VolumeSource`. A `secret:` entry mounts
  **any Secret co-located in the workspace namespace**, at minimum the
  registry pull secret and the pod copy of the generated desktop
  password. `projected:` can re-introduce a `serviceAccountToken` the
  platform turns off (`AutomountServiceAccountToken: false`,
  `operator/internal/controller/workload.go`). `csi`, `cephfs`, `rbd`,
  `iscsi` and similar carry their own `secretRef`: the same primitive by
  another route.
- `securityContext` covers the whole struct; only the namespace's Pod
  Security Admission level stops `privileged: true`.

So these rights go only to principals trusted with the namespace
itself, paired with an admission policy if that trust is partial.
Granting them is an explicit act: the chart's bootstrap default policy
restricts overrides to `env`, `resources` and `schedule`
(`helm/waas/values.yaml`, `defaultPolicy.overrides`), and of the shipped
GitOps policies (`gitops/governance/policies.yaml`) only `admins` lists
them (`power-user` omits them; `default` declares no `overrides` block,
so there the template's own allow-list alone decides).

Semantics to keep if a UI comes: `securityContext`/`podSecurityContext`
**replace** the template's, `volumes`/`volumeMounts` **append** (same
name wins).

**Revisit trigger.** A real persona asks for it repeatedly. Then extend
`UpdateOverridesInput` in the same change, so the runtime form does not
become a dead end.

### 2. `targetNamespace` at creation (the `placement` right)

**Why accepted.** Namespace creation is create-only bootstrap
(`ensureNamespace`, `operator/internal/controller/placement.go`): a
typo in a free-text field does not fail, it creates a fully
bootstrapped namespace. Doing it properly needs the admission logic to
become enumerable (a placement-targets endpoint feeding a select), real
backend work with no current consumer.

**Revisit trigger.** A multi-tenant scenario where teams share
namespaces. Build the enumeration endpoint first, never free text.

### 3. Metadata overrides display the override, not the merged result

**Why accepted.** The merge lives in the operator (`workloadMeta`,
`operator/internal/controller/workload.go`). Showing it would mean
duplicating that logic in the api-server or reading workloads from the
api-server, an architecture boundary kept closed on purpose. The
collision case (override key shadowed by a template key) is marginal.

**Revisit trigger.** Actual user confusion. Then extract `workloadMeta`
into a shared package and expose an `effective*` projection on the
model; never read workloads from the api-server.

### 4. Usernames must stay distinct once projected into a DNS label

`naming.Sanitize(username)` is lossy (`alice.smith`, `alice_smith`,
`Alice Smith` all become `alice-smith`); the second account is refused
(`UserService.Create`, `OIDCService.resolveUser` with the
`user.sso_placement_conflict` audit event) instead of disambiguated
(`api-server/internal/service/username_placement.go`).

**Why accepted.** Directories already number their homonyms; a
generated discriminator would put a hash in every namespace name for a
case a well-formed directory does not produce. It is an identity rule,
not a placement one: it applies whatever the placement pattern, since a
later template can put `{user}` back. Usernames with no DNS-usable
character are not refused: they resolve through the account id
(`naming.IdentitySegment`), which never collides.

**Race.** Both checks read the username column then insert; the
`UNIQUE` constraint is on the raw value and cannot see the projection,
so two colliding accounts created concurrently can both land, and
nothing re-checks afterwards. Accepted as the product of two rare
events. The fix, if it ever happens: a normalised column plus a unique
index.

**Revisit trigger.** A directory that cannot be changed hits this.
Then: a configurable alias claim on the SSO token, consulted as the
placement name when the username collides.

## Consequences

- These rights stay reachable through the API and the CRs; the portal
  under-represents them by design.
- Any UI built for an entry must reuse the server-side judgement, never
  reimplement it client-side.

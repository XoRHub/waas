# Workload placement — namespaces, naming, labels

Validated architecture: **the Workspace CRs (and all governance:
templates, policies, catalog, webhooks) stay in the platform
namespace**; only the workloads (Deployment/StatefulSet/Pod, Service,
home PVC, VM) go into a target namespace.

The CR namespace (`workspaces.namespace`, Helm) is **empty by
default**: it then resolves to the release namespace, i.e. the
same namespace where the operator/api-server/wwt/frontend run.
An admin who wants to isolate the CRs in their own namespace sets
`workspaces.namespace` explicitly.

## Pattern precedence chain

From highest to lowest priority — **enforced server-side**
(the api-server resolves, the webhook re-checks the same chain, the UI
only displays the result):

1. **`spec.placement.namespace` of the template** (overridable at
   instantiation if the `placement` field is delegated);
2. **`WAAS_DEFAULT_NAMESPACE_PATTERN`** — environment variable
   shared by the operator and the api-server (**a single Helm key**:
   `workspaces.defaultNamespacePattern`, GitOps-driveable). An
   invalid pattern (unknown placeholder, no room for expansion) makes
   both components **refuse to start** — never a silent fallback,
   a placement different from what Git declares would be an invisible
   drift;
3. **built-in `waas-{user}`**: one namespace per user. The default
   isolates because the namespace is where every per-user protection
   attaches (ownership label, policy-derived quota, default-deny
   network policy) and because it matches the `waas-<user>` prefix the
   webhook already treats as the owner's territory. A **shared**
   namespace remains legitimate but is an **explicit admin choice** — a
   literal pattern in a template or in the global variable — no longer
   the default.

⚠️ **Changing the pattern (variable or template) only affects
NEW workspaces**: the resolved value is frozen into
`spec.targetNamespace` at creation and immutable afterward. Existing
workspaces keep their namespace — this is intended, not a bug.

> **Migration note — default change**: the built-in default moved from
> the shared `waas-workspaces` to the per-user `waas-{user}`. Existing
> workspaces are untouched (frozen `spec.targetNamespace`); only NEW
> workspaces land per-user. An admin who wants to keep the previous
> shared behavior declares it explicitly:
> `workspaces.defaultNamespacePattern: waas-workspaces` (Helm).
>
> **Retained home volumes do not follow.** A PVC is namespaced and only
> attachable in the namespace it was left in, so homes retained in the
> old shared namespace no longer appear when creating a workspace that
> now resolves to `waas-<user>`. Moving that data is a storage
> operation, outside the platform's scope: use the usual tooling
> (VolumeSnapshot, or a backup/restore round-trip with Longhorn, Velero
> or equivalent). Keeping the shared pattern, as above, avoids the
> question entirely.

## Placeholders

List served by `GET /api/v1/meta/placeholders` (single source:
`pkg/naming`) and shown as contextual help in the template editor; the
**resolved** namespace is displayed at creation time
(`GET /api/v1/workspaces/namespace-preview`) and in the admin fleet view.

| Token | Source | Absence |
|---|---|---|
| `{user}` | username (the account's label, not its UUID) | never absent (identity required) |
| `{workspace}` | workspace displayName | empty → `x` (sanitization) |
| `{templateName}` | template `metadata.name` | never absent |
| `{os}` | `template.spec.os` — the actual provisioning path (pod vs VM), required and enum-validated | never absent |

Cross-cutting rules:
- **systematic sanitization** of each value (NFKD, lowercase,
  runs → `-`, DNS-1123) — no raw value ever enters a name;
- **unknown placeholder = rejection** (template webhook, 400 API, refusal
  to start for the global variable) — never resolved to an empty string;
- **anti-collision truncation**: a budget of 63 is split between tokens
  after the literals; a value that overflows its budget is truncated **and**
  suffixed with a short deterministic hash of the raw value — two distinct
  long values can never silently merge, and the same value always lands
  in the same namespace. Short values stay readable (no hash);
- **usernames with no DNS-usable character** (Cyrillic, CJK, Greek,
  Arabic) would all sanitize to the same fallback, so `{user}` resolves
  through the account id instead — its first and last groups,
  `waas-a1b2c3d4-ef1234567890`. Predictable rather than hashed: an admin
  reading the namespace finds the account with a prefix query, and the
  name then derives from the same key as the `owner` label. Above three
  tokens the segment is truncated like any other value; the queryable
  head survives. A pattern resolved without an account id **fails**
  rather than falling back on a shared name;
- **distinct usernames, distinct namespaces**: sanitization is lossy, so
  `alice.smith` and `alice_smith` would project onto one namespace. The
  api-server refuses the second account rather than renaming it — `409`
  at creation, failed login with an audited `user.sso_placement_conflict`
  at first SSO provisioning. That refusal is what makes `waas-{user}`
  one namespace per *user*; see `docs/accepted-limitations.md` §4.

### The 63-character budget, in practice

`budget = (63 − literals) ÷ number of tokens`, computed from the PATTERN
alone and applied identically to every token — it never looks at the
values. A token that fits keeps its value whole; one that overflows is
cut to `budget − 6` and carries `-xxxxx` (5 hex of the raw value).

| Pattern | Tokens | Budget each | A value is hashed above |
|---|---|---|---|
| `waas-{user}` (built-in) | 1 | 58 | 58 characters — unreachable in practice |
| `waas-{user}-{workspace}` | 2 | 28 | 28 characters |
| `waas-{os}-{templateName}` | 2 | 28 | 28 characters |
| `waas-{user}-{templateName}-{workspace}` | 3 | 18 | 18 characters |

**The share is fixed, never redistributed.** A short value does not lend
its unused characters to a long one: under `waas-{user}-{workspace}`,
`alice` + "Poste de travail graphique Ubuntu" (33 sanitized) resolves to
`waas-alice-poste-de-travail-graph-8b0d3` even though the full name
would have fit in 44 of the 63 available. Known, deliberate: making the
split adaptive would relocate the FUTURE workspaces of users whose names
are currently truncated, for a purely cosmetic gain.

Consequences worth knowing before choosing a pattern:
- **each extra token roughly halves, then thirds, the room** — the
  built-in single-token default is the only shape where truncation is
  effectively unreachable;
- **display names are user-supplied**, so a `{workspace}` token makes
  hashed namespaces an ordinary occurrence, not an edge case;
- **the identity fallback is 21 characters by construction**
  (`a1b2c3d4-ef1234567890`), so it survives 2 tokens and gets truncated
  at 3 — the queryable head remains.

## Target namespace (`spec.targetNamespace`)

- The api-server **resolves the pattern once at creation** and writes
  the explicit value into `workspace.spec.targetNamespace`. The webhook makes it
  **immutable** (like `owner`): moving a workspace means recreating it.
- Empty (workspaces created before the feature, or via kubectl without
  a value) = historical behavior: workloads next to the CR.
- Override at creation: explicit `targetNamespace` in the payload,
  gated by the overridable field **`placement`** (template ∩ policy,
  admins exempt).
- **Shared namespaces are the opt-in exception**: the server-resolved
  default may still be shared when an admin chose a shared pattern (a
  literal like `waas-workspaces`, `{os}`/`{templateName}` patterns). The
  webhook always admits the server-resolved default; the `waas-<user>`
  prefix rule only applies to deviations. A shared namespace receives
  **neither** an ownership label **nor** an auto ResourceQuota (it
  would cap the whole team at one person's budget) — the webhook remains
  the per-user enforcement, the admin sets a namespace quota if they want
  one. Under the built-in `waas-{user}` default the nominal namespace is
  personal and receives both.

### Sanitization (operator/pkg/naming — shared api-server/webhook/operator)

1. NFKD decomposition, combining marks removed (`é`→`e`);
2. lowercase;
3. any run outside `[a-z0-9]` → a single `-`;
4. trim `-`; empty result → `x`;
5. truncation ≤ 63 (DNS-1123), never on a `-`.

Normalization is lossy (`Zoé` and `zoe` collide): collisions
are broken by a **deterministic suffix** `-xxxxx` (5 hex chars of
sha256 of the raw value), applied only when the collision is
detected at creation, then frozen in the spec.

### Anti-spoofing enforcement (webhook, fail-closed)

- System/platform namespaces refused for everyone (`kube-*`, the
  CR namespace), bypass included.
- For a non-admin, `targetNamespace` must either match the
  `waas-<sanitize(username)>` prefix **recomputed from the trusted
  identity** (frozen annotations / userInfo — never a supplied value),
  or designate an existing namespace carrying `waas.xorhub.io/owner=<owner>`.
- Second line: the reconciler re-checks via `policy.CheckOverrides`
  before creating any compute (workspaces applied via GitOps).

### Namespace bootstrap (operator)

The namespace is created on first workload if it doesn't exist; it, its
labels/annotations and its Pod Security levels are never modified
afterward (admin settings are not overwritten). The `waas-quota`
ResourceQuota and the default NetworkPolicy are kept in sync on every
reconcile (see below):

- **Labels**: `app.kubernetes.io/managed-by=waas-operator`,
  `waas.xorhub.io/owner=<owner>` (personal namespaces only — the
  nominal case under the per-user default; shared namespaces host
  several owners and get no ownership label), Pod Security levels
  (`enforce=baseline` / `warn=restricted` unless configured, see below) + template
  labels/annotations (`placement.namespaceLabels/Annotations`, denylist
  applied, platform keys always win).
- **`waas-quota` ResourceQuota** derived from the owner policy's
  aggregate caps (`limits.aggregate` → requests/limits cpu/memory,
  requests.storage), personal namespaces only. Defense in depth: the
  webhook remains the primary enforcement. It is reconciled on every
  reconcile, so a policy edit is followed in both directions
  (increase and decrease), and the quota is removed when the policy
  drops its aggregate caps. A quota without the
  `app.kubernetes.io/managed-by=waas-operator` label is left alone —
  remove the label to take it over (admin/GitOps). When several
  workspaces of one owner share the namespace, the oldest one drives
  the quota, so differences in their frozen groups never make it flap.
  A labelled quota hand-edited under the former create-only contract is
  reverted on the first reconcile after the upgrade. Nothing is created,
  changed or deleted when the policy cannot be established (API error
  or denial). Lowering below the current usage is applied anyway and
  warned about (`NamespaceQuotaBelowUsage` event): Kubernetes keeps the
  running pods and refuses new ones until usage drops.
- **`waas-default-ingress` NetworkPolicy**: ingress denied except from
  the CR namespace **and** the release namespace (`WAAS_PLATFORM_NAMESPACE`,
  injected by the chart via the downward API) — that's where
  guacd/wwt actually run and they need to reach the desktops — and only
  on the TCP ports the workspace Services of the namespace expose
  (protocol ports, the PulseAudio port when a template exposes it, the
  kasmvnc sidecar port). Egress is
  **default-deny** too (the object keeps its historical name to avoid
  orphaning the policies already stamped on existing namespaces):
  port 53 (UDP+TCP, any destination — pinning the resolver would assume
  a DNS topology the chart does not control, and a desktop that cannot
  resolve is a broken desktop) is always allowed, then the internet minus
  `operator.desktopEgress.blockedCIDRs` (cloud IMDS `/32` + RFC1918, so
  no kube-API and no platform namespace — **but those defaults assume a
  Service CIDR inside RFC1918; on GKE, whose default is
  `34.118.224.0/20`, append your own range or the apiserver stays
  reachable**) plus any
  `extraAllowedCIDRs`. Set `operator.desktopEgress.enabled=false` to fall
  back to the historical ingress-only policy — the escape hatch for CNIs
  that do not enforce NetworkPolicy egress. Like the quota, this policy
  is reconciled: the operator heals drift on it.
- **No user RBAC**: users never talk directly to the Kubernetes
  API (everything goes through the portal); creating any would be
  gratuitous attack surface.

#### Pod Security: why `baseline`, and how to raise it

The levels stamped on a namespace the operator **creates** resolve per
mode (`enforce`, `warn`, `audit`), first set wins:

1. the template's `spec.placement.podSecurity.{enforce,warn,audit}`
   (`privileged`, `baseline` or `restricted`);
2. the platform default, Helm `operator.podSecurity.{enforce,warn,audit}`
   (operator env `WAAS_POD_SECURITY_*`; an unknown level makes the
   operator refuse to start);
3. the built-in: `enforce=baseline`, `warn=restricted`, no `audit` label.

```yaml
spec:
  placement:
    namespace: waas-priv-{user}   # its own namespaces, see below
    podSecurity:
      enforce: restricted
```

**Create-only.** The levels shape namespaces created from then on.
Changing a template or the Helm defaults never relabels an existing
namespace — relabel it by hand (below); the operator never reverts you.

**Shared namespaces keep their first creator's level.** Templates whose
pattern resolves to the same namespace (two templates on the default
`waas-{user}`, for instance) share it, and the namespace keeps the
levels of whichever template created it. Give templates with different
levels distinct `placement.namespace` patterns, such as
`waas-priv-{user}`. The template webhook (and the portal's template
editor) warns, without refusing, when a template with an explicit
`enforce` shares its pattern with another template whose explicit
`enforce` differs; a template that sets no `enforce` is not compared.

**Fail-closed check.** When a template sets `podSecurity.enforce`
explicitly, the operator reads the existing target namespace before
creating a workspace's compute: unless its
`pod-security.kubernetes.io/enforce` label is exactly that level, the
workspace goes `Failed` with condition reason
`NamespacePodSecurityMismatch` and a Warning event of the same reason,
e.g. `namespace "waas-alice" has enforce=baseline, template "prod"
requires restricted; relabel the namespace
(pod-security.kubernetes.io/enforce=restricted), or recreate the
workspace once the template has its own placement.namespace pattern`.
Looser would silently weaken the template, stricter would get its pods
refused; a namespace without the label (typically admin-created) counts
as a mismatch. It retries on the slow loop, so relabelling the
namespace unblocks it. Changing the template's `placement.namespace`
does **not**: a workspace's target namespace is frozen at creation, so
a new pattern only applies to workspaces created afterwards — delete
and recreate the failed one. The check is read-only, opt-in (templates
without an explicit `enforce` are not checked), runs for paused
workspaces too, and only gates NEW compute: a workspace whose pods
already exist is never failed by it. `warn` / `audit` are only compared
when `enforce` is set explicitly as well; a mismatch there only emits a
Warning event, the workspace proceeds.

`enforce=baseline` is **not** a statement that desktops need baseline.
Measured on 2026-07-25 against the published catalog
(`ubuntu-desktop-noble`, `firefox`, `kasmweb/terminal`): with
`allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]` and
`seccompProfile: RuntimeDefault`, all three start and serve normally in
a namespace enforcing `restricted`. Nothing in the catalog requires
baseline.

The level is `baseline` because **choosing it is the cluster
administrator's call, not the platform's** — and for a second reason
that also explains why the desktop container carries no
`securityContext` of its own: a hardened cluster usually fills that
field with a cluster-wide mutation policy (Kyverno, an in-tree
`MutatingAdmissionPolicy`, Gatekeeper), and those are almost always
written as *add-if-absent*. If WaaS pre-filled the field, desktop pods
would silently drop out of the admin's policy — hardened everywhere
except where it matters. Leaving it empty keeps the admin's tooling in
charge.

`warn=restricted` is the canary: the cluster tells you what raising
`enforce` would cost, without breaking a session. To raise it for new
namespaces, set `operator.podSecurity.enforce` or the template's
`placement.podSecurity.enforce`; for an existing namespace:

```sh
kubectl label ns <workspace-namespace> \
  pod-security.kubernetes.io/enforce=restricted --overwrite
```

**`restricted` prerequisite**: pods must carry the three controls above.
WaaS leaves the container `securityContext` empty on purpose, so supply
them with a template `workload.securityContext` or a cluster mutation
policy, otherwise the namespace refuses its own pods. Note the labels
cannot be set through `placement.namespaceLabels`: `pkg/metakeys`
denies every `*.kubernetes.io` key. `placement.podSecurity` is the only
door — an enumerated field, so a `privileged` level is explicit and
visible in review; whoever may write templates may lower the level of
the namespaces they create, so grant template write access accordingly.

⚠️ **secretKeyRef constraint**: a template's `env.valueFrom.secretKeyRef`
resolves in the **pod's** namespace, i.e. the target namespace — never
the platform namespace, whatever the pattern. What the per-user default
changes is that the target namespace is no longer **known in advance**:
a Secret cannot simply be pre-provisioned once. Either provision the
Secret into the target namespaces (External Secrets/Vault), or pin the
template to a shared namespace known in advance where the Secret is
pre-provisioned (`placement.namespace: waas-workspaces`, an explicit
literal instead of the `waas-{user}` default). Otherwise the pod breaks at
startup (`CreateContainerConfigError`). Protocol `credentialsSecretRef`s
are NOT affected: they are resolved on the api-server side in the
platform namespace.

### GC and cleanup

- ownerReferences don't cross namespaces: placed workspaces carry
  the **`waas.xorhub.io/teardown` finalizer**; on deletion, the operator
  deletes compute + service in the target namespace (the home PVC is
  kept — contract unchanged). Watches are remapped by labels
  (`waas.xorhub.io/workspace` +
  `waas.xorhub.io/workspace-namespace`).
- **Namespace cleanup: `Retain` by default** (`placement.cleanup`).
  Rationale: deleting a namespace deletes its PVCs, and the home
  outlives workspace deletion — Retain is the only default that cannot
  destroy data. `DeleteWhenEmpty` (opt-in) only deletes if the
  operator created the namespace AND no waas object remains in it
  (home PVC included). With the per-user default this means one
  `waas-<user>` namespace per user survives the deletion of their last
  workspace — coherent with Retain's reason to exist (the retained home
  PVC lives there) and reused by the user's next workspace.
- The cleanup policy is **frozen on the namespace at its creation**
  (label `waas.xorhub.io/cleanup`) and applied by the **namespace
  janitor**, an internal operator reconciler re-triggered by content
  deletion events: the reclamation survives template deletion, the
  asynchronous PVC drain (pvc-protection), and the late deletion of a
  retained volume. Details and unblocking procedure:
  `docs/workspace-deletion.md`.

## Workload naming (`spec.workloadName`)

- The api-server computes `sanitize(displayName)` (fallback: CR name) +
  a per-namespace anti-collision suffix, and freezes it into
  `spec.workloadName` (immutable). Deployment/Service = `<workloadName>`,
  home PVC = `<workloadName>-home`.
- **Renaming the displayName never renames the compute** (a rename =
  explicit recreation if the need arises).
- The webhook refuses workloadName collisions within the same
  target namespace (legacy `ws-<cr>` names counted).

### Migrating existing resources

None: empty `workloadName`/`targetNamespace` ⇒ historical names
(`ws-<cr>`) and namespace preserved, ownerReferences and GC unchanged.
The new convention only applies to new creations. No PVC is
moved or recreated.

## Custom labels/annotations

- Template: `placement.namespaceLabels/namespaceAnnotations` (namespace)
  and `workload.labels/annotations` (Deployment **and** pod template).
- Template: `homeVolume.volumeClaimTemplate.metadata.labels/annotations`
  (home PVC, synced in place with removal tracking — see
  `docs/volumes.md`).
- Workspace: `overrides.labels/annotations`, gated by the overridable
  field **`metadata`**.
- **Server-side denylist** (`operator/pkg/metakeys`, webhook + reconciler
  re-filtering) by domain: `kubernetes.io` and subdomains
  (pod-security, kubectl…), `k8s.io`, `xorhub.io` (platform labels),
  `argoproj.io`, injectors (`istio.io`, `linkerd.io`,
  `vault.hashicorp.com`), `cilium.io`, `openshift.io`.
- The operator's labels (ownership, selectors) are applied after the
  merge: **they always win**, and the Deployment selector stays
  `waas.xorhub.io/workspace`.

## Added RBAC (operator)

`namespaces` create/delete, `resourcequotas` create/update/delete,
`networkpolicies` create, `workspaces` update (finalizer) — Helm
mirror verified by `internal/controller/rbac_test.go`.

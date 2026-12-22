# Home volumes: retention, reuse, quotas

## Model

**The PVC is the source of truth** — no SQL table, no dedicated CRD.
A "retained volume" is a WaaS-managed home PVC whose workspace
no longer exists, identified by its labels:

| Key | Role |
|---|---|
| `app.kubernetes.io/managed-by: waas-operator` | platform-managed object |
| `waas.xorhub.io/owner: <uuid>` | user ownership (quota key + dashboards) |
| `waas.xorhub.io/retained: "true"` | detached from a deleted workspace |
| annotation `waas.xorhub.io/origin-workspace` | provenance (display name) |
| annotation `waas.xorhub.io/retained-at` | detachment date (RFC3339) |

Per-workspace labels (`waas.xorhub.io/workspace`, `…/workspace-namespace`)
are removed on detachment: they would point to a dead CR.

## Lifecycle

```
creation ──► home PVC "<workload>-home" (live labels)
   │
workspace deletion (DELETE /workspaces/{id}?keepVolume=…)
   │
   ├── keepVolume=true (DEFAULT) ── finalizer: DETACH
   │     retained=true + provenance; the volume remains the property
   │     of the user and CONTINUES to count against their storage
   │     quota
   │     │
   │     ├── reuse: creation with spec.homeVolumeName
   │     │     ("start from an existing volume") — the webhook checks:
   │     │     same owner, volume retained, same target namespace
   │     │     (a PVC is namespaced: it can only be reattached where it
   │     │     was left). The operator re-labels the volume as live.
   │     │
   │     └── deletion: user dashboard (Volumes tab) or
   │           admin view (Fleet → Volumes) — audited (volume.deleted,
   │           via=admin for the admin), never without confirmation.
   │
   └── keepVolume=false (EXPLICIT opt-in from the dialog) ── finalizer:
         deletes the PVC along with the workspace. The
         waas.xorhub.io/delete-home="true" annotation is the only path
         to deleting it with the workspace: without it, it is retained.
```

Accepted exception: `lifecycle.maxLifetime` (policy) deletes the
workspace **and** its volume on expiry — reclaiming storage is
precisely the contract of a TTL (unchanged behavior, documented in
`docs/governance.md`).

`cleanup: DeleteWhenEmpty` (placement) remains compatible: a namespace
hosting a retained volume is never deleted (the waas PVC
retains it). It's the **namespace janitor** (internal operator
reconciler) that reclaims the namespace once the volume is finally
deleted — the PVC deletion event re-triggers it, there's no
need for a workspace to still exist (see
`docs/workspace-deletion.md`).

## The template's home volume (`spec.homeVolume`)

One block of `WorkspaceTemplate.spec` describes the home volume: where
the pod mounts it, and the claim new volumes are created from.

```yaml
spec:
  homeVolume:
    mountPath: /home/waas_user        # default: /home/kasm-user on a kasmvnc template, /home/waas_user otherwise
    volumeClaimTemplate:
      metadata:                       # labels and annotations only
        labels:
          recurring-job.longhorn.io/source: enabled
      spec:                           # a PersistentVolumeClaim spec, passed to Kubernetes as is
        storageClassName: longhorn    # absent = the cluster's default class; "" is refused
        accessModes: [ReadWriteOnce]  # absent = ReadWriteOnce
        resources:
          requests:
            storage: 20Gi             # absent = 10Gi
```

`mountPath` is a pod-side setting, not part of the claim: changing it
only affects pods rolled out afterwards, the volume is path-agnostic.

### Claim spec (`volumeClaimTemplate.spec`)

The spec is applied **when a home volume is created**. On an existing
volume WaaS follows one field only, a larger size (see
[Expanding existing volumes](#expanding-existing-volumes)). What a
template edit does:

| Field | On template update | Effect on existing volumes |
|---|---|---|
| `storageClassName` | **Immutable once set.** Unset to set is allowed (an unset class resolved to the cluster default when each volume was created); any other change is refused at admission | None |
| `resources.requests.storage` | **May only grow**; a decrease is refused at admission (absent counts as 10Gi) | **Expanded in place** to the new size, when the storage class allows it (below) |
| `accessModes`, `volumeMode`, `selector`, `volumeName`, `dataSource`, `dataSourceRef`, the rest of the spec | Editable | None: WaaS does not rewrite these fields on an existing volume, they apply to new volumes only |

The refusals come from the validating webhook (and from the API as a
400), on UPDATE only: a new template may declare any class and size.
To change the class or shrink the size, create another template.

Two values are refused on CREATE and UPDATE alike by the webhook:

- `volumeMode: Block` (also a 400 from the API). The workspace mounts
  its home as a filesystem, so only `Filesystem` (or no `volumeMode`) is
  supported. A template that already stores Block (written while the
  webhook was off) is not wedged: an update keeping it is admitted
  (finalizers, metadata), while a change into Block is refused.
- An explicit empty class, `storageClassName: ""`. On a
  PersistentVolumeClaim, `""` is not the default class: it means "no
  class": no dynamic provisioning, only a pre-provisioned class-less
  volume can bind (a `selector` is likewise incompatible with dynamic
  provisioning), which the home volume does not support. Leave `storageClassName` unset to use the cluster's
  default class. A template that already stores `""` (written while
  the webhook was off, or before this rule) is not wedged: an update
  that keeps the `""` is admitted (labels, finalizers, a deletion in
  progress), and so is one that removes it or pins a class (for the
  immutability rule above, `""` counts as unset). The portal and the
  REST API never write `""`: an empty class is unset, in both
  directions (below).

WaaS does not vet `volumeName`, `selector`, `dataSource` or
`dataSourceRef`: they are passed to Kubernetes as written. Templates
are admin-managed objects, and which volume or snapshot a claim may
bind or clone is the cluster's to control (RBAC on templates, storage
class configuration, admission policies), not something WaaS
re-implements. A template that pins `volumeName` can only ever provision
one workspace.

### Expanding existing volumes

When the template's size (absent counts as 10Gi) is larger than what an
existing home PVC requests, the operator raises that PVC's
`spec.resources.requests.storage` to the template's size at the next
reconcile of its workspace, running or paused. Nothing else in the claim
is touched.

- **Grow-only.** A volume at or above the template's size is left as it
  is, whatever the reason it is larger: it is never shrunk.
- **The API server must accept it.** The usual cause is the storage
  class: it needs `allowVolumeExpansion: true`, on a dynamically
  provisioned volume (WaaS does not read storage classes: it asks). A
  namespace ResourceQuota on `requests.storage`, a LimitRange maximum or
  a missing RBAC verb is refused the same way. Any such refusal
  (Forbidden or Invalid) becomes a `HomeVolumeExpansionRefused` Warning
  event carrying the API server's reason, and the workspace keeps
  running on its current volume. The request is retried at the NEXT
  reconcile of the workspace, not on a timer, and PVCs and storage
  classes are not watched: after fixing the cause, nothing happens until
  something triggers a reconcile (a pod change, an edit of the
  workspace or of its template, a pause/resume, an operator restart).
- **Which volumes.** The volume a workspace was provisioned with (the
  one named after it, carrying its `waas.xorhub.io/workspace` label), and
  one it reclaims by that derived name (a retained volume, or one
  relabelled from another workspace of the same owner): the pass that
  takes it over only relabels it, the next one expands it, so a workspace
  re-created over a kept volume grows it to its template's size. Not
  expanded: a volume attached through `spec.homeVolumeName`, which keeps
  the size it was adopted with for as long as that workspace lives. The
  quota counts such a volume at the PVC's real size but a workspace's own
  one at the template's size, so expanding it would leave the quota
  counting too little. Nor a claim that is not `Bound` yet (Kubernetes
  only resizes bound claims; it is expanded once bound), nor a retained
  volume that no workspace holds at the moment.
- **Fleet cost.** Growing a template's size grows every one of its
  workspaces' volumes. The template webhook does no quota re-check: an
  owner whose counted usage (already at the template's size) passes
  their aggregate cap at that edit now really holds that storage, and is
  refused new workspaces.
- **The resize itself is the storage driver's.** Kubernetes and the CSI
  driver grow the volume, then the filesystem; depending on the driver
  the filesystem only grows while the volume is mounted, so a paused
  workspace may see the new size at its next start. A
  `HomeVolumeExpanded` event records the request (old and new size), not
  the completion: follow the PVC's `status.capacity` and conditions for
  that.

### In the REST API and the portal

The REST template (`/api/v1/workspace-templates`, read and written)
carries the same block under the same names, `homeVolume.mountPath` and
`homeVolume.volumeClaimTemplate.{metadata,spec}`, and passes every
claim field through. **Breaking for API clients**: the former flat
`homeSize`, `storageClassName` and `homeMountPath`, and `labels` /
`annotations` directly under `homeVolume`, are gone, with no alias. A
create or update still sending one of the three flat fields, or a
non-empty `labels` / `annotations` directly under `homeVolume`, gets a
400 naming its new place (`homeSize moved to
homeVolume.volumeClaimTemplate.spec.resources.requests.storage`,
`homeVolume.labels moved to
homeVolume.volumeClaimTemplate.metadata.labels`). Their empty values
are accepted and ignored.

Two differences from the CR, the same in both directions: an empty
storage class is unset, and a block with nothing in it is absent. The
API stores a `""` class it receives as an absent class, and serves a CR
holding `""` without the field, so saving such a template from the
portal stores it without the `""`: new claims then use the cluster's
default class, and a template that relied on a static `selector` pool
would see its new PVCs stay Pending.

The portal's template editor has a control for three of these keys, in
the General tab's "Home volume" frame (size, storage class, mount
path), and one for the claim's labels and annotations; an emptied input
removes its key. The other claim fields (`accessModes`, `volumeName`,
`selector`, `dataSource`, ...) have no control: set them through
`kubectl`/GitOps or the API. The editor sends the block back whole, so
they survive a portal edit.

A malformed quantity fails the request's decoding: the 400 says
`invalid JSON body:` followed by the decoder's reason.

### Claim metadata (`volumeClaimTemplate.metadata`)

Its labels and annotations are stamped on the home PVC — the driving
use case is enrolling home volumes into Longhorn recurring backup jobs,
which are driven by labels on the PVC:

```yaml
spec:
  homeVolume:
    volumeClaimTemplate:
      metadata:
        labels:
          recurring-job.longhorn.io/source: enabled
          recurring-job-group.longhorn.io/backup-daily: enabled
```

Semantics — deliberately different from the namespace metadata
(create-only) and the workload metadata (converges by rollout):

- **Synced in place on every reconcile**: editing the template enables
  backup on workspaces provisioned long ago, without touching them.
  PVC metadata is outside the pod-template fingerprint — enabling a
  backup never restarts a desktop.
- **Removals propagate.** The operator records the keys it stamped in
  the `waas.xorhub.io/template-meta` ledger annotation on the PVC
  (compact JSON, keys sorted); a ledgered key gone from the template is
  removed at the next reconcile. Keys an admin set by hand are never in
  the ledger and never touched. A corrupted ledger never fails the
  reconcile — it is rewritten whole on the next convergence.
- **Denylist as everywhere** (`pkg/metakeys`): reserved domains are
  rejected at admission and re-filtered at reconcile; platform labels
  always win. `longhorn.io` is deliberately NOT denied (frozen by a
  test in `pkg/metakeys`).
- **Retained volumes keep their metadata and ledger** — a detached
  volume still holds the user's data, it is exactly the one to keep
  backing up. On re-adoption (any template), the ledger makes the
  convergence exact: the old template's keys are removed, the new one's
  stamped.
- **Admin-only**: no overridable field — PVC labels drive platform
  machinery (backup, DR), not user preference.

Accepted limitation: a **retained volume whose template evolves
afterwards is not re-synced** — no workspace reconciles it. Its
metadata freezes as detached; the next adoption converges it. There is
deliberately no out-of-workspace sync mechanism.

## Quotas

Retained volumes count against the policy's `limits.aggregate.storage`
**exactly as on the admission side**: the webhook, the reconciler
re-check and `GET /me/quota` all go through `policy.RetainedVolumeLoads`
(storage-only loads, `Detached=true` — never counted in
`maxWorkspaces` nor in compute). The home page shows `used.storage /
limits.storage` from the server, with a "of which X retained" breakdown. A
volume adopted at creation is counted at its actual size (that of the
PVC, not the template's claim size). A workspace's own volume is counted
at the template's size, the size it is expanded to: while an expansion
is refused the volume is smaller than what is counted, never larger.

## API

- `DELETE /api/v1/workspaces/{id}?keepVolume=true|false` (absent = true)
- `GET /api/v1/volumes` / `DELETE /api/v1/volumes/{ns}/{name}` (owner)
- `GET /api/v1/admin/volumes` / `DELETE /api/v1/admin/volumes/{ns}/{name}`
- `POST /api/v1/workspaces` accepts `homeVolumeName`

RBAC: the operator detaches/adopts and expands (updates the PVC); the api-server
lists and deletes (ClusterRole `…-api-server-volumes`, get/list/delete only).

## Migrating older volumes

Home PVCs left behind by workspaces deleted BEFORE this
feature don't carry the `retained` label: invisible to dashboards
and quota. To onboard them:

```sh
kubectl label pvc <name> -n <ns> waas.xorhub.io/retained=true
kubectl label pvc <name> -n <ns> waas.xorhub.io/workspace- waas.xorhub.io/workspace-namespace-
kubectl annotate pvc <name> -n <ns> waas.xorhub.io/retained-at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
```

(the existing `waas.xorhub.io/owner` label is authoritative for ownership).

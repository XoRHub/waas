# Image catalog — wire format, sync worker, prefill regime

Registry-mode `WorkspaceImage` entries can surface a **published
catalog** of the images under their registry (display metadata:
os/app/version/icon/displayName/description and prefill hints). The
catalog is **purely cosmetic**: the discovered entries are never read by
`enforce()`/`FindImage`/`ImageAllowed`, approval and policy gating are
unaffected, and a catalog sync can never block or delay workspace
creation.

## Storage

- **Source**: `spec.catalog` (`operator/api/v1alpha2/workspaceimage_types.go`)
  names exactly one of `from.url`, `from.configMapKeyRef` (key defaults
  to `catalog.yaml`) or `from.secretKeyRef` (key required), CEL-enforced.
  There is no fallback or priority among them, and no embedded snapshot.
  `auth.bearerToken.secretRef` is only valid with `from.url` and is
  nested by method so another auth method is a sibling field, never a
  reinterpretation. The api-server mirrors both CEL rules as
  server-side validation.
- **Entries** live in the api-server database table `catalog_entries`,
  keyed by `(workspace_image_name, image)`, **not** in `status.catalog`,
  which only keeps `source` (`Fetched`/`Static`), `lastSyncTime` and
  `lastSyncError` (kept even after a later success). A periodically
  changing display list has no reason to be retransmitted to every
  watcher of `WorkspaceImage`.

### Rejected: a separate catalog CR

A `WorkspaceCatalog` CR would always have been 1:1 with a
`WorkspaceImage` (no multi-registry aggregation, no curated view
distinct from approval), and its only imagined benefit, a
K8s-RBAC-separable "catalog editor" role, does not match the platform's
authorization model, which is application-level, not native RBAC
(`WorkspacePolicy` itself is enforced by the webhook and the api-server,
not by RBAC verbs). The fields are grouped under nested structs
(`spec.catalog`, `status.catalog`) so a split stays mechanical if a real
RBAC need appears. Do not reintroduce a separate CR without an
architecture review.

## Sync worker (`api-server/internal/service/catalog_sync_worker.go`)

`CatalogSyncWorker`, started alongside `IdleSweeper`/`SessionSweeper` in
`cmd/api-server/main.go`, owns the sync rather than the operator: only
the api-server has both database access (to write `catalog_entries`) and
the Kubernetes access to read `WorkspaceImage`/ConfigMap/Secret. For
every `WorkspaceImage` with `spec.registry` + `spec.catalog`,
independently (one registry outage never blocks the rest):

- fetches (URL) or reads (ConfigMap/Secret) the manifest with a 10 s
  timeout, parses it, and on success atomically **replaces** that
  image's rows (`CatalogRepository.ReplaceEntries`, one all-or-nothing
  swap), then patches the **status subresource** (`source`,
  `lastSyncTime`, clears `lastSyncError`);
- **stale-but-served**: a failed sync only updates
  `status.catalog.lastSyncError`; `catalog_entries` is left untouched,
  so a transient registry hiccup never empties the picker;
- syncs immediately on start (a 6 h default interval would otherwise
  hide a broken source for hours after a deploy), then every
  `apiServer.catalogSyncInterval` on success and failure alike; ≤ 0
  disables only the ticker. There is deliberately **no watch on the
  referenced ConfigMap/Secret** (no `watch` verb on them), so the static
  branch accepts the same propagation delay as the live one;
- also syncs **on creation and on source change** on both write paths:
  the admin `PUT /api/v1/admin/images/{name}` (synchronous,
  best-effort: a fetch failure never fails the PUT, it is audited and
  surfaced through `lastSyncError`) and manifest/GitOps applies, through
  the process's one shared `WorkspaceImage` watch (the SSE hub's), a
  non-blocking observer and a coalescing queue. The resync discriminant
  is the **source itself** (the last `spec.catalog` any path attempted,
  tracked in memory, purged on delete): the worker's own status patch,
  watch re-lists and display-field edits are no-ops. The source is
  recorded on **failure too**: a failed fetch keeps emitting a status
  patch, and re-queueing on it would spin a hot retry loop against a
  broken registry. Retrying a failed sync is the ticker's job (or the
  forced sync's), never the watch's;
- `POST /api/v1/admin/images/{name}/sync` forces one re-fetch, the only
  trigger that sees new content under an unchanged source. It is
  synchronous, serialized with the ticker's pass, and fails the same
  way (502, only `lastSyncError` patched).

The status patch never bumps `metadata.generation`, so the periodic sync
never triggers the operator's `GenerationChangedPredicate`-filtered
watch on `WorkspaceImage` (fleet drift re-evaluation in
`workspace_controller.go`). The api-server's RBAC grants
`workspaceimages/status` `get`/`patch` only (no `update`): it never
read-modify-writes the whole status
(`helm/waas/templates/api-server/roles.yaml`).

## Wire format and schema — this repo is the source of truth

`shared/catalog` defines the manifest format
(`apiVersion: waas.xorhub.io/catalog/v1`), deliberately **distinct**
from the api-server's `model.DiscoveredImage`/`repository.CatalogEntry`:
the wire format follows an inter-repo file contract, the API types
follow their own compatibility cycle. It lives under `shared/` because
the operator and the api-server need the same parser with no
cross-module dependency between the two.

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/XoRHub/waas/vX.Y.Z/shared/catalog/schema/v1.schema.json
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:0.4.2
    os: linux        # empty = linux
    app: firefox
    version: "0.4.2"
    icon: firefox    # dashboard-icons slug, absolute https URL, or file:<path>
    displayName: Firefox     # human-readable label; empty falls back to app
    description: Managed, policy-hardened Firefox in a kiosk session.
                             # full description, untruncated
    architectures: [amd64]   # optional, per image (amd64/arm64); absent =
                             # unknown, the entry-level spec.architectures
                             # is the fallback
```

The parser is tolerant (absent optional fields = zero values) but
rejects an unknown `apiVersion` cleanly: a sync error, never a crash.
`shared/catalog/schema/v1.schema.json` is **generated from the Go
struct** (`shared/hack/gen-catalog-schema`, wired into `make generate`
and the CI `go-generated-drift` gate, which covers `shared/**`), so
schema and parser cannot silently diverge; published schema versions
are frozen and additive-only. The `$schema` URL is an editor
convenience: `CatalogSyncWorker` never fetches it. Pin a release tag in
a committed `catalog.yaml`; a branch is fine only while iterating
locally.

The producer contract: `waas-workspace-images` publishes one catalog per
waas minor at `catalogs/<X.Y>/catalog.yaml` on its `main`, referencing
images by `X.Y.n` tag only (the tags are immutable by CI construction).
The chart derives that URL from `.Chart.AppVersion`
(`helm/waas/templates/image-catalogs.yaml`), so a release only reads a
catalog generated for its own schema.

### Kasm catalog

`docker.io/kasmweb/*` gets the same per-minor treatment, published as
`catalogs/<X.Y>/catalog-kasmweb.yaml`, also by `waas-workspace-images`
even though these are the only catalogued images that repo does not
build. The split follows the reader/producer line: this repo owns the
schema and reads catalogs, that one produces them, so there is one
validator, one commit path and one per-minor layout instead of two. The
kasm catalog tracks upstream Kasm releases rather than ours, so its
refresh lives outside that repo's release workflow and is best-effort:
it must never block a release.

## Deployment recommendations (`profile`/`recommended`) — display/prefill only

An entry can carry a `profile` badge (`hardened`/`normal`) and a
`recommended` block (`podSecurityContext`/`securityContext`/`volumes`/`env`
hints, mirroring `waas-core-images/HARDENING.md`'s *"To apply on the
platform side"*). **They follow the same regime as every discovered
field: purely cosmetic, never read by `enforce()`/`podTemplate`,
prefill-only, never enforced.** They exist on the wire format
(`shared/catalog.Entry`) and on `catalog_entries` only; nothing on
`WorkspaceImageSpec` or any CRD carries them, and no webhook validates
or requires them.

```yaml
apiVersion: waas.xorhub.io/catalog/v1
images:
  - image: ghcr.io/xorhub/waas-workspace-images/ubuntu-desktop-noble:0.4.2
    os: linux
    app: ubuntu-desktop-noble
    version: "0.4.2"
    profile: hardened
    recommended:
      podSecurityContext:
        runAsUser: 1000
        runAsNonRoot: true
      securityContext:
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      volumes:
        - name: tmp
          mountPath: /tmp
      env:
        - name: WAAS_AUDIO_ENABLED
          description: "Enable the unprivileged PulseAudio daemon (native
            protocol on TCP 4713, consumed by guacd's VNC client) —
            boolean '0'/'1'"
          protocols: [vnc]
          default: "1"
```

- `recommended.volumes` is deliberately **not** a `corev1.Volume` +
  `corev1.VolumeMount` pair: the only documented case is a plain
  `emptyDir` at a fixed path (`/tmp`, alongside `readOnlyRootFilesystem`),
  so one `name`/`mountPath`/`readOnly` entry says it. ConfigMap- or
  Secret-backed mounts are never suggested by the catalog.
- `env[].requires` names another hint of the same recommendation; it is
  purely descriptive server-side, never validated or enforced.
- `env[].protocols` tags let the portal derive an image's protocol
  surface for prefill only; the entry-level `spec.protocols` stays the
  enforcement boundary. `kasmvnc` never derives from hints.
- A hint without a `default` is only offered, never written as an empty
  literal, so it cannot supersede the operator's own credential
  injection.

**Prefill doctrine** (admin template form,
`frontend/src/pages/admin/templates/CatalogImageField.tsx` and
`TemplateDialog.tsx`):

- Recommendations are applied only by an explicit button, never on
  selection, so an admin can never save a `securityContext` they did not
  consciously see.
- The architecture prefill is the single on-selection write: picking a
  discovered image with exactly one published architecture stamps
  `kubernetes.io/arch` into the workload `nodeSelector` (a multi-arch or
  unknown pick removes a stale one); no other key is touched.
- The identity prefill (`displayName`/`description`) only fills fields
  that are still empty; it never overwrites what the admin typed.
- The `profile` badge is deliberately never shown on the end-user
  picker: a template may have diverged from the catalog recommendation,
  and resurfacing "hardened" there could assert a hardening the
  template no longer has.

The same regime covers the other hint fields. The sync worker treats
them as untrusted input:

| Field | Sanitation in the sync worker |
|---|---|
| `os`, `profile` | unknown value emptied rather than propagated |
| `architectures` | unknown values and duplicates dropped; nothing valid left = NULL (unknown) |
| `description` | trimmed and capped at 2048 bytes (anti-abuse bound, not a display truncation) |
| `kasmvnc` (`version`, `defaults`: the image's own `kasmvnc_defaults.yaml`) | stored opaquely; `defaults` over 64 KiB drops the whole hint, `version` capped at 64 bytes; projected on the admin listing only |
| `recommended` | stored as JSON (`JSONB`; SQLite stores it as text unchanged) |

### Rejected: catalog-triggered secret generation

Letting the catalog trigger an operator-side secret generation (a
desktop password, addressed by env var name or by an enumerated
generator id) was rejected: `env`/`recommended` stays strictly
informational. Credential generation belongs on `WorkspaceTemplateSpec`
(near `WorkspaceProtocol.CredentialsSecretRef`) with its own webhook
validation and operator logic, never as an extension of the catalog
recommendation.

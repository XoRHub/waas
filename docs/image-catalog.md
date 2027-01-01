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
  to `catalog.yaml`), `from.secretKeyRef` (key required) or
  `from.registryAPI`, CEL-enforced. There is no fallback or priority
  among them, and no embedded snapshot. `from.registryAPI` reads a
  third-party registry's own listing API and converts it, instead of a
  manifest in the catalog wire format: `type` (required enum, `kasm` or
  `linuxserver`), `url` (empty = the type's public endpoint) and
  `channel` (the tag referenced; empty = the type's default) — see
  [Kasm catalog](#kasm-catalog) and
  [linuxserver.io catalog](#linuxserverio-catalog-experimental).
  `auth.bearerToken.secretRef` is only valid with `from.url` (a
  registry API is fetched unauthenticated) and is nested by method so
  another auth method is a sibling field, never a reinterpretation. The
  api-server mirrors both CEL rules as server-side validation.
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

- fetches (URL, registry API; a response over 8 MiB is a sync failure —
  the largest real one, the linuxserver.io listing, is ~420 KB)
  or reads (ConfigMap/Secret) the manifest with a 10 s timeout, parses
  it (a registry API listing is converted to the same entries by
  `shared/catalog`'s adapter), and on success atomically **replaces** that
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
  the admin `PUT /api/v1/admin/images/{name}` (or its `POST`, the same
  payload answered 201, or 409 when the name is taken; synchronous,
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

The listing serves each image's `uid` and `generation`. A `PUT` that sends
them back is refused (409) once the spec changed or the image was created
again, and answers 404 once it is deleted; without them it replaces the
spec unchecked. Templates and policies follow the same rule.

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

The producer contract: `waas-workspace-images` publishes ONE unified
registry, `https://xorhub.github.io/waas-workspace-images/catalog.json`
(a browsable page lives at the same root): every published minor's latest
patch of every image as `versions[]` with `waas: ">=M.m"`, apps gone from
the latest minor flagged `deprecated`, images referenced by `X.Y.n` tag
only (immutable by CI construction). The chart's `catalogs.waasImages`
reads it by default (`helm/waas/templates/image-catalogs.yaml`; override
with `catalogs.waasImages.catalogURL`), independent of `.Chart.AppVersion`:
the `compatible` hint is evaluated against `WAAS_VERSION`. The per-minor
files `catalogs/<X.Y>/catalog.yaml` stay published for older charts and
can still be pinned.

Consequences of the unified registry, worth knowing at upgrade:

- **Older chart than the newest image minor.** The registry is not cut
  per cluster minor, so the default row of each app is its newest
  version, flagged incompatible (its `waas` range is above the
  cluster's version), and the recommendation/profile/description hints
  come from that newest minor. Pick the version built for the cluster's
  own minor in the **Version** select, or pin
  `https://raw.githubusercontent.com/XoRHub/waas-workspace-images/main/catalogs/X.Y/catalog.yaml`
  through `catalogs.waasImages.catalogURL` to keep the one-minor
  behaviour. On a cluster at or above the newest minor nothing is
  flagged.
- **Egress host.** The default fetch host is now `xorhub.github.io`
  instead of `raw.githubusercontent.com`. A site with an egress
  allowlist or proxy must allow it, otherwise the sync fails after the
  upgrade: the previous rows stay served and only
  `status.catalog.lastSyncError` says so. A site that cannot reach it
  can go offline instead: download `catalog.json`, put it in a ConfigMap
  and read it with `spec.catalog.from.configMapKeyRef` (see
  *Air-gapped clusters* below; the key must be named, e.g.
  `key: catalog.json`). The chart's `catalogs.waasImages` bootstrap only
  renders a URL source, so such a site sets
  `catalogs.waasImages.enabled: false` and defines its own
  WorkspaceImage (registry `ghcr.io/xorhub/waas-workspace-images`,
  `tagPolicy: tag`, `protocols: [vnc]`, e.g. through GitOps) carrying
  that `configMapKeyRef`. This applies to `catalogs.waasImages` only:
  `catalogs.kasm` reads the Kasm-native listing, mirrored with
  `catalogs.kasm.registryURL` (`registryAPI.url`), not a catalog v1 file.

### Kasm catalog

The chart's `catalogs.kasm` bootstrap syncs `docker.io/kasmweb/*`
straight from the Kasm workspace registry API
(`from.registryAPI: {type: kasm, channel: <catalogs.kasm.channel>}`):
no intermediate file has to be generated and published for it.
`shared/catalog/kasmregistry.go` converts the listing into the same
entries a manifest yields, so everything downstream is unchanged.
Sessions on these images (`kasmvnc`) need the chart's `desktops.host`, or
`desktops.allowSharedOrigin` (`docs/kasmvnc-internals.md` § Two hostnames).

- **Channel.** The listing only names a moving tag per workspace
  (`develop`, `…-rolling-daily`) and leaves the channel to its client —
  the server ignores a `?channel=` parameter — so the adapter does the
  substitution a Kasm client does: every workspace is referenced at
  `docker.io/kasmweb/<app>:<channel>`, taken from its newest
  compatibility entry that publishes the channel. A workspace that does
  not publish it is skipped; a channel the registry does not list is a
  sync failure. An empty `channel` follows the registry's
  `default_channel`, which jumps to the next Kasm release when upstream
  publishes it; the chart pins `1.19.0-rolling-weekly` instead.
- **Moving tags, the accepted trade-off.** A channel is a rolling tag:
  the image behind a synced reference changes without the reference
  changing. Each entry therefore also lists, as a second `versions[]`
  item, the `X.Y.Z` release its channel rolls from (`1.19.0` for
  `1.19.0-rolling-weekly`) when the same compatibility entry publishes
  it — the tag to pick for a reproducible template. A channel with no
  such release (`develop`, or a release tag itself) yields a
  single-version entry. Neither carries a `waas` range (Kasm release numbers say nothing about WaaS
  versions), so their compatibility stays unknown.
- **Icons, no hints.** Each entry's icon is the workspace's `image_src`,
  served under `icons/` next to the listing. A mirror serves its own,
  over `https` and reachable from users' browsers without
  authentication, otherwise the OS icon shows (the sync still succeeds);
  its URL path is visible to portal users, so keep no secret in it. The
  registry has no `profile`, `recommended` or `kasmvnc` data, so these
  entries carry none: no badge, no recommendation prefill, and the
  template editor's KasmVNC section does not get the image's own defaults.
  Picking one for a new template still fills an empty protocol list,
  from the catalog's `spec.protocols` (`[kasmvnc]`).
- **Scope and trust.** Every reference is emitted under `docker.io`,
  where the bare `kasmweb/<app>` repositories are published whatever
  `docker_registry` their workspace declares; a repository that names
  its own registry host (`kcr.kasmweb.com/kasmweb/…`, in some older
  compatibility entries) is skipped. The listing's `signature` is
  **not verified**: TLS to the registry is the only integrity
  guarantee, which is acceptable for display-only data. Repositories
  and tags are validated before being assembled into a reference, and
  a malformed workspace is skipped rather than failing the sync; a
  listing that yields no entry at all is a sync failure, so it never
  wipes the picker.
- **Upgrade.** Helm never upgrades `crds/`: apply the new CRDs before
  `helm upgrade` (see the chart README), otherwise the kasm bootstrap
  fails on the new `registryAPI` field and its CEL rule.

To read a mirror or self-hosted copy of the registry API, set
`--set catalogs.kasm.registryURL=https://kasm-mirror.example/...`
(rendered as `registryAPI.url`; empty uses the public registry). It only
applies on the registry API branch: `catalogURL` wins when both are set.

Setting `catalogs.kasm.catalogURL` switches the bootstrap back to
`from.url`. `waas-workspace-images`' kasm script stays for those users:
it still publishes `catalogs/<X.Y>/catalog-kasmweb.yaml`, pinned to
release tags and carrying the `profile`/`kasmvnc` hints the registry API
lacks.

The GitOps seed (`gitops/governance/images.yaml`) and the dev seed
(`hack/dev/images-dev.yaml`) carry the same registry-wide `kasm` entry
(`registryAPI`, channel pinned) next to the exact `kasm-terminal`
(and, in GitOps, `kasm-firefox`) entries: it approves every other image
under `docker.io/kasmweb` at a fixed tag, with no per-image `resources`
or `architectures`; an exact entry wins for its own ref (`1.19.0` is the
release row the Kasm registry lists). Never enable it together with the
chart's `catalogs.kasm` bootstrap (same name and same registry prefix: two registry entries
with the same prefix tie in `FindImage` and the first in list order wins).

### linuxserver.io catalog (EXPERIMENTAL)

`from.registryAPI: {type: linuxserver, channel: <tag>}` syncs the
Selkies desktops of `lscr.io/linuxserver/*` straight from the
linuxserver.io images API. `shared/catalog/linuxserverregistry.go`
converts the listing into the same entries a manifest yields.

Enable the chart's bootstrap with `--set catalogs.linuxserver.enabled=true`
(`catalogs.linuxserver.channel` sets the tag). It is **off by default**,
EXPERIMENTAL, and needs egress to `api.linuxserver.io`. A policy that
restricts `images` must name `linuxserver` (and `selkies-webtop` for the
exact entry); a policy with `images: []` sees everything. With the
chart's default policy (1 CPU / 1Gi per workspace) non-admin users cannot
run these desktops (a Selkies desktop needs 2Gi): raise the policy
limits. Their sessions (`selkies`) need the chart's `desktops.host`, or
`desktops.allowSharedOrigin`, as KasmVNC's do. The dev seed (`hack/dev/images-dev.yaml`) carries the same
registry-wide `linuxserver` entry; never enable the chart's bootstrap
together with it (same name and same registry prefix). Unlike
`catalogs.kasm` there is no `catalogURL`: no catalog file is published. To
read a mirror or self-hosted copy of the API instead, set
`--set catalogs.linuxserver.registryURL=https://mirror.example/api/v1/images?include_config=true`
(rendered as `registryAPI.url`; empty, the default, uses the public API).

- **Source.** The default `url` is
  `https://api.linuxserver.io/api/v1/images?include_config=true`. The
  `include_config=true` query is required: without it the listing has
  no per-image `config` block (ports, env vars), no image can pass the
  Selkies check below, and the sync fails with an explicit error rather
  than wiping the picker. A custom `url` (a mirror) is used as given, so
  it must keep that query.
- **Tag.** `channel` is the image tag referenced (e.g. `ubuntu-xfce` for
  `webtop`); empty means `latest`. Each entry is
  `lscr.io/linuxserver/<name>:<tag>`, emitted only when the image's
  `tags` list publishes that tag; an image that does not is skipped. The
  listing names moving tags only (the pinned `<version>-ls<N>` form is
  not part of it), so entries carry no `versions[]`: the image behind a
  reference changes without the reference changing. Because of that the
  chart defaults `catalogs.linuxserver.tagPolicy` to `any`: with `tag`,
  the default `latest` is refused at workspace admission ("requires a
  fixed tag"), and no single non-`latest` tag exists across linuxserver
  images. To tighten it, pin `channel` (e.g. `ubuntu-xfce`) and set
  `tagPolicy: tag`, accepting that only images publishing that tag are
  offered.
- **Selkies detection is a heuristic.** The API has no base-image field
  and lists no `SELKIES_*` variable, so an image counts as a Selkies
  desktop when its `config.ports` publish **both** internal ports
  `3000` and `3001` (the Selkies baseimage's HTTP/HTTPS pair; 93 of the
  202 images in December 2026). Web apps that serve on `3000` alone
  (`hedgedoc`, `wikijs`, ...) and services with neither port are
  skipped, as are `deprecated` images and those with `stable: false`.
  Nothing guarantees a matching image is actually Selkies-based: the
  approving `WorkspaceImage`'s `spec.protocols` and the policy stay the
  real boundary, the catalog only decides what the picker shows.
- **What the entries carry.** `os: linux`, `app` (the image name), a
  title-cased `displayName`, `description`, `icon` (the `project_logo`,
  only when it is an `https` URL of at most 2048 bytes), `architectures` (`x86_64` → `amd64`,
  `arm64`; anything else dropped), and the image's documented env vars
  as `recommended.env` hints (name and description, no default: the
  listing's value is a docker-compose example, not the image default,
  so a hint is only offered) — minus `PUID`, `PGID` and `TZ`, which
  every linuxserver.io image documents for its baseimage. Hints are
  bounded (at most 32 per image; an undecodable hint, one with an
  illegal name or a description over 1 KB is dropped). No `profile`,
  no volume or security-context recommendation, no `versions[]`. The
  entries also carry `categories` and `protocols: [selkies]`, but the
  sync does not store them yet (parsed but not stored, as for the
  manifest below), so there is no category filtering. A repository name
  over 255 bytes is skipped.
- **Scope and trust.** The listing is third-party and fetched
  unauthenticated: TLS is the only integrity guarantee, acceptable for
  display-only data. Names and tags are validated before being
  assembled into a reference, a malformed image is skipped rather than
  failing the sync, and a listing that yields no entry at all is a sync
  failure. Approval is registry-wide: the `WorkspaceImage` carrying this
  catalog approves every image under `lscr.io/linuxserver` its
  `tagPolicy` allows, not only the ones the heuristic keeps.

## Image versions (`versions[]`) — display hints only

One entry can publish several versions of the same image. The format
grows **additively**: a consumer predating these fields ignores them and
keeps reading `image`, so one file serves old and new platforms alike.
The generated schema forbids unknown keys, though: a producer validating
against an older pinned schema must bump its pinned schema before
emitting the new fields.

```yaml
apiVersion: waas.xorhub.io/catalog/v1
name: XorHub workspace images        # optional file metadata, parsed
homepage: https://example.org/catalog # but not stored or shown yet
updated: "2026-12-24T10:00:00Z"
images:
  - image: ghcr.io/xorhub/waas-workspace-images/firefox:1.1.0@sha256:bbb
    app: firefox
    version: "1.1.0"
    categories: [browser]   # optional, parsed but not stored yet
    protocols: [vnc, rdp]   # optional, parsed but not stored yet
    versions:
      - version: "1.2.0-rc1"
        image: ghcr.io/xorhub/waas-workspace-images/firefox:1.2.0-rc1@sha256:ccc
        digest: sha256:ccc        # informational
        channel: edge             # stable | edge; empty = stable
        waas: ">=0.9"             # platform versions it works with
        releasedAt: "2026-12-20"
        architectures: [amd64]    # overrides the entry's list
      - version: "1.1.0"
        image: ghcr.io/xorhub/waas-workspace-images/firefox:1.1.0@sha256:bbb
        waas: ">=0.8 <1.0"
      - version: "1.0.0"
        image: ghcr.io/xorhub/waas-workspace-images/firefox:1.0.0@sha256:aaa
        deprecated: true
```

- **Default image.** The entry's `image` is its default version — the
  newest stable one — and should equal one of `versions[].image`. The
  producer's CI validates that; the parser does **not** reject a file
  that breaks it (see the expansion rules below).
- **`waas` range.** Space-separated comparators that must all hold:
  `>=`, `>`, `<=`, `<`, `=` (a bare version means `=`), each directly
  followed by `MAJOR.MINOR[.PATCH]` with an optional leading `v` — e.g.
  `>=0.8 <1.0`. No other operator (`~`, `^`, `||`, wildcards) exists.
  Pre-releases are not refined: a suffix on the platform version is
  ignored (`0.9.0-rc1` counts as `0.9.0`) and a range cannot name one.
  A missing PATCH counts as 0, so `=0.9` matches only 0.9.0; write
  `>=0.9 <0.10` to mean any 0.9.x.
- **Compatibility.** The api-server evaluates each range against its own
  version, read from `WAAS_VERSION` — which the chart sets to its
  `appVersion`. The result is tri-state on `DiscoveredImage.compatible`:
  `true`, `false`, or **absent = unknown** when the range is empty or
  does not parse, or when the platform version is empty or unparseable
  (an api-server run outside the chart has no `WAAS_VERSION`). Unknown
  is never treated as incompatible, and the raw range always rides along
  as `waas`.

Same regime as the rest of the entry: `versions`, `channel`,
`deprecated` and `compatible` are **purely cosmetic, never read by
`enforce()`** or by `podTemplate`. An incompatible or deprecated version
is flagged for whoever picks an image; nothing blocks it. The admin
template form's image picker shows one card per entry — its default
version, for a groupable entry — and, once an image of a versioned entry is selected, a
**Version** select listing every version with its markers (default,
edge, deprecated, incompatible); picking a deprecated or incompatible
one shows a non-blocking warning.

**Row expansion.** The sync worker writes one `catalog_entries` row per
version, each inheriting the entry's display fields (`os`, `app`,
`icon`, `displayName`, `description`, `profile`, `recommended`) and
carrying its own `image`, `version`, `channel`, `waas_range`,
`deprecated`, `released_at`, plus `default_image`: the entry's `image`,
written on every row of the entry and surfaced as
`DiscoveredImage.defaultImage`. That is the group identity — a picker
groups the rows sharing the same non-empty `defaultImage`, and the
default row is the one whose `image` equals it. Inherited hints describe
the default image; `kasmvnc` is therefore kept on the default row only
(unknown on the others). An entry **without** `versions` stays exactly
one row with `default_image` NULL — that NULL is what tells a picker not
to group it.

The manifest being untrusted, nothing here fails a sync: a version
without an `image` is skipped, an empty `version` falls back to the
image reference, an unknown `channel` becomes `stable`, and an entry
whose `image` is missing from `versions` gets that default row added
from the entry itself. Only the first 64 versions of an entry are kept.
An `image` is one row per `WorkspaceImage`: a reference repeated
anywhere in the file — within one entry or across entries, versioned or
not — keeps its first occurrence and the later ones are dropped. An
entry with `versions` but an empty `image` is not groupable (its rows
stay ungrouped), and one whose versions also all lack an `image` yields
no row at all.

**Air-gapped clusters.** A published `catalog.json` works as a static
source unchanged — the parser reads YAML, and JSON is YAML. Name the key
explicitly, since a ConfigMap source defaults to `catalog.yaml`:

```sh
curl -fsSLO https://<catalog-host>/catalog.json   # on a connected machine
kubectl -n <platform-namespace> create configmap image-catalog \
  --from-file=catalog.json
```

```yaml
spec:
  catalog:
    from:
      configMapKeyRef:
        name: image-catalog
        key: catalog.json
```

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
`TemplateEditor.tsx`):

- Recommendations are applied only by an explicit button, never on
  selection, so an admin can never save a `securityContext` they did not
  consciously see.
- The protocol prefill happens on selection, recommendation or not:
  picking a discovered image, or a single-image catalog, fills the
  protocols of a new template from the image's (the per-image list,
  else the catalog's `spec.protocols`), but only while the template has
  none — a new template starts without any. A pick never writes the
  protocols of an existing template. The button fills them the same
  way when the list is still empty, on a new template or not.
- The architecture prefill is the single on-selection write to the
  workload: picking a discovered image with exactly one published
  architecture stamps `kubernetes.io/arch` into the workload `nodeSelector` (a multi-arch or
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

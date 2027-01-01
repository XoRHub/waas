# WaaS Helm chart

Single-chart install: operator, API server, WebSocket proxy (wwt), frontend,
guacd and PostgreSQL. The only external prerequisite is cert-manager
(KubeVirt is auto-detected, never required).

## Install

From the OCI registry (published on every chart release, independent
SemVer from the app — see `Chart.yaml`'s `version` vs `appVersion`):

```sh
helm install waas oci://ghcr.io/xorhub/waas/charts/waas --version <chart-version>
```

From source:

```sh
helm install waas ./helm/waas
```

## Upgrade / uninstall

Helm installs the chart's `crds/` on first install only and never
upgrades them: apply the new CRDs before every `helm upgrade`. Apply them
server-side (the larger CRDs exceed the 256 KiB annotation limit
of a client-side apply), forcing conflicts with the field manager of the
first install. From a source checkout, `make crds-apply` does the same.
A GitOps tool that applies client-side hits the same limit: Argo CD
needs the `ServerSideApply=true` sync option on the application (or on
the CRDs).

```sh
helm pull oci://ghcr.io/xorhub/waas/charts/waas --version <chart-version> --untar
kubectl apply --server-side --force-conflicts -f waas/crds/
helm upgrade waas oci://ghcr.io/xorhub/waas/charts/waas --version <chart-version>
helm uninstall waas
```

The operator refuses to start, naming the missing API version or kinds,
when the installed CRDs do not serve its API version or one of its kinds;
when the old `v1alpha1` CRDs are still installed it says so instead:
those cannot be upgraded in place.

### `kasmvnc-sidecar` renamed to `waas-agent` (breaking)

- `operator.kasmvncSidecar.*` is gone, with no chart replacement: the agent is
  now configured on each `WorkspaceTemplate`, per protocol entry
  (`protocols[].agent`). `enabled: false` becomes `agent.enabled: false` on the
  templates that must run without it, `maxUploadSize` becomes
  `agent.files.maxUploadSize` (default `1Gi`), and `agent.resources` sizes the
  container. The chart refuses to render while `operator.kasmvncSidecar` still
  has a value.
- The Ingress no longer derives an nginx body limit from the upload size. Set
  the limit of your controller or gateway yourself, at least the largest upload
  size of your templates; with ingress-nginx, which cuts bodies at `1m` by
  default:

  ```yaml
  ingress:
    annotations:
      nginx.ingress.kubernetes.io/proxy-body-size: "1g"
  ```

  Without it, file uploads to a session larger than 1 MiB fail after the
  upgrade.
- The operator env `WAAS_KASMVNC_SIDECAR_IMAGE` is now `WAAS_AGENT_IMAGE`, and
  `WAAS_KASMVNC_SIDECAR_MAX_UPLOAD_SIZE` is no longer read (drop them from
  `operator.extraEnv` or `operator.extraEnvFrom` if you set them there).
- `helm upgrade --reuse-values` carries the previous chart's defaults over, so
  it trips that refusal even if you never set the key: use
  `--reset-then-reuse-values` instead, and add
  `--set operator.kasmvncSidecar=null` if you did set it.
- The files and audio of a kasmvnc session moved from `/p/kasmvnc/…/waas/` to
  `/p/agent/`, next to the files of a vnc one. The chart's Ingress and
  HTTPRoute already route it; if you maintain your own ingress, gateway or WAF
  rules, give `/p/agent` what `/p/kasmvnc` has: the wwt backend, WebSocket
  upgrades, the long proxy timeouts (audio sockets stay open for the whole
  session) and the upload body limit above. Without it, file transfer and
  audio of kasmvnc sessions stop working after the upgrade.
- The container names `waas-agent` and `kasmvnc-sidecar` are reserved: a
  template declaring its own container of either name must rename it before
  the upgrade. A kasmvnc desktop started before the upgrade keeps its sidecar
  under the former name, files and audio included, until it restarts.
- This chart needs app version 0.9.0 or later: older operators ignore the new
  envs and silently run without the agent.

### KasmVNC and Selkies need `desktops.host` or an explicit opt-in (breaking)

KasmVNC and Selkies sessions are refused (`409`, with a message naming the
two settings) while `desktops.host` is empty. Before upgrading a platform
that serves these desktops on a single hostname, choose one:

- **Recommended**: give the desktops' pages a hostname of their own
  (`desktops.host`, e.g. `desktops.waas.example.com`), with a DNS record to
  the same ingress or gateway and a certificate covering it. The next
  section says what changes for running sessions and open tabs.
- Keep one hostname and accept that a page served by a desktop shares the
  portal's origin:

  ```yaml
  desktops:
    allowSharedOrigin: true
  ```

  Then only allow images you trust, and do not administer WaaS from an
  account that opens these desktops. After withdrawing this opt-in,
  restart wwt to cut the sessions already running.

A platform that already sets `desktops.host`, or serves neither KasmVNC nor
Selkies desktops, has nothing to do. VNC, RDP and SSH sessions are not
concerned.

### Setting `desktops.host` on a running platform

Portal tabs opened before the upgrade keep the page and the
Content-Security-Policy they were served: KasmVNC and Selkies desktops
no longer open in them (wwt stops serving these pages on the portal's
hostname, and the old page cannot frame the new one). Reload the open
tabs once the rollout is over; the same holds when the value is changed
or removed. Sessions running during the rollout are cut by it, as on
every upgrade of wwt.

### New portal UI: files mounted over the frontend image

The portal has a new UI, in the same `frontend` image. It no longer has
these files:

- `/usr/share/nginx/html/logos/logo_dark.png`
- `/usr/share/nginx/html/logos/logo_white.png`
- `/usr/share/nginx/html/images/background.svg`

If you replaced them with `frontend.extraVolumes` and
`frontend.extraVolumeMounts`, the mounts no longer have any effect: remove
them, and upload your logos, tab icon, backgrounds and sign-in image as an
administrator on the Appearance screen (`/admin/appearance`; PNG, JPEG or
WebP, ICO too for the tab icon, not SVG). A mount that covers the whole
`logos` or `images` directory hides the new UI's own files: remove it as
well.

These uploads go through your ingress or gateway, up to 5 MiB each. Its
request body limit must let them through: ingress-nginx refuses more than
`1m` by default, see `ingress.annotations`.

### Upgrading from 0.7 to 0.8

0.8.0 is a migration, not a plain `helm upgrade`. Back up first, then
follow the
[upgrade guide](https://xorhub.github.io/website/installation/upgrade-0.8).

## Requirements

Kubernetes: `>=1.26.0-0`

## Configuration

The table below is generated by `helm-docs` from `Chart.yaml` and
`values.yaml` (run `make helm-docs` after editing either — CI checks the
generated file isn't stale). Every value is also documented inline in
`values.yaml` itself (image registry/tag, workspaces namespace and
placement pattern, admin policy bootstrap, default catalogs, ingress,
cert-manager issuer, etc.) — the source of truth for the *why*, this
table is a quick *what*.

## Values

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| global.labels | object | `{}` | Labels merged into every rendered object's metadata. |
| global.annotations | object | `{}` | Annotations merged into every Deployment/StatefulSet and its Pod template. |
| image.registry | string | `"ghcr.io/xorhub/waas"` | Image registry/repository prefix; each component appends its own name (`/operator`, `/api-server`, ...). |
| image.tag | string | `""` | Image tag for every component; empty defaults to Chart.yaml's appVersion (bumped on every app release). |
| image.pullPolicy | string | `"IfNotPresent"` | imagePullPolicy for every component's pods. |
| secretsJob.enabled | bool | `true` | Generate/manage the release Secrets in-cluster; disable once every `*SecretRef` below is set. |
| secretsJob.image | string | digest-pinned `bitnami/kubectl:latest`, see values.yaml | Image used by the secrets-generation hook Job. |
| internalTokenSecretRef.name | string | `""` | Secret name to read the internal-token from instead of the chart-generated one. |
| internalTokenSecretRef.key | string | `""` | Secret key. Defaults to `"internal-token"`. |
| jwtJob.image | string | digest-pinned `bitnami/kubectl:latest`, see values.yaml | Image used by the JWT signing-key hook Job (kubectl + openssl, same as secretsJob's). |
| workspaces.namespace | string | `""` | Namespace for Workspace/WorkspaceTemplate CRs; empty defaults to the release namespace. |
| workspaces.create | bool | `true` | Create the namespace above when it differs from the release namespace. |
| workspaces.defaultNamespacePattern | string | `""` | Operator-wide namespace placement pattern; empty uses the built-in default. |
| workspaces.metadataDenylist | list | `["argoproj.io","istio.io","istio-injection","linkerd.io","vault.hashicorp.com","cilium.io","openshift.io","gatekeeper.sh"]` | Reserved label/annotation domains and bare keys, besides the always-denied Kubernetes and platform domains. |
| defaultPolicy.enabled | bool | `true` | Bootstrap a catch-all baseline WorkspacePolicy (priority 0) applying to every user. |
| defaultPolicy.name | string | `"default"` | Name of the bootstrap default WorkspacePolicy. |
| defaultPolicy.priority | int | `0` | Priority of the bootstrap default WorkspacePolicy (0 = fallback, per the CRD's own convention). |
| defaultPolicy.subjects | list | `[]` | Subjects (users/groups) this policy applies to; empty = every authenticated user (the point of a "default" policy). |
| defaultPolicy.images | list | `[]` | Catalog subset this policy allows; empty = the whole enabled catalog. |
| defaultPolicy.limits | object | `{"aggregate":{"cpu":"2","memory":"3Gi","storage":"15Gi"},"defaults":{"cpu":"500m","memory":"512Mi"},"maxRunningWorkspaces":null,"maxWorkspaces":3,"perWorkspace":{"cpu":"1","home":"5Gi","memory":"1Gi"}}` | Caps on what a matched user can consume; empty = unlimited. |
| defaultPolicy.limits.maxWorkspaces | int | `3` | Max concurrent workspaces per matched user. |
| defaultPolicy.limits.maxRunningWorkspaces | string | `nil` | Max simultaneously RUNNING (compute active) workspaces per matched user; paused workspaces don't count. null = unlimited (the key is omitted from the rendered policy). |
| defaultPolicy.limits.perWorkspace | object | `{"cpu":"1","home":"5Gi","memory":"1Gi"}` | Per-workspace caps (cpu/memory/home volume size). |
| defaultPolicy.limits.aggregate | object | `{"cpu":"2","memory":"3Gi","storage":"15Gi"}` | Caps on the SUM across all of the matched user's workspaces (cpu/memory/home storage). |
| defaultPolicy.limits.defaults | object | `{"cpu":"500m","memory":"512Mi"}` | Sizing the portal proposes when the user doesn't choose; display-only, never enforced (a per-image default takes precedence). |
| defaultPolicy.lifecycle | object | `{"idleSuspendAfter":"2h","maxLifetime":"336h"}` | Workspace longevity bounds; empty = never suspended/deleted. Optional `idleDisconnectAfter` (at least 2m) ends a session left without keyboard, pointer or touch input this long, after a one-minute warning in the portal (absent = never). |
| defaultPolicy.lifecycle.idleSuspendAfter | string | `"2h"` | Pause (compute released, home kept) a workspace idle this long. |
| defaultPolicy.lifecycle.maxLifetime | string | `"336h"` | Delete a workspace (home included) this long after creation. |
| defaultPolicy.clipboard | object | `{"copyFromWorkspace":true,"pasteToWorkspace":true}` | Clipboard bridge directions; empty = both allowed. Optional `maxCopyBytes` / `maxPasteBytes` cap one transfer in bytes (kasmvnc only; absent = no limit). |
| defaultPolicy.clipboard.copyFromWorkspace | bool | `true` | Allow copying FROM the workspace to the local clipboard. |
| defaultPolicy.clipboard.pasteToWorkspace | bool | `true` | Allow pasting the local clipboard INTO the workspace. |
| defaultPolicy.fileTransfer | object | `{}` | File transfer directions (upload / download); empty = both denied. Served on kasmvnc, selkies and the in-cluster vnc templates that declare the waas-agent (`protocols[].agent`). On kasmvnc and selkies, download also enables printing. Optional `maxUploadBytes` caps one upload in bytes, under the template's own limit (kasmvnc, and vnc templates declaring the waas-agent; absent = no policy limit). |
| defaultPolicy.audio | object | `{"playback":true}` | Audio directions, on every protocol that carries sound (playback: workspace sound in the browser; microphone: the browser's into the workspace, kasmvnc and selkies only in the portal — it opens none on rdp, vnc has none); empty = both denied. Playback is on by default — plain usability, no egress; the microphone stays opt-in. |
| defaultPolicy.watermark | string | `""` | KasmVNC desktop watermark text ({user} = owner's username, strftime directives); empty = none. |
| defaultPolicy.overrides | object | `{"allowedFields":["env","resources","schedule"]}` | Template-override fields the matched user may set at instantiation time (intersected with the template's own allow-list); empty = no policy-level restriction, the template's allow-list alone applies. |
| defaultPolicy.remoteWorkspaces | bool | `false` | Opt the matched user into the Remote Workspaces feature (out-of-cluster machines via guacd). |
| adminPolicy.enabled | bool | `false` | Bootstrap an explicit all-rights WorkspacePolicy for platform admins. |
| adminPolicy.name | string | `"admins"` | Name of the bootstrap admin WorkspacePolicy. |
| adminPolicy.priority | int | `10000` | Priority of the bootstrap admin WorkspacePolicy (higher wins ties). |
| adminPolicy.subjects | list | `[{"kind":"User","name":"admin"}]` | Subjects (users/groups) granted the bootstrap admin policy. |
| adminPolicy.images | list | `[]` | Catalog subset this policy allows; empty = the whole enabled catalog. |
| adminPolicy.limits | object | `{}` | Caps on what an admin can consume; empty = unlimited (the point of this policy). |
| adminPolicy.lifecycle | object | `{}` | Workspace longevity bounds; empty = never suspended/deleted. Optional `idleDisconnectAfter` (at least 2m) ends a session left without keyboard, pointer or touch input this long, after a one-minute warning in the portal (absent = never). |
| adminPolicy.clipboard | object | `{}` | Clipboard bridge directions; empty = both allowed. Optional `maxCopyBytes` / `maxPasteBytes` cap one transfer in bytes (kasmvnc only; absent = no limit). |
| adminPolicy.fileTransfer | object | `{"download":true,"upload":true}` | File transfer directions; both granted — the point of this policy (empty would deny both). Optional `maxUploadBytes` caps one upload in bytes, under the template's own limit (kasmvnc, and vnc templates declaring the waas-agent; absent = no policy limit). |
| adminPolicy.audio | object | `{"microphone":true,"playback":true}` | Audio directions; both granted (empty would deny both). |
| adminPolicy.watermark | string | `""` | KasmVNC desktop watermark text; empty = none. |
| adminPolicy.overrides | object | `{"allowedFields":["env","securityContext","podSecurityContext","volumes","nodeSelector","tolerations","resources","protocol","protocolParams","schedule","placement","metadata"]}` | Template-override fields admins may set at instantiation time (intersected with the template's own allow-list). |
| adminPolicy.remoteWorkspaces | bool | `true` | Opt admins into the Remote Workspaces feature (out-of-cluster machines via guacd). |
| catalogs.waasImages.enabled | bool | `true` | Bootstrap the XorHub workspace-images catalog on install. |
| catalogs.waasImages.name | string | `"waas-images"` | Name of the bootstrap WorkspaceImage for this catalog. |
| catalogs.waasImages.displayName | string | `"XorHub images"` | Display name shown in the portal picker. |
| catalogs.waasImages.registry | string | `"ghcr.io/xorhub/waas-workspace-images"` | Registry prefix this catalog approves images from. |
| catalogs.waasImages.tagPolicy | string | `"tag"` | Tag discipline enforced for this registry (`tag` | `digest` | `any`). `tag` matches the published catalog: waas-workspace-images releases immutable X.Y.n tags and its catalog references them by tag, never by digest. Explicit here — same discipline the policy engine already defaults registry entries to when unset. |
| catalogs.waasImages.protocols | list | `["vnc"]` | Protocols this catalog's images support. waas-workspace-images ships linux desktops only, i.e. vnc: in-cluster rdp is the windows (KubeVirt) path and ssh only exists for remote workspaces. |
| catalogs.waasImages.catalogURL | string | the unified registry, `https://xorhub.github.io/waas-workspace-images/catalog.json` | URL of the catalog file to sync. Empty (default) reads the unified registry waas-workspace-images publishes on GitHub Pages (every published minor's latest images, each version tagged with the waas range it targets; the page at the same root is browsable). Set it to pin a mirror or another file, e.g. an air-gapped copy. The per-minor files `catalogs/X.Y/catalog.yaml` stay published for older charts and can still be pinned here. On a chart OLDER than the newest published image minor, each app's default row is its newest version, flagged incompatible (its `waas` range is above the cluster's version), with the hints of that minor: pick the version built for your minor in the Version select, or pin https://raw.githubusercontent.com/XoRHub/waas-workspace-images/main/catalogs/X.Y/catalog.yaml to keep the one-minor behaviour. At or above the newest minor nothing is flagged. The default fetch host is `xorhub.github.io` (was `raw.githubusercontent.com`): with an egress allowlist or proxy, allow it, or the sync fails after upgrade (previous rows stay served, only `status.catalog.lastSyncError` says so). Offline alternative: see "Air-gapped clusters" in docs/image-catalog.md. |
| catalogs.kasm.enabled | bool | `false` | Bootstrap the official Kasm images catalog on install. |
| catalogs.kasm.name | string | `"kasm"` | Name of the bootstrap WorkspaceImage for this catalog. |
| catalogs.kasm.displayName | string | `"Kasm official images"` | Display name shown in the portal picker. |
| catalogs.kasm.registry | string | `"docker.io/kasmweb"` | Registry prefix this catalog approves images from. |
| catalogs.kasm.tagPolicy | string | `"tag"` | Tag discipline enforced for this registry (`tag` | `digest` | `any`). `tag` matches the synced catalog, which references kasmweb images by tag (the channel below, and its 1.19.0-style release), not digest. |
| catalogs.kasm.protocols | list | `["kasmvnc"]` | Protocols this catalog's images support. |
| catalogs.kasm.channel | string | `"1.19.0-rolling-weekly"` | Kasm registry channel the catalog is synced on, straight from the Kasm registry API (`spec.catalog.from.registryAPI`, https://registry.kasmweb.com): every image is referenced at this tag. Pinned to a release line on purpose — a rolling tag still moves within its line, but never across Kasm versions. Never `develop`. Empty follows the registry's own `default_channel`, which jumps to the next Kasm release when upstream publishes it. Entries synced this way carry no profile/recommended/kasmvnc hint. |
| catalogs.kasm.catalogURL | string | `""` | URL of a published catalog.yaml to sync instead of the Kasm registry API (`spec.catalog.from.url`; `channel` is then unused) — e.g. the per-minor file waas-workspace-images still generates, `https://raw.githubusercontent.com/XoRHub/waas-workspace-images/main/catalogs/X.Y/catalog-kasmweb.yaml`, which carries the profile/kasmvnc hints the registry API does not. Empty (default) uses the registry API. |
| catalogs.kasm.registryURL | string | `""` | URL of a mirror or self-hosted copy of the Kasm registry API (`spec.catalog.from.registryAPI.url`). Only applies on the registry API branch: when `catalogURL` is set it wins and this is ignored. Empty (default) uses https://registry.kasmweb.com. |
| catalogs.linuxserver.enabled | bool | `false` | EXPERIMENTAL. Bootstrap the linuxserver.io Selkies desktops catalog on install (needs egress to api.linuxserver.io). A policy that restricts `images` must name `linuxserver` (and `selkies-webtop` for the exact entry); a policy with `images: []` sees everything. |
| catalogs.linuxserver.name | string | `"linuxserver"` | Name of the bootstrap WorkspaceImage for this catalog. |
| catalogs.linuxserver.displayName | string | `"linuxserver.io desktops (experimental)"` | Display name shown in the portal picker. |
| catalogs.linuxserver.registry | string | `"lscr.io/linuxserver"` | Registry prefix this catalog approves images from. |
| catalogs.linuxserver.tagPolicy | string | `"any"` | Tag discipline enforced for this registry (`tag` | `digest` | `any`). `any` because linuxserver images are published on moving tags and no single non-`latest` tag exists across them: the catalog defaults to `latest`, which `tag` refuses at workspace admission. To keep the discipline, pin `channel` (e.g. `ubuntu-xfce`) and set `tag`. |
| catalogs.linuxserver.protocols | list | `["selkies"]` | Protocols this catalog's images support. |
| catalogs.linuxserver.channel | string | `""` | Image tag the catalog is synced on (`spec.catalog.from.registryAPI`, https://api.linuxserver.io): every image is referenced at this tag, e.g. `ubuntu-xfce` for webtop. Empty means `latest`. |
| catalogs.linuxserver.registryURL | string | `""` | URL of a mirror or self-hosted copy of the linuxserver.io images API (`spec.catalog.from.registryAPI.url`); it must keep the `include_config=true` query. Empty (default) uses `https://api.linuxserver.io/api/v1/images?include_config=true`. |
| ingress.enabled | bool | `true` | Deploy an Ingress in front of the frontend/api-server/wwt. |
| ingress.className | string | `""` | ingressClassName; empty uses the cluster default. |
| ingress.host | string | `"waas.example.com"` | Public hostname routed to the platform. |
| ingress.annotations | object | `{}` | Extra annotations on the Ingress; they win over the chart's own (proxy timeouts, request buffering off). Set your controller's body limit here, e.g. `nginx.ingress.kubernetes.io/proxy-body-size: "1g"` (ingress-nginx defaults to 1m, which cuts session file uploads). |
| ingress.tls.enabled | bool | `true` | Terminate TLS on the Ingress using the issuer below. |
| ingress.tls.issuerRef.kind | string | `"ClusterIssuer"` | cert-manager issuer kind (`ClusterIssuer` or `Issuer`). |
| ingress.tls.issuerRef.name | string | `""` | cert-manager issuer name; empty skips the cert-manager annotation. |
| desktops.host | string | `""` | Second hostname for the KasmVNC and Selkies pages; empty (default) refuses these sessions, unless `allowSharedOrigin` serves them on the portal's. A bare hostname (no scheme, port or path) on the portal's site, e.g. `desktops.waas.example.com` next to `waas.example.com` (same registrable domain, scheme and port), different from `ingress.host` and from every `httpRoute.hostnames` entry, and resolving to the same ingress or gateway. `/p/kasmvnc` and `/p/selkies` are then routed on that name only, wwt and the api-server serve each name its own routes, and the portal must have exactly one hostname (`ingress.host`, or the single `httpRoute.hostnames` entry). The Ingress adds the name to its TLS hosts; with `httpRoute`, the Gateway's listener must accept the name and hold a certificate for it, which is yours to set. Known limit: both names share the cookies of a common parent domain. Over https the portal's session cookie is not shared (`__Host-waas_session`, bound to the portal's hostname): redirect http to https in front of both names, and make sure the first `X-Forwarded-Proto` value the API receives is the browser's scheme (HSTS on the portal's hostname is an optional hardening). Over plain http the API refuses a request carrying two `waas_session` cookies (`more than one session cookie`): clear the site's cookies and sign in again. |
| desktops.allowSharedOrigin | bool | `false` | Without `host`, serve the KasmVNC and Selkies pages on the portal's hostname instead of refusing the sessions. A page served by a desktop then runs with the portal's origin and can act as the signed-in user: accept it only with images you trust, and do not administer WaaS from an account that opens these desktops. No effect once `host` is set. |
| httpRoute.enabled | bool | `false` | Deploy a Gateway API HTTPRoute instead of/alongside the Ingress. |
| httpRoute.hostnames | list | `[]` | Hostnames to match; empty reuses ingress.host. |
| httpRoute.parentRefs | list | `[{"name":"","namespace":"","sectionName":""}]` | Gateway(s) this route attaches to. |
| httpRoute.annotations | object | `{}` | Extra annotations on the HTTPRoute. |
| operator.replicas | int | `1` | Operator Deployment replica count. |
| operator.webhook.enabled | bool | `true` | Enable the operator's admission webhook (cert-manager Issuer/Certificate + ValidatingWebhookConfiguration). |
| operator.podSecurity.enforce | string | `"baseline"` | Default enforce level of operator-created namespaces. |
| operator.podSecurity.warn | string | `"restricted"` | Default warn level of operator-created namespaces. |
| operator.podSecurity.audit | string | `""` | Default audit level of operator-created namespaces; empty stamps no audit label. |
| operator.desktopEgress.enabled | bool | `true` | Stamp a default-deny egress policy on placed namespaces (DNS always allowed, the rest shaped by the keys below). false keeps the pre-existing ingress-only policy — the escape hatch for CNIs that do not enforce NetworkPolicy egress. |
| operator.desktopEgress.allowInternet | bool | `true` | Allow desktops to reach the public internet (minus blockedCIDRs). false restricts egress to DNS plus extraAllowedCIDRs. |
| operator.desktopEgress.blockedCIDRs | list | `["169.254.169.254/32","10.0.0.0/8","172.16.0.0/12","192.168.0.0/16"]` | CIDRs carved out of the internet allowance: the cloud IMDS /32 and the RFC1918 ranges (cluster and node networks; guacd/wwt reach INTO the desktops, which is ingress). Vanilla-Kubernetes scope — append your Service CIDR if your provider puts it outside RFC1918 (GKE does). An empty list carves out nothing and re-opens IMDS/kube-API. |
| operator.desktopEgress.extraAllowedCIDRs | list | `[]` | Extra always-reachable CIDRs, each a dedicated allow rule that wins over blockedCIDRs (NetworkPolicy rules OR together). Also honored when allowInternet is false. |
| operator.policyBypass | string | `"system:masters"` | Comma-separated users/groups exempt from workspace policy checks. |
| operator.resources.requests.cpu | string | `"50m"` |  |
| operator.resources.requests.memory | string | `"64Mi"` |  |
| operator.resources.limits.memory | string | `"256Mi"` |  |
| operator.deploymentLabels | object | `{}` | Extra labels on the Deployment object itself. |
| operator.deploymentAnnotations | object | `{}` | Extra annotations on the Deployment object itself. |
| operator.podLabels | object | `{}` | Extra labels on the Pod template. |
| operator.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| operator.extraEnv | list | `[]` | Extra env vars appended to the operator container, after the chart's own entries. An entry may override a chart-set var (same name: the extra entry comes last and wins). |
| operator.extraEnvFrom | list | `[]` | Extra `envFrom` sources (ConfigMap/Secret refs) for the operator container. |
| operator.extraVolumes | list | `[]` | Extra pod volumes for the operator. |
| operator.extraVolumeMounts | list | `[]` | Extra volumeMounts for the operator container. |
| apiServer.replicas | int | `1` | API server Deployment replica count. |
| apiServer.jwtIssuer | string | `"waas"` | JWT `iss` claim value. |
| apiServer.accessTokenTTL | string | `"8h"` | Access token lifetime. |
| apiServer.connectionTokenTTL | string | `"5m"` | Short-lived connection token lifetime (per desktop session). |
| apiServer.streamTokenTTL | string | `"2m"` | Short-lived SSE stream token lifetime (verified once, at stream open). |
| apiServer.eventsPollInterval | string | `"10s"` | Poll interval used by the workspace Events panel. |
| apiServer.catalogSyncInterval | string | `"6h"` | Re-sync cadence of WorkspaceImage catalog sources (cosmetic picker metadata only). |
| apiServer.clusterDomain | string | `""` | Cluster DNS domain for the remote-workspace host guard; empty = auto-discovered. |
| apiServer.remoteBlockedCIDRs | list | `[]` | CIDRs refused as remote-workspace targets (add your cluster's pod/service CIDRs). |
| apiServer.adminUsername | string | `"admin"` | Bootstrap admin username. |
| apiServer.adminPassword | string | `""` | Bootstrap admin password; empty generates one and prints it once in the logs. |
| apiServer.adminPasswordSecretRef.name | string | `""` | Secret name to read the admin password from instead of `adminPassword` above. |
| apiServer.adminPasswordSecretRef.key | string | `""` | Secret key. Defaults to `"admin-password"`. |
| apiServer.oidc.issuerURL | string | `""` | OIDC issuer URL; enables SSO when set (directly or via issuerURLSecretRef). |
| apiServer.oidc.issuerURLSecretRef.name | string | `""` | Secret name to read issuerURL from instead of the plain value above. |
| apiServer.oidc.issuerURLSecretRef.key | string | `""` | Secret key. Defaults to `"issuer-url"`. |
| apiServer.oidc.clientID | string | `""` | OIDC client ID. |
| apiServer.oidc.clientIDSecretRef.name | string | `""` | Secret name to read clientID from instead of the plain value above. |
| apiServer.oidc.clientIDSecretRef.key | string | `""` | Secret key. Defaults to `"client-id"`. |
| apiServer.oidc.clientSecretRef.name | string | `""` | Secret name holding the OIDC client secret; empty uses the chart's own `<release>-app-secrets`. |
| apiServer.oidc.clientSecretRef.key | string | `""` | Secret key. Defaults to `"oidc-client-secret"`. |
| apiServer.oidc.redirectURL | string | `""` | This api-server's public OIDC callback URL. |
| apiServer.oidc.redirectURLSecretRef.name | string | `""` | Secret name to read redirectURL from instead of the plain value above. |
| apiServer.oidc.redirectURLSecretRef.key | string | `""` | Secret key. Defaults to `"redirect-url"`. |
| apiServer.oidc.frontendURL | string | `"/"` | SPA origin for the post-login redirect (`"/"` when same-origin). |
| apiServer.oidc.scopes | list | `["openid","profile","email"]` | OIDC scopes requested at login. Most IdPs ship groups in their default profile scope mapping. |
| apiServer.oidc.groupsClaim | string | `"groups"` | Claim name carrying the IdP's groups. Group names containing a comma are not supported and are ignored. |
| apiServer.oidc.linkClaim | string | `""` | Claim naming the existing local account to link at the first SSO login; empty disables linking. Must be administrator-set in the IdP, never user-editable. |
| apiServer.oidc.adminGroups | list | `[]` | IdP groups granted the platform admin role (synced at every login). |
| apiServer.oidc.providerName | string | `"OIDC"` | Display name of the SSO provider/button. |
| apiServer.oidc.disableLocalLogin | bool | `false` | Disable local username/password login entirely once SSO is configured. |
| apiServer.wol.relayURL | string | `""` | Wake-on-LAN relay URL; empty disables the feature. |
| apiServer.wol.existingSecret | string | `""` | Secret name holding the WOL relay bearer token. |
| apiServer.wol.existingSecretKey | string | `""` | Secret key. Defaults to `"wol-relay-token"`. |
| apiServer.resources.requests.cpu | string | `"100m"` |  |
| apiServer.resources.requests.memory | string | `"128Mi"` |  |
| apiServer.resources.limits.memory | string | `"512Mi"` |  |
| apiServer.deploymentLabels | object | `{}` | Extra labels on the Deployment object itself. |
| apiServer.deploymentAnnotations | object | `{}` | Extra annotations on the Deployment object itself. |
| apiServer.podLabels | object | `{}` | Extra labels on the Pod template. |
| apiServer.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| apiServer.extraEnv | list | `[]` | Extra env vars appended to the api-server container. |
| apiServer.extraEnvFrom | list | `[]` | Extra `envFrom` sources (ConfigMap/Secret refs) for the api-server container. |
| apiServer.extraVolumes | list | `[]` | Extra pod volumes for the api-server. |
| apiServer.extraVolumeMounts | list | `[]` | Extra volumeMounts for the api-server container. |
| wwt.replicas | int | `1` | wwt Deployment replica count. |
| wwt.resources.requests.cpu | string | `"100m"` |  |
| wwt.resources.requests.memory | string | `"64Mi"` |  |
| wwt.resources.limits.memory | string | `"256Mi"` |  |
| wwt.deploymentLabels | object | `{}` | Extra labels on the Deployment object itself. |
| wwt.deploymentAnnotations | object | `{}` | Extra annotations on the Deployment object itself. |
| wwt.podLabels | object | `{}` | Extra labels on the Pod template. |
| wwt.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| wwt.extraEnv | list | `[]` | Extra env vars appended to the wwt container. |
| wwt.extraEnvFrom | list | `[]` | Extra `envFrom` sources (ConfigMap/Secret refs) for the wwt container. |
| wwt.extraVolumes | list | `[]` | Extra pod volumes for wwt. |
| wwt.extraVolumeMounts | list | `[]` | Extra volumeMounts for the wwt container. |
| frontend.replicas | int | `1` | Frontend Deployment replica count. |
| frontend.resources.requests.cpu | string | `"10m"` |  |
| frontend.resources.requests.memory | string | `"32Mi"` |  |
| frontend.resources.limits.memory | string | `"128Mi"` |  |
| frontend.deploymentLabels | object | `{}` | Extra labels on the Deployment object itself. |
| frontend.deploymentAnnotations | object | `{}` | Extra annotations on the Deployment object itself. |
| frontend.podLabels | object | `{}` | Extra labels on the Pod template. |
| frontend.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| frontend.extraEnv | list | `[]` | Extra env vars appended to the frontend container. |
| frontend.extraEnvFrom | list | `[]` | Extra `envFrom` sources (ConfigMap/Secret refs) for the frontend container. |
| frontend.extraVolumes | list | `[]` | Extra pod volumes for the frontend. |
| frontend.extraVolumeMounts | list | `[]` | Extra volumeMounts for the frontend container. |
| guacd.image | string | `"guacamole/guacd:1.6.0@sha256:8974eaa9ba32f713daf311e7cc8cd7e4cdfba1edea39eed75524e78ef4b08f4f"` | guacd image reference. |
| guacd.replicas | int | `1` | guacd Deployment replica count. |
| guacd.resources.requests.cpu | string | `"250m"` |  |
| guacd.resources.requests.memory | string | `"256Mi"` |  |
| guacd.resources.limits.memory | string | `"1Gi"` |  |
| guacd.deploymentLabels | object | `{}` | Extra labels on the Deployment object itself. |
| guacd.deploymentAnnotations | object | `{}` | Extra annotations on the Deployment object itself. |
| guacd.podLabels | object | `{}` | Extra labels on the Pod template. |
| guacd.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| guacd.extraEnv | list | `[]` | Extra env vars appended to the guacd container. |
| guacd.extraEnvFrom | list | `[]` | Extra `envFrom` sources (ConfigMap/Secret refs) for the guacd container. |
| guacd.extraVolumes | list | `[]` | Extra pod volumes for guacd. |
| guacd.extraVolumeMounts | list | `[]` | Extra volumeMounts for the guacd container. |
| guacd.networkPolicy.enabled | bool | `true` | Pin guacd's traffic: ingress from wwt only; egress to DNS, operator-managed desktop pods, and remote machines outside link-local and `apiServer.remoteBlockedCIDRs`. Needs a CNI that enforces NetworkPolicy egress; false is the escape hatch. |
| metrics.enabled | bool | `false` | Serve /metrics on every component (cluster-internal only, never routed by ingress/httpRoute). |
| metrics.scrapeAnnotations | bool | `false` | Stamp `prometheus.io/scrape|port|path` annotations on pods (needs `metrics.enabled`). |
| metrics.podMonitor.enabled | bool | `false` | Create a PodMonitor for the operator (requires prometheus-operator CRDs and `metrics.enabled`). |
| metrics.podMonitor.labels | object | `{}` | Extra labels so the target Prometheus' podMonitorSelector matches (e.g. `release: prometheus`). |
| metrics.podMonitor.interval | string | `"30s"` | Scrape interval. |
| metrics.serviceMonitor.enabled | bool | `false` | Create ServiceMonitors for api-server/wwt (requires prometheus-operator CRDs and `metrics.enabled`). |
| metrics.serviceMonitor.labels | object | `{}` | Extra labels so the target Prometheus' serviceMonitorSelector matches. |
| metrics.serviceMonitor.interval | string | `"30s"` | Scrape interval. |
| grafana.dashboards.enabled | bool | `false` | Ship the bundled Grafana dashboards. |
| grafana.dashboards.mode | string | `"configmap"` | `"configmap"` (sidecar-picked ConfigMaps) or `"operator"` (GrafanaDashboard CRs). |
| grafana.dashboards.instanceSelector.matchLabels | object | `{}` | Grafana instance selector; only used in mode `"operator"`. |
| grafana.dashboards.allowCrossNamespaceImport | bool | `true` | Allow the matched Grafana instance to live in a different namespace than the dashboard CR; only used in mode `"operator"`. |
| grafana.dashboards.resyncPeriod | string | `"24h"` | How often grafana-operator re-applies the dashboard JSON; only used in mode `"operator"`. |
| grafana.dashboards.folder | string | `"WaaS"` | Grafana folder the dashboards are filed under. |
| postgres.enabled | bool | `true` | Deploy the chart's own PostgreSQL 18 StatefulSet; false brings your own instance. |
| postgres.image | string | digest-pinned `postgres:18-alpine`, see values.yaml | postgres image reference; only used when postgres.enabled is true. |
| postgres.database | string | `"waas"` | Database name. |
| postgres.username | string | `"waas"` | Database user. |
| postgres.password | string | `""` | Postgres password; empty generates one and keeps it across upgrades. Only used when postgres.enabled is true. |
| postgres.passwordSecretRef.name | string | `""` | Secret name to read the postgres password from instead of `password` above. |
| postgres.passwordSecretRef.key | string | `""` | Secret key. Defaults to `"postgres-password"`. |
| postgres.storage | string | `"10Gi"` | Size of the postgres data PVC. |
| postgres.storageClassName | string | `""` | storageClassName for the postgres data PVC; empty uses the cluster default. |
| postgres.sslMode | string | `"disable"` | libpq sslmode for the bundled instance's connection URL. Only used when postgres.enabled is true. |
| postgres.externalURL | string | `""` | Full external connection URL; required when postgres.enabled is false (unless externalURLSecretRef is set). |
| postgres.externalURLSecretRef.name | string | `""` | Secret name to read the full external connection URL from instead of `externalURL` above. |
| postgres.externalURLSecretRef.key | string | `""` | Secret key. Defaults to `"database-url"`. |
| postgres.resources.requests.cpu | string | `"100m"` |  |
| postgres.resources.requests.memory | string | `"256Mi"` |  |
| postgres.resources.limits.memory | string | `"1Gi"` |  |
| postgres.deploymentLabels | object | `{}` | Extra labels on the StatefulSet object itself. |
| postgres.deploymentAnnotations | object | `{}` | Extra annotations on the StatefulSet object itself. |
| postgres.podLabels | object | `{}` | Extra labels on the Pod template. |
| postgres.podAnnotations | object | `{}` | Extra annotations on the Pod template. |
| postgres.networkPolicy.enabled | bool | `false` | Only let this release's api-server pods reach the bundled PostgreSQL (TCP 5432). Off by default so an upgrade never cuts off existing clients (backup jobs, dashboards, admin tools): set to `true` once the api-server is the only one, or after adding your own NetworkPolicy allowing each other client. Needs a CNI that enforces NetworkPolicy. Only used when postgres.enabled is true. |

## Production note

ArgoCD deployments track a `vX.Y.Z` git tag directly (not this OCI
artifact) — see [docs/ci-github.md](../../docs/ci-github.md) for the
release/promotion pipeline. This chart is meant for external
`helm install`/`helm pull` consumers.

## PostgreSQL major upgrades

The bundled PostgreSQL instance is a convenience, not a database
distribution. The chart does not migrate data between PostgreSQL major
versions: changing the major of `postgres.image` on an existing PVC makes
the pod fail with `database files are incompatible with server`. To change
major, either back up the old instance with `pg_dumpall` and restore into a
new instance (delete the old `data-<release>-postgres-0` PVC before starting the
new major, or install under a new release name), or point the chart at an external database with
`postgres.enabled: false` and `postgres.externalURL` (or
`postgres.externalURLSecretRef`). Minor and patch updates within the same
major remain safe.

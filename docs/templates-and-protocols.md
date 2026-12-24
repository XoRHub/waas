# Workspace templates: workloads, protocols and user overrides

This document covers the template-driven deployment model introduced after
the governance layer: how a `WorkspaceTemplate` shapes the workload, how
connection protocols are declared and tuned, and which parts a
workspace creator may override.

## Workload

Linux desktops are no longer bare pods. The template picks the workload
kind and passes through the pod spec:

```yaml
spec:
  workload:
    kind: Deployment          # Deployment (default) | StatefulSet | Pod
    securityContext: {...}     # container-level
    podSecurityContext: {...}  # pod-level
    volumes: [...]
    volumeMounts: [...]
    nodeSelector: {...}
    tolerations: [...]
    serviceAccountName: ...
    sidecars: [...]            # extra containers, see below
    initContainers: [...]
```

- **Deployment** (default): replicas=1, `Recreate` strategy — the home PVC
  is RWO, two desktop pods must never overlap.
- **StatefulSet**: stable identity; `serviceName` is the workspace service.
- **Pod**: the legacy bare-pod behavior.

The home PVC mount, protocol ports and probes stay platform-managed and
cannot be overridden. Windows/KubeVirt is unchanged.

Changing the workload kind of a template does not touch running
workspaces (grandfathering counts any existing kind); the new kind applies
on the next provisioning (resume after pause, or recreate).

### Sidecars and init containers (`workload.sidecars`, `workload.initContainers`)

A template may add its own containers to the desktop pod: `sidecars` run
next to the desktop (after the operator's own, e.g. the
`kasmvnc-sidecar`), `initContainers` run before it. Both are plain
Kubernetes containers, passed to the pod as written:

```yaml
spec:
  workload:
    volumes:
      - name: shared
        emptyDir: {}
    volumeMounts:               # the desktop's mount of the same volume
      - {name: shared, mountPath: /shared}
    initContainers:
      - name: seed
        image: busybox:1.37
        command: [sh, -c, "echo ready > /shared/seed"]
        resources: {limits: {cpu: 100m, memory: 64Mi}}
        volumeMounts: [{name: shared, mountPath: /shared}]
    sidecars:
      - name: proxy
        image: registry.example.com/proxy:1
        ports: [{containerPort: 3128}]
        resources: {limits: {cpu: 100m, memory: 64Mi}}
        volumeMounts: [{name: home, mountPath: /home/waas_user, readOnly: true}]
```

Admission (the webhook, and the REST API with the same rules as 400s)
refuses:

- a name that is not a DNS label, is used twice across both lists, or is
  reserved (`desktop`, `kasmvnc-sidecar`); a container without an image;
- a `volumeMounts` or `volumeDevices` entry naming a volume that is
  neither in `workload.volumes` nor `home` (the workspace's home
  volume); the same `mountPath` twice in one container;
- a `containerPort` the pod already holds (one network namespace): a
  `spec.protocols[].port`, the audio port 4713 when `exposeAudioPort` is
  set, the kasmvnc sidecar's 4800 on a kasmvnc template, or a port of
  another sidecar; a `hostPort` used twice (it is held on the node). An
  init container's ports are only checked for collisions when it is
  restartable (`restartPolicy: Always`). Only declared ports are known:
  a port an image listens on without declaring it cannot be checked;
- a `containerPort` out of range, an invalid port name, or the same port
  name twice in one container;
- `restartPolicy` on a sidecar, or other than `Always` on an init
  container (a restartable container goes under `initContainers` with
  `restartPolicy: Always`); probes or `lifecycle` on an init container
  that runs to completion;
- a resource request above its limit;
- any of them on `os: windows`: not supported, a KubeVirt VM takes no
  extra containers.

The last rules mirror the common cases Kubernetes itself refuses, not
all of them. A container Kubernetes rejects makes the workload update
fail, which also blocks the pause of the template's existing workspaces
until the template is fixed.

The webhook also answers with a warning (shown by `kubectl apply`)
naming the containers that lack a cpu or a memory limit: see Quota below.

What the admin takes on:

- **Admin-only, never overridable.** There is no overridable field for
  them and nothing in `Workspace.spec.overrides` reaches them: env,
  security-context and mount overrides apply to the desktop container
  only. (A creator granted `volumes` can still replace the source of a
  template volume by name, as for the desktop.)
- **A template volume is never private to a sidecar.** A creator granted
  the `volumes` override can mount any `workload.volumes` entry in the
  desktop through `overrides.volumeMounts`, including one meant for a
  sidecar alone (a Secret volume, for instance).
- **Literal env values are readable by every user.**
  `GET /api/v1/workspace-templates` returns the workload block verbatim
  (`workloadSpec`) to any authenticated user, sidecar `env` included.
  Never write a token as a literal `value`: use `valueFrom`
  (`secretKeyRef`).
- **Images are not validated by the image catalog.** Only the desktop
  image is checked against `WorkspaceImage` entries and policy image
  rules; a sidecar or init image is not gated by any policy. As for
  `workload.securityContext` and `workload.volumes`, there is no
  `privileged`/`hostPath` denylist. The template author is responsible.
- **Architecture.** The pod's node affinity comes from the desktop
  image's catalog entry alone. A single-arch sidecar image on a
  mixed-arch cluster can be scheduled on a node it cannot run on.
- **Private registries are unsupported in this version.** The pod's
  `imagePullSecrets` only come from the desktop image's catalog entry,
  so a sidecar or init image in another private registry gets no pull
  secret. Attaching pull secrets to a ServiceAccount set through
  `workload.serviceAccountName` is not a supported path either. From
  Kubernetes' documented behavior (not run on a cluster): the
  ServiceAccount's `imagePullSecrets` are only copied into a pod that
  declares none, and the desktop pod declares one whenever its catalog
  image has an `imagePullSecretRef`, so they are ignored exactly when
  the desktop image is private too; and the ServiceAccount, with its
  secrets, would have to exist in every compute namespace (one per user
  under a placement pattern).
- **Failure is the workspace's, when a pod exists.** An image that
  cannot be pulled, a failing init container or a crash-looping sidecar
  fails the whole workspace, with the container's reason in the
  workspace status (the same detection as for the desktop, init
  containers included). A pod the cluster refuses to create is not
  detected: the namespaces the operator creates enforce the `baseline`
  Pod Security Standard by default (`docs/placement.md`), so a
  `privileged`, `hostPath` or `hostPort` sidecar there yields a `FailedCreate` event on the ReplicaSet (or
  StatefulSet) and no pod, and the workspace stays `Provisioning` with
  no reason shown.
- **Quota.** Their `resources.limits` count in the owner's policy
  `limits.aggregate` like the rest of the pod: sidecars are summed, and
  a run-to-completion init container counts only when it alone exceeds
  the running containers (Kubernetes' own pod sizing). They never count
  in the desktop sizing bounds (image min/max, `limits.perWorkspace`
  cpu/memory). A policy may cap them on their own with
  `limits.perWorkspace.sidecars: {cpu, memory}`: one bound for sidecars
  and init containers together, `max(sum of the running ones, largest
  run-to-completion init)` per resource, the operator's `kasmvnc-sidecar`
  left out (`governance.md` § Sidecars cap).
  When the owner's policy sets an aggregate or a sidecars cpu or memory
  cap, every sidecar and init container must set both
  `resources.limits.cpu` and `.memory` (both, even when the policy caps
  only one of them), or the workspace is denied `[ResourcesOutOfBounds]`
  naming the container, unless it is created paused: the denial then
  comes at resume. This is checked when a workspace is admitted, not on
  the template: which policy applies depends on the workspace's owner.
  The template is only warned about: the webhook returns an admission
  warning naming the containers (shown by `kubectl apply`), and the REST
  API returns the same text in the response's top-level `warnings` on
  `POST`/`PUT /api/v1/workspace-templates`, which the portal shows above
  the template list after the save.
- **Overhead in the portal.** The template's REST view carries
  `sidecarOverhead: {cpu, memory}`: what runs next to the desktop for the
  workspace's whole life (the `kasmvnc-sidecar`, the sidecars, the
  restartable init containers). The create dialog subtracts it from the
  room left under the aggregate, so the slider's maximum is what the
  desktop can really take. A run-to-completion init container larger
  than desktop + sidecars is not subtracted; admission then refuses with
  the numbers.
- **Portal.** The template dialog's "Sidecars" section is a view over
  the Workload YAML: it edits only `sidecars` and `initContainers`,
  keeping the block's other keys and unknown container fields. Command
  and args take one token per line, env reuses the Secret references,
  volume mounts pick from `workload.volumes` plus `home`; the tab is
  disabled on Windows templates. The templates list shows a footprint
  badge: what runs next to the desktop for the workspace's whole life
  (sidecars, restartable init containers, the `kasmvnc-sidecar`), from
  their limits as computed by the server. Run-to-completion init
  containers are not counted, and no policy bound is compared.
- Like any pod-spec change, an edit reaches a running workspace at its
  next boundary (resume or reload,
  [ADR 0001](adr/0001-template-boundary-convergence.md)).

## Logo

`spec.logo` (optional) sets the icon shown for the template in the
portal's picker. It takes the same three forms as a catalog entry's
`icon` — an absolute https URL, a `file:<path>` path internal to the
frontend, or a dashboard-icons slug — documented in
[image-catalog.md](image-catalog.md). Precedence: `spec.logo` when set,
else the icon of the catalog entry whose image matches the template's
image (the pre-existing deduction, unchanged), else the OS icon.

## Protocols

A template declares its protocols in guacd terms. `spec.protocols` is
required, with at least one entry:

```yaml
spec:
  protocols:
    - name: vnc          # vnc | kasmvnc (linux) · rdp (windows)
      port: 5901
      default: true      # first entry wins if none is marked
      params:            # locked guacd connection parameters
        color-depth: "24"
      userParams: [color-depth, cursor]   # user-tunable at connect time
      credentialsSecretRef: my-creds      # username/password
```

Which protocols a template may declare follows its `os`: a **linux**
template (a waas-workspace-images or kasmweb/* pod) declares `vnc` or
`kasmvnc`; a **windows** template (a KubeVirt VM) is reached over
`rdp` (the portal only offers `rdp` there, but `vnc` is also admitted
on windows). The admission webhook denies `rdp` on a linux template and
`kasmvnc` on a windows one. `kasmvnc` is additionally exclusive: it
bypasses guacd entirely, so a template declaring it may declare no other
protocol.
`ssh` is not an in-cluster protocol at all — it stays available to
[remote workspaces](remote-workspaces.md), whose off-cluster machines
speak every guacd protocol.

Nothing is derived from the OS: a template with no `protocols` entry is
refused, by the CRD schema (`spec.protocols: Required value`), by the
admission webhook and by the REST API (400 `protocols: a template must
declare at least one protocol`). A linux desktop usually declares `vnc`
on 5901, a windows VM `rdp` on 3389. There is no template-level
`spec.port`: each entry carries its own. The template editor starts a
new template with the `vnc` 5901 entry and holds a save while the list
is empty. A template stored without protocols before 0.8 does not
survive the 0.8 migration as is: the converter adds the entry (ADR 0005
§ 7).

Every `params` key is a guacd wire name, validated by the template
admission webhook against the platform registry (`operator/pkg/params`):
unknown names, malformed values and platform-owned parameters
(credentials, gateways, repeaters, `enable-sftp`, …) are rejected for
every caller, kubectl included. The full mapping with exposure tiers
lives in [guacd-parameters.md](../operator/docs/guacd-parameters.md) (generated —
`make docs-params`).

- The workspace **Service exposes every declared port**; status carries
  the full list (`status.protocols`) plus the effective default.
- The catalog gate checks **every** declared protocol against the
  `WorkspaceImage.protocols` list.
- `POST /api/v1/workspaces/{id}/connect` accepts an optional body
  `{"protocol": "vnc", "params": {"color-depth": "16"}}`. The api-server
  rejects protocols the template does not declare and, for non-admins,
  any param name outside `userParams`. Accepted params are stored on the
  session and merged over the template params in the internal
  ConnectionInfo; wwt forwards them during the guacd handshake.
  `hostname`/`port` remain platform-managed whatever the params say.
- `POST /api/v1/workspaces/{id}/sessions/{sid}/token` mints a fresh
  connection token for one of the caller's **open** sessions (owner
  only, 409 once ended), re-resolving the policy grants — the same
  minting path as `/connect`, minus the session row. The kasmvnc data
  plane needs it: its cookie is the token, and a desktop outlives the
  token's TTL (`docs/kasmvnc.md` § Auth).
- The portal stores each user's per-workspace protocol/params choice in
  their profile preferences (`workspaceSettings`) — the server still
  re-validates at connect time, so the preference is a convenience, not a
  grant.

### Credentials

Desktop credentials never live in a CR. Three levels, in precedence
order:

1. **`credentialsSecretRef`** — explicit, always wins. Each protocol
   entry may name a Secret (workspace namespace) with the keys
   `username` and `password` (both optional). The api-server resolves
   it server-side when a session starts and hands the values to guacd
   via the proxy — the browser never sees them. Ship the Secret with
   External Secrets/Vault. On a linux template the same Secret
   typically also feeds the pod via env `valueFrom`
   (`WAAS_DESKTOP_PASSWORD`) so both sides of the connection agree; a
   windows template has no other option — the operator injects nothing
   into a KubeVirt VM, so its `rdp` entry names the Secret holding the
   VM's own account.
2. **Generated per-workspace password** — the default for `vnc` and
   `kasmvnc` (linux only) when nothing explicit is provided: the
   operator generates a random password per workspace (never shared
   between tenants), stores it in a Secret next to the CR
   (`waas-desktop-<name>` for vnc, `waas-kasm-<name>` for kasmvnc),
   wires it into the pod via `secretKeyRef` — as `WAAS_DESKTOP_PASSWORD`
   for waas-core-images, as `VNC_PW` for kasmvnc (the kasmweb images' own
   vocabulary) — and the api-server resolves the same Secret at connect
   time. Zero template configuration; at most one password Secret is
   generated per workspace. Rotation is create-only — delete the
   resolver copy and roll the workload; the operator never rotates on
   its own.
3. **Literal `WAAS_DESKTOP_PASSWORD` with `docker run`** — the
   standalone path for running a waas-core-images build outside the
   platform, unrelated to the CRs. Literal env passwords in a
   `WorkspaceTemplate` are **not** read by the platform.

Usernames are defaulted per protocol family when no credentials Secret
sets one: `waas_user` for `vnc` (the fixed system account of
waas-core-images builds) and `kasm_user` for `kasmvnc` (the fixed HTTP
Basic identity of kasmweb/* images). `rdp` never defaults: a Windows
VM has no such account, so its username is whatever the `rdp` entry's
Secret says — and a windows template whose `rdp` entry names no Secret
is refused at connect time with an error saying so. A template whose
image uses another account overrides these defaults with
`spec.imageProfile.user` (next section).

### Image profile (`spec.imageProfile`)

An optional template-level block for an image that departs from what
the protocol drivers assume (kasmweb/* for kasmvnc, waas-core-images
for vnc). Resolution order: driver default, then this block. Three
fields, each optional:

```yaml
spec:
  imageProfile:
    user: kasm-admin   # replaces the protocol's default username
    uid: 1500          # kasmvnc only: the sidecar's fallback uid
    gid: 1500          # kasmvnc only: the sidecar's fallback gid
```

- **`user`** replaces the default username of the protocol a
  connection resolves to, when that protocol has one (`vnc`:
  `waas_user`; `kasmvnc`: `kasm_user`). For kasmvnc it is KasmVNC's
  HTTP Basic user, which the gateway (wwt) injects, not a unix account.
  WaaS does not create that account: wwt sends this name with the
  generated `VNC_PW`, so the image must already register the user with
  that password (the kasmweb images run `vncpasswd -u kasm_user`
  themselves). A name the image does not know gives a 401 on every
  connection.
  A credentials Secret's `username` still wins, `rdp`/`ssh` have no
  default and get none, and a remote workspace is never touched. It
  must be 1 to 64 printable characters without whitespace or `:` (it is
  sent in a Basic `user:password` pair); a template where no protocol
  has a default user (e.g. rdp only) is refused.
- **`uid` / `gid`** (1..2147483647) replace only the `kasmvnc-sidecar`
  container's `1000`/`1000` fallback identity. Precedence, highest
  first: the workspace override `securityContext`/`podSecurityContext`,
  the template `workload.securityContext`/`podSecurityContext`, then
  `imageProfile`, then `1000`/`1000`. They **never** set a
  `runAsUser`/`runAsGroup` on the desktop container or the pod: the
  image's own `USER` still decides who the desktop runs as, so the
  profile must state what the image actually does (otherwise uploads
  land under the wrong owner and the sidecar's PulseAudio socket is
  unreachable). They only change the sidecar's fallback identity, never
  the desktop's user. Only the kasmvnc sidecar reads them, so a template
  without a kasmvnc entry that sets them is refused, like any other
  field nothing would read.
- **Home**: not part of the profile; it is `homeVolume.mountPath`.

Like every template edit, a changed `uid`/`gid` rolls kasmvnc
workspaces at their next resume (the sidecar is part of the pod
template); a changed `user` only affects the next connection.

**Image env contract (for third-party image builders)**: every
variable the platform injects or a waas-core-images entrypoint interprets
is `WAAS_`-prefixed; ecosystem-inherited names survive only on foreign
boundaries (today: `VNC_PW` and the `KASM_SVC_*` toggles, confined to
kasmweb images). What the operator injects, and when:
`WAAS_DESKTOP_PASSWORD` via `secretKeyRef` when a vnc password is
generated (level 2 above); `VNC_PW` the same way for kasmvnc, plus the
`KASM_SVC_*` side-service toggles forced to `0` on every kasmvnc
container (operator-owned, refused in template env — see
[kasmvnc.md](kasmvnc.md)). Images run as uid 1000 (`waas_user`); a conforming
image must fail closed when a required credential is missing. The
image-side half of the contract
(ports, tombstones for legacy names, cosmetic aliases) lives in the
[waas-core-images CONTRACT.md](https://github.com/XoRHub/waas-core-images/blob/main/CONTRACT.md).

### Audio port (`protocols[].exposeAudioPort`)

Server-side audio needs two things that are configured separately: the
guacd parameter `enable-audio` (per session) and a reachable PulseAudio
port. `exposeAudioPort: true` on a `vnc` protocol entry (VNC only,
webhook-enforced) opens port **4713** — fixed by the waas-core-images build
(`module-native-protocol-tcp`, gated by `WAAS_AUDIO_ENABLED` in the
image) — on both the desktop container and the workspace Service, which
mirrors container ports 1:1. Without it, `enable-audio` dials a port
nothing routes and the session degrades silently (video OK, no sound) —
which is why the `vnc-audio` smoke subtest exists
(`docs/smoke-connections.md`). Like the session ports it stays
cluster-internal (ClusterIP), never on the Ingress. In the portal the
field only surfaces once `enable-audio` is turned on in the protocol
form, inside the form's audio section (right below the parameter that
gates it), falling back to the bottom of the form when no audio
section renders (user dialogs whose allow-list has no audio params). Service ports converge on every reconcile, so enabling it reaches
already-provisioned workspaces without recreating them
(`docs/adr/0001-template-boundary-convergence.md`, exception note).

### Protocol config file (`spec.protocols[].config`)

A protocol entry may carry `config`, the content of the protocol's own
config file, when its protocol reads one: today only kasmvnc
(`configAllowed` in `GET /api/v1/meta/protocols`). The webhook refuses a
`config` on vnc or rdp entries, whose settings are guacd `params`.

The kasmvnc entry's `config` is the raw content of the user-level
KasmVNC YAML. The string is **opaque by design** (every upstream option works;
the operator only checks it parses and rejects the policy-managed
keys — clipboard DLP, watermark — see below); it materializes as a per-workspace
ConfigMap mounted read-only at `<homeVolume.mountPath>/.vnc/kasmvnc.yaml`
(single-file subPath; the `.vnc` directory is an operator-managed
emptyDir so it stays writable for KasmVNC's runtime artifacts). KasmVNC
deep-merges this file over the image's own defaults, so a partial
config inherits every unspecified key — WaaS adds no default layer of
its own. The clipboard DLP keys derived from `WorkspacePolicy.Clipboard`
and the watermark text from `WorkspacePolicy.watermark` are stamped
last over the admin's content (and rejected if set by hand);
the mount is therefore unconditional for a kasmvnc template, even with
an empty field. A content change mid-session converges the ConfigMap
but does not roll the running workload: the workspace shows
`TemplateDrifted` and picks the new file up at its next resume (hash
annotation on the pod template). Trust boundary: templates are admin-managed CRs — the
config can loosen security-relevant KasmVNC settings (`require_ssl`,
auth file paths), which is the admin's call. The admin template editor
edits it as Essentials / Advanced / YAML tabs whose option list and
defaults come from the image itself (the catalog's `kasmvnc` hint) and
writes only the keys set explicitly (an explicit choice equal to the
default is still written) — the field stays the same opaque string.
Full detail: [kasmvnc.md](kasmvnc.md).

### Viewer options (`spec.protocols[].options`)

A protocol entry may carry `options`, WaaS viewer flags that are not
settings of the protocol itself. Each protocol declares the keys it
accepts (`optionKeys` in `GET /api/v1/meta/protocols`) and every value
is the string `"true"` or `"false"` — quote it: an unquoted YAML
boolean (`showSidebar: true`) is not a string and is refused. The
webhook refuses any other key or value, naming the allowed keys. Only
kasmvnc declares one today:

```yaml
protocols:
  - name: kasmvnc
    port: 6901
    options:
      showSidebar: "true"
```

`showSidebar` opts in to the embedded KasmVNC control bar (or
**Show the KasmVNC sidebar** in the template editor's Protocols tab). The portal then passes
`show_control_bar=1` to the viewer and honors its fullscreen button
(toggling the Fullscreen API on the whole page, like the session menu).
It is a presentation preference only: it grants no clipboard, file,
audio or microphone access and does not change policy-owned KasmVNC DLP.
Full detail: [kasmvnc.md](kasmvnc.md).

### Private registries (`WorkspaceImage.spec.imagePullSecretRef`)

Pull credentials belong to the CATALOG entry (the admin approving a
private image/registry provides its secret), never to templates. The
operator copies the referenced dockerconfigjson Secret into each
workspace's target namespace (`waas-pull-<ref>`, shared per namespace,
rotations propagate) and wires `imagePullSecrets` into the PodSpec.
Missing source = fail-closed: `PhaseFailed` / `PullSecretMissing`
condition, retried on the slow loop.

## Creator overrides

The template decides what workspace creators may deviate:

```yaml
spec:
  overrides:
    allowedFields: [env, resources, protocol, protocolParams,
                    securityContext, podSecurityContext, volumes,
                    nodeSelector, tolerations]
    owner: alice        # this platform user may override anything
```

`Workspace.spec.overrides` mirrors the workload passthrough (env,
security contexts, volumes/mounts, nodeSelector, tolerations, protocol).
Merge semantics: env/volumes/mounts merge by name (workspace wins),
nodeSelector merges key-wise, tolerations append, security contexts
replace.

On top of the template list, the **policy** may restrict overrides for
the users it governs (`WorkspacePolicy.spec.overrides.allowedFields`).
The effective allow-list is the **intersection** template ∩ policy:

- policy block absent → the template list applies alone;
- block present with an empty list → the policy forbids every override;
- platform admins bypass both lists; the template `overrides.owner`
  bypasses the template list but **stays subject to the policy list**.

Enforcement is the usual two-line defense:

- the **admission webhook** denies `[OverrideNotAllowed]` when a set field
  is not in the effective allow-list — unless the creator is a platform
  admin (`waas.xorhub.io/role: admin` annotation, trusted-writer only,
  frozen like the other identity annotations);
- the **reconciler** re-checks before creating compute (deferred-template
  case).

Every applied override is journaled: the api-server records a
`workspace.overrides_applied` audit entry listing the overridden fields
and env var **names** (never values — they may carry credentials).

Note: allow-listing `volumes` lets users mount arbitrary volume sources —
including hostPath. Only enable it on templates aimed at trusted groups.

### Portal "Advanced" panel

The workspace-creation dialog shows a collapsible **Advanced (template
overrides)** panel — env var editor today, protocol choice in the
connection section — only to users whose effective allow-list (or admin
role) permits it; everyone else never sees it. The panel mirrors the
webhook's decision, it never replaces it.

## Parameter forms: simple vs advanced

Every guacd parameter form (creation dialog, per-workspace connection
settings, remote workspaces) is generated from the platform registry
(`operator/pkg/params`, served by `GET /api/v1/meta/protocols`):

- **simple mode** (default) shows the registry tier `ui` — the everyday
  parameters: resize method, keyboard layout, color depth, audio, font
  size, read-only…;
- the **"Show advanced parameters"** toggle adds the whole `advanced`
  tier;
- the `platform` tier never reaches a form (hostname/port/credentials/
  gateways/recording are platform-owned and rejected server-side).

The ui/advanced distinction only exists in **rendering** — validation
treats both identically; only `platform` is rejected for every caller.

Every parameter also carries a **`Category`** (7 values: `display`,
`audio`, `input`, `clipboard`, `session`, `security`, `connection` —
canonical order in `AllCategories()`): the forms render one disclosure
section per category, and a registry exhaustiveness test keeps a new
parameter from shipping without one. Widget rendering is driven by
`Kind` (`ParamField.tsx`): booleans are a **tri-state segmented
control** (Default / On / Off — empty deliberately means "let guacd
apply its own default", which a binary toggle cannot express);
`int`/`string` parameters with a registry default render as a hybrid
select listing the default and common values plus a "Custom…" free
entry. Rendering only — the wire contract stays `""`/`"true"`/`"false"`.

Adding a guacd parameter = one entry in the registry table; the forms,
the validation (webhook + connect) and `operator/docs/guacd-parameters.md`
(`make docs-params`) all follow without UI code changes.

### Delegating parameters: `userParams` and the connect-time gate

`protocols[].userParams` delegates parameter **names** (not values) the
user may override at connect time. Each entry is either an exact name
or a **category selector** `cat:X` (e.g. `cat:audio`), which delegates
every parameter of that category for that protocol — resolved
dynamically against the registry (`params.ResolveUserParamNames`), so a
parameter later added to a delegated category needs no template change.
Entries are purely additive and deduplicated (`cat:audio` +
`audio-servername` ≡ `cat:audio` alone); `platform`-tier names stay
banned whatever the syntax. The webhook rejects unknown names and
unknown categories. The template editor works on the **raw** list
(`cat:` intact, so it can render "whole category delegated" vs
per-parameter checkboxes); the connect-time model serves the list
**already resolved** — the frontend never parses `cat:` itself.

`userParams` only takes effect **under** the `protocolParams` override
right: at `/connect`, a non-admin needs `protocolParams` in the
template's `overrides.allowedFields` AND in the policy's (same
intersection as creation-time overrides; the template `owner` bypasses
the template side only, admins bypass both). Without that right, a
populated `userParams` grants nothing.

**Keyboard layout (auto).** The RDP `server-layout` is a first-class UI
parameter, but its *default* is auto-detected: when neither the template
nor the user sets it, the browser sends its locale as a client display
characteristic (`?layout=` on the WebSocket, like DPI/resolution) and wwt
uses it as the `server-layout` default — so a French browser gets an
AZERTY layout with no configuration. An explicit `server-layout` in the
template or overlay always wins. VNC has no equivalent guacd layout
parameter (it forwards keysyms directly). Non-admin users
additionally stay inside the template's `userParams` allow-list whatever
the tier; the browser-managed resolution (width/height/dpi) is sent at
handshake time and is not a form parameter.

## Protocol × feature matrix

Cross-cutting capabilities of the three connection paths (VNC to a
linux pod and RDP to a windows VM, both brokered by guacd; KasmVNC
reverse-proxied by `wwt/internal/kasm`, see `docs/kasmvnc.md`).
Legend: ✅ supported · ⚙️ CR/YAML or advanced tier only · 🚫
platform-blocked (reason in the registry) · ❌ absent · N/A not
applicable. The RDP column is guacd against the VM's own RDP server;
the smoke suite covers vnc and kasmvnc only, so nothing in that column
is exercised by CI.

| Feature | VNC (linux pod) | RDP (windows VM) | KasmVNC |
|---|---|---|---|
| Audio playback | ✅ `enable-audio` + `exposeAudioPort` (PulseAudio in waas-core-images); policy `audio.playback` is **not** applied (ADR 0005 § Unenforced decisions) | ✅ guacd's RDP audio channel, on unless `disable-audio` is set (registry default `false`), policy `audio.playback` **not** applied; no `exposeAudioPort`, PulseAudio is a waas-core-images thing | ✅ policy `audio.playback` — session-menu toggle, raw PCM from the `kasmvnc-sidecar` container's own PulseAudio (the images' platform-only audio service stays off; ADR 0004, `docs/kasmvnc.md` § Audio) |
| Microphone | ❌ | ⚙️ `enable-audio-input` exists but the web client has no capture wiring — inert, and not gated by policy `audio.microphone` either | ✅ policy `audio.microphone` — session-menu toggle into the sidecar's PulseAudio source (the browser needs HTTPS for the capture) |
| Governed clipboard | ✅ live | ✅ by design, text only (same wwt filter; guacd's cliprdr against the VM's RDP server) — not verified in a live session, see `docs/clipboard.md` | ✅ container-side DLP (owner policy, reconcile-time); session-menu manual exchange via the client's messages, gated by the connecting user's capabilities |
| Persistent home | ✅ (empty `homeVolume.mountPath` = `/home/waas_user`) | ✅ | ✅ (empty `homeVolume.mountPath` = `/home/kasm-user`) |
| Concurrent shared volume | ❌ (RWO by default; `homeVolumeName` = sequential adoption, not sharing) | ❌ | ❌ |
| File transfer | 🚫 `enable-sftp`/`enable-drive` platform-blocked (policy `fileTransfer` carried in the token, no guacd route reads it) | 🚫 | ✅ policy `fileTransfer` — session-menu Files section (list / download / upload into `~/Uploads`) through the `kasmvnc-sidecar` container, gated by wwt on the connecting user's grant (ADR 0003, `docs/kasmvnc.md` § Files); KasmVNC's own `/api/downloads` and `/Downloads/…` stay blocked. Governed path for normal use, not a hard guarantee against the occupant (print over RFB, own Xvnc, the screen) |
| Printing | ❌ | ❌ | ⚙️ `KASM_SVC_PRINTER` on when the owner's policy allows `download` — soft gate (container env), `docs/kasmvnc.md` |
| Watermark | ❌ | ❌ | ✅ policy `watermark` text (`{user}`, strftime), stamped into `kasmvnc.yaml` — soft (Xvnc-rendered) |
| Session recording | 🚫 `recording-*` platform-blocked | 🚫 | ❌ |
| Keyboard layout | N/A (direct keysyms) | ✅ `server-layout` + browser auto-detect | N/A |
| Key remapping | ✅ user preference, applied in the browser | ✅ same | ❌ not yet |
| Dynamic resize | ✅ pod-exec mechanism | ❌ the frontend never calls the endpoint for rdp: no pod to exec `waas-resize` in; guacd-native `resize-method` is the only candidate, unverified | ✅ native client-side (`resize=remote`) |
| Multi-monitor | ❌ | ❌ | not integrated (upstream client capability, unverified through the iframe) |
| Live (no-reconnect) params | `disable-copy`/`disable-paste` only | same | image quality preset (session menu → client `setvideoquality`) |
| Connection state / reconnect | guac client state; Retry = fresh `/connect` | same | client-reported (`connection_state`), client auto-reconnect (session cookie refreshed on a timer, `docs/kasmvnc.md` § Auth) then Retry = fresh `/connect` + token |
| Full screen, Ctrl+Alt+M | ✅ session menu, + Keyboard Lock in fullscreen (Chromium only) | ✅ | ✅ (keystrokes replayed from the iframe), + Keyboard Lock |
| Post-creation overrides | ✅ protocol-independent (`PATCH /overrides` + reload) | ✅ | ✅ |

A policy denial the protocol does not apply (the "**not** applied"
cells above) is reported per session: `/connect` names the capability
in `capabilities.unenforcedDenials` (e.g. `["audio"]`), so a client can
say so instead of presenting the denial as protected (ADR 0005 § 4.2).
Only what the session has switched on is named: a vnc session without
`enable-audio`, or an rdp one with `disable-audio`, plays no sound, so
its playback denial holds and is not reported. The portal does not render it yet.

Keyboard Lock (`navigator.keyboard.lock()`, held by `SessionOverlay`)
applies only to fullscreen entered through the Fullscreen API
(`lib/fullscreen.ts`): the session menu's Fullscreen button, or the
embedded KasmVNC control bar's when the template opts in
(`options.showSidebar` on its kasmvnc entry). Not F11 browser fullscreen, which the page
cannot observe. It captures Meta/Win/Super and OS-reserved shortcuts
such as Alt+Tab and Cmd+Tab (Win+L and Ctrl+Alt+Del stay out of reach,
lock or not); exit is the same button or a long press on
Esc. Split view (`/view`) has no session menu, hence no lock (even
when an opted-in KasmVNC control bar enters fullscreen there).

Key remapping (source key → sent key, e.g. Meta_L → Alt_L) is a user
preference (`preferences.keyRemap`, keysyms as hex strings, at most 64
rules, validated by `PATCH /me`), so it follows the user to every
browser. It is edited in the profile page and in the session menu's
Keyboard remapping section (guac sessions only, the same
`KeyRemapEditor`). `DesktopPane` rewrites the keysym before
`sendKeyEvent`, reading the table on every keystroke: an edit applies
on the next key, no reconnect (a change made in another tab of the
same browser arrives immediately, from another browser or device when
the tab becomes visible again), and a held key is always released as
what it was pressed as (two sources mapped to the same target release
it as soon as either is released). Split view uses `DesktopPane` too, so
it gets the remap; there it is edited from the profile page (split view
has no session menu). It covers SSH too (any guac protocol), not
KasmVNC yet. Connection settings of a workspace (protocol, guacd
parameters) changed in another tab or device reconnect the open
sessions of that workspace; keyboard remap rules never do.
Without the Keyboard Lock, OS-reserved shortcuts such as Alt+Tab and
Cmd+Tab never reach the page and cannot be remapped; Win+L and
Ctrl+Alt+Del never do, lock or not. The lone Windows/Command keydown
normally does reach it, but the desktop environment may swallow it, so
it may not be capturable: pick it (Meta_L/Meta_R) from the source list,
which also offers "Capture a key…" for the others. The rule only fires
when the key does reach the page. The Keyboard Lock above helps, but
only in Chromium fullscreen entered from the session menu. The
Windows/Command key is reported as Meta_L/Meta_R (guacamole-common-js);
Super_L/Super_R only fire for browsers that report the key as "Super".

Detail lives in the dedicated docs: `docs/clipboard.md` (precedence and
browser matrix), `docs/session-resize.md` (why resize is pod-exec, not
guacd), `docs/volumes.md`, `docs/kasmvnc.md`, and
`docs/adr/0001-template-boundary-convergence.md` (overrides/drift).
On guacd protocols, file transfer and recording are deliberately
blocked **for everyone, admins included**, "until the file-transfer
feature ships with its own policy gate" (`operator/pkg/params/params.go`).
The gate exists (`WorkspacePolicy.fileTransfer`, `docs/governance.md`)
and kasmvnc reads it through the `kasmvnc-sidecar` container; the guacd
sftp/drive blocks lift once a guacd route reads it too. Remote workspaces run every guacd
protocol — vnc, rdp and ssh, the last one no longer an in-cluster
option — with the same clipboard filter; kasmvnc is refused there
(`docs/remote-workspaces.md`).

## Portal UX shipped alongside

- **Split view** (`/view`): 1–3 desktops side by side, Termix-style
  dynamic splits (split right/down per pane, draggable dividers, per-pane
  keyboard focus and rescaling).
- **Folders**: users group their workspaces into named boxes (stored in
  profile preferences, purely presentational).
- **Theme**: light/dark/system, persisted in the profile, quick toggle in
  the avatar menu.

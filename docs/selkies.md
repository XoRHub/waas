# Selkies: linuxserver.io desktops through wwt

WaaS serves the linuxserver.io Selkies images (`lscr.io/linuxserver/*`,
for example `webtop`) as they are: no sidecar, no agent, no image of our
own. These images run Selkies, which serves its web client, its API and
its WebSocket itself (plain HTTP on port 3000, HTTPS with a self-signed
certificate on 3001). guacd cannot connect to it, so `selkies` is an
annex protocol like `kasmvnc`: a separate data plane, exclusive on a
template (`docs/templates-and-protocols.md`, ADR 0005).

## Security: a Selkies session is a shell with sudo

The linuxserver.io desktops give their user (`abc`) passwordless `sudo`,
and the image starts as root (s6) before dropping to `PUID`/`PGID`.
Whoever may open a session owns the container: grant these templates as
you would grant a root shell in the workspace namespace. Two
consequences:

- The policy below is a **soft** control. It holds against the Selkies
  web client, not against the session's occupant, who can restart
  Selkies with another environment. Same caveat as kasmvnc's
  (`docs/kasmvnc.md`). What the admin can do about it:
  § Hardening.
- A selkies template cannot run under `runAsNonRoot`, nor in a namespace
  enforcing the `restricted` Pod Security level. The namespaces the
  operator creates enforce `baseline`, which admits it.

## Requirement: the portal over HTTPS

The Selkies client refuses to run outside a secure context ("This
application requires a secure connection": it decodes the stream with
WebCodecs, which browsers only expose over HTTPS or on `localhost`). The
portal must be served over HTTPS; over plain HTTP the session fails with
"This desktop needs a secure connection: open the portal over HTTPS."
instead of an empty frame. On the dev cluster:
`https://waas.127.0.0.1.nip.io:8443` (self-signed), not the `:8080`
HTTP listener.

## Requirement: a hostname for the desktops' pages

The page and its scripts come from the desktop image, so on the portal's
hostname they would run with the portal's origin. As for every annex
protocol, the session is refused (`409`) unless the chart's
`desktops.host` gives these pages a hostname of their own, or
`desktops.allowSharedOrigin` accepts the shared origin
(`docs/kasmvnc-internals.md` § Two hostnames). The dev values set the
latter.

## Enabling it

1. Approve the image in the catalog: a `WorkspaceImage` whose
   `protocols` is `[selkies]`, and list it in the policies that should
   see it (`hack/dev/images-dev.yaml`, `gitops/governance/policies.yaml`).
   For the whole linuxserver.io registry at once, see the experimental
   [linuxserver.io catalog](image-catalog.md#linuxserverio-catalog-experimental)
   and its chart toggle `--set catalogs.linuxserver.enabled=true`.
2. Declare the protocol in a template:

   ```yaml
   apiVersion: waas.xorhub.io/v1alpha2
   kind: WorkspaceTemplate
   metadata:
     name: selkies-webtop
   spec:
     displayName: Webtop (Selkies)
     os: linux
     image: lscr.io/linuxserver/webtop:ubuntu-xfce
     resources:
       requests: { cpu: 500m, memory: 2Gi }
       limits: { cpu: "2", memory: 4Gi }
     protocols:
       - name: selkies
         port: 3000
         default: true
   ```

   No security context (see above), no `config`, no `options`, no
   guacd `params`: the webhook refuses them on this protocol.

What the operator adds to the pod (`operator/internal/protocol/selkies`):

- **`PASSWORD`**, generated per workspace (Secret `waas-selkies-<name>`
  next to the CR, pod copy named after the workload). Without it the
  images serve the desktop with no authentication at all; with it they
  ask for HTTP Basic, user `abc`. wwt injects the pair, the browser never
  sees it. A non-default `CUSTOM_USER` goes in `imageProfile.user`.

  A template may bring its own password instead, as for kasmvnc
  (`docs/templates-and-protocols.md`), and then needs both halves: the
  entry's `credentialsSecretRef`, which is where the api-server reads
  the pair wwt injects, and a `PASSWORD` env on the template, which is
  what the image reads. Nothing copies the first into the pod, so the
  webhook refuses a selkies template that sets `credentialsSecretRef`
  without a `PASSWORD` env, or an empty `PASSWORD`: the desktop would be
  served unauthenticated. (A `PASSWORD` env without
  `credentialsSecretRef` is admitted but cannot connect: the api-server
  never reads a literal env password.)
- **`/dev/shm`**, a 1Gi memory emptyDir (it counts against the memory
  limit as it fills). An admin mount at `/dev/shm` wins.
- **The home volume at `/config`**, the images' home, unless
  `homeVolume.mountPath` says otherwise.
- **The policy settings** below.

The env names the operator owns are the `selkies` lines of the settings
catalogue (`operator/pkg/params/settings.go`; how to change a status is in
the package doc of `params.go`). A template setting one is refused, each
name with its line's reason (`env must not set NAME (reason), …`): every
setting of the next sections, the legacy
`SELKIES_CLIPBOARD_ENABLED`, `SELKIES_ENABLE_BASIC_AUTH` (off would open
the desktop), `SUBFOLDER` / `SELKIES_SUBFOLDER` (§ Data plane), and three
that break the connection wwt makes: `SELKIES_BASIC_AUTH_PASSWORD`
(Selkies reads it before `PASSWORD`, so the generated password gets a
401), `SELKIES_MASTER_TOKEN` (secure mode: the WebSocket handshake ignores
Basic and needs a session token wwt never has) and `SELKIES_ENABLE_HTTPS`
(port 3000 then serves HTTPS, wwt speaks plain HTTP).
Every other Selkies or linuxserver.io variable (`PUID`, `TZ`,
`SELKIES_ENCODER`, …) is the template's to set.

## Data plane

The browser renders the Selkies client in an iframe, through the
session's wrapper page (`docs/kasmvnc-internals.md` § Wrapper page:
shortcuts, activity, load check; it is also the same-origin parent the
client posts its messages to);
`wwt/internal/selkies` reverse-proxies everything under
`/p/selkies/{sessionID}/…` to `http://<workspace>:3000/…`, behind the
mux every annex protocol shares (`wwt/internal/gateway`: connection
token, session match, session-scoped cookie).

- **Subpath.** wwt strips `/p/selkies/{sessionID}` and Selkies runs at
  its root. The session ID only exists at connect time, long after the
  pod was built, so the pod cannot be given a per-session `SUBFOLDER`;
  it does not need one, because the Selkies client reads its prefix from
  the URL it was loaded from (upstream: "only the server needs
  telling"). A template setting `SUBFOLDER` would break the route, hence
  the refusal.
- **What goes upstream.** The injected Basic pair, replacing any
  `Authorization` the client sent, and the browser's `Host`. The images
  default `SELKIES_ALLOWED_ORIGINS` to `*`, so the `Host` only matters
  to a template that narrows it: Selkies then compares the `Origin` of
  its WebSocket and uploads with it. Never the platform cookie nor the
  `token` query parameter.
- **What comes back.** Everything but three headers, dropped for every
  annex (kasmvnc and the waas-agent included) by `gateway.Upstream`.
  `Set-Cookie`: a cookie from a desktop would land on an origin shared
  by every session. `Service-Worker-Allowed` and `WWW-Authenticate`:
  with `desktops.allowSharedOrigin` annex content is same-origin with the
  portal, so a desktop must neither widen a service worker's scope past its session path nor
  raise the browser's Basic prompt on the portal's origin. For the same reason the fetch of a service worker's script
  (`Service-Worker: script`) is refused on every annex route. A separate origin for annex content is the answer
  (ADR 0008, `docs/adr/0008-desktops-hostname.md`): the chart's
  `desktops.host`
  (`docs/kasmvnc-internals.md` § Two hostnames).
- **Token.** The portal first sets the gateway cookie
  (`/p/selkies/{sid}/waas/session?token=…`, answered by the mux), then
  loads the client **without** a token in its URL: Selkies has a `token`
  parameter of its own, which its client would carry on to later
  requests. The cookie is re-set at half the token life, as for kasmvnc.
- **Session end.** While a WebSocket is open wwt heartbeats the session
  to the api-server every 10 s; the session ends 30 s after the last
  heartbeat (`SessionSweeper`), as for kasmvnc.
- **Iframe.** Selkies sends `frame-ancestors 'self'`
  (`SELKIES_FRAME_ANCESTORS`): on one hostname the portal and the client
  share an origin through wwt, so nothing is to set. wwt adds no framing header on one
  hostname; with `desktops.host` it rewrites that rule to
  `'self' <portal origin>`, the portal being an ancestor on another
  origin (`docs/kasmvnc-internals.md` § Two hostnames).
- **Transport.** WebSocket only. Selkies' WebRTC mode needs UDP or a TURN
  relay to the pod, which wwt does not carry.

## Capability matrix

Selkies handles every capability in its own client and server; WaaS
bakes the workspace **owner's** policy into the desktop's environment at
reconcile time. A policy edit marks the running workspace as drifted:
the new settings apply at its next resume or manual reload, as for
kasmvnc.

| Capability | State | How |
|---|---|---|
| Clipboard | enforced by policy (config) | `SELKIES_ENABLE_CLIPBOARD`: `true`, `in` (paste only), `out` (copy only), `false` |
| File transfer | enforced by policy (config) | `SELKIES_FILE_TRANSFERS`: `upload`, `download`, both, or `none` |
| Audio | enforced by policy (config) | `SELKIES_AUDIO_ENABLED` (playback), `SELKIES_MICROPHONE_ENABLED` (microphone, off without playback: Selkies drops it with the audio) |
| Printing | enforced by policy (config) | `SELKIES_PRINTING_ENABLED`, on with the `download` right: a print job reaches the browser as a PDF |
| Resize | supported (native) | the client resizes the remote display |
| Key remap | unavailable | the portal's remap covers the guacd and KasmVNC clients only |
| Watermark | unavailable, **not enforced** | a policy watermark is not applied (Selkies takes an image file, `WATERMARK_PNG`, not a text) |
| Clipboard size limit | unavailable, **not enforced** | the policy's `clipboard.maxCopyBytes` / `maxPasteBytes` are not applied |
| Upload size limit | unavailable, **not enforced** | the policy's `fileTransfer.maxUploadBytes` is not applied: an allowed upload has no WaaS size cap |

With no policy resolved everything is off (fail-closed). The session
menu shows the clipboard state read-only and no Files or Audio section:
those live in the Selkies sidebar. A session shared with someone else
follows the owner's policy, as on kasmvnc.

### What the Selkies client is left with

Checked on `lscr.io/linuxserver/webtop:ubuntu-xfce` on the dev cluster
(the `settings` frame of the WebSocket, an upload, the remote clipboard,
the sidebar in a browser):

| | Setting | Effect |
|---|---|---|
| **Locked** | `SELKIES_AUDIO_ENABLED`, `SELKIES_MICROPHONE_ENABLED`, `SELKIES_PRINTING_ENABLED` (`true\|locked` / `false\|locked`) | The server reports them `locked`; the client overwrites its own stored value with the server's. |
| **Server policy** | `SELKIES_ENABLE_CLIPBOARD`, `SELKIES_FILE_TRANSFERS` | Not client settings, so they take no `\|locked` (Selkies only knows the suffix on booleans) and need none: a client `SETTINGS` message asking for more is ignored, a clipboard write does not reach the desktop, a denied upload answers `403 uploads disabled`. |
| **Disabled, always** | `SELKIES_ENABLE_SHARING=false\|locked` | Selkies' own sharing links (the page's URL plus `#shared` or `#player2`…, no credential of their own). WaaS does not share sessions for now. |
| **Hidden** | `SELKIES_UI_SIDEBAR_SHOW_CLIPBOARD`, `…_SHOW_FILES`, `…_SHOW_AUDIO_SETTINGS` (off when the policy denies both directions of the right; playback for audio), `…_SHOW_SHARING` (always off) | The section is absent from the sidebar, not greyed. With one direction allowed the section stays. |

Not governed by WaaS, and left as the image has them: the sidebar's
video, screen, stats, shortcuts, gamepads and **apps** sections (the
last one installs applications in the session, through
`SELKIES_COMMAND_ENABLED`, on in these images), the webcam, the
fullscreen and quality controls. They are the template's to set: none of
these names is operator-owned.

## Hardening (admin's responsibility)

What WaaS guarantees: the Selkies **web client and server** obey the
owner's policy, as the table above says (locked, refused, disabled,
hidden), and the desktop is only reachable through wwt, with a WaaS
session.

What it does not: anything against the session's occupant. With
passwordless sudo they can restart Selkies with another environment,
read `PASSWORD`, or move files, clipboard content and audio with tools
of their own (anything that reaches the network). Every denial above is
soft against them. Hardening the pod is the admin's, with these levers:

- **Who gets the template.** The image's and the template's
  `allowedGroups`, and the policies' `images` list
  (`docs/governance.md`, `docs/image-catalog.md`): the first control,
  and the only one that does not depend on the image.
- **The image's own switches**, set as template `env`
  (linuxserver.io, "Security"; not verified by WaaS):
  - `DISABLE_SUDO`: removes sudo's execute permission and invalidates
    the passwordless configuration;
  - `DISABLE_TERMINALS`: disables the common terminal emulators and
    hides their menu entries;
  - `DISABLE_OPEN_TOOLS`: disables `xdg-open` and `exo-open`;
  - `HARDEN_DESKTOP`: the three above, plus defaults for
    `SELKIES_COMMAND_ENABLED`, the apps and files sidebar sections, file
    transfers and printing. It only sets the latter "unless you set them
    explicitly", and the operator does: file transfers, printing and the
    files section keep following the WorkspacePolicy.

  They narrow what the desktop offers; they are not a sandbox (the
  container still starts as root). To keep these switches in force,
  leave `env` out of the template's `overrides.allowedFields` (admins
  and template owners are not bound by that list).
- **A derived image** without sudo, or one built to run as a non-root
  user. The linuxserver.io images as published start as root (s6), so
  `runAsNonRoot` cannot simply be set on the template.
- **Network egress.** The operator stamps one NetworkPolicy on every
  workspace namespace (`waas-default-ingress`,
  `operator/internal/controller/placement.go`): ingress only from the
  Workspace CRs' namespace and the platform namespace, on the
  workspace's Service ports; and, with the
  chart's `operator.desktopEgress.enabled` (default `true`), a
  default-deny egress that allows DNS to anywhere and, with
  `allowInternet` (default `true`), `0.0.0.0/0` minus `blockedCIDRs`
  (by default the cloud metadata address and the RFC 1918 ranges). So by
  default a desktop reaches the internet, not the cluster: set
  `allowInternet: false` plus `extraAllowedCIDRs` to close the
  exfiltration path a denied download leaves open. It needs a CNI that
  enforces egress policies.

## Verified on k3d

On the dev cluster, with `lscr.io/linuxserver/webtop:ubuntu-xfce`: the
desktop renders through the portal's origin over HTTPS, the settings
above read back as described, and `make smoke` covers the protocol on
request: `WAAS_SMOKE_PROTOCOLS=vnc,kasmvnc,selkies`. Not verified: audio
and microphone end to end, printing, WebRTC (not carried), and the
image's `HARDEN_*` / `DISABLE_*` switches.

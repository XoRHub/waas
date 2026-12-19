# Selkies-only, local alpha

Set `protocols: [selkies]` on a digest-pinned WorkspaceImage, and declare
only the `selkies` entry (port 8080) in its matching Linux Pod template.
This is a distinct opt-in profile. The existing `selkies + vnc` profile
still requires the separately built managed X11 bundle.

For the X11 profile, use the `workspace` target from
`waas-workspace-images/examples/selkies-poc`, with the stock Selkies 2.3.0
bundle, bundled Xvfb, and XFCE. It is not an arbitrary LinuxServer Webtop
image. Do not copy manifests from a different catalog or pin an untrusted
image. Build/import or pull the platform-specific image first; its OCI
manifest digest is not the Docker config ID.

WaaS starts the image's bundled Xvfb and XFCE with no VNC/RFB or X11 TCP
listener. The existing TLS-pinned, authenticated gateway remains the only
browser route. The stock streamer and Xvfb share UID 1000 in the Pod's
private IPC namespace for owner-only MIT-SHM. They do not share process or
mount namespaces. The viewer's master credential and TLS private key stay
in a separate, read-only streamer mount; the desktop never mounts them.
The namespace policy admits only the WaaS API and gateway on 8080, not
guacd or another Pod. Do not weaken those boundaries to make an image boot.

The current profile is one fixed 1920x1080 display. Clipboard, transfers,
resize, additional displays, audio, and VNC fallback are unavailable on
this path. This avoids the upstream external-window-manager reset path and
makes no clipboard-policy claim for the new topology. The regular managed
profile keeps its previous settings and fallback.

On a private k3d dev cluster, the operator/core alpha and HTTPS viewer must
already be enabled. The workload still has its standard writable home PVC
and `/tmp` emptyDir; a new template is not an in-place conversion of a
running VNC workspace. Create a fresh workspace with a unique name. Use at
least the default template requests and limits; the desktop and streamer
must both fit within the selected workspace size.

## Plasma Wayland test image

The Plasma profile uses the image in [test/selkies/plasma26](../test/selkies/plasma26)
and requires both `waas.xorhub.io/selkies-nested-wayland: "true"` and
`waas.xorhub.io/selkies-plasma-desktop: "true"` on the template and its
matching image approval. Use a fresh, unique workspace display name so
the placement pattern gives it a dedicated namespace.

Build the image for the Linux architecture of your worker and verify the
imported OCI manifest digest before approving it:

```sh
ARCH=<your-architecture>
IMAGE=waas-plasma:selkies-2.3.1-$ARCH
docker buildx build --platform linux/$ARCH --provenance=false --load \
  -t "$IMAGE" test/selkies/plasma26
```

The Dockerfile extracts the SHA-256-verified Selkies bundle on the builder's
native architecture because GNU tar can fail under emulation.

For the Plasma trial, start with a 4 GiB workspace budget, including
768 MiB for the streamer, and set the trial WorkspacePolicy to admit the
requested size for the test image. A 2 GiB workspace budget is too small:
the desktop is OOM-killed at its 1,280 MiB limit and Selkies aborts with
Wayland `InvalidId` during the same restart cycle.

The Plasma streamer requests a fixed 1920×1080 framebuffer. Its native
Selkies sidebar includes the **Scale Locally** setting, which fits the image
to the window while preserving its aspect ratio. The standard WaaS session
menu provides reconnect. The H.264 profile starts at CRF 18 with congestion
control, a 20 Mbit/s ceiling, and a higher-quality refresh for still content.

For dual-screen testing, set `operator.selkiesAlpha.displayMode=dual` and
enable the viewer. Recreate a disposable Plasma workload so the streamer
receives the new display policy. Both the API and operator must run the same
revision. The native Selkies sidebar offers a second display with placement
and independent browser-driven resolution. This profile needs runtime
verification on each supported architecture before release. KWin's virtual
backend exposes two 1920×1080 outputs in an isolated container; the browser
regression must verify the actual nested KWin monitor layout, independent
resizing and removal of the secondary output before the dual profile is
promoted. The fixed profile remains the default.

The Plasma test Dockerfile builds the KWin Wayland backend with
`kwin-follow-host-outputs.patch` against Ubuntu's matching KWin source
package. The patch subscribes to output notifications from Selkies and
creates and removes a fullscreen nested output for each host monitor.
It tracks the active host mode directly to avoid a KWaylandClient crash
when a host switches back to an already advertised resolution. The
Ubuntu source tarball is extracted on the native builder before the
architecture-specific compilation, as with the Selkies bundle.
The Plasma launcher enables this behavior, including the single-output
case.

The nested compositor can also be exercised within a network-isolated
container with a two-output virtual KWin host:

```bash
WAAS_PLASMA_IMAGE="$IMAGE" WAAS_PLASMA_PLATFORM=linux/$ARCH \
bash test/selkies/plasma26/kwin-nested-output-smoke.sh
```

Run the isolated KWin prerequisite check against the built image before
the full portal test:

```bash
WAAS_PLASMA_IMAGE="$IMAGE" WAAS_PLASMA_PLATFORM=linux/$ARCH \
bash test/selkies/plasma26/kwin-output-smoke.sh
```

For registry-hosted images where components use flat repository names
such as `waas-operator`, the chart accepts `image.registry`,
`image.repositoryPrefix` and `image.tag` together. Approve the Plasma
desktop separately using the published platform manifest digest of your
image.

## Recovery after a streamer restarts

The Selkies-only controller records the first ready streamer's container
identity in the workspace's Pod-bound resolver Secret. It is not a token,
and being temporarily unready cannot erase that identity. Restarts before
the first published process are not treated as an interrupted session.

If a previously published streamer comes back with a different
container identity, the controller replaces that Pod and creates a new
Pod-specific TLS identity. The same workspace and home PVC are retained;
running applications in the old Pod do not survive. This is intentionally
not a retry of the old control-table request. The API can release the
former controller claim only after live Kubernetes evidence of a new
Pod UID. A healthy viewer should be available again once the new Pod
becomes ready; no VNC fallback is required. This recovery applies only
to the Selkies-only profile.

## Template configuration

`WorkspaceTemplate.spec.selkiesConfig` stores a flat YAML mapping of Selkies
2.3.1 settings, using upstream snake_case names (kebab-case and camelCase
aliases are accepted). In Admin → Templates → Protocols, the Selkies editor
offers Essentials, Advanced and YAML views. The API supplies the complete
pinned option catalog, including types, bounds, defaults and editability.
Omitted keys retain the managed launcher's defaults.

```yaml
selkiesConfig: |
  display_mode: dual
  video_crf: "17,5-50"
  framerate: "45,15-60"
  video_bitrate: "9000,500-18000"
  encoder: h264enc
  ui_show_sidebar: true
```

The `default,min-max` syntax sets the initial value and client range for
Selkies range options, and a single value sets only the initial value using
upstream range semantics. Boolean settings also support `true|locked` and
`false|locked`. Display mode and manual resolution overrides require the
approved Plasma profile. `display_mode: fixed` permits `manual_width` and
`manual_height`; dual mode requires the cluster's dual display policy.

The catalog in `operator/pkg/selkies/settings-2.3.1.json` is derived from
`crates/selkies/src/settings/table.rs` in Selkies 2.3.1. It records all 205
upstream options plus the WaaS display mode. Only settings supported by the
managed Selkies-only launchers can be overridden. Network listeners,
authentication, TLS, clipboard, transfers, sharing, device forwarding and
unavailable features remain managed or unavailable. The separately built
combined Selkies/VNC launcher has not been validated with this option contract.

Saving a template records the desired configuration. Reload an existing
workspace to run a new pod with the changed arguments. Both the API and the
admission webhook reject invalid, unknown and platform-owned settings.

The runtime and catalog now use Selkies 2.3.1, which adds nine options compared with 2.3.0:
`clipboard_receive`, `clipboard_send`, `file_dialogs`, `keyboard_keys_only`,
`mac_option_as_alt`, `print_queue_name`, `resize_min_short_side`,
`ui_unfocused_image`, and `video_lossless_still`. Existing setting metadata
is unchanged. The five applicable settings are configurable; clipboard
preferences and file dialogs remain managed, and printing is unavailable.
The managed `ui_unfocused_image` accepts `logo` or `none` only.

The configuration regression saved the example through the admin frontend,
reloaded it from the API, refused managed and out-of-range settings, verified
the resulting pod arguments and decoded both Full HD streams with the
configured CRF 17, 45 FPS and 9,000 kbps initial bitrate. Independent
resizing, closing/reopening the secondary and viewer-session
revocation/recovery passed in the same run.

See the [reproducible workspace example](../examples/selkies-plasma/README.md)
for the base and extension Dockerfiles, a digest-pinned template renderer,
and the disposable browser test.

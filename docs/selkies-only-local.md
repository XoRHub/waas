# Selkies-only, local alpha

Set `protocols: [selkies]` on a digest-pinned WorkspaceImage, and declare
only the `selkies` entry (port 8080) in its matching Linux Pod template.
This is a distinct opt-in profile. The existing `selkies + vnc` profile
still requires the separately built managed X11 bundle.

The compatible image is the previously built `workspace` target from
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

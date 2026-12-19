# Combined Selkies stack lab

This verification is for a disposable cluster, never a production environment.
The lab uses real operator, API, WWT, frontend, guacd and PostgreSQL services,
and a local, digest-pinned Ubuntu Noble workspace with its managed streamer.
The browser-only fixture authority in `browser-lab.sh` is not used here.

## Prepare a disposable cluster

1. Use a private, CNI-enforced cluster with a functioning dynamic storage
   class. Preload or privately mirror the built images; do not generate or
   publish release tags. Record the exact tested workspace image digest.
2. Render the WaaS chart with a dedicated platform namespace, secrets and
   webhook CA. Set `operator.selkiesAlpha.enabled` and `selkiesViewer.enabled`
   explicitly, configure separate streamer CA and viewer-key Secrets, and
   allocate streamer resources inside the workspace budget. Disable
   internet egress in the disposable workspace namespace and leave the
   default chart values unchanged for all other installs.
3. For this loopback harness, the portal origin is `https://portal.localhost`
   and the streaming zone is `stream.portal.localhost`. Use a private TLS
   reverse proxy on loopback with a certificate for both the portal and
   wildcard viewer hosts. On the portal origin route `/api` to API, `/ws`
   to WWT, and everything else to the actual portal frontend. On each
   viewer hostname route only `/selkies/` to WWT with the original Host.
   Never route `/internal` through the public host. Test the chart's actual
   Settings and CSP, not a bypassing demo page.
4. In the lab, add an enabled, exact image approval with only `selkies`
   and `vnc` and a Linux bare-Pod template with the matching image,
   a dedicated namespace pattern, VNC/5901 and Selkies/8080. For the
   harness only set Selkies as the template default, so the real portal
   chooses the route. Create the workspace via the authenticated API and
   verify that its PVC, Pod, streamer status and policy are usable.

## Fast settings check (fixture authority)

On a disposable host, set `WAAS_SELKIES_TEST_VIEWER_SETTINGS=1` when running
`test/selkies/browser-lab.sh` to exercise the exact same settings checks against
the real WWT handler and pinned streamer. The fixture uses a dummy portal
and session authority, so it does not replace the combined test below.
Its documented TCP-only mode verifies settings and control frames, not
decoded video or X11 input.

## Exercise the browser path

The test starts Chrome against the actual portal and checks decoded 1080p
H.264 from the provisioned Pod. It checks the streamer’s restricted settings,
refusal of a second display, unchanged source resolution after browser resize,
and fullscreen. With the Pod log adapter enabled, it checks that the streamer
refuses clipboard reads and writes in both directions. It then switches to the
actual guacd/VNC path, opens a fresh Selkies session and logs out through the API. It checks the original stream
closes and the new session gets a new viewer origin. Isolated K3s networking
and guest timeouts affect timings; do not use these as performance figures.

With Node/Playwright installed, run:

```bash
WAAS_STACK_WORKSPACE_ID=<disposable-workspace-uid> \
WAAS_STACK_BROWSER_CERT=/path/to/private-browser-leaf.pem \
WAAS_STACK_ADMIN_PASSWORD_FILE=/path/to/disposable-password \
WAAS_STACK_RELAY_PORT=18443 \
node test/selkies/full-stack-browser.cjs
```

Optional: set `WAAS_TEST_CHROME` and `WAAS_TEST_PLAYWRIGHT_MODULE` for preloaded
toolchains. To verify input against a known X11 program, install and launch
`display-probe.c` in the disposable desktop using its existing Xauthority,
write its output to `/tmp/stack-probe.log`, then provide
`WAAS_TEST_PROBE_NS`, `WAAS_TEST_PROBE_POD`, `WAAS_TEST_PROBE_CONTAINER`
and a lab-only kubectl wrapper in `WAAS_TEST_KUBECTL`.

## Plasma Wayland release regression

Use separate disposable workspaces with the same approved Plasma image
and template. The browser check opens real Full HD streams in parallel,
resizes the browser, verifies the stream settings, watches for drops,
and revokes and reconnects one viewer while the others stay open.
It closes the test sessions on success.

```bash
WAAS_PRIVATE_LAB=1 \
WAAS_STACK_USERNAME=qa-browser \
WAAS_STACK_WORKSPACE_IDS=<comma-separated-disposable-workspace-UIDs> \
WAAS_STACK_BROWSER_CERT=/path/to/private-browser-leaf.pem \
WAAS_STACK_ADMIN_PASSWORD_FILE=/path/to/disposable-user-password \
WAAS_STACK_SOAK_SECONDS=90 \
node test/selkies/plasma-portal.cjs
```

For longer coverage, repeat the check. A single run stays below the
30-minute viewer session expiry. Record browser outcomes, the gateway's
recheck deadline counter, and the API's Selkies access latency together.

## Exercise pause/resume and the isolated identities

Create the test workspace as `admin`, named `stack-validation`, in the private
platform namespace `waas-stack-lab`, with workload namespace
`waas-admin-stack-validation`. Use temporary lab credentials. The lifecycle
script is intentionally restricted to those names and requires explicit
selection of the disposable cluster context:

```bash
WAAS_PRIVATE_LAB=1 \
WAAS_LAB_KUBE_CONTEXT=<disposable-context> \
WAAS_STACK_WORKSPACE_ID=<disposable-workspace-uid> \
WAAS_STACK_BROWSER_CERT=/path/to/private-browser-leaf.pem \
WAAS_STACK_ADMIN_PASSWORD_FILE=/path/to/disposable-password \
bash test/selkies/full-stack-lifecycle.sh
```

In the Plasma lab, set `WAAS_LAB_PLATFORM_NAMESPACE` and
`WAAS_STACK_USERNAME` to the disposable platform namespace and test user.
`WAAS_STACK_WORKSPACE_NAME` accepts `stack-validation` or a name such as
`stack-validation-a`; the script checks that workspace's dedicated namespace
before testing its PVC and pod.

The test confirms separate hardened container identities, pause deleting the
Pod, and resume creating a different Pod from the same PVC with the saved
marker intact. The cluster ingress/egress packet checks and the rollback
checks are separate. Disable viewer and operator alpha gates only in the
disposable cluster and verify that the permitted VNC path stays intact. A
passing browser run does not by itself establish these outcomes or authorize
a release.

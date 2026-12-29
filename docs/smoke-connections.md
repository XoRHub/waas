# Per-protocol connection test (delivery gate)

`test/smoke` establishes a **real** session for each in-cluster Linux
protocol (vnc through guacd, kasmvnc through wwt's kasm reverse proxy)
through the full stack — public API, operator, placement in a
dedicated namespace, wwt, guacd, desktop image. It exists because
"the workspace is Ready" proves nothing about the
session path: a NetworkPolicy that rejects guacd, a fake
`Status.Address` or broken credentials all pass readiness and only
die at connect time — exactly the "connection closed" regression
from July 2026.

## What the test does, per protocol

1. log in on the public API (validation account);
2. pick a template: the first catalog template serving the protocol
   (preferring the template for which it's the default protocol);
3. create a workspace, wait for phase `Running` — if the
   template has a downtime cron and the workspace is born `Stopped`,
   the test does what the portal does: a `resume`, then waits;
4. `POST /connect {protocol}` then open the wwt WebSocket with the
   connection token;
5. read the guacd stream: **success on the first `sync`
   instruction** (guacd's protocol client actually reached the desktop
   and pushed a frame); failure on an `error`/`disconnect`
   instruction, or the stream closing. An open socket isn't enough:
   guacd only opens the connection to the desktop after its handshake
   with wwt. kasmvnc bypasses guacd, so its proof is the KasmVNC RFB
   banner read through wwt's `/p/kasmvnc/` WebSocket instead. selkies
   (opt-in) bypasses guacd too: its proof is the Selkies client page
   (`200`, HTML) served through wwt's `/p/selkies/` route, then its
   `/api/websockets` upgrade being accepted;
6. close the stream, connect again to the same workspace and expect a
   real session (steps 4 and 5) again. On the guacd protocols, closing the
   tunnel ends the session: the test first waits until the workspace has
   no open session (not checked, and logged, when `WAAS_SMOKE_USER` is not
   an admin). kasmvnc and selkies sessions outlive their stream, so only
   the stream is closed;
7. pause the workspace, wait for `Paused` and for its pod to be gone,
   resume it, wait for `Running`, expect a pod with another UID, then a
   real session once more. The pod part needs a kubeconfig of the
   deployment's cluster: without cluster access it is logged as not
   checked, and a kubeconfig of another cluster fails the test;
8. delete the workspace (always, even on failure).

Then come the protocol's capability checks, below.

## Capabilities: one proof each

`shared/protocol` lists what each protocol offers (clipboard, file
transfer, audio…). The `proofs` table (`test/smoke/capabilities_test.go`)
holds one entry for each capability that is not `unavailable`, one of:

- `check`: a function run against the deployment, as the
  `<protocol>-<capability>` subtest, when the protocol is under test;
- `elsewhere`: the file and name of the test that proves it, when a live
  session would prove nothing more (the portal's idle disconnect and key
  remap are vitest tests);
- `pending`: what no test proves yet, alone or next to a `check` that
  proves a part only (vnc audio). The run logs it for each protocol under
  test.

`TestEveryCapabilityHasAProof` fails on an offered capability without an
entry, on an entry for a capability no longer offered or a protocol that
does not exist, and on an `elsewhere` whose file does not contain the
test's name. It needs no cluster: `make test-go` (which clears
`WAAS_SMOKE_URL`, so it never reaches a deployment) and CI run it.

## Running it

```sh
# against the dev k3d environment (default URL and credentials):
make smoke

# against another environment:
WAAS_SMOKE_URL=https://waas.example.com \
WAAS_SMOKE_USER=validation WAAS_SMOKE_PASSWORD=... \
go test -count=1 -v ./test/smoke/
```

Variables: `WAAS_SMOKE_URL` (without it the test **skips** — `go test
./...` stays usable offline), `WAAS_SMOKE_USER`/`WAAS_SMOKE_PASSWORD`
(default dev admin/admin123), `WAAS_SMOKE_PROTOCOLS` (default
`vnc,kasmvnc` — `rdp` is windows-only in-cluster and the dev k3d has no
KubeVirt; `selkies` is opt-in, `WAAS_SMOKE_PROTOCOLS=vnc,kasmvnc,selkies`:
its dev template pulls the large linuxserver.io webtop image), `WAAS_SMOKE_READY_TIMEOUT` (default 5m),
`WAAS_SMOKE_PLATFORM_NAMESPACE` (default `waas` — see below).
The zero-orphan test (`TestZeroOrphansAfterDeletion`, same package)
needs `WAAS_SMOKE_USER` to be an **admin** account: it reads the admin
workspace and session lists.

## Two hostnames

Nothing to set: when `/connect` answers `desktopsHost` (the chart's
`desktops.host`; in dev, `make dev-deploy DEV_DESKTOPS_HOST=…`), the
kasmvnc and selkies proofs above run on that hostname, with the portal's
scheme and port, as the portal builds the URL. Before that, each of
these sessions checks the split at the ingress: its page and its wrapper
page are a `404` on the portal's hostname (the wrapper page a `200` on
the desktops'), the API is a `404` on the desktops' hostname, and the API
answers `401` to a cookie-borne request of the desktops' origin (`200`
with the portal's, the control). Without `desktopsHost` the run is the
one-hostname one (the kasmvnc and selkies connects then need the chart's
`desktops.allowSharedOrigin`, set in the dev values, or they are a `409`):
the log says so for each of these sessions, so a run
meant to prove the split can be told from one that skipped it. The rest (`/ws`, `/p/agent`) stays on
the portal's hostname in both modes.

## `vnc-audio` subtest: the PulseAudio port (4713)

A live VNC session proves nothing about the audio port: guacd
composes it separately, and a Service missing the port fails
silently (session OK, no sound). When a template exposes the audio port
(`protocols[].exposeAudioPort`, seeded in dev by `ubuntu-firefox` — a
browser also being the natural manual test: play a video), the
`vnc-audio` subtest establishes the session then verifies that
`<service>:4713` responds over TCP **from the platform namespace** — the
exact path guacd takes, default-deny NetworkPolicy included. It proves
that path only: no sound is played or heard. The probe
is an ephemeral `kubectl run` pod (busybox `nc -z`): unlike the rest of
the smoke test, this subtest needs `kubectl` in the PATH (skipped
otherwise, same as when no template exposes the port).

## `vnc-fileTransfer` subtest: the waas-agent on vnc

A vnc template may declare the waas-agent (`protocols[].agent`, seeded in
dev by `ubuntu-xfce`): its sessions then transfer files through the
sidecar, on a path the guacd stream says nothing about (wwt's `/p/agent/`
route on the ingress, the Service's `waas-files` port, the namespace
NetworkPolicy, the sidecar's credential). The `vnc-fileTransfer` subtest
establishes the session, uploads a small file
(`POST /p/agent/{session}/waas/files/upload`), finds it in the listing of
`~/Uploads` (`GET …/waas/files`), downloads it (`GET …/waas/files/download`)
and expects the same bytes. The caller's policy must grant file transfer
both ways (the dev admin's does);
skipped when no vnc template declares the agent.

## `vnc-sidecars` subtest: sidecars and init containers

A template may declare `workload.sidecars` and `workload.initContainers`.
The `vnc-sidecars` subtest picks the
first VNC template declaring both (seeded in dev by `ubuntu-sidecars`,
`hack/dev/templates-dev.yaml`), establishes the real VNC session through
guacd, then runs `kubectl exec` in the pod: the `desktop` container must
read `/shared/init-ran` (the init container ran and the shared volume is
mounted in the desktop) and the `helper` sidecar must read
`/shared/sidecar-saw-init` (it runs, mounts the volume and saw the init
marker; the check is retried for ~10 s since pod Ready does not wait for
the sidecar's copy). So a pod carrying a sidecar still serves a real
session. The seeded template runs its busybox containers as uid 65534
(the pod is `runAsNonRoot`) and keeps the desktop limits at 1.5 CPU / 3Gi
so desktop + sidecar + init fit the default user policy's aggregate
(2 CPU / 4Gi), letting plain users create it. Like
`vnc-audio` it needs `kubectl` in the PATH; it is skipped without it or
when no template has both sidecars and init containers.

## Delivery criterion

An iteration is not shippable if `make smoke` doesn't pass on
the validation environment. `make smoke` is run by hand against the
k3d dev env (`make dev-bootstrap`); CI only runs the capability table's
test. It uses exactly the browser's path (same ingress, same WebSocket),
without a browser or Selenium.

The validation environment's catalog must cover every
protocol (the test fails if a protocol has no template — this is
intentional: a catalog that loses a protocol is a regression).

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
  proves a part only (the vnc audio and clipboard, the KasmVNC checks that read a
  configuration). The run logs it for each protocol under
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
go test -count=1 -v -timeout 60m ./test/smoke/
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
workspace and session lists. So do the `vnc-*` and `kasmvnc-*` capability
subtests, which create a user and a policy; otherwise they are skipped, or
limited to what needs neither (below).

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

## `vnc-*` subtests: each policy decision, allowed and denied

Like the `kasmvnc-*` subtests below, these run as a user and under a policy
of their own, deleted at the end, and connect again after each policy
change: the gateway enforces every one of these decisions. Without an admin
account, `vnc-fileTransfer` and `vnc-audio` fall back to what the caller's
own policy allows (the round trip and the port probe, no denial, and the
log says so); the two others are skipped.

- `vnc-clipboard` (needs `kubectl`): copy alone, then paste alone. A
  granted copy goes from the desktop's X selection to a `clipboard` stream
  on the session's WebSocket, a denied one opens no such stream. A granted
  paste becomes the desktop's selection; a denied one is answered with
  `771` and leaves the selection as it was. The selection is set and read
  in the desktop container with `python3` and GTK 3, which the
  workspace images ship. wwt also tells guacd of the denial
  (`disable-copy`, `disable-paste`): the test sees the result of both, not
  which one stopped a copy.
- `vnc-fileTransfer`: upload alone, download alone, then neither, with the
  checks of `kasmvnc-fileTransfer`. A vnc template may declare the
  waas-agent (`protocols[].agent`, seeded in dev by `ubuntu-xfce`): its
  sessions transfer files through the sidecar, on a path the guacd stream
  says nothing about (wwt's `/p/agent/` route on the ingress, the Service's
  `waas-files` port, the namespace NetworkPolicy, the sidecar's
  credential). Skipped when no vnc template declares the agent.
- `vnc-uploadLimit`: the checks of `kasmvnc-uploadLimit`, on the same
  template.
- `vnc-audio` (needs `kubectl`): the PulseAudio port, then a sound with
  playback granted and with playback denied. See below.

The browser's side (its clipboard, its speakers) is not tested.

### `vnc-audio`: the PulseAudio port (4713) and the sound

A live VNC session proves nothing about the audio port: guacd
composes it separately, and a Service missing the port fails
silently (session OK, no sound). When a template exposes the audio port
(`protocols[].exposeAudioPort`, seeded in dev by `ubuntu-firefox`, a
browser also being the natural manual test: play a video), the
`vnc-audio` subtest establishes the session then verifies that
`<service>:4713` responds over TCP **from the platform namespace**: the
exact path guacd takes, default-deny NetworkPolicy included. The probe
is an ephemeral `kubectl run` pod (busybox `nc -z`). The subtest is skipped
without `kubectl` in the PATH or when no template exposes the port.

Then it plays a known sound in the desktop and looks for its samples in
the audio of the guacd stream. With playback granted they are there; with
playback denied, on the same desktop, they are not. The template must set
`enable-audio: "true"`, as `ubuntu-firefox` does: the denial then shows
that the gateway switches it off whatever the template says.

## `kasmvnc-*` subtests: each policy decision, allowed and denied

These subtests never use the caller's policy: each creates a user
(`smoke-<timestamp>`) and a policy of the same name bound to that user
alone, through the admin API, and deletes the workspace, the user and the
policy when it ends, failed or not. No existing account or policy is
modified. A run killed half-way (Ctrl-C, `go test -timeout`) leaves them
behind: delete the workspace, then the `smoke-*` user and policy. The
operator removes the user's namespace a little after the user.

Applied by the gateway, from the connecting user's policy at each
`/connect` (the test edits its policy and connects again, on the same
desktop):

- `kasmvnc-fileTransfer`: upload alone, download alone, then neither. What
  is granted works (the file uploaded comes back with the same bytes), the
  rest is a `403`, the listing included once neither is granted.
- `kasmvnc-uploadLimit`: under a 4096-byte limit, 1 KiB is stored and
  8 KiB is a `413`, with a declared length and chunked, and leaves no
  file; without the limit the same 8 KiB is stored.
- `kasmvnc-audio` (needs `kubectl`): playback alone, then the microphone
  alone. A sound played on the desktop's default output is read on the
  `/audio` WebSocket, one sent on `/mic` is recorded from the desktop's
  default input, and the direction not granted is a `403`. What the browser
  plays or captures is not tested.

Applied by the desktop's configuration, from the workspace owner's policy
when it starts: `kasmvnc-clipboard`, `kasmvnc-clipboardLimit`,
`kasmvnc-watermark` and `kasmvnc-printing` (need `kubectl` and a
kubeconfig). They share one workspace, started under a policy then paused
and resumed under its mirror image, so each decision is read allowed and
denied, and the change is seen to apply at resume. They read the options
Xvnc runs with (`/proc/<pid>/cmdline`, where `kasmvnc.yaml` and the image's
defaults end up) and the container's `KASM_SVC_PRINTER`. That proves the
decision reached Xvnc, not what Xvnc does with it: no copy, print job or
watermark is observed, which the table keeps as `pending`.

`resize` has no subtest: the KasmVNC client resizes the desktop from the
browser and no policy decides it. Check it by hand, by resizing the window
of a session.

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
the validation environment. It uses exactly the browser's path (same
ingress, same WebSocket), without a browser or Selenium.

Run it by hand against the k3d dev env (`make dev-bootstrap`). Ordinary
CI only runs the capability table's test;
`.github/workflows/smoke.yml` runs the suite on a throwaway k3d cluster,
not on every PR (the desktop images are heavy):

- by manual trigger, optionally naming the protocols:
  `gh workflow run smoke.yml --ref <branch> -f protocols=vnc,kasmvnc,selkies`;
- on a release-please PR. GitHub holds that run as `action_required`
  (the PR is opened with `GITHUB_TOKEN`): a maintainer clicks "Approve
  and run", and waits for it to pass before merging the release.

The validation environment's catalog must cover every
protocol (the test fails if a protocol has no template — this is
intentional: a catalog that loses a protocol is a regression).

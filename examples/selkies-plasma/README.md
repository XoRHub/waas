# Build a Selkies Plasma Wayland workspace

This example uses the experimental managed Selkies profile in WaaS. The
[base Dockerfile](../../test/selkies/plasma26/Dockerfile) builds Ubuntu
26.04, Plasma Wayland, a patched KWin 6.6.7 and the official Selkies 2.3.1
bundle. The bundle archive is selected for the target architecture and checked
against the corresponding published SHA256. The desktop image runs as
UID 1000, and WaaS launches its streamer separately as UID 1001.

## Build and smoke-test the base

From the WaaS repository root, choose the architecture of your Kubernetes
worker. Cross-architecture builds are supported by Docker emulation; a
native worker of that architecture is needed for full validation.

```sh
ARCH=<your-architecture>
IMAGE=waas-plasma:selkies-2.3.1-$ARCH
docker buildx build --platform linux/$ARCH --load \
  -t "$IMAGE" test/selkies/plasma26

WAAS_PLASMA_IMAGE="$IMAGE" WAAS_PLASMA_PLATFORM=linux/$ARCH \
  bash test/selkies/plasma26/kwin-nested-output-smoke.sh
```

The `Dockerfile` in this example extends the base with Mousepad, illustrating
how to add applications while preserving WaaS's desktop launcher and user
contract. Build it on the same architecture:

```sh
docker buildx build --platform linux/$ARCH --load \
  --build-arg PLASMA_IMAGE="$IMAGE" \
  -t my-plasma-workspace:$ARCH examples/selkies-plasma
```

For the fully isolated, disposable browser smoke test, install Playwright
and Chromium in your development environment, then run:

```sh
WAAS_PLASMA_IMAGE="$IMAGE" WAAS_PLASMA_PLATFORM=linux/$ARCH \
  WAAS_TEST_PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright \
  bash test/selkies/plasma26/docker-session-smoke.sh
```

The fixture opens only a random loopback port with temporary basic auth
and destroys its container on completion. It verifies two H.264 Full HD
streams, independent resize, restore, close and reopen over 90 seconds.
This fixture uses a single disposable container for the browser test; the
managed WaaS deployment below keeps the desktop and streamer isolated.

## Deploy a managed workspace

1. Run a private WaaS development installation built from this branch.
   Configure the Selkies alpha and viewer with an operator CA, viewer-key
   Secret, canonical HTTPS portal, dedicated wildcard HTTPS stream zone,
   admission and desktop egress enabled. See the [local lab guide](../../docs/selkies-only-local.md).
   The operator and API must use the same release and display policy. For
   the example's dual mode set `operator.selkiesAlpha.displayMode=dual`.
2. Push the image to a registry accessible from the worker or import it into
   the isolated node's container runtime. Get the OCI manifest digest for
   the architecture (or the multi-platform OCI index digest). The Docker
   config ID is a different object. For a pushed image, for example use
   `docker buildx imagetools inspect <published-image>` to find the digest.
3. Render the image approval and template using your qualified image digest.
   Review the JSON (also valid YAML), then apply it to your explicitly
   selected test context.

```sh
CONTEXT=<your-private-context>
PLATFORM_NAMESPACE=waas
REF=<your-registry>/<your-image>@sha256:<manifest-digest>
python3 examples/selkies-plasma/render-template.py \
  --image "$REF" --arch "$ARCH" --namespace "$PLATFORM_NAMESPACE" \
  --display-mode dual > plasma-workspace.json
kubectl --context "$CONTEXT" apply --dry-run=server -f plasma-workspace.json
kubectl --context "$CONTEXT" apply -f plasma-workspace.json
```

4. In the WaaS admin portal, grant the test user's existing WorkspacePolicy
   access to the catalog entry `selkies-plasma-example` and allow one
   workspace with at least 2 CPU, 4 GiB RAM and 1 GiB home storage. The
   operator takes the streamer allocation out of the parent budget.
5. Log in as that user, create a workspace using the example template,
   and select Connect when it is Ready. Use the native Selkies Screen
   Settings in the sidebar to add a secondary screen. The operator creates
   the workspace Pod and credential mounts; no public streamer service is
   needed.

The rendered template includes `selkiesConfig` with quality settings and
new 2.3.1 options. Admins can edit these in Templates → Protocols → Selkies
configuration. To use one fixed Full HD screen, render with
`--display-mode fixed` instead. For previously created workspaces, reload
from the portal after changing the template to apply the new configuration.

# GitHub Actions CI

GitHub is the sole and canonical repository; the GitLab pipeline has
been retired.

`.github/workflows/ci.yml` is the entry point (triggers, path filtering,
concurrency) and orchestrates five `workflow_call` reusable workflows,
one per domain, so each is reviewable on its own:

| File | Owns |
|---|---|
| `ci.yml` | `changes` (path filter), `chart-oci`, `release-please`, `promote`, `promote-chart` |
| `ci-go.yml` | `go-lint`, `go-test`, `go-generated-drift` |
| `ci-frontend.yml` | `frontend` (called as `frontend` and `frontend-next`) |
| `ci-helm.yml` | `helm-manifests` |
| `ci-security.yml` | `security` |
| `ci-images.yml` | `build-images`, `merge-manifests`, `scan-images` |

`cache-cleanup.yml` (standalone) deletes a PR's caches on close and
sweeps non-main caches idle for more than 3 days every 6 h. PR image
builds read but don't write the gha layer cache.

`smoke.yml` (standalone) runs `make smoke` on a throwaway k3d cluster,
by manual trigger and on release-please PRs (see
`docs/smoke-connections.md`).

`chart-oci`, `release-please`, `promote` and `promote-chart` stay in
`ci.yml` rather than being delegated, for two reasons:

- **`chart-oci` must not gate `release-please`** (it isn't in its
  `needs`, on purpose — a failed dev chart push shouldn't block an app
  release). A `workflow_call` job only succeeds once every job inside
  it does, so bundling `chart-oci` with `helm-manifests` in
  `ci-helm.yml` would accidentally couple their success.
- **`promote`'s cosign signature and the `release-please` → `promote`
  chaining are both file-path-sensitive.** The chaining sidesteps the
  `GITHUB_TOKEN` anti-recursion rule by staying in the same run
  (explained below); moving `promote` into a separate reusable
  workflow would also change the OIDC `job_workflow_ref` claim cosign
  records, which the `--certificate-identity-regexp` below matches
  against `ci.yml` specifically.

## Pipeline map

```
PR — selective by path (job `changes`, dorny/paths-filter); a change to
│    .github/workflows/** re-runs everything, one to .mise.toml or the
│    root Makefile every gate below but the image builds
├─ ci-go.yml
│  ├─ go-lint / go-test     DYNAMIC matrix per module, follows the real graph:
│  │                        api-server ← operator + shared ; wwt ← shared ;
│  │                        waas-agent ← shared ; operator ← shared ;
│  │                        test/smoke ← operator + shared + the test
│  │                        files its capability table names (its cluster
│  │                        tests skip themselves)
│  └─ go-generated-drift    operator/** + shared/** + crd-schemas/** + the
│                            API models and types.gen.ts — `make
│                            generate-check`: regenerating must be a no-op,
│                            new files included
├─ ci-frontend.yml          eslint + format check + typecheck + vitest, one call each for frontend/** and
│                            frontend-next/**
├─ ci-helm.yml              `make helm-check`: lint + render + helm-docs drift
│                            + helm unittest + kubeconform vs CRDs of THIS
│                            commit + operator ClusterRole vs generated RBAC
├─ ci-security.yml          gitleaks, trivy fs, hadolint, shellcheck,
│                            hack/ script self-tests (make test-scripts),
│                            govulncheck (reachable-symbol scan) — ALWAYS
└─ ci-images.yml            build-images per impacted component × {amd64, arm64},
                            push:false, local trivy scan (amd64)

push main — EVERYTHING is built (invariant: every main SHA carries the
│           complete image set, a prerequisite for promotion)
├─ same gates (ci-go/ci-frontend/ci-helm/ci-security)
├─ ci-images.yml
│  ├─ build-images           push <short-sha>-<arch>
│  ├─ merge-manifests        <short-sha> manifest list + mobile `edge` tag
│  └─ scan-images            blocking trivy on the manifest list
├─ chart-oci (in ci.yml)     OCI push of the chart, version `X.Y.Z-main.<short-sha>`
│                            (SemVer prerelease, never collides with a released X.Y.Z)
│                            + mobile `0.0.0-edge` tag on the chart OCI artifact
└─ release-please (in ci.yml)  AT THE END of the pipeline (needs on the 6 call jobs),
   │                           ONLY if this run's commit is still main's tip
   ├─ promote        (if "." release_created)          ZERO rebuild, from the
   │     TAG's commit (checkout vX.Y.Z, never this run's SHA):
   │     verify (Chart.yaml appVersion = ${TAG#v}, sources present, tags free)
   │     → retag <short-sha> ⇒ X.Y.Z → cosign keyless → mobile `latest`
   │       tag → digest table added to the Release notes
   └─ promote-chart   (if "helm/waas" release_created)  independent of promote,
         from the TAG's commit (checkout chart-X.Y.Z):
         verify (Chart.yaml version = X.Y.Z of the tag, OCI tag free)
         → helm package (no override) + OCI push + mobile `latest` tag

workflow_dispatch (`tag` / `chart_tag` inputs) — promotion REPLAY only:
└─ promote and/or promote-chart for an EXISTING release; every other job
   is skipped (no build, no `edge`, no chart-oci, no release-please)
```

`edge` vs `latest`, on both images and the chart OCI artifact: `edge` is
the mobile pointer for every green **main** build (dev clusters only,
never a deploy reference); `latest` only ever moves on an **official
release** (the `promote`/`promote-chart` jobs). The two never point at
the same digest at the same time unless a release SHA happens to be
`main`'s tip.

On the chart artifact specifically, the moving dev pointer is tagged
`0.0.0-edge`, not a bare `edge`: Helm (and kustomize's `helmCharts`,
which validates through the same Helm SDK) requires OCI tags used with
`--version` to parse as SemVer, and `edge` alone doesn't. `0.0.0-edge`
is a valid SemVer prerelease with a name that stays fixed across
`Chart.yaml` version bumps — images have no such constraint (pulled by
plain tag, no `--version`), so they keep the bare `edge` tag.

## Helm CLI: v4

CI installs Helm **v4** from `.mise.toml` via `jdx/mise-action` — the
same pin `mise install` uses locally, one source for both
(previously `azure/setup-helm` with the version duplicated in the
workflows). Chart files (`Chart.yaml`,
`values.yaml`, templates) needed no changes: Helm v2 chart APIs stay
compatible on v4. The one thing that broke moving off v3: `helm plugin
install`'s `--verify` flag and plugin-signature verification are v4-only
(`helm-unittest`'s `plugin.yaml` uses the matching `platformHooks`
schema starting at `v1.1.0`, which a v3 plugin loader rejects outright —
hence `--verify=false` on that install). `helm registry login` already
took a bare host (`ghcr.io`, no `https://`), which v4.1+ requires, so
that needed no change. One trap: GitHub runners preinstall a Helm v3,
so in jobs that don't install helm through mise the postinstall hook
would reach that v3 and die on the unknown `--verify` flag — the hook
now checks `helm version` and skips anything below v4.

## Helm chart as OCI

No dedicated Helm registry: the chart is pushed as an OCI artifact into
**ghcr.io**, the same registry as the images, under the `charts/`
subpath (`ghcr.io/<owner>/<repo>/charts/waas:<version>`). Helm (from
`.mise.toml` via `mise-action`) + `helm registry login` with
`GITHUB_TOKEN`; the extra mobile
tags (`0.0.0-edge`/`latest`) are added with `docker buildx imagetools create`
(same trick as the images), which needs a plain `docker/login-action`
login alongside the Helm one — the two CLIs keep separate credential
stores.

- job `chart-oci` (push main): `helm package --version
  X.Y.Z-main.<short-sha>`, then re-tags that push as `0.0.0-edge` — a
  SemVer-valid stand-in for the images' mobile `edge` tag (see above).
- job `promote-chart` (tag `chart-X.Y.Z`, from the `helm/waas`
  release-please package): `helm package` **without override** — the
  `Chart.yaml` of the tagged commit already carries the released
  `version: X.Y.Z`, so packaging this file as-is IS the release, not a
  rebuild. Then re-tags that push as `latest`. Independent of the app's
  `promote` job/tag.

ArgoCD continues to deploy from the Git tag (`path: helm/waas`); this
OCI chart is for external `helm pull`/`helm install --version`
consumers.

## Chart docs and unit tests (`ci-helm.yml`)

`ci-helm.yml` runs `make helm-check`, the same command as locally.

- **`helm/waas/README.md`** is generated by `helm-docs` from
  `Chart.yaml` + `values.yaml`, using `helm/waas/README.md.gotmpl` as
  the template (badges, requirements and the values table are
  auto-generated; install/upgrade/production notes stay hand-written in
  the template). `make helm-docs` regenerates it locally;
  `make helm-check` re-runs it (`helm-docs`, pinned in `.mise.toml` —
  one pin for CI and local) and fails if the committed `README.md` doesn't
  match — same drift-gate pattern as the CRDs and the generated
  TypeScript models.
- **`helm/waas/tests/*_test.yaml`** are `helm-unittest` suites. The
  plugin is installed by `.mise.toml`'s `postinstall` hook (a helm
  *plugin* has no mise registry entry, so it can't sit in `[tools]`),
  pinned there for CI and local alike; `make helm-unittest`
  runs the suites locally.
  Rule: a test **never** asserts on a `values.yaml` default or on
  `Chart.yaml`'s `version`/`appVersion` — every input a test cares
  about is set explicitly in that test's `set:` block, and the one
  place that touches the `appVersion` fallback (`waas.tag` in
  `_helpers.tpl`) is checked with a `matchRegex` that only proves
  *something* was substituted, never the literal released version.
  Otherwise a routine release-please version bump would fail unrelated
  chart tests.

## Release (release-please, SemVer, conventional commits)

- Manifest mode: `release-please-config.json` + `.release-please-manifest.json`,
  **two independent packages** (like
  `DrummyFloyd/crunchy-userinit-controller`):
  - `"."` — the app: images, the `vX.Y.Z` git tag ArgoCD tracks
    (`targetRevision`, deploys straight from git — this tag is the real
    deployable-state contract), and `Chart.yaml`'s `appVersion` (default
    image tag, bumped via `extra-files`). Only the git tag carries the
    `v`: `appVersion` and the promoted image tags are the bare `X.Y.Z`,
    which `promote` derives as `${TAG#v}`.
  - `"helm/waas"` — the chart's **own** SemVer (`Chart.yaml`'s
    `version` field, release-type `helm`), used only for the OCI chart
    artifact published for external consumers. It bumps only on commits
    touching `helm/`, independently of the app version — normal Helm
    practice, not a bug. `exclude-paths: ["helm/waas/", "frontend-next/"]`
    on the root package stops `helm/`-only changes from also cutting an app
    release, and `frontend-next/`-only ones too: that image is built on every
    main commit but `promote` never re-tags it. When `frontend-next/`
    replaces `frontend/`, undo along with this exclusion the copy step of
    `hack/vendor-icons.sh` and the two-portal loops of the Go tests
    (`phase_sync_test.go`, `meta_handler_params_test.go`).
    Component name `chart`: git tag `chart-X.Y.Z`, GitHub Release titled
    `chart: vX.Y.Z` (release-please's default `<component>: v<version>`
    titling).
  - Desktop images are out of scope (separate `waas-core-images` /
    `waas-workspace-images` repos; workspace images are versioned
    `X.Y.n` against the waas minor they target).
- **A MINOR app release wants a matching workspace-images release**,
  and that repo follows on its own. The default bootstrap catalog
  (`catalogs.waasImages`) is a constant: the unified registry
  `https://xorhub.github.io/waas-workspace-images/catalog.json`,
  published by `waas-workspace-images` (the kasm bootstrap reads the
  Kasm registry API instead). It carries every published minor's latest
  images with their `waas` range, so the chart never 404s on a new
  minor; until that repo's `images.yaml` `release:` moves to `X.Y` the
  picker simply keeps offering the previous minor's images. (On a chart
  older than the newest image minor, the picker's default row is that
  newest version, flagged incompatible: see docs/image-catalog.md.) Its
  `release-sync.yml` watches this repo's `appVersion` daily and opens
  the bump PR itself — merging that PR is the only manual step, and it
  is in the other repo, not here. Nothing on this side waits for it:
  the `promote` job only emits a warning when the registry is
  unreachable or has no `>=X.Y` version yet. A patch release changes
  nothing.
- Each package gets its own release PR (`separate-pull-requests: true`).
  The app's release PR bumps `CHANGELOG.md` and `helm/waas/Chart.yaml`'s
  `appVersion` (`x-release-please-start-version`/`end` marker scoped to
  that one line; `appVersion` stays the bare `X.Y.Z` — the `v` lives on
  the git tag only). The chart's release PR bumps its own
  `CHANGELOG.md` and `Chart.yaml`'s `version` field natively (helm
  strategy) — comments and the `appVersion` line are untouched.
- **Procedure, for either release PR: "Approve and run" the `smoke` run,
  wait for it to be green, then merge.** `always-update` refreshes the
  release PR on pushes to main, and each new head needs a fresh approval.
  The subsequent main run rebuilds/scans the merged SHA, creates that
  package's tag + Release, then runs the matching promotion job.
- **Only the run for main's tip runs release-please.** release-please
  decides from main's *current* head (API), not from the run's
  `GITHUB_SHA`; main runs are long and never cancelled while running,
  so a run that main has moved past would otherwise cut the release for
  a commit it never checked out (that happened: v0.6.0 was tagged by an
  older commit's run, its `promote` failed on `appVersion`, and the
  release commit's own run saw "release exists" and promoted nothing;
  the same race made a `promote-chart` package a stale `Chart.yaml` and
  overwrite the published 0.5.0 chart). A stale run now skips
  release-please with a notice; the tip's run cuts the release once it
  is green — a red tip only delays the release to the next green tip,
  it never loses it.
- **Promotion works from the release tag's commit, never from the
  run's checkout**: both `promote` and `promote-chart` check out the
  tag release-please just created (or the dispatch input, below),
  derive the `<short-sha>` source and the cosign `revision=` from that
  commit, and assert `Chart.yaml` (`appVersion` / `version`) against
  the tag. Main runs are serialized by the concurrency group and never
  cancelled while running, but GitHub keeps a single *pending* run per
  group: a newer main push replaces a run still waiting, and that
  commit's `<short-sha>` images are then never built. If the tip's run
  later tags such a commit, `promote` fails loudly on "source missing"
  instead of promoting the wrong thing — and a replay alone would fail
  forever. Recovery: re-run the cancelled CI run of the tagged commit
  (`gh run rerun <run-id>` — it rebuilds/pushes `<short-sha>`, and its
  release-please self-skips as non-tip), then dispatch the replay
  below. The tip gate is not a lock either: a release PR merging in the
  seconds between the gate and release-please's own API call still tags
  a commit whose run is only queued — same failure; once that queued
  run is green, the replay alone suffices. The replay dispatched from
  another branch is a no-op: both promotion jobs only run on `main`, so
  a modified `promote` cannot be dispatched with write permissions.
- **No PAT / GitHub App**: tags created with `GITHUB_TOKEN` trigger no
  workflow (GitHub anti-loop) — this is intentional. Promotion is
  chained in the SAME run via the `release_created` /
  `chart_release_created` outputs. A PAT would only be needed to
  re-trigger a separate `on: push: tags` workflow.
- **Replaying a promotion** (failed after the tag was cut, or never ran):
  `gh workflow run ci.yml -f tag=v0.6.0 -f chart_tag=chart-0.6.0` —
  either input alone works; the replay must target `main` (the
  default `--ref`). Only the matching promotion job(s) run; the tag's
  GitHub Release must exist. `promote` is idempotent: it tolerates a
  release image tag that already exists **if the digest is identical**,
  refuses otherwise (immutability), and leaves the Release notes alone
  when they already carry the `## Images` digest table. Either job
  treats only a registry "not found" as a free tag — any other probe
  failure (ghcr outage, auth) aborts rather than overwrite.
  `promote-chart` refuses whenever `charts/waas:X.Y.Z` already exists
  (`helm package` is not byte-reproducible, so "identical" cannot be
  checked): to replay a version that was pushed wrong, delete that ghcr
  tag by hand first. Replaying an old release also moves `latest` back
  to it; a replay has its own concurrency group, so it may run alongside
  a main run. Replaying a tag cut before the `kasmvnc-sidecar` → `waas-agent`
  rename fails: no `waas-agent` image exists for it.

## Multi-arch: QEMU vs native runners

Repository variable `WAAS_BUILD_STRATEGY` (Settings → Variables):

| value | arm64 leg |
|---|---|
| `native` | `ubuntu-24.04-arm` (free for public repos) |
| other / absent | `ubuntu-latest` + QEMU (default) |

The amd64 leg is always native. The repository is public, so the native
arm64 runners are free: set the variable to `native` to use them.

## Cosign signing

Signatures are **keyless OIDC** (Fulcio/Rekor, `id-token: write`).
Verification:

```sh
cosign verify \
  --certificate-identity-regexp 'https://github.com/<owner>/<repo>/\.github/workflows/ci\.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  <image>@<digest>
```

There is no signing secret to rotate, but the repo's identity is recorded
in the public Rekor log, and a cluster policy-controller must verify the
**certificate identity**.

## Per-component coverage (Codecov)

`ci-go.yml`'s `go-test` job (one flag per Go module: `operator`,
`api-server`, `wwt`, `waas-agent`, `shared`) and `ci-frontend.yml`'s `frontend` job
(one flag per portal folder: `frontend`, `frontend-next`)
each upload their existing coverage output (`coverage.out` / vitest's
`lcov` reporter) to Codecov via `codecov/codecov-action`, tagged with
a `flags:` matching the module/component name. `codecov.yml` at the repo
root declares those flags with `carryforward: true` — required because
this pipeline only tests the modules a commit actually touched (the
`changes` job): without carryforward, an untouched component's coverage
would read as 0%/missing on every PR that doesn't happen to touch it.
Codecov posts its own PR comment (`comment.layout` in `codecov.yml`)
breaking coverage down by flag, and the root `README.md` embeds one
badge per component (`?flag=<name>` on the badge URL).

What actually **blocks** a merge, and what only informs:

| Gate | Where | Blocking |
|---|---|---|
| per-package floors (`internal/handler:75`, `internal/repository:75`, `internal/service:78`, `pkg/policy:94`) | `hack/ci/coverage-ratchet.sh`, called by `ci-go.yml` | **yes** — raise them as coverage grows, never lower them |
| project status, `target: auto` within `threshold: 1%` | `codecov.yml` | **yes**, but loosely: api-server's ~3 700 statements make that band worth ~50 entirely uncovered new lines |
| patch status (the diff's own new lines) | `codecov.yml`, `informational: true` | no — it reports a number, it never fails the PR |

The patch status was `off` until the frontend climbed out of the range
where every PR would have shown red; informational is what puts the
number back in front of a reviewer without training them to ignore a
failing check.

Upload uses `use_oidc: true` (`permissions: id-token: write`, passed
through the `go`/`frontend` reusable-workflow calls in `ci.yml` — GitHub
only lets a reusable workflow **keep or reduce** permissions from its
caller, never elevate them, so both the caller job and the callee job
need the grant) instead of a stored `CODECOV_TOKEN`: same posture as the
`promote` job's keyless cosign, and it keeps working for fork PRs, where
repo secrets aren't available.

**Manual one-time setup this doc can't cover**: the repo must be added
on [codecov.io](https://about.codecov.io/) (sign in with GitHub) before
uploads/badges work — that's an external account action, not a config
file.

## Renovate pinning

Actions pinned by commit SHA (`helpers:pinGitHubActionDigests`),
`docker run` images in workflows and the root Makefile are digest-pinned
and covered by a regex customManager (gitleaks, kubeconform, hadolint). Toolchain versions (go, node, helm,
golangci-lint, k3d, helm-docs, uv) live in `.mise.toml` only — CI
installs from it via `jdx/mise-action`, so the formerly manual bumps
(`version:` of golangci-lint-action and setup-helm, `node-version`)
no longer exist as separate pins — and Renovate's built-in `mise`
manager (enabled by default, resolves mise-registry short names) bumps
them there. The one pin that manager can't see is the `helm-unittest`
helm *plugin*, installed by `.mise.toml`'s postinstall hook: a regex
customManager in `renovate.json` covers it (github-releases
datasource).

## Accepted gaps

- **smoke-connections** (k3d + real guacd sessions): too heavy to run on
  every PR. `smoke.yml` covers releases and manual runs, and nothing
  makes it a required check.
- PR images **not pushed** (fork PR tokens cannot write to ghcr); the PR
  scan runs on the locally loaded image (amd64).
- `merge-manifests` waits for ALL build pairs (GitHub does not do
  `needs` per matrix leg).

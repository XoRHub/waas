# Contributing to WaaS

Thanks for contributing! This file covers the workflow; the technical
references live next to the code and are linked from here rather than
duplicated.

## Dev environment

Follow the [Quickstart in the README](README.md#quickstart-local-dev).
Toolchain versions are pinned in [`.mise.toml`](.mise.toml) (`mise install`
sets everything up) — CI installs from the same file (`jdx/mise-action`),
so local and CI can't drift.

## Before opening a PR

One command runs the main local gates (details:
[docs/ci-github.md](docs/ci-github.md)). CI blocks on more than this: the
api-server postgres leg, the Helm gates, govulncheck and the security and
image scans are not part of it.

```sh
make check                       # lint + test (-race, incl. operator envtest) + generated-code drift, Go AND frontend
```

Granular targets when iterating on one side only:

```sh
make test-go / test-frontend     # unit tests with -race / vitest (make test = both + test-scripts)
make test-scripts                # self-tests of hack/audit-orphans.sh, of generate-check's snapshot and of the dev targets' k3d context (no cluster)
make test-envtest                # operator envtest suite (real apiserver+etcd)
make test-go-pg                  # api-server postgres leg (throwaway container, needs docker)
make lint-go / lint-frontend     # golangci-lint (incl. test/smoke) / eslint + prettier check + tsc
make format                      # rewrite: prettier + the Go formatters
make vulncheck-go                # govulncheck on every Go module (needs network)
make generate-check              # regenerate CRDs/RBAC/docs/types, fail on drift
make helm-check                  # if the chart changed: every ci-helm.yml gate
make coverage                    # local coverage reports, same flags as CI/Codecov
```

The testing strategy (which tier a new test belongs to, and how to run
envtest and the smoke suite) is described in
[docs/testing.md](docs/testing.md).

## Commits

[Conventional Commits](https://www.conventionalcommits.org/), enforced
by release-please for versioning: `<type>(<scope>): <description>`, or
`<type>: <description>` when no scope fits. Types in use: `feat`, `fix`,
`docs`, `refactor`, `chore`, `ci`, `style`, `test`. Scopes in use:
`operator`, `api-server`, `wwt`, `frontend`, `frontend-next`, `helm`,
`shared`, `deps`. Breaking changes take a `!`.

Real examples from the history:

```
feat(frontend): visual template picker with vendored icons
fix(operator): avoid gofmt doc-comment quote mangling in a CEL rule
ci: split release-please into app and chart packages
refactor!: split waas-images/ out into its own repository
```

Keep commits **atomic**: one logical change per commit, never a commit
that doesn't build or pass tests on its own.

### Developer Certificate of Origin

By contributing you certify the [DCO](https://developercertificate.org/):
you wrote the change or have the right to submit it under Apache-2.0.
Sign off every commit with `git commit -s`, which appends:

```
Signed-off-by: Your Name <you@example.com>
```

## Pull requests

- Branch from `main`.
- CI must be green — the pipeline and its blocking gates (lint, tests,
  generated-code drift, security scans) are documented in
  [docs/ci-github.md](docs/ci-github.md).
- If your change affects the README, this file, `AGENTS.md`, an ADR, a
  contributor doc (`docs/ci-github.md`, `docs/testing.md`,
  `docs/smoke-connections.md`, `docs/frontend-capabilities.md`) or a
  generated doc, update it in the same PR.
- If your change affects what users or admins see (behavior,
  configuration, CRD fields, REST/portal behavior), document it in a
  paired PR on [`XoRHub/website`](https://github.com/XoRHub/website)
  (`docs/`) and link the two PRs with a `Related:` line.

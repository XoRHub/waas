# AGENTS.md — working on WaaS as a coding agent

Monorepo: `operator/` (Go, controller-runtime), `api-server/` (Go, chi),
`wwt/` (Go websocket proxy), `waas-agent/` (Go, workspace
sidecar: file transfer and audio, injected on kasmvnc workloads and,
files only, on the vnc ones whose template declares it),
`frontend/` (React 19 + Vite), `frontend-next/` (a copy of it built as a
separate image, never released; `frontend/` only takes security and
blocking fixes, applied to both), `shared/` (Go), `helm/waas/` (single chart). Architecture overview: [README](README.md).

## Hard boundaries — never cross these

- **Operator**: talks to the Kubernetes API only. Never touches the database.
- **API Server**: never creates pods/VMs directly — always through the
  `Workspace`/`WorkspaceTemplate` CRDs.
- **Frontend**: only ever talks to the API Server, never the K8s API.
- **guacd**: ClusterIP only, never exposed outside the cluster; `wwt`
  validates the JWT **before** opening any TCP connection to it.
- **waas-agent**: reached only through `wwt`, which validates the JWT
  and the policy grant before relaying; never exposed on its own.
- **Audit logs**: append-only.

A change that needs to cross one of these boundaries is an architecture
change — stop and ask, don't route around it.

## Generated code — regenerate, never hand-edit

CRDs/RBAC/deepcopy (`operator/`, `helm/waas/crds/`),
`frontend/src/types.gen.ts`, `frontend-next/src/types.gen.ts`,
`operator/docs/guacd-parameters.md` and `crd-schemas/` are generated.
CI fails on drift. After touching their sources:

```sh
make generate manifests docs-params generate-types crd-schemas
```

## Commits

Conventional Commits, atomic (one logical change, never a broken
commit): `<type>(<scope>): <description>` — types `feat` `fix` `docs`
`refactor` `chore` `ci` `style` `test`; scopes `operator` `api-server`
`wwt` `frontend` `frontend-next` `helm` `shared` `deps` (omit when none
fits); `!` for breaking.
Real examples:

```
fix(operator): avoid gofmt doc-comment quote mangling in a CEL rule
ci: split release-please into app and chart packages
refactor!: split waas-images/ out into its own repository
```

## Code style (as practiced in this repo)

- Comments state a non-obvious **why** or a constraint the code can't
  show — not what the next line does. Match the density of the
  surrounding file.
- No premature abstraction: small targeted patches over rewrites;
  a helper is extracted when a second caller exists, not before.
- Docs are updated alongside the change that makes them stale. A change
  to user-visible behavior, configuration, CRD fields or REST/portal
  behavior is documented in a paired PR on `XoRHub/website`; the two PRs
  link each other with a `Related:` line. A change to the README,
  contributor docs, generated docs, an ADR, `AGENTS.md` or `CONTRIBUTING.md`
  stays in the same PR.
- A code comment does not cite a documentation file path of this repo for
  user documentation: it explains the why in prose, or names the website
  page in words. A URL appears only where the text is shown to users,
  such as a CRD field description or a runtime message.

## References (don't duplicate, read when relevant)

| Topic | Where |
|---|---|
| Toolchain versions (single source — CI installs from it via mise-action) | `.mise.toml` |
| CI pipeline, gates, release-by-promotion | `docs/ci-github.md` |
| Test tiers: unit / envtest / smoke, what belongs where | `docs/testing.md` |
| Architecture decisions already made | `docs/adr/` |
| Contributor workflow, DCO | `CONTRIBUTING.md` |
| User/admin documentation (install, configuration, concepts, guides, troubleshooting) | lives only in the `XoRHub/website` repo (`docs/`), published at https://xorhub.github.io/website/ |

## Definition of done

Before reporting a task finished, run the main local gates: `make check`
(Go + frontend lint/format/typecheck/tests + generated-code drift;
granular: `test-go`/`test-frontend`, `lint-go`/`lint-frontend`,
`format`, `generate-check`); for the chart: `make helm-check`
(every ci-helm.yml gate — needs docker and network).
CI blocks on more than these gates (see CONTRIBUTING.md).
For behavior changes, verify on the k3d dev env (`make dev-bootstrap`,
then `make dev-reload` as inner loop; `make smoke` gates real sessions).

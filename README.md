# WaaS — Kubernetes-native Workspace-as-a-Service

<details>
<summary><strong>AI Disclosure</strong></summary>

This project originated from an old MVP that I built manually around 2–3 years ago, using a full TypeScript stack (backend and React frontend). Since then, the specifications were significantly reworked in preparation for a migration toward a Kubernetes-native operator architecture. The project was eventually shelved and forgotten.

It has now been brought back as a **spec-driven "vibe coding" experiment** to evaluate the capabilities of Fables and AI-assisted development from scratch, based on a strong set of architectural and technical specifications.

Regarding the AI-assisted development process, AI-generated code is **not merged blindly**. We review and test as much of the generated code as possible, frequently refactor or rewrite it, and run regular audits every few implemented features or fixes. The goal is to keep technical debt under control, maintain code quality, and avoid architectural inconsistencies or AI-generated nonsense.

I'm also the **first user** of this project in production on my own Kubernetes stack. Because I'll be relying on it myself, I have a strong incentive to keep the project as clean, maintainable, secure, and reliable as possible. Every feature added today is something I'll eventually have to operate and maintain myself.

That said, I didn't need AI to write bad code in the past either. 😄

</details>

Coverage:

operator: [![operator](https://codecov.io/github/XoRHub/waas/graph/badge.svg?flag=operator)](https://codecov.io/github/XoRHub/waas/tree/main/operator)
api-server: [![api-server](https://codecov.io/github/XoRHub/waas/graph/badge.svg?flag=api-server)](https://codecov.io/github/XoRHub/waas/tree/main/api-server)
wwt: [![wwt](https://codecov.io/github/XoRHub/waas/graph/badge.svg?flag=wwt)](https://codecov.io/github/XoRHub/waas/tree/main/wwt)
waas-agent: [![waas-agent](https://codecov.io/github/XoRHub/waas/graph/badge.svg?flag=waas-agent)](https://codecov.io/github/XoRHub/waas/tree/main/waas-agent)
frontend: [![frontend](https://codecov.io/github/XoRHub/waas/graph/badge.svg?flag=frontend)](https://codecov.io/github/XoRHub/waas/tree/main/frontend)

Open-source, Kubernetes-native Workspace-as-a-Service. `helm install` it on any cluster
(the only prerequisite is cert-manager) and give people a full remote desktop — Linux
(VNC) or Windows (RDP via KubeVirt, auto-detected) — accessible from any browser. Install and upgrade: see the
[documentation](https://xorhub.github.io/website/installation/); chart values reference:
[helm/waas/README.md](helm/waas/README.md).

**Workspaces as code, GitOps-first:** a workspace is a Kubernetes resource
(`Workspace` / `WorkspaceTemplate` CRDs), created via `kubectl apply`, ArgoCD or Flux
like anything else in the cluster.

## Architecture

```
Browser ── HTTPS/WSS ──> API Server (chi) ──> PostgreSQL (users, quotas, sessions, audit)
                              │
                              ├──> Kubernetes API ──> Operator ──> Pod (Linux, VNC) / VM via KubeVirt (Windows, RDP)
                              │
                              └──> WebSocket Proxy (wwt) ──validates JWT first──> guacd (ClusterIP only) ──> pod/VM
```

| Component       | Path               | Role                                                                                                                                                                                      |
| --------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator        | `operator/`        | Reconciles `Workspace`/`WorkspaceTemplate` CRDs into pods/PVCs (Linux) or KubeVirt VMs (Windows). K8s API only — never touches the DB.                                                    |
| API Server      | `api-server/`      | REST API, auth (local + OIDC), RBAC, business logic. Creates CRDs via the K8s API — never pods directly.                                                                                  |
| WebSocket Proxy | `wwt/`             | Validates the JWT **before** opening any TCP connection to guacd.                                                                                                                         |
| waas-agent | `waas-agent/` | Sidecar of KasmVNC workspaces: policy-gated file transfer over the session home and audio (playback, microphone) through its own PulseAudio, reached only through `wwt` (ADR 0003, 0004). Also the file transfer of the vnc linux desktops whose template declares it (ADR 0005). |
| Frontend        | `frontend/`        | React 19 admin dashboard + user portal. Only ever talks to the API Server.                                                                                                                |
| Frontend (next) | `frontend-next/`   | Portal redesign: starts as a copy of `frontend/`, built as a separate image, never released; runs only through the `frontend.image` chart value.                                           |
| Shared          | `shared/`          | JWT claims & auth primitives shared by API Server and proxy; the waas-agent contract shared with the operator.                                                                       |
| Helm chart      | `helm/waas/`       | Single-chart install: operator, API server, proxy, frontend, guacd, PostgreSQL — see [helm/waas/README.md](helm/waas/README.md).                                                          |

Hard boundaries (non-negotiable):

- Operator: K8s API only, never DB access.
- API Server: never creates pods/VMs directly — always through CRDs.
- Frontend: never calls the K8s API directly.
- guacd: ClusterIP only, never exposed outside the cluster; the proxy validates the JWT before connecting.
- Audit logs are append-only.

## Quickstart (local dev)

```sh
mise install            # every pinned tool (Go, Node, Helm, …) — the exact versions CI installs
make build check        # build all Go modules + every local CI gate (Go and frontend)
make generate manifests # operator codegen (CRDs, RBAC, deepcopy)
make frontend-build

# Run the API server against SQLite (dev only) without a cluster:
cd api-server && WAAS_DEV=true go run ./cmd/api-server
```

Local cluster (k3d): `make dev-bootstrap` — creates the `waas-dev` cluster with
cert-manager, builds and imports the service images, deploys the chart and
seeds the dev catalog; the URL and credentials are printed at the end. Every
`dev-*` target names the `k3d-waas-dev` kube context, whatever the current
one is; `make crds-apply` alone is the exception and follows the current
context. The
desktops are pulled from the published registry, so no checkout of
[waas-workspace-images](https://github.com/XoRHub/waas-workspace-images) is
needed — only `LOCAL_IMAGES="<variant>…"` iteration needs one as a sibling
(`WAAS_WORKSPACE_IMAGES_DIR` overrides the path). After code changes:
`make dev-reload` (services/frontend) or `make dev-reload-all` (also rebuilds
`LOCAL_IMAGES`). `make dev-deploy DEV_DESKTOPS_HOST=desktops.waas.127.0.0.1.nip.io`
serves the KasmVNC and Selkies pages on a second hostname (the chart's
`desktops.host`; the default, empty, keeps one hostname, which
`hack/dev/values-dev.yaml` accepts for these pages with
`desktops.allowSharedOrigin`; over HTTPS open that name once to accept its certificate). `make dev-down` tears it down, `make smoke` validates real
per-protocol sessions. A cluster created before the `v1alpha1` → `v1alpha2`
API change needs `make dev-reset dev-bootstrap`: its CRDs record
`storedVersions: [v1alpha1]` and cannot be replaced in place, so the CRD apply
of `dev-deploy` fails on them. The dev templates (`hack/dev/templates-dev.yaml`)
are re-applied by `make dev-load-images`, as an update on an existing cluster:
the home-claim update rules
([volumes](https://xorhub.github.io/website/concepts/volumes)) apply to them, so
a seed edit that changes a storage class or shrinks a home size is refused
until that template is deleted (`kubectl --context k3d-waas-dev -n waas delete
workspacetemplate <name>`, workspaces keep their volumes) and the target re-run. The seeds as
shipped apply as is on a cluster seeded before the `spec.homeVolume` block.

## CI/CD

GitHub Actions pipeline (`.github/workflows/ci.yml`): selective per-component
builds on PRs, native amd64/arm64 image builds merged into multi-arch
manifest lists, blocking security gates (gitleaks, Trivy), and releases by
**promotion** — a `vX.Y.Z` git tag re-tags and cosign-signs the exact
digests a green `main` pipeline already tested and scanned. ArgoCD deploys
the git tag (path `helm/waas`). Pipeline map, release procedure, chart OCI
publishing and signature verification: see
[docs/ci-github.md](docs/ci-github.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — dev environment, pre-PR checks,
commit conventions. AI coding agents: start with [AGENTS.md](AGENTS.md).

## License

Apache-2.0 — community edition, free forever.

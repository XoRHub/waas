# Testing strategy

The platform's tests are organized in three tiers. Each tier exists
because the one below it **cannot** see a class of bugs — not because
more layers are better. Before writing a test, pick the lowest tier
that can actually catch the failure you care about.

| Tier | Harness | What only it can catch | Where |
|---|---|---|---|
| Unit / component | fake client, sqlite, `httptest` | logic: reconcile decisions, policy math, handler contracts | `internal/**/*_test.go` in every module |
| Integration | envtest (real apiserver + etcd), PostgreSQL service container | the **contracts of the real backends**: CRD schema/CEL, admission through the apiserver, SQL dialect divergence | `operator/test/envtest/`, `api-server/internal/repository/` |
| End-to-end | k3d cluster, deployed images | the assembled system: GC cascades, RBAC, webhook certs, networking | `test/smoke/` |

## Tier 1 — unit and component tests

The bulk of the tests, and the only tier that runs on a bare
`go test ./...` / `npm test` with no toolchain downloads.

- **Operator**: reconciler and webhook logic against
  `fake.NewClientBuilder`. Right for "given this Workspace, the built
  Deployment looks like X" — wrong for anything involving schema
  validation or admission wiring (the fake client applies neither).
- **api-server**: handlers exercised **through the real router**
  (`internal/server/*_test.go`) against sqlite and a fake kube client —
  status codes, payload contracts, RBAC and ownership scoping. OIDC is
  tested against a stub IdP (`stubIdP`), never by mocking the client.
- **Frontend**: vitest + testing-library.

**Golden tests** (`operator/internal/controller/golden_test.go`, webhook
rejection messages in `operator/internal/webhook/v1alpha2/`) freeze what
the operator produces per protocol shape in `testdata/golden/*.json`.
They are updated deliberately — `UPDATE_GOLDEN=1 go test ./...`, then the
fixture diff is reviewed as the change itself, one change at a time.

**Driver conformance** (`operator/internal/protocol/protocoltest`): every
operator protocol driver (`operator/internal/protocol/kasmvnc`,
`.../guacd`) runs `protocoltest.Conformance` from its own tests — a
deterministic contribution that leaves its input alone, env within
`ManagedEnv`, Service port and generated-credential rules, no policy
read without `NeedsPolicy`. A new driver starts there.

**Metrics**: every business gauge/counter has a test riding the real
code path (a blocked clipboard stream, a swept session, a janitor
reclaim…), using `prometheus/testutil` **deltas**: the metrics are
process-global, so tests never assert absolute values except where they
own the whole state (`*/metrics_test.go` in each module,
`wwt/internal/guac/clipboard_metrics_test.go`).

## Tier 2a — envtest (operator)

`operator/test/envtest/` starts a real kube-apiserver + etcd
(controller-runtime envtest) and runs the exact wiring of
`cmd/main.go`: both validating webhooks, the workspace reconciler and
the namespace janitor.
The manager runs with the generated ClusterRole
(`operator/config/rbac/role.yaml`, the one the chart's is checked
against) and nothing more: a call that role does not cover fails here,
for the paths the suite walks.

It exists for the four things nothing else evaluates:

1. **CRD schema as committed** (`crd_validation_test.go`) — the CEL
   one-of on WorkspaceImage, every enum, required fields, defaults.
   This is a *behavioral* drift check on `config/crd/bases`: the CI
   drift job proves the YAML is regenerated, this proves the YAML
   *does* what the markers promise.
2. **Admission end-to-end** (`webhook_admission_test.go`) — the request
   travels client → apiserver → ValidatingWebhookConfiguration →
   webhook server. One accept and representative rejects per webhook;
   the full validation matrix stays in `internal/webhook` unit tests.
3. **Finalizer lifecycle** (`finalizer_lifecycle_test.go`) — real
   deletionTimestamp semantics with the reconciler running, including
   the data-safety default (home PVC detached and labeled retained,
   never deleted implicitly).
4. **Deleted-user namespace cleanup** (`deleted_owner_test.go`) — the
   janitor's marker polling and namespace deletion under the generated
   role.

**Known limits — do not test these here:**

- envtest has **no kube-controller-manager**: ownerReference garbage
  collection never runs, namespace deletion never completes. Assert
  that ownerRefs are *set*; the cascade belongs to the smoke test.
- envtest has no scheduler and no kubelet: pods never run, PVCs stay
  Pending. Readiness-dependent behavior is unit-tested with injected
  probes instead.

Run it with `make test-envtest` (wraps `make -C operator test-envtest`;
first run downloads the control-plane binaries via `setup-envtest`, pins
live in `operator/Makefile`). Without `KUBEBUILDER_ASSETS` the suite
skips itself, so plain `go test ./...` stays fast. `make check` chains
it; in CI the operator leg of `go-test` exports `KUBEBUILDER_ASSETS`,
which makes the ordinary `go test ./...` include the suite. Both also
set `WAAS_REQUIRE_ENVTEST=1`: the suite then fails instead of skipping
when the control plane could not be installed.

## Tier 2b — dual-backend repository suites (api-server)

`api-server/internal/repository/` runs every suite against **both**
storage backends via `forEachBackend`: sqlite always, PostgreSQL when
`WAAS_TEST_PG_URL` is set (one throwaway database per suite). The
dual-backend divergences are exactly where past bugs lived — RFC3339
timestamp scanners, JSON columns, NULL handling. A repository test that
only runs on sqlite proves nothing about production.

Locally, `make test-go-pg` runs the whole api-server module against a
throwaway postgres container (same pinned image as CI) and tears it
down. By hand:

```sh
docker run -d --rm -e POSTGRES_PASSWORD=pg -p 5432:5432 postgres:18-alpine
WAAS_TEST_PG_URL="postgres://postgres:pg@localhost:5432/postgres" \
  go test ./internal/repository/ -count=1 -race
```

In CI the `go-test` job provides a postgres service container and sets
the URL for the api-server leg.

## Tier 3 — smoke tests

`test/smoke/` runs against a k3d cluster with the real images: the GC
cascade, RBAC as deployed, webhook certificates, wwt connectivity. See
`docs/smoke-connections.md`.
What a protocol must prove to leave "experimental": ADR 0009
(`docs/adr/0009-protocol-graduation.md`).

**Capability table** (`TestEveryCapabilityHasAProof`,
`test/smoke/capabilities_test.go`): the one test of the package that
needs no cluster, so CI runs it. Every capability `shared/protocol` says
a protocol offers must name its smoke check, the test that proves it
elsewhere, or what is still pending.

**Capability table** (`TestEveryCapabilityHasAProof`,
`test/smoke/capabilities_test.go`): the one test of the package that
needs no cluster, so CI runs it. Every capability `shared/protocol` says
a protocol offers must name its smoke check, the test that proves it
elsewhere, or what is still pending.

**Zero-orphan gate** (`TestZeroOrphansAfterDeletion`,
`test/smoke/orphans_test.go`): per protocol under test, creates a real
workspace through the API, deletes it (home volume included) and asserts
nothing it owned survives, neither in the cluster (every type of the
operator's managed-types inventory, so a reconciler creating a new type
without registering it fails here) nor in the database (no open session
row, checked through `GET /api/v1/sessions`). When the workspace was
alone in a `DeleteWhenEmpty` namespace, it also asserts that namespace
goes away. It skips itself without `WAAS_SMOKE_URL` or without cluster
access.

## Guard rails

- **Coverage ratchet**: `hack/ci/coverage-ratchet.sh` fails CI when
  per-package coverage drops below the floor (api-server: handler ≥ 75 %,
  repository ≥ 75 %, service ≥ 78 %, measured 77 % / 81 % / 86 % when set;
  operator: `pkg/policy` ≥ 94 %, measured 96 %).
  Raise the floors as coverage grows; never lower them.
- **Registry + exhaustiveness tests**: enumerations that exist in two
  representations (Go registry vs CRD enum, API model vs generated TS)
  are guarded by sync tests (`pkg/params/protocols_sync_test.go`,
  `internal/model/omitempty_guard_test.go`) so additions cannot drift.
- **Generated-artifact drift**: CI regenerates code, CRDs, docs and TS
  types and fails on any diff (`go-generated-drift` job).
- `-race` everywhere: every Go test invocation in CI runs with the race
  detector.

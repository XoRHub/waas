# WaaS — root Makefile. Each component keeps its own Makefile; this one fans out.

GO_MODULES := shared operator api-server wwt waas-agent
# test/smoke builds nothing: linted, and tested for what needs no cluster
# (the rest skips itself without WAAS_SMOKE_URL, which test-go clears) —
# same split as ci.yml's change-scope plan.
GO_LINT_MODULES := $(GO_MODULES) test/smoke

# --- local k3d dev environment -------------------------------------------
CLUSTER_NAME     := waas-dev
# Every dev-* target names the k3d context instead of following the
# current one: k3d only switches the kubeconfig when it CREATES the
# cluster, so later the current context can be any other cluster.
DEV_CONTEXT      := k3d-$(CLUSTER_NAME)
DEV_KUBECTL      := kubectl --context $(DEV_CONTEXT)
DEV_HELM         := helm --kube-context $(DEV_CONTEXT)
DEV_NAMESPACE    := waas
CERT_MANAGER_VERSION := v1.22.0
IMAGE_TAG        := dev
# The chart's desktops.host in the dev env: empty (default) serves the
# KasmVNC and Selkies pages on the portal's hostname (values-dev.yaml sets
# desktops.allowSharedOrigin, which both need then); a second name
# runs the two-hostname mode, e.g.
#   make dev-deploy DEV_DESKTOPS_HOST=desktops.waas.127.0.0.1.nip.io
# Over HTTPS, open that name once to accept its self-signed certificate:
# a browser shows no warning to click through inside an iframe.
DEV_DESKTOPS_HOST ?=
# The chart's frontend.image in the dev env: empty (default) runs the portal;
# the redesign is tried with
#   make dev-reload DEV_FRONTEND_IMAGE=ghcr.io/xorhub/waas/frontend-next:dev
DEV_FRONTEND_IMAGE ?=
# The portal, and the image its redesign is built in (same targets for both).
FRONTENDS        := frontend frontend-next
DEV_IMAGES       := operator api-server wwt waas-agent $(FRONTENDS)

# Workspace desktop images. hack/dev/images-dev.yaml + templates-dev.yaml
# point at the published registry (ghcr.io/xorhub/waas-workspace-images/*,
# its unified catalog.json registry) by default — no local
# build/import needed. For local iteration on a waas-workspace-images
# change, pass LOCAL_IMAGES (space-separated IMAGE= variants from that
# repo's own Makefile, e.g. "firefox devtools ubuntu-desktop-noble") to
# dev-load-images / dev-build-images. Its `build` target pulls the pinned
# core image from ghcr.io/xorhub/waas-core-images and expects a sibling
# ../waas-core-images checkout; pass CORE_REF=<local core image> (built
# there with `make build IMAGE=core-ubuntu-noble`) to build an app on a
# locally modified core instead. Internal parents are not chained either
# (devtools FROM ubuntu-desktop-noble) — list them first, in build order.
# The checkout is resolved via WAAS_WORKSPACE_IMAGES_DIR (default: sibling
# of this repo — git@github.com:XoRHub/waas-workspace-images.git).
WAAS_WORKSPACE_IMAGES_DIR ?= ../waas-workspace-images
LOCAL_IMAGES    ?=
CORE_REF        ?=

.PHONY: all build check test test-go test-go-pg test-envtest test-frontend test-frontend-next test-scripts lint lint-go lint-frontend lint-frontend-next format vulncheck-go \
	helm-check coverage coverage-go coverage-frontend crd-schemas \
	generate-check generate manifests docs-params generate-types frontend-build docker-build \
	crds-apply dev-up dev-down dev-reset dev-bootstrap dev-build dev-load dev-deploy \
	dev-reload dev-reload-all dev-build-images dev-load-images \
	dev-status dev-logs dev-url dev-seed-users tidy helm-docs helm-unittest \
	smoke help

# The generators rewrite and read the same files: keep -j from interleaving them.
.NOTPARALLEL:

all: build

build: ## Build all Go modules
	@for m in $(GO_MODULES); do \
		echo "==> build $$m"; \
		(cd $$m && go build ./...) || exit 1; \
	done

help: ## List the main targets
	@awk -F ':.*## ' '/^[a-z0-9-]+:.*## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

# --- quality gates ---------------------------------------------------------
# check = run before pushing: the CI gates reproducible locally without
# docker — Go lint (incl. test/smoke) + tests with -race + the operator
# envtest suite + frontend lint/format/typecheck/tests + the hack/ script
# self-tests + generated-code drift. NOT covered here: the api-server
# postgres leg (opt-in `make test-go-pg`, needs docker), the Helm gates
# (`make helm-check`, run when the chart changed), the govulncheck scan
# (`make vulncheck-go`, needs network) and the image/security scans (CI only).
# See docs/ci-github.md.
check: lint test test-envtest generate-check ## Local CI gates, run before pushing
	@echo "==> all local gates green"

test: test-go $(FRONTENDS:%=test-%) test-scripts ## Go, frontend and hack/ script tests

test-go:
	@for m in $(GO_LINT_MODULES); do \
		echo "==> test $$m"; \
		(cd $$m && WAAS_SMOKE_URL= go test -race ./...) || exit 1; \
	done

# The envtest suite skips itself in plain test-go (no KUBEBUILDER_ASSETS);
# CI enables it on the operator leg, so check chains it explicitly. First
# run downloads the control-plane binaries (see operator/Makefile).
test-envtest: ## Operator envtest suite
	$(MAKE) -C operator test-envtest

# Opt-in postgres leg of the api-server suites (dual-backend repository
# tests, see docs/testing.md): throwaway container, same pinned image as
# ci-go.yml's service. Needs docker — deliberately not chained in check.
PG_TEST_IMAGE := postgres:18-alpine@sha256:e36f9d7e8a6e720033ec2c0e2592d0bcbdd805a9dc76f03345ff107388c4af79
test-go-pg: ## api-server tests on postgres (docker)
	@docker rm -f waas-test-pg >/dev/null 2>&1 || true
	docker run -d --rm --name waas-test-pg -e POSTGRES_PASSWORD=pg -p 5432:5432 $(PG_TEST_IMAGE)
	@for i in $$(seq 1 30); do \
		docker exec waas-test-pg pg_isready -q -h 127.0.0.1 -U postgres && break; \
		[ $$i -eq 30 ] && { echo "FATAL postgres never became ready"; docker stop waas-test-pg; exit 1; }; \
		sleep 1; \
	done
	@(cd api-server && WAAS_TEST_PG_URL="postgres://postgres:pg@localhost:5432/postgres" go test -race ./...); \
		rc=$$?; docker stop waas-test-pg >/dev/null; exit $$rc

# Frontend tools come from the lockfile, never from whatever an older
# install left behind: npm writes node_modules/.package-lock.json on
# every install, so this re-runs `npm ci` only when the lockfile moved.
FRONTEND_DEPS := frontend/node_modules/.package-lock.json
ALL_FRONTEND_DEPS := $(FRONTENDS:%=%/node_modules/.package-lock.json)
$(ALL_FRONTEND_DEPS): %/node_modules/.package-lock.json: %/package-lock.json
	cd $* && npm ci
	@touch $@

$(FRONTENDS:%=test-%): test-%: %/node_modules/.package-lock.json
	cd $* && npm test

# Self-tests of the hack/ scripts and of the dev targets' cluster
# pinning: stub kubectl and `make -n` only, no cluster is ever reached.
test-scripts:
	sh hack/audit-orphans-test.sh
	sh hack/ci/worktree-tree-test.sh
	sh hack/dev/context-test.sh

lint: lint-go $(FRONTENDS:%=lint-%) ## Lint Go and frontend

# golangci-lint includes the gofmt formatter check (same config as CI).
lint-go:
	@for m in $(GO_LINT_MODULES); do \
		echo "==> lint $$m"; \
		(cd $$m && golangci-lint run) || exit 1; \
	done

# Mirrors ci-frontend.yml: eslint + prettier check + tsc. The prettier
# gate is the one a pure-editor workflow misses — run `make format`
# to fix instead of reading the CI failure.
$(FRONTENDS:%=lint-%): lint-%: %/node_modules/.package-lock.json
	cd $* && npm run lint && npm run format:check && npm run typecheck

# Rewrites instead of checking: prettier on the frontend, the
# golangci-lint formatters (gofmt) on the Go modules.
format: $(ALL_FRONTEND_DEPS) ## Rewrite files with prettier and gofmt
	@for f in $(FRONTENDS); do \
		echo "==> fmt $$f"; \
		(cd $$f && npm run format) || exit 1; \
	done
	@for m in $(GO_LINT_MODULES); do \
		echo "==> fmt $$m"; \
		(cd $$m && golangci-lint fmt) || exit 1; \
	done

# crd-schemas/ is the committed copy of the CRD JSON Schemas — it feeds
# yaml-language-server CRD completion in editors, so it must follow the
# CRDs. Regenerated in place and drift-checked below like the rest.
# support-matrix.json sits next to them for the same reader: the website
# syncs this directory and renders its protocol support table from it.
crd-schemas: manifests
	uv run hack/ci/crd_to_jsonschema.py helm/waas/crds crd-schemas
	cd operator && go run ./cmd/supportmatrix ../crd-schemas/support-matrix.json

# Generated code must be committed: regenerating is a no-op or the CI
# drift gate fails (CRDs, RBAC, deepcopy, guacd docs, types.gen.ts,
# editor CRD schemas, support matrix). The gate compares the files on
# disk before and after regenerating, not against the last commit: work
# in progress under these paths passes as long as its generated files are
# up to date, and a generated file git does not track yet still counts.
# On a clean checkout (CI) "before" is the commit itself.
GENERATED_PATHS := operator shared helm/waas/crds frontend/src/types.gen.ts frontend-next/src/types.gen.ts crd-schemas
generate-check: $(FRONTEND_DEPS) ## Fail if generated files are stale
	@before=$$(sh hack/ci/worktree-tree.sh $(GENERATED_PATHS)) || exit 1; \
	$(MAKE) generate manifests docs-params generate-types crd-schemas || exit 1; \
	after=$$(sh hack/ci/worktree-tree.sh $(GENERATED_PATHS)) || exit 1; \
	[ "$$before" = "$$after" ] && exit 0; \
	git --no-pager diff "$$before" "$$after"; \
	echo "FATAL generated files were stale — commit the regenerated result shown above"; exit 1

# Every ci-helm.yml gate, in one command — run when the chart changed
# (CI only fires them on helm/** changes, so check does not chain this).
# kubeconform needs docker and network (datreeio CRD catalog fallback).
# Renders and schemas go under dist/ (gitignored) — NOT the repo-root
# crd-schemas/: that directory is tracked on purpose (the committed copy
# feeds yaml-language-server CRD completion in editors) and must never
# be clobbered or cleaned here.
helm-check: ## Every Helm CI gate (docker, network)
	helm lint helm/waas
	mkdir -p dist
	helm template waas helm/waas > dist/rendered-default.yaml
	helm template waas helm/waas -f hack/dev/values-dev.yaml > dist/rendered-dev.yaml
	$(MAKE) helm-docs
	@git diff --exit-code helm/waas/README.md \
		|| { echo "FATAL helm/waas/README.md is stale — commit the helm-docs result"; exit 1; }
	helm unittest helm/waas
	uv run hack/ci/crd_to_jsonschema.py helm/waas/crds dist/crd-schemas
	uv run hack/ci/check_operator_rbac.py helm/waas/templates/operator/roles.yaml operator/config/rbac/role.yaml
	docker run --rm -v "$$PWD:/work" -w /work \
		ghcr.io/yannh/kubeconform:v0.8.0-alpine@sha256:6b90a5f23d846140ce0194fe050b1995e546eba938f3a6bf10c039dd5e24588f \
		-strict -summary \
		-skip CustomResourceDefinition \
		-schema-location default \
		-schema-location 'dist/crd-schemas/{{ .Group }}/{{ .ResourceKind }}_{{ .ResourceAPIVersion }}.json' \
		-schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{ .Group }}/{{ .ResourceKind }}_{{ .ResourceAPIVersion }}.json' \
		dist/rendered-default.yaml dist/rendered-dev.yaml \
		gitops/governance/images.yaml gitops/governance/policies.yaml
	rm -rf dist/rendered-default.yaml dist/rendered-dev.yaml dist/crd-schemas

# --- coverage --------------------------------------------------------------
# Same flags as CI (ci-go.yml / ci-frontend.yml), but not its environment:
# without envtest assets and postgres, the operator and api-server numbers
# come out below what Codecov and the ratchet see.
# Profiles land in <module>/coverage.out (gitignored); the frontend prints
# a text summary only.
coverage: coverage-go coverage-frontend ## Local coverage reports

coverage-go:
	@for m in $(GO_MODULES); do \
		echo "==> coverage $$m"; \
		(cd $$m && go test -race -covermode=atomic -coverpkg=./... -coverprofile=coverage.out ./... \
			&& go tool cover -func=coverage.out | tail -n 1) || exit 1; \
	done

coverage-frontend: $(ALL_FRONTEND_DEPS)
	@for f in $(FRONTENDS); do \
		echo "==> coverage $$f"; \
		(cd $$f && npx vitest run --coverage.enabled --coverage.provider=v8 \
			--coverage.reporter=text-summary \
			--coverage.include='src/**/*.{ts,tsx}' \
			--coverage.exclude='src/**/*.test.{ts,tsx}' \
			--coverage.exclude='src/types*.ts' --coverage.exclude='**/*.d.ts') || exit 1; \
	done

tidy:
	@for m in $(GO_LINT_MODULES); do \
		echo "==> tidy $$m"; \
		(cd $$m && go mod tidy) || exit 1; \
	done

# Local mirror of ci-security.yml's govulncheck job (known-vuln reachability
# scan, needs network for https://vuln.go.dev). Binary pinned in .mise.toml.
vulncheck-go: ## govulncheck on all modules (network)
	@for m in $(GO_MODULES); do \
		echo "==> govulncheck $$m"; \
		(cd $$m && govulncheck ./...) || exit 1; \
	done

generate:
	$(MAKE) -C operator generate
	$(MAKE) -C shared generate

manifests:
	$(MAKE) -C operator manifests

# operator/docs/guacd-parameters.md is generated from the parameter
# registry so the docs can never drift from what the webhook enforces.
docs-params:
	cd operator && go run ./cmd/paramsdoc docs/guacd-parameters.md

# Generated TypeScript API models (tygo): api-server/internal/model is
# the single source of the frontend types (frontend/src/types.gen.ts,
# facade in types.ts). Drift-checked in CI like the CRDs.
generate-types: $(FRONTEND_DEPS)
	cd api-server && go run github.com/gzuidhof/tygo@v0.2.21 generate
	cd frontend && npx prettier --write src/types.gen.ts
	cp frontend/src/types.gen.ts frontend-next/src/types.gen.ts

# helm/waas/README.md is generated from Chart.yaml + values.yaml
# (README.md.gotmpl is the template). Drift-checked in CI like the CRDs.
# helm-docs itself is pinned in .mise.toml (mise install provides it).
# --sort-values-order file: keeps the table in values.yaml's own section
# order (image, secretsJob, workspaces, ...) instead of flattening it
# alphabetically.
helm-docs:
	cd helm/waas && helm-docs --sort-values-order file

helm-unittest:
	helm unittest helm/waas

frontend-build:
	@for f in $(FRONTENDS); do \
		(cd $$f && npm ci && npm run build) || exit 1; \
	done

# The Go images build from the repo root (their modules replace ../shared).
docker-build:
	docker build -t ghcr.io/xorhub/waas/operator:$(IMAGE_TAG) -f operator/Dockerfile .
	docker build -t ghcr.io/xorhub/waas/api-server:$(IMAGE_TAG) -f api-server/Dockerfile .
	docker build -t ghcr.io/xorhub/waas/wwt:$(IMAGE_TAG) -f wwt/Dockerfile .
	docker build -t ghcr.io/xorhub/waas/waas-agent:$(IMAGE_TAG) -f waas-agent/Dockerfile .
	@for f in $(FRONTENDS); do \
		docker build -t ghcr.io/xorhub/waas/$$f:$(IMAGE_TAG) $$f || exit 1; \
	done

# --- local k3d dev environment --------------------------------------------
# Typical flow:
#   make dev-bootstrap          # blank machine -> full env (all the steps below, in order)
#   make dev-up                 # create cluster + cert-manager (once)
#   make dev-build dev-load dev-deploy
#   make dev-load-images        # workspace desktop images (after dev-deploy: needs the ns)
#   make dev-reload             # after service/frontend code changes: rebuild, reimport, restart
#   make dev-reload-all         # same, plus the desktop images (waas-workspace-images repo)
#   make dev-down               # tear down

# The whole flow above in one shot, from a blank machine. Safe to re-run on
# a partially built env: every step is idempotent (dev-up checks for the
# cluster, dev-deploy is `helm upgrade --install`, the seeds re-apply).
# smoke stays a separate manual step — it takes several
# minutes and needs the pods to be Ready, which helm here does not wait for.
dev-bootstrap: dev-up dev-build dev-load dev-deploy dev-load-images ## Blank machine to full k3d env
	@echo "==> dev environment ready. Validate real sessions with: make smoke"
	@$(MAKE) dev-url

dev-up:
	@command -v k3d >/dev/null 2>&1 || { echo "k3d not found: https://k3d.io/#installation"; exit 1; }
	@command -v helm >/dev/null 2>&1 || { echo "helm not found: https://helm.sh/docs/intro/install/"; exit 1; }
	k3d cluster list $(CLUSTER_NAME) >/dev/null 2>&1 || k3d cluster create --config hack/dev/k3d-config.yaml
	helm repo add jetstack https://charts.jetstack.io --force-update
	$(DEV_HELM) upgrade --install cert-manager jetstack/cert-manager \
		--version $(CERT_MANAGER_VERSION) \
		--namespace cert-manager --create-namespace \
		--set crds.enabled=true --wait
	@echo "==> cluster ready. Next: make dev-build dev-load dev-deploy"

dev-down: ## Delete the k3d cluster
	k3d cluster delete $(CLUSTER_NAME)

dev-reset: dev-down dev-up

dev-build: docker-build

dev-load:
	@for img in $(DEV_IMAGES); do \
		echo "==> import $$img:$(IMAGE_TAG)"; \
		k3d image import ghcr.io/xorhub/waas/$$img:$(IMAGE_TAG) -c $(CLUSTER_NAME) || exit 1; \
	done

# Install or upgrade the WaaS CRDs on the current kube context (the one
# target here meant for real clusters; dev-deploy passes its own). Helm only
# installs crds/ on first install, never on upgrade. Server-side: the
# workspaces/workspacetemplates CRDs (~200 KB) would nearly overflow the
# 256 KiB last-applied annotation of a client-side apply. --force-conflicts:
# existing CRDs are owned by Helm's or client-side kubectl's field manager.
KUBECTL := kubectl
crds-apply:
	$(KUBECTL) apply --server-side --force-conflicts -f helm/waas/crds/

# crds-apply as a sub-make, not a prerequisite: the pinned context then
# holds whatever else was asked on the same command line.
dev-deploy:
	$(MAKE) crds-apply KUBECTL="$(DEV_KUBECTL)"
	$(DEV_HELM) upgrade --install waas helm/waas \
		--namespace $(DEV_NAMESPACE) --create-namespace \
		-f hack/dev/values-dev.yaml \
		--set-string image.tag=$(IMAGE_TAG) \
		--set-string desktops.host=$(DEV_DESKTOPS_HOST) \
		--set-string frontend.image=$(DEV_FRONTEND_IMAGE)
	# Governance seeds live here, not in dev-load-images: the chart's
	# bootstrap default policy is disabled in dev (values-dev.yaml) so
	# kubectl stays the SINGLE field manager of the policies — helm and
	# kubectl both applying `default` is how dev-deploy used to fail with
	# server-side-apply conflicts. Applied on every deploy so a plain
	# dev-reload never leaves the env without a default policy (fail-closed).
	$(DEV_KUBECTL) -n $(DEV_NAMESPACE) apply -f gitops/governance/policies.yaml
	# Governed non-admin accounts (dev/dev123, user/user123) so smoke
	# tests hit the gitops policies without patching them; soft-fails
	# while the api-server is still rolling out on a cold bootstrap.
	sh hack/dev/seed-users.sh
	@$(MAKE) dev-url

# Re-run just the dev account seeding (e.g. after the soft-fail of a
# cold bootstrap, or after deleting a test account).
dev-seed-users:
	sh hack/dev/seed-users.sh

# Rebuild, reimport, re-render the chart and restart — the inner loop
# while coding. dev-deploy is NOT optional here: a rollout restart alone
# reuses the manifests of the last helm upgrade, so chart-side changes
# (env wiring, RBAC) silently never reach the cluster — that drift is how
# the guacd netpol lockout shipped despite the fix being committed.
dev-reload: dev-build dev-load dev-deploy ## Rebuild, reimport and restart the services
	$(DEV_KUBECTL) -n $(DEV_NAMESPACE) rollout restart \
		deploy/waas-operator deploy/waas-api-server deploy/waas-wwt deploy/waas-frontend

# dev-reload, plus a rebuild/reimport of the desktop images
# (waas-workspace-images repo) and a re-apply of the dev catalog. Use
# after touching the images repo; noticeably slower (full docker builds of
# the desktop stacks), so plain dev-reload stays the inner loop for
# service/frontend code. Pure composition — the restart lives in
# dev-reload only, and running it before the image import is fine:
# workspace images never run in the four service deployments.
dev-reload-all: dev-reload dev-load-images

# Build LOCAL_IMAGES locally (docker build via the waas-workspace-images
# repo's own Makefile). No-op when LOCAL_IMAGES is empty — the default flow
# needs no local checkout at all. The existence check is a make-time
# conditional so `make -n` graph checks still resolve without the clone.
dev-build-images:
ifneq ($(strip $(LOCAL_IMAGES)),)
ifeq ($(wildcard $(WAAS_WORKSPACE_IMAGES_DIR)/Makefile),)
	@echo "error: waas-workspace-images repo not found at '$(WAAS_WORKSPACE_IMAGES_DIR)'." >&2
	@echo "  clone it first:  git clone git@github.com:XoRHub/waas-workspace-images.git $(WAAS_WORKSPACE_IMAGES_DIR)" >&2
	@echo "  or point WAAS_WORKSPACE_IMAGES_DIR at an existing checkout:  make dev-build-images WAAS_WORKSPACE_IMAGES_DIR=/path/to/waas-workspace-images" >&2
	@exit 1
else
	@for img in $(LOCAL_IMAGES); do \
		echo "==> build $$img"; \
		$(MAKE) -C $(WAAS_WORKSPACE_IMAGES_DIR) build IMAGE=$$img $(if $(CORE_REF),CORE_REF=$(CORE_REF)) || exit 1; \
	done
endif
endif

# Seed the dev catalog (WorkspaceImage/WorkspaceTemplate pointed at the
# published registry by default). The WorkspacePolicy seeds are applied by
# dev-deploy (single field manager — see the note there). Requires the
# $(DEV_NAMESPACE) namespace, i.e. run after dev-deploy. Pass LOCAL_IMAGES to additionally
# build and k3d-import specific waas-local:dev tags on top of that — point
# the matching WorkspaceTemplate's `image:` at the tag yourself to run it:
#   make dev-load-images LOCAL_IMAGES="firefox devtools"
# On an existing cluster the apply is an UPDATE: a seed edit the template
# webhook refuses on update (storage class change, smaller home size)
# needs the template deleted first, then this target again (workspaces
# keep their volumes):
#   kubectl --context $(DEV_CONTEXT) -n $(DEV_NAMESPACE) delete workspacetemplate <name>
dev-load-images: dev-build-images
	$(DEV_KUBECTL) -n $(DEV_NAMESPACE) apply \
		-f hack/dev/images-dev.yaml \
		-f hack/dev/templates-dev.yaml
	@for img in $(LOCAL_IMAGES); do \
		echo "==> import waas-local/$$img:dev"; \
		k3d image import waas-local/$$img:dev -c $(CLUSTER_NAME) || exit 1; \
	done
	@echo "==> workspace images + templates loaded into $(DEV_NAMESPACE)."

dev-status:
	$(DEV_KUBECTL) -n $(DEV_NAMESPACE) get pods,svc,ingress

# make dev-logs C=api-server
dev-logs:
	$(DEV_KUBECTL) -n $(DEV_NAMESPACE) logs -f deploy/waas-$(C)

dev-url:
	@echo "==> https://waas.127.0.0.1.nip.io:8443  (admin / admin123) — self-signed cert, accept the warning once; required for seamless clipboard"
	@echo "==> http://waas.127.0.0.1.nip.io:8080   (same login) — smoke tests; no seamless clipboard (not a secure context)"

# Per-protocol connection gate (delivery criterion): creates a workspace
# for each protocol the dev env serves (WAAS_SMOKE_PROTOCOLS, default
# vnc,kasmvnc — rdp needs a windows VM template), waits readiness and
# establishes a REAL session through wwt/guacd. Run against the k3d dev
# env after every iteration — a
# change that breaks session establishment must fail here, not at the
# user's desk. See docs/smoke-connections.md.
smoke: ## Real session gate against the dev env
	WAAS_SMOKE_URL=$${WAAS_SMOKE_URL:-http://waas.127.0.0.1.nip.io:8080} \
		go test -count=1 -v -timeout 60m ./test/smoke/

---
name: keep-docs-up-to-date
description: Check whether the change in progress makes a doc stale, and patch that doc in the same session. TRIGGER when the change touches Makefile targets, .mise.toml, quickstart/dev-env commands, external dependency URLs, .github/workflows/ci.yml, a hard architecture boundary (new component, new K8s-API/DB access path), commit/contribution conventions, test tiers/harness (docs/testing.md), smoke connections, frontend capabilities, the brand or design tokens (DESIGN.md), or behavior that users or admins see (clipboard, governance, placement, volumes, lifecycle/deletion, image catalog, kasmvnc, observability, remote workspaces, templates and protocols, CRD fields, chart values), which is documented in the XoRHub/website repo. SKIP for pure code changes with no user-visible or workflow-visible effect — refactors, test-only changes, dependency bumps, formatting, and changes to generated docs (operator/docs/guacd-parameters.md regenerates via make docs-params, helm/waas/README.md via make helm-docs).
---

# Keep docs in sync with the change in progress

A change that makes documentation stale must fix that documentation in
the **same session** — not a follow-up someone forgets. Contributor docs
live in this repo and are patched in the same PR. User and admin docs
live only on the documentation website, repo `XoRHub/website` (`docs/`,
published at https://xorhub.github.io/website/), and are patched in a
paired PR linked to the code PR with a `Related:` line.

## Change → doc map

| Change in progress | Doc(s) to check/patch |
|---|---|
| Makefile targets, `.mise.toml`, quickstart or dev-env commands, external dependency URL (e.g. waas-workspace-images) | `README.md` (Quickstart) + `CONTRIBUTING.md` (pre-PR commands) |
| `.github/workflows/ci.yml` (jobs, gates, release flow) | `docs/ci-github.md` + the one-paragraph CI summary in `README.md` |
| New component, or a change to a hard boundary (operator↔DB, api-server↔pods, frontend↔K8s API, guacd exposure) | `README.md` (Architecture + hard boundaries) + `AGENTS.md` |
| Test strategy: new tier, new harness, envtest/smoke changes | `docs/testing.md` |
| Commit convention or contribution process | `CONTRIBUTING.md` + `AGENTS.md` (keep the two consistent) |
| Behavior users or admins see, and the website page to patch in `XoRHub/website` (`docs/`): clipboard (`concepts/governance`, `concepts/kasmvnc`), governance (`concepts/governance`), placement (`concepts/placement`), volumes (`concepts/volumes`), lifecycle/deletion (`concepts/workspace-lifecycle`, `concepts/workspace-deletion`), image catalog (`images/`, `admin/daily-operations`, `reference/crds/workspaceimage`), kasmvnc (`concepts/kasmvnc`), observability (`installation/configuration`), remote workspaces (`guides/remote-workspaces`), templates and protocols (`concepts/templates-and-protocols`), CRD fields (`reference/crds/`), chart values (`installation/configuration`) | the matching page, in a paired `XoRHub/website` PR |
| Brand or look: a value in `frontend/src/tokens.css`, a font, a logo, a shared text size, the motion in `frontend/src/index.css` | `DESIGN.md` |
| Smoke connections, frontend capabilities | `docs/smoke-connections.md`, `docs/frontend-capabilities.md` |

## How to patch

- **Smallest accurate diff**: update the sentences the change falsified,
  nothing else. Never rewrite a whole doc because you were nearby.
- Don't copy values that live in a pinned source (`.mise.toml` versions,
  CI job details) into prose — link to the source instead.
- `operator/docs/guacd-parameters.md` is generated: run
  `make docs-params`, don't edit it.
- If several docs cover the topic, patch the owning doc and make sure
  the others still just link to it (no duplication between `README.md`,
  `CONTRIBUTING.md`, `AGENTS.md` and the docs).
- `helm/waas/README.md` is generated: run `make helm-docs`, do not edit it
  by hand.
- Commit a contributor, generated or README/AGENTS/CONTRIBUTING doc update
  with the code change it belongs to, in the same PR. A user or admin doc
  update goes in the paired `XoRHub/website` PR; each PR carries a
  `Related:` line linking the other.

# ADR 0009 — When a protocol leaves "experimental"

**Status**: accepted (2026-12-29). **Decider**: platform owner.

## Context

A protocol marked `Experimental` in `shared/protocol/protocol.go` "may
change without a migration path". Nothing said what removes the mark.
KasmVNC is the first candidate and the reference for these rules.

## Decision

A protocol loses the mark when all six hold:

1. **Frozen contract.** Its template fields, `config`, options and routes
   no longer change without a migration.
2. **Proven matrix.** Every available capability
   (`shared/protocol/capability.go`, matrix in ADR 0005) has a proof, and
   each policy denial is tested, not only the allowed case.
3. **Green smoke** (`test/smoke`, on the dev env): connect, reconnect,
   pause then resume, zero orphans, capabilities.
4. **Declared supported version.** One tested image version (today
   KasmVNC 1.5.1, `kasmweb/*:1.19.0`); the smoke is rerun at each bump.
5. **Security settled.** Threat model written, isolation decided. For
   KasmVNC the deployment must set `desktops.host` (ADR 0008) unless it
   explicitly accepts the shared origin.
6. **Documentation.** Limits are listed, and each control the session's
   occupant can bypass is stated as such.

The proof of a capability depends on who enforces it:

| Enforcement | Proof |
|---|---|
| gateway (`wwt`) | smoke, allowed and denied |
| config (operator) | smoke reads the effective config in the pod, plus one manual check per supported version |
| portal / client | the existing vitest tests, plus a manual checklist per version |

No browser-driven test harness for now.

The smoke runs in CI on manual trigger and before a release, not on each
pull request.

## Scope

The rules apply to promotion only. Stable protocols (vnc, ssh) are not
demoted: their gaps become backlog. rdp stays unverified, selkies stays
experimental.

## KasmVNC manual checklist

Run once per supported version, on the dev env. Background:
`docs/kasmvnc-internals.md`.

- [ ] **Clipboard**: each direction works when granted and is blocked when
  denied, both through the client's own clipboard and the session menu.
- [ ] **Clipboard size limit**: a transfer under `maxCopyBytes` /
  `maxPasteBytes` passes, one over it is dropped whole.
- [ ] **Watermark**: the owner's policy text is drawn over the desktop.
- [ ] **Printing**: a print job downloads as a PDF when the owner's policy
  allows download, and there is no printer otherwise.
- [ ] **Resize**: the desktop follows the browser window.
- [ ] **Key remap**: a rule applies to the next key and leaves no stuck
  key (the wire format is a dependency on the KasmVNC release).
- [ ] **Idle disconnect**: `lifecycle.idleDisconnectAfter` ends a session
  without input; input in the desktop keeps it open.

## Consequences

- KasmVNC stays experimental until the six points hold. The smoke does
  not yet cover reconnect, pause or capabilities, and no CI workflow runs
  it.

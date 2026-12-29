# ADR 0009 — When a protocol leaves "experimental"

**Status**: accepted (2026-12-29). **Decider**: platform owner.

## Context

A protocol marked `Experimental` in `shared/protocol/protocol.go` "may
change without a migration path". Nothing said what removes the mark.
KasmVNC is the first candidate and the reference for these rules.

## Decision

A protocol loses the mark when all seven hold:

1. **Frozen contract.** Its template fields, `config`, options and routes
   no longer change without a migration.
2. **Proven matrix.** Every available capability has a proof, and each
   policy denial or obligation is tested. The matrix is
   `shared/protocol/capability.go`, exported to
   `crd-schemas/support-matrix.json`.
3. **Green smoke** (`test/smoke`, on the dev env or the CI cluster):
   connect, reconnect, pause then resume, zero orphans, capabilities.
4. **Declared supported version.** The KasmVNC release the tests ran on:
   today 1.5.1, as shipped in `kasmweb/terminal:1.19.0`. Smoke and
   checklist rerun when that release changes. The chart catalog follows
   `1.19.0-rolling-weekly`, a moving tag of the same release line:
   expected to work, not itself tested; pick the fixed `1.19.0` tag to run
   what was tested.
5. **Security settled.** Threat model written, isolation decided. For any
   annex protocol (kasmvnc, selkies), whose page and scripts come from the
   desktop image, the deployment must set `desktops.host` unless it
   explicitly accepts the shared origin (`desktops.allowSharedOrigin`).
   This settles ADR 0008 decision 6.
6. **Documentation.** Limits are listed, and each control the session's
   occupant can bypass is stated as such.
7. **Declared governance.** No capability is mandatory (protocols
   differ). Every policy decision a protocol does not apply is declared in
   `shared/protocol/capability.go` and visible in the published support
   matrix (`crd-schemas/support-matrix.json`).

The proof of a capability depends on who enforces it:

| Enforcement | Proof |
|---|---|
| gateway (`wwt`) | smoke, allowed and denied |
| config (operator) | smoke reads the effective config and env (e.g. `KASM_SVC_PRINTER`) in the pod, allowed and denied, plus one manual check per supported version |
| portal, and not-applicable (key remap, resize) | the existing vitest tests, plus the manual checklist |

Config enforcement follows the workspace owner's policy, not the
connecting guest's.

No browser-driven test harness for now.

The smoke runs in CI on manual trigger and before a release, not on each
pull request.

## Scope

The rules apply to promotion only. Stable protocols (vnc, ssh, and any
protocol promoted since) are not demoted: their gaps become backlog. rdp
stays unverified, selkies stays experimental.

These criteria evolve with the platform, by a dated amendment of this ADR.
An added criterion applies to later promotions only. A security criterion
may also be imposed on already stable protocols, even if it breaks
compatibility.

## KasmVNC manual checklist

Run once per supported version, on the dev env or the CI cluster.
Background: `docs/kasmvnc-internals.md`.

**Setup.** Open the portal over HTTPS (dev env:
`https://waas.127.0.0.1.nip.io:8443`), which the seamless clipboard needs.
The seeded dev policies set no watermark, size limit or
`idleDisconnectAfter`: set them on a test policy of your own that wins for
your test user. After a policy edit, pause and resume the workspace before
checking a config-enforced item (clipboard, size limit, watermark,
printing). Those follow the owner's policy; idle disconnect follows the
connecting user's.

- [ ] **Clipboard**: each direction works when granted and is blocked when
  denied, both through the client's own clipboard and the session menu.
- [ ] **Clipboard size limit**: a plain-text copy under `maxCopyBytes` /
  `maxPasteBytes` passes, one over it is dropped whole. The cap is per
  MIME format: only the format over the limit is dropped.
- [ ] **Watermark**: the owner's policy text is drawn over the desktop.
- [ ] **Printing**: a print job downloads as a PDF when the owner's policy
  allows download, and there is no printer otherwise. Needs an image with
  a print dialog: a kasmweb browser image (e.g. `kasm-firefox`) rather
  than the terminal one (not checked yet).
- [ ] **Resize**: the desktop follows the browser window.
- [ ] **Key remap**: a rule applies to the next key and leaves no stuck
  key (the wire format is a dependency on the KasmVNC release).
- [ ] **Idle disconnect**: with `lifecycle.idleDisconnectAfter` (at least
  `2m`), a warning shows one minute before a session without input ends;
  input in the desktop keeps it open.

## Consequences

- KasmVNC stays experimental until the seven points hold.

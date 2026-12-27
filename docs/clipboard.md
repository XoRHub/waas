# Clipboard: resolution chains and enforcement

## Two disjoint mechanisms, one authority

The clipboard is governed by TWO resolution paths, with no shared code
beyond `WorkspacePolicy.spec.clipboard` and `policy.ClipboardOf()`
(`operator/pkg/policy/policy.go`):

- **guacd (`vnc`/`rdp`)**: 4 layers (policy, template `params`,
  template `userParams`, connection override), resolved on EVERY
  connection, enforced by the wwt proxy via the connection token.
- **`kasmvnc`**: a single layer (policy), resolved at RECONCILE time,
  baked into `~/.vnc/kasmvnc.yaml` by the operator. Template
  `params`/`userParams` have no effect: `disable-copy`/`disable-paste`
  are only registered for the guacd protocols
  (`operator/pkg/params/params.go`), and the template webhook rejects a
  `userParams` citing these names on a `kasmvnc` entry. The
  inconsistent configuration is prevented at admission, not silently
  ignored.

In both families the policy is the sole security authority: on the
guacd side the template can only restrict further (logical AND, never
OR), on the kasmvnc side it has no lever at all. One ceiling and
cascading restrictions, not independent decision points. The session
menu is never a decision point: it mirrors the result computed
server-side (the protocol driver's `Capabilities`,
`api-server/internal/driver/driver.go`).

## Resolution chain — guacd (`vnc`/`rdp`)

Code: `WorkspaceService.Connect`, `clampClipboardGrant` and
`mergeParams` (`api-server/internal/service/workspace_service.go`), then
the driver's `Capabilities` (`api-server/internal/driver/driver.go`).

1. `policyGrant = policy.ClipboardOf(resolved policy of the CONNECTING
   user)`. Resolution failure (no user, no matched policy) fails closed,
   `(false, false)`.
2. For each direction, the effective param value is the user's
   `ConnectInput.Params` value if the actor is admin, or the name is
   delegated by `userParams` AND both the template and the policy allow
   the `protocolParams` override field (the declared template owner
   skips the template's side of that field only); otherwise the
   template's `params` value if present; otherwise absent. A connect never
   fails on a stale preference: what no longer fits is dropped with a
   response warning. That covers a param the user may not override; an
   invalid value or unregistered name (admins included); every param when
   the template no longer describes the running protocol (clipboard, file
   transfer and audio are then denied too, its locks being unknown); and a
   requested protocol the template no longer offers, replaced by the
   default without the params sent for it. Remote workspaces do the same
   for an undeclared protocol and an invalid param.
   A deleted template is not such a case: the operator puts the workspace in
   `Pending`, so connect answers 409.
   A dropped restrictive param (e.g. `disable-copy=true`) therefore no longer
   restricts the session; rights stay bounded by the policy and the template.
3. `effectiveGrant.direction = policyGrant.direction AND NOT(effective
   value == true)`: a param can only restrict, never widen beyond the
   policy (guarded by `api-server/internal/service/connect_clipboard_test.go`).
4. The signed connection token embeds `effectiveGrant`; that is what wwt
   enforces on the tunnel. `Capabilities` only builds the display view
   plus the blocking-reason label (policy wins the label if both block).

## Resolution chain — `kasmvnc`

Code: the controller's `ownerPolicy`/`ensureProtocolConfig`
(`operator/internal/controller/protocols.go`) and the kasmvnc driver's
`RenderConfig` (`operator/internal/protocol/kasmvnc/config.go`). The
same owner-policy resolution also carries the watermark and printer
gate: one decision per reconcile, stamped together.

1. At reconcile: `policy.ClipboardOf(resolved policy of the workspace
   OWNER, not of the connecting user)`. Container-level DLP can only
   enforce one policy per workload, so it follows the owner. Resolution
   failure fails closed.
2. The two booleans are stamped into the effective `kasmvnc.yaml`, after
   the template's opaque `config` so they are authoritative:
   `data_loss_prevention.clipboard.server_to_client.enabled` (copy),
   `…client_to_server.enabled` (paste), and always
   `runtime_configuration.allow_client_to_override_kasm_server_settings:
   false` (otherwise the KasmVNC client can reopen what the server
   closed). The other runtime override settings are forced with it
   (`docs/kasmvnc-internals.md` § Configuration). The keys are lines of
   the settings catalogue (`operator/pkg/params/settings.go`); the
   admission webhook and the api-server template validation reject a
   template setting them.
   The policy's `clipboard.maxCopyBytes` and `maxPasteBytes`
   (`policy.ClipboardLimitsOf`) are stamped with them when set, as
   `…server_to_client.size` and `…client_to_server.size`: bytes per
   MIME format (plain text, HTML, an image), not their total; a format
   over the limit is dropped whole. Absent means no limit: the keys are
   then removed from the rendered config.
3. No delegation lever exists for kasmvnc, only the policy: an accepted
   structural asymmetry (there is no guacd tunnel to instrument).
4. Separately, at connection time, the api-server computes
   `capabilities` with the CONNECTING user's policy. They gate the
   portal's manual exchange, relayed through the KasmVNC client's
   `clipboardsnd`/`clipboardrx` messages (`docs/kasmvnc-internals.md`
   § Portal integration): sent only when `clipboardPaste`, accepted only
   when `clipboardCopy`. That portal gate and the container DLP apply
   in series, so the stricter one wins. The client's own seamless
   clipboard bypasses the portal gate and is bounded by the container
   DLP alone.

On a kasmvnc workspace shared between users with different policies,
the container enforces the **owner's** policy while a guest's session
menu reflects the guest's own: the menu can be more optimistic than
the container, never more permissive.

## Size limits

`WorkspacePolicy.spec.clipboard.maxCopyBytes` and `maxPasteBytes` cap
one transfer per direction, from 1 to 2147483647 bytes (Xvnc reads the
size into an `int`: a larger value would wrap to unlimited or negative).
The limit applies to each MIME format of a transfer, not to their total.
Only `kasmvnc` applies them (step 2 above).
On guacd (`vnc`/`rdp`/`ssh`) wwt's `StreamFilter` gates a direction
but does not measure a stream, and WaaS drives no Selkies size cap: the
registry's `clipboardLimit` capability says so per protocol
(`shared/protocol/capability.go`, enforcement `none`), like the
watermark. A limit is an obligation, not a grant, so it is not in the
connection token nor in the session capabilities.

## Chain (and where each link applies)

```
WorkspacePolicy.spec.clipboard ──► connection token (grant, signed)
        │                                   │
        ▼                                   ▼
/connect capabilities               wwt StreamFilter    (ENFORCEMENT:
(the overlay DISPLAYS, never        drops "clipboard" streams +
 enforces)                          live toggles clamped to the grant)
                                            │
        browser ◄── guac stream ──► guacd ◄──► desktop (VNC/RDP)
            │
   DesktopPane (client integration):
   onclipboard → local clipboard ; paste/focus → createClipboardStream
```

- **guacd**: clipboard is part of the guac protocol; enforcement lives
  in wwt. As defence in depth wwt also sends guacd `disable-copy` /
  `disable-paste` as `true` for each direction the token's grant denies
  (`wwt/internal/guac/handshake.go`, `paramValue`); a granted direction
  forces nothing, so the live toggles stay wwt's alone.
- **wwt** (`wwt/internal/guac/clipboard.go`): `StreamFilter` drops
  streams in the refused direction (+ error ack 771 on the paste side)
  and handles the overlay's live `waas-clipboard` toggles, clamped to
  the grant. A browser message guacd could read otherwise than the
  filter is refused and closes the tunnel (ADR 0005 § Remote SFTP
  amendment, "Same reading as guacd").
- **Web client** (`DesktopPane` through
  `frontend/src/hooks/useClipboardBridge.ts`):
  - desktop → local: `client.onclipboard` → `navigator.clipboard.writeText`
    (best-effort) + a buffer exposed to the overlay (manual exchange);
  - local → desktop: re-reading the system clipboard on window focus,
    with an anti-echo guard (`frontend/src/lib/clipboard.ts`). The DOM
    `paste` event stays wired but a real Ctrl+V in the pane never fires
    it: `Guacamole.Keyboard` calls `preventDefault()` on the relayed
    keydown, which suppresses the native paste action.

## Tests

- wwt: `wwt/internal/guac/clipboard_test.go`: both directions × grant ×
  live toggles (clamp), acks of refused streams.
- api-server: `api-server/internal/service/connect_clipboard_test.go`:
  a param only restricts the policy grant.
- frontend: `frontend/src/lib/clipboard.test.ts`: dedup, anti-echo
  guard, manual-fallback buffer.

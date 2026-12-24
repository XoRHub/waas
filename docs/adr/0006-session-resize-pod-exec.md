# ADR 0006 — Session resize through pod exec, not guacd

**Status**: accepted (2026-07-10), including the retention of
`resize-method` and the guacamole-common-js pin below.

## Context

An in-cluster Linux desktop must follow the browser viewport: when the
window is resized, the desktop should change resolution mid-session.
Guacamole's native resize (`sendSize()` on the guac tunnel) is a dead
end in this architecture:

- **VNC**: guacd's VNC client never emits a resize mid-session (no
  client→server `size` on this protocol).
- **TigerVNC** does support RandR `SetDesktopSize`: the resolution CAN
  change live, but only from inside the pod (xrandr against Xvnc).

guacamole-server PR #469 (guacd 1.6) adds native guacd↔VNC negotiation
of a server-initiated resize. guacd is on 1.6.0 (`helm/waas/values.yaml`,
`guacd.image`), but that path is not needed once resize is driven from
inside the pod.

## Decision

Resize is a **WaaS mechanism**: the api-server executes the image's
`waas-resize WIDTHxHEIGHT` helper (xrandr / RandR on Xvnc) inside the
workspace pod, and guacd follows the framebuffer change naturally.

```
browser (ResizeObserver, debounced 500 ms)
  → POST /api/v1/workspaces/{id}/resize {width, height}   (api-server)
    → exec `waas-resize WxH` in the pod (client-go SPDY, fixed argv)
      → xrandr / RandR SetDesktopSize on Xvnc
        → guacd sees the framebuffer change and follows
```

- **Frontend** (`frontend/src/lib/sessionResize.ts`): debounce and
  gating; only in-cluster `vnc` sessions call the endpoint. `kasmvnc`
  resizes natively in its own client (`resize=remote`); in-cluster
  `rdp` is a Windows KubeVirt VM with no pod to exec into; remote
  workspaces have no pod either.
- **api-server** (`api-server/internal/service/workspace_resize.go`,
  exec in `api-server/internal/k8s/exec.go`): bounds 100–7680 validated
  before anything is resolved; authorization is `fetchByID` (owner or
  admin); the workspace must be `Running` (409 otherwise); a remote
  workspace id gets an explicit 400; the pod is resolved by the
  `waas.xorhub.io/workspace` label in the workload namespace (one
  running, non-terminating pod expected). The command is **fixed**
  (`waas-resize WxH`), never a shell, and `waas-resize` re-validates its
  argument inside the pod. Every effective resize records the
  `workspace.resized` audit event.
- **RBAC**: `pods/exec` (verb `create`) is its own rule in the
  api-server ClusterRole (`helm/waas/templates/api-server/roles.yaml`),
  deliberately not folded into the read-only `pods` `get/list` entry so
  the grant stays visible in review. It is the only write the
  api-server makes into workspace pods.
- **guacd PR #469 is not used.** There is nothing to enable on the guacd
  side, whatever its version. A native resize *in addition* to the exec
  (lower latency, or scenarios where exec is impossible) would be a
  separate undertaking.

### `resize-method` is kept (2026-07-10)

The RDP parameter `resize-method` (registry tier `ui`) was inert for
the Linux desktops' RDP of the time: the xrdp-libvnc bridge could not
propagate `display-update` down to Xvnc, and the pod-exec mechanism
bypassed it. It is **kept** because for remote-workspace RDP guacd
talks to a real RDP server, where the parameter drives guacd's native
negotiation. In-cluster `rdp` is now Windows-only, also a real RDP
server, where the same native path applies in principle (unverified,
outside the pod-exec mechanism). The registry description
(`operator/pkg/params/params.go`) states this boundary.

### guacamole-common-js stays on `^1.5.0`

guacd is on 1.6.0 while the frontend depends on
`guacamole-common-js@^1.5.0` (`frontend/package.json`), deliberately:
Apache does not publish this library on npm. `guacamole-common-js` and
`@glokon/guacamole-common-js` (the only 1.6.x mirror) are third-party
mirrors, and no non-Apache source enters the frontend supply chain. The
API consumed (`frontend/src/components/DesktopPane.tsx`: Tunnel,
Client, Mouse, Keyboard, streams) is stable between 1.5 and 1.6, and
guacd 1.6 stays compatible with 1.5 clients. If alignment becomes
necessary, the acceptable path is vendoring the official Apache build
(Maven Central `org.apache.guacamole:guacamole-common-js`).

## Consequences

- Live resize depends on the image shipping `waas-resize` and running
  Xvnc with RandR.
- The api-server holds `pods/exec`; the fixed argv, the bounds and the
  in-pod re-validation are what keep that grant narrow.
- Resize is a Linux-pod mechanism by construction: Windows and remote
  workspaces get no live resize from WaaS.

# Follow-ups

Small fixes noted while building the new portal (`frontend-next/`), to take up
once it has replaced the current one. Delete a line when it is done.

## Portal

- Split view has no session menu: add a menu button to each pane bar.
- Workspace events: the verdict reads the operator's English message. A reason
  code on `Workspace` would be sturdier.
- With no saved theme preference, a refused theme save probably leaves the new
  theme on screen. Not reproduced yet.
- After creating a template, the browser's Back button reopens an empty
  creation form. Workspace creation replaces only its last history entry too.
- Quota gauges show "0 Gi" for a non-zero amount under about 5 Mi.

## Administration

- Saving a template overwrites changes made meanwhile (issue #555).
- The workload YAML editor accepts unknown top-level keys, and the API drops
  them silently. Strict decoding on the server would fix it.
- Template list: below about 900 px, edit and delete need a horizontal scroll.

## Chart

- `helm/waas/values.yaml` still shows an ingress-nginx `proxy-body-size`
  example, although ingress-nginx is archived.

# ADR 0008 — An optional hostname of their own for the desktops' pages

**Status**: accepted (2026-12-28). **Decider**: platform owner, on the
restitution of the desktop-origin study. Supersedes the last sentence of
"Annex content is same-origin with the portal" in ADR 0005 § Lot S-A
amendment (`docs/adr/0005-protocol-driver-contract.md`): "a separate
origin for annex content is the long-term answer". The rest of ADR 0005
stands, the path prefix `/p/<protocol>/<session>` included.

## Context

The annex protocols (kasmvnc, selkies) show a web client that the
desktop image serves, reverse-proxied by `wwt` under
`/p/<protocol>/<session>`. On one hostname, that content shares the
portal's origin: the browser gives a page a desktop serves the same
standing as the portal itself, the API included. vnc, rdp and ssh are
not concerned: guacd draws them, the desktop serves no page.

ADR 0005 narrowed that exposure (headers dropped from every annex
answer) and left the separation as a long-term answer. It had also
refused a wildcard hostname per session, for its DNS and certificate
cost.

## Decision

1. **One fixed second hostname, optional, off by default**: the chart's
   `desktops.host`, a bare name on the portal's site, served by the same
   ingress with the portal's scheme and port. Empty keeps one hostname.
2. **Only the desktops' own pages move**: `/p/kasmvnc` and `/p/selkies`.
   The portal, `/api`, `/.well-known/jwks.json`, `/ws` and `/p/agent`
   stay on the portal's hostname. The waas-agent routes of a kasmvnc
   session are under `/p/agent` for that reason: their answers are
   WaaS's, not the image's.
3. **Each component enforces the split, routing alone does not.** The
   Ingress and HTTPRoute route the two prefixes on the desktops'
   hostname only; `wwt` answers them there only and serves nothing else
   on that name; the api-server refuses every request sent to that name,
   and guards cookie-borne requests against another origin (over https by
   Fetch Metadata, `same-origin` only: same-site is not enough, the
   desktops' hostname is a sibling; over plain http, where browsers send
   none, by the `Origin` header when present); the portal's CSP names that hostname for framing and for the session cookie's refresh,
   nothing more.
4. **One code path for both modes.** The portal never reads the client's
   document: a WaaS wrapper page, served on the desktops' origin, frames
   the client and relays a closed list of messages. The portal takes
   each message as a hint (`docs/kasmvnc-internals.md` § Wrapper page).
   One hostname runs the same page, on the portal's origin.
5. **No `sandbox` on the portal's iframe.** It breaks printing and
   KasmVNC's second display. What it would have closed is accepted and
   described in `docs/kasmvnc-internals.md` § Two hostnames; the images
   an admin lets users run bound it.
6. **The option stays an option for now.** Whether kasmvnc and selkies
   should require it is decided after a release with it in the field.

Refused:

- **A hostname per workspace or per session** (wildcard). It would also
  separate one user's desktops from each other, at the price of a
  wildcard record and a wildcard certificate (DNS-01 with Let's
  Encrypt). Not worth it now; if it comes, per workspace, so the
  client's browser-side settings survive a reconnection.
- **A second port instead of a second name.** Another origin as well,
  but an Ingress cannot open a port by itself and many networks only let
  443 out.
- **A sandboxed, origin-less frame on one hostname.** The clients need
  their cookie, their storage and their WebSocket origin: it would mean
  patching the images' clients.
- **WaaS serving its own copy of the clients.** A client to ship and
  follow for every KasmVNC and Selkies version in the images, and WaaS
  redistributing them.
- **Tightening cookies or CSRF tokens on one hostname.** It changes
  nothing for content of the same origin.

## Consequences

- An upgrade changes nothing: the default is one hostname, with the
  notice in the chart's `NOTES.txt` and the documentation that such an
  installation should not administer the platform from an account that
  opens kasmvnc or selkies desktops.
- Turning it on needs one DNS record and the certificate extended to the
  name (the chart does it for an Ingress; a Gateway's listener is the
  operator's). Hand-written routes and WAF rules must learn the name.
  The rollout cuts running sessions, open portal tabs need a reload, and
  the kasmvnc and selkies clients' browser-side settings start over. No CRD or database change.
- Both names must use the same scheme, or they are no longer one site.
- Not covered, on purpose: a desktop against another desktop open in the
  same browser (one name for all), and a cookie set for a parent domain
  from the desktops' hostname. The api-server refuses a request with two
  session cookies; the `__Host-` prefix on the session cookie closes the
  rest and is a later change (it signs everyone out once).
- The smoke test covers both modes from what `/connect` answers
  (`docs/smoke-connections.md` § Two hostnames); the dev environment
  takes the name with `make dev-deploy DEV_DESKTOPS_HOST=…`.
- A later annex protocol gets the split by declaring itself `Framed` in
  `wwt`; its prefix is added to three files: `frontend/nginx.conf`,
  `helm/waas/templates/ingress.yaml` and
  `helm/waas/templates/httproute.yaml`.

**Revisit triggers.** A release in the field with the option (make it
required for kasmvnc and selkies, or keep the notice); a need to isolate
one user's desktops from each other (hostname per workspace).

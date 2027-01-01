# Governance internals — identity, sessions, admission

How the platform binds identity, carries and revokes sessions, and
judges every Workspace at admission. This is the contributor and
security view: the design decisions, their rationale, and where they
live in code.

## Identity binding (trusted-writer model)

- **Portal path**: the api-server authenticates the user (local account
  or OIDC), then writes `spec.owner` (platform UUID) plus the identity
  annotations `waas.xorhub.io/username` and `waas.xorhub.io/groups`.
  The webhook accepts those **only** from the service accounts listed in
  `WAAS_TRUSTED_WRITERS` (set by Helm to the api-server SA;
  `operator/cmd/main.go`, `resolveIdentity` in
  `operator/internal/webhook/v1alpha2/workspace_webhook.go`).
- **Direct kubectl**: identity comes from the request `userInfo`;
  `spec.owner` must equal the authenticated username and the identity
  annotations must be absent. Anything else is `IdentityViolation`.
- **Both paths**: owner and identity annotations (`username`, `groups`,
  `role`) are **immutable** after creation, whoever calls. This check
  runs first, for trusted and bypassed callers alike. Frozen is not
  forever granted: the api-server judges a later override change by the
  caller's current role, so an owner who lost the admin role keeps what
  was set but changes only what their rights of today allow.
- The group mirror `users.user_groups` has two writers by design: the IdP
  `groups` claim, overwritten at every SSO login, and admin editing
  (`PATCH /api/v1/users/{id}`), the only writer when OIDC is not
  configured. Groups are frozen per workspace at creation (annotation),
  so a group change affects new workspaces only. The mirror and the
  annotation are comma-joined: group names containing a comma are not
  supported, admin editing refuses them (400) and the SSO login ignores
  them (logged, the login goes on). A policy subject or an
  `allowedGroups` entry naming a comma-separated part of such a name
  no longer matches after the user's next SSO login: operators should
  check theirs for such entries.

### SSO identity: subject binding, PKCE, nonce

- The durable SSO identity is the id_token **`sub` claim**, pinned in
  `users.oidc_subject` at first login (unique index). The username claim
  is only a provisioning hint: an unknown subject whose username claim
  collides with **any** existing account is refused (audit
  `user.sso_link_conflict`). Many IdPs let users pick their own username
  claim, so a collision is treated as an attempted takeover, never as a
  match. Consequence: the IdP subject must stay stable; changing it
  unbinds every account.
- A narrower refusal on the same path: a username the IdP considers
  distinct but which resolves to the personal namespace of an existing
  account is refused with the same generic message and audited
  `user.sso_placement_conflict`. The detail stays in the audit entry,
  never in the response (the caller is unauthenticated). Rationale:
  ADR 0007 (`docs/adr/0007-accepted-portal-gaps.md`) § 4.
- **Linking a local account (`WAAS_OIDC_LINK_CLAIM`, chart
  `apiServer.oidc.linkClaim`, off by default).** For a platform that
  gets SSO after local accounts exist. The variable names a claim whose
  value is the username of the local account the person already has. On
  the first login of an unknown subject, and only then, a string value
  that equals exactly the username of an active account with no subject
  binds the subject to that account (`OIDCService.linkLocalAccount`,
  audit `user.sso_linked`). The account id does not change, so
  workspaces, volumes and namespace follow, and the username stays the
  local one whatever the username claim says. A subject already bound
  never reads the claim.
  - **Trust.** This is the one claim allowed to select an account, so it
    must be set by the IdP administrator and never be editable by the
    user (a profile attribute the user can change is a takeover of any
    unlinked local account, the bootstrap admin included). The username
    claim and the email never link, with or without this setting.
    `config.Load` refuses to start, like the `WAAS_LOGIN_OIDC_ONLY`
    guard, when the variable names the username claim, the groups claim
    or a standard profile claim (`sub`, `preferred_username`, `email`,
    `name`, `given_name`, `family_name`, `middle_name`, `nickname`,
    `upn`). The list cannot know every IdP: a dedicated claim nobody but
    the IdP administrator writes stays the operator's duty. A startup
    log line names the claim in use.
  - **Where the claim is read.** In the id_token only; the userinfo
    endpoint is never called. An IdP that ships custom claims only in
    userinfo needs a mapper that adds this one to the id_token.
  - **Do not give the claim to the bootstrap admin.** That account is
    the break-glass when the IdP is down, and the way back from
    `WAAS_LOGIN_OIDC_ONLY`. Linked, its groups come from the IdP and,
    with `adminGroups`, so does its role: an IdP mistake then demotes
    the one account meant to survive IdP mistakes. Give administrators
    their role through `adminGroups` on their own account instead.
  - **Refusals** fail closed with the generic login message, audited
    `user.sso_link_conflict`: the named account is deactivated, or is
    already bound to a subject. No spare account is provisioned. Two
    first logins of the same subject at once are not a refusal: the one
    that loses the write finds its own subject on the account and signs
    in.
  - **A value that names no account**, or is not a string, is not a
    link request: the login goes on as without the setting, which
    usually means a new, empty account. The match is exact (no case
    folding, no trimming), so a typo ends here. The unmatched string is
    kept in the detail of that account's `user.provisioned_oidc` audit
    entry. Fixing the value in the IdP afterwards is not enough, since
    the subject is now bound to the new account and a bound subject
    never reads the claim. Recovery: fix the value, delete the spare
    account (`DELETE /api/v1/users/{id}`), have the person sign in
    again.
  - **Race-safe by the write.** `LinkOIDCSubject` is a single
    `UPDATE … WHERE oidc_subject = '' AND active`, so two subjects
    claiming one account cannot both land and a subject is never
    replaced. `Update` no longer writes `oidc_subject`: a full-row write
    from a copy read before the link would have unbound the account.
    For the same reason the SSO login itself no longer ends with a
    full-row `Update`: `SyncOIDCLogin` writes the IdP-owned columns
    (groups, email, an empty display name) and the login stamp only, so
    a password reset or a preference save made during the IdP
    round-trip survives it.
  - **After the link** the account is an SSO account: groups are
    overwritten by the IdP at every login, and the role too when
    `adminGroups` is configured, so a local admin who is not in those
    groups becomes a user at the linking login, the last admin included
    (the OIDC role sync exemption below; undone by adding the group).
    Every role the IdP changes at a login, this one included, is
    audited `user.role_synced_oidc` with the new and the previous role.
    Without `adminGroups` the role is untouched. The local password
    still signs in unless `WAAS_LOGIN_OIDC_ONLY` is set, and its owner
    can still change it through `PATCH /me`. That route refuses a
    password in two cases: the account has none (provisioned by SSO;
    the user payload reports it as `hasPassword`), or
    `WAAS_LOGIN_OIDC_ONLY` is set, where no password signs in. The
    profile page hides the form in the same two cases. The identity
    fields are refused on every account with a subject; an
    administrator can still edit them.
  - There is no unlink operation.
- The authorization flow always sends **PKCE (S256)** and a **nonce**
  and verifies both at the callback (RFC 7636, OIDC Core §3.1.2.1),
  nothing IdP-specific; the client secret is always sent, so the
  provider may mark the client public or confidential.

### Account deletion and personal namespaces

A personal namespace (`waas-alice`) carries its owner's account id in
`waas.xorhub.io/owner`, and the webhook refuses any other id there. Left
behind after the account is deleted, it would refuse a later account of
the same username, which gets a new id.

- The api-server refuses to delete an account that still owns a workspace
  or a retained volume. Once the row is gone, and only then, it leaves a
  Secret `waas-deleted-user-…` in the workspaces namespace, labelled
  `waas.xorhub.io/deleted-owner: <id>`. It holds no right on namespaces.
  A marker the cluster refuses is logged; the deletion stands.
- The operator's namespace janitor lists those markers every 30 s (Secrets
  are never watched) and deletes the namespaces that carry the
  operator's managed-by label **and** that owner id, when they are
  empty, whatever their cleanup policy: `Retain` keeps a namespace for an
  owner that no longer exists. The owner label follows a name rule: the
  operator stamps it when the namespace it creates is named after the
  workspace's owner (`waas-alice`, or `waas-alice-<suffix>`). A shared
  namespace named otherwise carries none and is never a candidate; one
  whose name has that shape and that this owner used first carries the
  label and is reclaimed like a personal one, once empty.
- Empty is stricter than for `DeleteWhenEmpty`: no workspace targets the
  namespace, and it holds none of the following, WaaS-made or not: pod,
  Deployment, StatefulSet, DaemonSet, Job, CronJob, Service, Ingress, PVC,
  VolumeSnapshot, Secret, ConfigMap, VirtualMachine, RoleBinding,
  ServiceAccount. Not counted: the operator's pull-secret copies, its
  quota and network policy while they carry the managed-by label (without
  it an administrator took them over, and they count),
  `kube-root-ca.crt`, the `default` service account and its token.
  **Other kinds are not checked**, custom resources above all: a
  namespace holding only those is deleted with them. The operator may
  only `list` the kinds it does not manage itself.
- The deletion carries the UID and resourceVersion the namespace was
  evaluated at: one recreated or relabelled meanwhile is left for the
  next pass.
- A namespace that is not empty is kept, with a `DeletedOwnerNamespaceKept`
  event and a log line, emitted once, when the marker is removed: no
  retry, an administrator removes it by hand. The marker only stays while
  content is still terminating, a listing failed or a namespace changed
  under its deletion.

## Session transport and CSRF

The access token has two transports carrying the **same** JWT, one
credential:

- **`Authorization: Bearer`**: every non-browser client.
- **Session cookie**: browsers. `HttpOnly` (an XSS cannot exfiltrate a
  usable bearer) and `SameSite=Strict`. Its name and scope follow the
  request's scheme (the **first** element of `X-Forwarded-Proto`,
  case-insensitively: the ingress terminates TLS, and the header is a
  list as soon as a second proxy is in the path):
  - over https, `__Host-waas_session`, `Secure`, `Path=/`, no `Domain`.
    A browser stores a `__Host-` cookie on those terms only, so the
    cookie the API reads was set by the portal's own hostname. No other
    name is read over https. `Path=/` also sends it to wwt's `/ws` and
    `/p/<protocol>`: they authenticate with connection tokens, and wwt
    removes the `Cookie` header from what it relays to a desktop or to
    the waas-agent;
  - over plain http, where browsers refuse the prefix, `waas_session`,
    `Path=/api`.

  Upgrade: a browser signed in over https before this cookie was
  renamed is signed out once, and signs in again.

  What this asks of the proxies in front of the API: the **first**
  `X-Forwarded-Proto` value must be the scheme the browser used (the
  outermost proxy sets it, and replaces whatever a client sent), and
  plain http must be redirected to https rather than served. An http
  request that reaches the API is answered on the plain-http terms
  above, where another hostname of the site can set the cookie the API
  reads; this matters most with a desktops hostname
  (`desktops.host`), which is such a sibling. HSTS on the portal's
  hostname is an optional hardening on top: the browser then never
  makes the http request at all.

Name and attributes have a single owner,
`api-server/internal/middleware/session_cookie.go`: the handler sets the
cookie, the middleware reads and expires it, and a cookie cleared with
attributes that differ from the ones it was set with is a cookie the
browser keeps.

The portal uses the cookie and nothing else: no credential is stored
client-side. The frontend cannot read the cookie, so "am I signed in?"
is a `GET /auth/me` probe at boot. A 401 means signed out; a 503 or a
network failure only means the server could not tell, and the portal
offers a retry rather than signing the user out. A 401 about a session
already replaced (the boot probe racing a sign-in) is ignored; the
store versions each session for that.

`Auth` reads the header first, then the cookie; everything below
applies whichever answered. `SameSite=Strict` is affordable because the
SPA document is static and served without auth, and every authenticated
call is a same-site XHR.

**CSRF.** The guard applies to the cookie transport only. A
cookie-authenticated request is rejected unless `Sec-Fetch-Site` says
`same-origin` (`auth.SameOriginRequest`, `shared/auth/fetchsite.go`).
Without that header (not a browser, or a portal on plain http) the
`Origin` header, when present, must name the host the request was sent
to. `SameSite=Strict` is the backstop. CORS never sets `Access-Control-Allow-Credentials`: **do
not add it.**

The same gate guards `POST /auth/login`, which *mints* the cookie: only
the portal's own pages may sign a browser in. `SameSite` does not cover
it (it governs whether a cookie is sent, not set). The OIDC callback also mints the
cookie but is deliberately **not** gated: it arrives as a cross-site
navigation from the IdP, and the one-shot state cookie authenticates it.
That cookie follows the session cookie's rule
(`middleware.HostBoundCookie`): over https it is
`__Host-waas_oidc_state`, `Secure`, `Path=/`, no `Domain`, and the only
name the callback reads, so another hostname of the site cannot plant a
state that would sign a browser into someone else's account; over plain
http, `waas_oidc_state` on `Path=/api/v1/auth/oidc`. `SameSite=Lax` on
both, since the callback is a top-level navigation from another site.

**A refused cookie is expired on the spot.** When `Auth` answers 401 to
a cookie-borne token (expired, revoked, account disabled or deleted) it
also sends a clearing `Set-Cookie`: `POST /auth/logout` sits behind
`Auth` itself, so a browser whose session had died could never reach it.
Two deliberate exceptions: a **503** never clears (it says nothing about
the session, and clearing would turn a database hiccup into a
fleet-wide sign-out), and neither does a **cross-site rejection**: a
request the platform refuses to trust must not change the session.

## Session revocation (`users.tokens_valid_after`)

Access tokens are JWTs, but their statelessness stops at the api-server:
`Auth`/`StreamAuth` re-read the bearer's account (one primary-key read,
deliberately uncached) on **every** request and answer 401 when the
account is gone, disabled, its role diverged from the token's claims, or
the token was issued before `users.tokens_valid_after`. The bound is
stamped to "now" by logout (audit `user.logged_out`), admin
deactivation, role change or password reset (`PATCH /users/{id}`), and a
self-service password change (`PATCH /me`). Revocation therefore takes
effect at the next request, not at token expiry.

- **Logout is global, not per device**: the bound covers the account.
  Per-device revocation would need per-session server state (a `jti`
  denylist), deliberately not built.
- **An edit that revokes its own author ends their session in its own
  response**: `middleware.EndSession`, the single writer, expires the
  cookie **and** names the reason in the `X-Waas-Session-Ended` header
  (`password-changed`, `rights-changed`). The header exists because a
  browser cannot observe the rest: the credential is HttpOnly and
  `Set-Cookie` is unreadable from JavaScript, so without it the SPA
  renders a dead session until a later 401 and blames a generic expiry.
  The api layer is its only reader. Re-minting instead cannot work: a
  token issued in the same second as the bound is itself rejected.
- **A request is answered only for the account its page shows**: the
  session cookie is shared between the tabs of a browser, so a tab can
  still show one account when the session has become another's. The
  new portal (`frontend-next`) names the account it shows in the
  `X-Waas-User` header (`middleware.UserHeader`) on every API call,
  logout included; `Auth` answers 401 when it differs from the token's
  subject, **without** touching the cookie: the session is valid. The
  tab then drops its local state only. So signing out from a tab that
  shows another account than the browser session clears that tab only:
  the browser session stays signed in. Optional: without the header
  (other clients, the legacy portal, a tab that shows no one yet)
  nothing changes. Not covered, as they carry no header: the SSE stream
  and the wwt routes, which use their own session-scoped tokens.
- **The last active administrator cannot lose their rights through
  `PATCH /users/{id}`** (400, "promote another account first"). Enforced
  by the **write**, not by a count taken beforehand: the repository runs
  it in a transaction that first locks the admin seats
  (`SELECT … FOR UPDATE`, `api-server/internal/repository/user_sql.go`),
  because two admins dropping their rights at once write two different
  rows, neither blocks the other, and both would count a seat the other
  is vacating. The service pre-checks only to answer with a message
  instead of a rolled-back write. The rule compares the account's state
  before and after the edit, so a request touching `role` and `active`
  together is judged on what it leaves behind. Losing the last admin has
  no in-product way back (`EnsureBootstrapAdmin` only creates when the
  users table is empty). Two exemptions: the **OIDC role sync** (the IdP
  owns the role when `adminGroups` is configured, and an IdP-driven
  demotion is undone by re-adding the group), and **OIDC-only login**
  (`WAAS_LOGIN_OIDC_ONLY`), where the break-glass is a redeploy without
  the flag and the floor would only block demoting or deactivating a
  local admin nobody can sign into. Both exemptions cover edits only:
  **`DELETE /users/{id}` holds the floor in every mode**, OIDC-only
  included, through the same locked transaction (a deleted account is
  not brought back by an IdP group).
- **Already-open connections survive revocation.** A desktop tunnel is
  authorized by a `waas-connection` token that wwt verifies once, at the
  WebSocket open; an open SSE stream stays up (it only carries change
  *kinds*, never data). Revocation gates every **new** request, tunnel
  and stream.
- **The database is a hard dependency of every authenticated route.**
  When the account read fails the server answers 503, never 401 (a 401
  would make the frontend drop its auth state, signing the fleet out on
  a database blip). Routes that never touched the database now fail with
  it; a slowdown stays a slowdown because the pool is capped (25
  connections per replica, 30-minute lifetime,
  `api-server/internal/database/database.go`). Caching the read would buy
  availability back at the cost of reopening the revocation window.

The bound is never written at login: the token minted there would be
issued in the same second and die on the `iat` comparison (`iat` is
second-truncated; the bound keeps sub-second precision and the
comparison errs toward revocation).

## Admission

### Decision matrix

`WorkspaceValidator.validate` and `enforce`
(`operator/internal/webhook/v1alpha2/workspace_webhook.go`), in order:

| # | Check | Applies to | Failure → reason |
|---|---|---|---|
| 1 | owner, identity annotations, `targetNamespace`, `workloadName`, `homeVolumeName` unchanged (update) | everyone | `IdentityViolation` / `PlacementDenied` |
| 2 | home volume adoption: retained, WaaS-managed, same owner, not already the home of another live workspace (create) | everyone | `VolumeDenied` |
| 3 | shape: name and owner usable as label values (create), namespace/workload name valid, not a platform or `kube-*` namespace, reserved metadata keys, literal-only override env | everyone | `PlacementDenied` / `OverrideNotAllowed` |
| 4 | spec unchanged, or a pure pause → **admit** (grandfathering) | everyone | — |
| 5 | template missing → **admit with warning** (GitOps ordering; the reconciler enforces before compute) | everyone | — |
| 6 | windows template without KubeVirt | everyone | `ProtocolMismatch` |
| 7 | `homeVolumeName` on a template with `homeVolume.enabled: false` (create) | everyone | `VolumeDenied` |
| 8 | caller in `WAAS_POLICY_BYPASS` → **admit with warning** | everyone | — |
| 9 | identity resolution (trusted writer vs `userInfo`) | non-bypassed callers | `IdentityViolation` |
| 10 | placement ownership (admins excepted; at creation, a resolved default labeled `waas.xorhub.io/owner` for another user is refused: an admin relabels the namespace or changes the pattern), workload-name collision | non-bypassed callers | `PlacementDenied` |
| 11 | a policy matches | non-bypassed callers | `NoPolicyMatches` |
| 12 | image in catalog, enabled, allowed (groups + policy subset), template groups | non-bypassed callers | `ImageNotInCatalog` / `ImageDisabled` / `ImageNotAllowed` |
| 13 | tag discipline | non-bypassed callers | `ImageTagPolicy` |
| 14 | template protocol served by the image | non-bypassed callers | `ProtocolMismatch` |
| 15 | overrides allowed by template ∩ policy; schedule override valid | non-bypassed callers | `OverrideNotAllowed` |
| 16 | sizing within image min/max and policy `perWorkspace` (desktop, then template sidecars) | non-bypassed callers | `ResourcesOutOfBounds` |
| 17 | count and aggregates within policy | non-bypassed callers | `QuotaExceeded` |

Denials read `[Reason] human message with the numbers` (`deny`), surface
verbatim in kubectl, map to HTTP 403 in the api-server, land in the CR's
`Ready` condition through the reconciler, and are parsed by the portal.
The functions behind steps 11–17 live in `operator/pkg/policy` and are
shared by the webhook, the reconciler and the api-server, so the three
cannot disagree.

**Second line (reconciler).** The same evaluation re-runs just before
compute creation: it covers the admission TOCTOU race (two parallel
creates), templates that arrived after the workspace, and images
disabled in between. Running pods are never torn down by policy;
pre-governance workspaces are grandfathered while they run, until their
next spec change or their next start, and count toward quotas. Pausing
is exempt because it only frees compute; resuming re-runs the full
check. So does every start of a workspace that is down, in the
reconciler (see below).

**Pause and schedule.** `spec.paused` is an intent, and the operator
never clears it. Under an uptime/downtime schedule
(`operator/pkg/schedule`, conflict rule B):

- A pause holds until the next planned start, whoever made it: a portal
  action, a creation paused, the idle sweeper. All three go through the
  api-server, which stamps `waas.xorhub.io/manual-state-at`; the pause
  holds until the first uptime edge after that stamp.
- At that edge the schedule starts the workspace again, with
  `spec.paused` still `true`. A paused workspace holds no running slot,
  so this start runs the second-line check first, as a resume runs the
  webhook's, its siblings read past the informer cache. The check is
  gated on the workload (scaled to 0, VM stopped), never on the phase:
  once started, a desktop is not stopped by policy, crash-looping
  included. Refused (running quota reached, image disabled since), the
  workspace stays `Paused`, its `Ready` condition carries the denial,
  and the start is retried every 30s. A manual resume stays possible.
- A workspace its schedule stopped (`spec.paused` false) goes through
  the same check each time it starts, at an uptime edge or by a manual
  resume: starts of a stopped workspace are evaluated by the reconciler,
  under the rules of the moment. Refused, it stays `Stopped`, its
  `Ready` condition carries the denial, and the start is retried every
  30s. Its placement is not judged again: `spec.targetNamespace` is
  immutable and was judged at admission, so a namespace pattern changed
  since does not hold the start back.
- A bare Pod (`workload.kind: Pod`) is the exception: down, it has no
  workload object, so each of its starts is judged as a first creation,
  placement included. Refused, it reports `Failed`, with an event at
  every retry. A reload deletes the pod, so a reloaded pod is judged
  again before it is recreated.
- A `spec.paused` set with kubectl or GitOps carries no stamp: during an
  uptime window the schedule decides and the workspace starts, through
  the same check. To hold such a pause until the next start, write the
  annotation with it.
- The quota therefore never reads `spec.paused` alone
  (`Workspace.HoldsCompute`): a paused workspace counts as running, in
  the webhook, the reconciler and the portal views, once the operator
  reports it `Provisioning`, `Running` or `Failed`. So a workspace just
  paused keeps its slot until the operator reports it `Paused`: the
  portal's "pause another first" waits for that before it creates. The
  API's `paused` follows the same reading (`pauseHolds`): `false` once a
  schedule started the workspace again. A workspace its schedule
  stopped (`Stopped`, not paused) keeps its slot: it starts again on its
  own. It keeps it while its start is refused too: of two stopped
  workspaces over a quota lowered since, neither starts until one is
  paused or deleted. Pausing frees a running slot
  (`maxRunningWorkspaces`) and aggregate CPU and memory. It frees
  nothing of `maxWorkspaces` or of aggregate storage: there only a
  deletion helps, with the home volume for storage (a retained volume
  still counts).
- The idle sweeper reads the same state (a pause that holds is never
  stamped twice), and its idle clock also counts
  the last uptime edge: a desktop started at 08:00 is not suspended at
  08:05 for a last session dating from the day before.

### Adding a field to the Workspace spec

The registry tests (`operator/pkg/policy/overrides_registry_test.go`)
keep the build red until the new field is either:

1. **governed**: an `OverridableField` const + Enum marker + entry in
   `AllOverridableFields()` and `OverridableFieldDescriptions()`
   (`operator/api/v1alpha2/workspacetemplate_types.go`), the JSON field
   claimed in `overrideClaims`/`specClaims`
   (`operator/pkg/policy/overrides.go`; a right consumed outside the
   spec goes in `connectTimeRights`), `make manifests`, and a case in
   the enforcement-matrix test; or
2. **exempt**: an entry in `specExempt` with the reason.

Nothing else to touch: the CRD enum, the api-server validation, the
admin editors (`GET /api/v1/meta/override-fields`) and the enforcement
all derive from that single registry.

## Idle disconnect (`lifecycle.idleDisconnectAfter`)

An open session always counts as activity for
`lifecycle.idleSuspendAfter`, so a desktop left open in a forgotten tab
is never paused. `lifecycle.idleDisconnectAfter` (a duration, at least
`2m`) ends a session left without input, which lets the idle sweeper
then see the workspace as idle.

- **Opt-in**: a policy that does not declare the field never ends a
  session for inactivity, whatever the protocol. The KasmVNC client's
  own 20-minute cut is pushed out of reach for that reason
  ([kasmvnc-internals.md](kasmvnc-internals.md), § Portal integration).
  A template that sets KasmVNC's server-side `user_session.idle_timeout`
  has declared a timeout of its own, which keeps working.
- **Path**: `/connect` resolves the connecting user's policy and sends
  the bound as `capabilities.idleDisconnectSeconds`, for workspaces and
  remote workspaces alike. `DesktopPane` runs the one timer, for every
  viewer (guacd, kasmvnc, selkies): key, pointer, touch and wheel input
  on the pane, and inside the same-origin iframe of the two clients that
  have one. It compares timestamps, since a background tab throttles its
  timers. One minute before the deadline the pane shows a warning with a
  "stay connected" button (any input does the same); on expiry it
  unmounts the viewer, the ordinary disconnect. In a split view each
  pane counts for itself. Input in the session menu counts for its
  pane, and so does a file upload from that menu for as long as it runs.
- **No wake-up by a forgotten tab**: the connect page resumes a paused
  workspace only when it is opened on one. A workspace paused under an
  open page (the idle sweeper, after this disconnect) shows a
  "suspended" screen with a Resume button. The split view never
  resumes: a pane only offers Retry.
- **A soft control**: the portal applies it, not the proxy. Retry
  reconnects at once, and someone who bypasses the portal's script is
  not disconnected. It bounds forgotten sessions, not a determined user.
- **Input only**: output is not activity. Watching a video, or a long
  build scrolling in a terminal, is an idle session.
- **Known limits**: input the portal page never sees does not count.
  A gamepad on Selkies (polled by its client, no DOM event), input in a
  window the desktop client opened on a second screen, and an upload
  made inside the Selkies client (its own transfer, which reports
  nothing to the page) all leave the session idle.

## Threat model

| Threat | Mitigation |
|---|---|
| Bypass the portal with kubectl | Enforcement is the **admission webhook** (`FailurePolicy=Fail`) + reconciler re-check; the portal implements no rule of its own. |
| Spoof another owner (`spec.owner: bob`) | Untrusted callers must have `owner == userInfo.username`; owner immutable afterwards. |
| Self-grant groups via annotations | Identity annotations only accepted from `WAAS_TRUSTED_WRITERS`; forged ones are denied; immutable post-creation. |
| Escalate by editing the CR (bigger resources, other template) | Every spec change re-runs the full matrix. |
| Quota race (two parallel creates) | The reconciler re-checks against granted capacity before creating compute; the loser goes `Failed/QuotaExceeded`. |
| Hijack another user's data or namespace | Home volume adoption (retained, same owner) is checked for every caller, bypass subjects included; placement ownership for every policy-governed caller. |
| Webhook outage | `FailurePolicy=Fail`: no admission while down, availability traded for integrity. |
| Rogue admin / compromised api-server SA | CR and Secret writes are scoped to the platform namespace (Role); its cluster-wide grants (`helm/waas/templates/api-server/roles.yaml`) are reads, retained-PVC deletion and `pods/exec` for session resize (ADR 0006). Catalog and policy edits are audited; the bypass list is short, explicit and Helm-reviewed. |
| Stale groups (user removed from an IdP group) | Groups are frozen per workspace at creation and re-evaluated by the sweeper/reconciler with the stored identity. Residual: an existing workspace keeps the groups it was created with. |
| Stolen or outliving access token | Every authenticated request re-checks account state and `tokens_valid_after`. Residual: already-open tunnels and SSE streams last until they close. |

Residual gaps (assumed): identity annotations are not re-synced when a
user's groups change; `WAAS_POLICY_BYPASS` holders are exempt from
policy (not from the immutability, shape, adoption or capability checks), so
the list stays limited to the GitOps SA and break-glass.

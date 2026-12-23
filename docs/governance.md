# Workspace governance — catalog, policies, enforcement

Admin-defined guardrails for self-service workspaces: the admin approves
**images** (catalog) and assigns **limits** (policies) to IdP (OIDC)
users/groups; users deploy freely inside that envelope, whether they go
through the portal or straight at the Kubernetes API.

## Data model

```
OIDC IdP (groups claim)                      Workspace CR
        │                                        │ spec.templateRef
        │ mirrored: users.user_groups            ▼
        │ + identity annotations           WorkspaceTemplate
        ▼                                        │ spec.image (verbatim)
WorkspacePolicy ── images[] ───────────►  WorkspaceImage
 (who may use how much)                    (what is approved, for whom)
```

- **`WorkspaceImage`** (`wsi`): one approved image — exact ref (pin the
  digest), protocols, architectures (→ node affinity ARM64/AMD64),
  `enabled` kill-switch, `allowedGroups` global restriction, and default/
  min/max sizing.
- **`WorkspacePolicy`** (`wsp`): priority, subjects (`User`/`Group`),
  image subset, limits (`maxWorkspaces`, `maxRunningWorkspaces`,
  `perWorkspace`, `aggregate`, `defaults`), lifecycle
  (`idleSuspendAfter`, `maxLifetime`), session rights (`clipboard`,
  `fileTransfer`, `audio`, `watermark` — see below).
  `maxWorkspaces` caps OWNERSHIP (paused workspaces count — their home
  PVC still holds storage) while `maxRunningWorkspaces` caps compute
  CONCURRENCY (paused workspaces and retained volumes don't count);
  the latter is enforced at both transitions into compute: creating a
  non-paused workspace and resuming a paused one.
  `perWorkspace` cpu/memory and the image's `resources.min`/`max` size
  the desktop container alone (what the portal slider sets), while
  `aggregate` and the portal's "used" numbers count the whole pod: on
  kasmvnc a workspace's load adds the `kasmvnc-sidecar` container's limit
  (`operator/pkg/policy.LoadOf`, numbers shared from `shared/kasmvncsidecar`)
  — needed because the namespace `ResourceQuota` an `aggregate` cap
  renders sums every container the same way (`docs/kasmvnc.md` § Pod
  shape). The sidecar is counted even where the operator won't inject
  it (`operator.kasmvncSidecar.enabled: false`, or no `VNC_PW`): neither is
  knowable from the quota math, so it stays conservative and identical
  in the api-server and the operator. A template's own
  `workload.sidecars`/`initContainers` count the same way, and must set
  cpu and memory limits under an aggregate or a sidecars compute cap
  (`templates-and-protocols.md` § Sidecars and init containers).
  `perWorkspace.sidecars: {cpu, memory}` caps what those template
  containers weigh, whatever the desktop's size — see
  [Sidecars cap](#sidecars-cap-limitsperworkspacesidecars) below.
  `limits.defaults` is the sizing the portal pre-selects on the creation
  sliders when the image declares no `resources.default` (image wins);
  it is display-only and never enforced.
- A user's **effective images** = enabled catalog ∩ policy `images`
  ∩ image `allowedGroups` match. A template adds its own `allowedGroups`
  on top (see below): the user can deploy a template only if its image
  is in their effective images **and** the template's groups match. The
  same functions (`operator/pkg/policy.AllowedImages`, `TemplateAllowed`)
  feed the webhook, the reconciler and the portal — they cannot disagree.

### Template groups (`WorkspaceTemplate.spec.allowedGroups`)

A template may restrict itself to IdP (OIDC) groups, with the same
meaning as the image's `allowedGroups`: one matching group in the list
suffices (OR); empty or absent means no extra restriction. The image and
template lists combine with **AND**: the image stays the ceiling, a
template can only narrow it, never open an image to someone the image
excludes.

| image `allowedGroups` | template `allowedGroups` | who can deploy |
| --- | --- | --- |
| empty | empty | any authenticated user, still subject to a matching WorkspacePolicy and that policy's image subset |
| `[dev]` | empty | `dev` |
| empty | `[team-a]` | `team-a` |
| `[dev, ops]` | `[team-a]` | (`dev` or `ops`) AND `team-a` |

- Enforced by the admission webhook and the reconciler (a `kubectl`-created
  Workspace is refused too), not just hidden in the portal; denials carry
  the `ImageNotAllowed` reason.
- Group names are exact and case-sensitive.
- A user's groups are stamped on the Workspace (annotation
  `waas.xorhub.io/groups`) when it is created, so a group change affects
  NEW workspaces only; existing workspaces keep the groups they were
  created with, including when they resume. Local accounts have the
  groups an admin assigns (user creation or edit); SSO accounts get theirs
  overwritten from the IdP groups claim at each login.
- Admins still see and edit every template; a user's list hides the
  templates they may not deploy (except those their existing workspaces
  reference).

### Sidecars cap (`limits.perWorkspace.sidecars`)

```yaml
spec:
  limits:
    perWorkspace:
      cpu: "2"            # the desktop container
      memory: 4Gi
      sidecars:           # the template's own sidecars + init containers
        cpu: 500m
        memory: 256Mi
```

One bound for a template's `workload.sidecars` **and**
`workload.initContainers`, independent of the desktop's size. The value
compared is computed the way Kubernetes sizes a pod, per resource:

```
max( Steady , PeakInit )
  Steady   = sum of the limits of the sidecars and of the restartable
             init containers (restartPolicy: Always)
  PeakInit = the largest limit among the init containers that run to
             completion (they run one at a time: never their sum)
```

So sidecars at 400m with an 800m init container weigh 800m (denied under
a 500m cap), and 400m with a 300m init container (allowed).

- **Absent = no cap** (open): a policy without the block behaves as
  before, and an unset `cpu` or `memory` leaves that resource uncapped.
- **Zero is a cap**: `sidecars: {cpu: "0"}` admits no template whose
  sidecars or init containers have a cpu limit above 0; a template
  without any still passes. A negative value is refused by the REST API
  and the portal editor.
- The `kasmvnc-sidecar` the operator injects is **not counted**: it is
  the platform's, not the template author's. (It still counts in
  `aggregate`.)
- Exceeding it denies the workspace `[ResourcesOutOfBounds]`:
  `policy "p" caps sidecars cpu at 500m per workspace (got 800m)` (or
  `sidecars memory`). Like the limits requirement, it is checked on a
  transition into compute: a workspace created paused is denied at
  resume.
- A cap cannot hold a container of unknown weight: under it, as under an
  aggregate compute cap, every template sidecar and init container must
  set both `resources.limits.cpu` and `.memory` — both, even when the
  bound caps only one of them (the uncapped resource stays unbounded in
  value, but must be declared). Otherwise the workspace is denied
  `[ResourcesOutOfBounds]`: `policy "p" caps sidecars compute but the
  template's container "c" does not set both cpu and memory limits`.
- Computed by `operator/pkg/policy.SidecarFootprintOf` — the same
  function behind the aggregate's pod total and the template's
  `sidecarOverhead` in the REST API.
- **When it is checked.** Like the other per-workspace caps, when the
  workspace spec changes (create, resume, edits). A template edited
  after a workspace runs reaches that workspace at its next reload
  without a governance check (the same grandfathering as the template's
  `resources` today); its next resume is checked.
- **Known undercount.** A run-to-completion init container declared
  after a restartable one is not added to it as Kubernetes does
  (`shortcut:` on `SidecarFootprint`), so the pod total can be
  undercounted for a template mixing the two in that order.

## Policy resolution (validated decision)

Among policies whose subjects match the user, the **highest
`spec.priority` wins and applies as a whole — no field merging**. Ties
break on the lexicographically smallest name and emit a warning.
`subjects: []` matches every authenticated user; ship a `default`
policy at priority 0 as the restrictive fallback. **No matching policy
= denial** (fail closed). Convention: 0 default, 100–999 groups,
1000+ per-user exceptions, 10000 the `admins` policy.

### Admin all-rights policy

Admins are subject to the admission gates like everyone else — the
escape hatch is the bootstrapped `admins` WorkspacePolicy (priority
10000, subject `User:admin` + your IDP admin groups): no
`limits`/`lifecycle` fields (absent fields constrain nothing — the
quota/TTL checks are all nil-guarded), whole catalog, every override
field, remote workspaces on. This keeps the bypass **explicit and
auditable** (a CR in Git, visible in effective-policy) instead of a
code path, and leaves fail-closed intact for every other user.
Canonical channel: `gitops/governance/policies.yaml`; the chart can
render the equivalent (`adminPolicy.*`, disabled by default) when it is
the sole governance source — never enable both for the same name.

### Bootstrap default policy

Fail-closed cuts both ways: with zero policies in the cluster (no
GitOps, `adminPolicy` off), **no one** can create a workspace, not even
regular users — "no matching policy = DENY" applies uniformly.
`defaultPolicy.*` (`values.yaml`) renders a catch-all `WorkspacePolicy`
at priority 0 (the CRD's own "default fallback" convention, no
`subjects` = every authenticated user) with a modest quota (3
workspaces, per-workspace/aggregate caps, 2h idle-suspend, 14-day
max-lifetime). Defaults **on**, same doctrine as `adminPolicy` and the
catalogs above: a visible, auditable CR, editable/removable afterwards,
disabled once `gitops/governance/policies.yaml` defines the equivalent
— never both at once for the same name.

### Bootstrap catalog entries

Same doctrine, for the catalog side: the chart can render the two
official registry-wide `WorkspaceImage` entries (`catalogs.*` in
`values.yaml`) so a first install already has a non-empty picker
instead of waiting on GitOps. `catalogs.waasImages` (registry
`ghcr.io/xorhub/waas-workspace-images`) defaults **on**; `catalogs.kasm`
(registry `docker.io/kasmweb`, `kasmvnc`-only) defaults **off** since
it's an extra data plane an admin opts into. Both sync their picker
metadata live from a per-waas-minor catalog, both published by the
`waas-workspace-images` repo: `catalogs/<X.Y>/catalog.yaml` for its own
images and `catalogs/<X.Y>/catalog-kasmweb.yaml` for the upstream
kasmweb ones (see `docs/image-catalog.md`). Canonical channel:
`gitops/governance/images.yaml`; disable the matching `catalogs.*` flag
once that takes over, same never-both-at-once rule as `adminPolicy`.

## Identity binding (trusted-writer model, validated decision)

- Portal path: the api-server authenticates against the OIDC IdP, then
  writes `spec.owner` (platform UUID) plus the identity annotations
  `waas.xorhub.io/username` and `waas.xorhub.io/groups`. The webhook
  accepts those **only** from the SAs listed in `WAAS_TRUSTED_WRITERS`
  (set by Helm to the api-server SA).
- Direct kubectl: identity comes from the request `userInfo`;
  `spec.owner` must equal the authenticated username and the identity
  annotations must be absent — anything else is denied
  (`IdentityViolation`).
- Both paths: owner and identity annotations are **immutable** after
  creation, whoever calls.
- The group mirror `users.groups` has two writers, by design:
  - **OIDC login** (when `apiServer.oidc.*` is configured in Helm): the
    IdP's `groups` claim overwrites the mirror at **every** SSO login;
    role can also be synced via `adminGroups`. Local login stays
    available as break-glass — unless disabled, see below.
  - **Admin editing** (always available): the Users page or
    PATCH `/api/v1/users/{id}` with `groups` — the only path when OIDC
    is not configured.
  A user whose mirror is empty matches only subjects-less policies:
  that is the `default`-policy-for-everyone symptom, not a priority
  bug.

### SSO identity: subject binding, PKCE, nonce

- The durable SSO identity is the id_token's **`sub` claim**, pinned in
  `users.oidc_subject` at the first login (unique index). The username
  claim is only a display/provisioning hint: an unknown subject whose
  username claim collides with **any** existing account is refused
  (audit `user.sso_link_conflict`) — many IdPs let users pick their own
  username claim, so a collision is treated as an attempted takeover,
  never as a match. The fix for a legitimate collision is an admin
  renaming or deleting the conflicting account.
- A second, narrower refusal exists on the same path: a username the IdP
  considers distinct, but which resolves to the **personal namespace of
  an existing account** (`alice.smith` vs `alice_smith`), is refused with
  the same generic message and audited `user.sso_placement_conflict`.
  The detail — both usernames and the namespace — is in the audit entry,
  never in the response. Rationale and remedy:
  `docs/accepted-limitations.md` §4.
- Consequence: the IdP's subject must stay **stable**. In Authentik
  terms, never change the provider's `sub_mode` once users have logged
  in — every account would unbind and logins would be refused as
  collisions.
- The authorization flow always sends **PKCE (S256)** and a **nonce**,
  and verifies both at the callback. Pure OIDC/OAuth standards
  (RFC 7636, OIDC Core §3.1.2.1) — nothing IdP-specific; providers may
  therefore mark the client public *or* confidential (the client secret
  is still always sent).

### OIDC-only login (`WAAS_LOGIN_OIDC_ONLY`)

`WAAS_LOGIN_OIDC_ONLY` (Helm: `apiServer.oidc.disableLocalLogin`)
disables local username/password login **for everyone without
exception, bootstrap admin included** — every account must go through
the IdP. Opt-in, never the default. Behavior:

- `POST /api/v1/auth/login` answers 404 from a guard at the top of the
  handler (route mounting unchanged, same pattern as the unconfigured
  SSO endpoints); `GET /api/v1/auth/providers` returns `local: false`,
  so the portal renders only the SSO button.
- **Fail-closed at startup**: the flag without a configured OIDC
  issuer/clientID makes the api-server refuse to start — a mistaken
  flag can never silently lock everyone out. The chart deliberately
  emits the env var **outside** the `issuerURL` block so that
  misconfiguration reaches the startup error instead of being hidden by
  Helm.
- `EnsureBootstrapAdmin` stays unconditional — the bootstrap admin
  account still exists, it just cannot log in locally while the flag is
  set. There is deliberately **no hidden bypass** for it: the
  break-glass is redeploying without the flag (a cluster-admin act,
  visible and auditable), signing in locally, fixing the IdP, then
  setting the flag back.
- Set `adminGroups` at the same time: with the flag on and
  `WAAS_OIDC_ADMIN_GROUPS` empty, no account can ever reach the admin
  role through SSO (role sync only runs when `adminGroups` is
  configured) while the bootstrap admin is unreachable — the api-server
  logs a startup warning for this combination.

### Session transport: header or cookie

The access token has two transports and they carry the **same** JWT — one
credential, not two:

- **`Authorization: Bearer`** — every non-browser client, unchanged.
- **`waas_session` cookie** — browsers. `HttpOnly` (JavaScript cannot read
  it, which is the point: an XSS can no longer exfiltrate a usable
  bearer), `Secure` when the request arrived over https (the **first**
  element of `X-Forwarded-Proto`, case-insensitively — the ingress
  terminates TLS, and the header is a comma-separated list as soon as a
  second proxy is in the path), `SameSite=Strict`, scoped to `Path=/api`.
  wwt's `/ws` and `/p/<protocol>` sit outside that scope on purpose — they
  authenticate with connection tokens.

Name and attributes have a single owner, `middleware/session_cookie.go`:
the handler sets it, the middleware reads and expires it, and a cookie
cleared with attributes that do not match the ones it was set with is a
cookie the browser simply keeps.

**The portal uses the cookie and nothing else.** No credential is stored
client-side — no `localStorage`, no in-memory token, and the SSO callback
no longer hands one back in the URL fragment. The frontend cannot read
the cookie, so "am I signed in?" is answered by a `GET /auth/me` probe at
boot; until it settles, protected routes render a loading state rather
than bouncing a perfectly valid session to the login page. A page reload
keeps the session because the cookie survives it.

That probe distinguishes three answers, and the difference matters: a 401
is "signed out", but a 503 or a network failure only means the server
could not tell — the portal then offers a retry instead of presenting the
user as signed out, since re-authenticating is not what fixes a database
failover. A 401 that arrives about a session which has already been
replaced (the boot probe racing a sign-in on a cold server) is ignored
outright; the store versions each session for exactly that. Upgrading a
browser also evicts the pre-cookie `waas-auth` localStorage entry, which
would otherwise leave a live bearer readable by the very XSS this change
was about.

`Auth` reads the header first, then the cookie. Everything below applies
identically whichever answered.

`SameSite=Strict` is affordable here even though it normally breaks cold
external links: the SPA document is static and served without auth, and
every authenticated call is a same-site XHR that carries the cookie.

**CSRF.** A cookie rides along by itself, so it is the transport a
cross-site page could abuse — a header is not, since such a page cannot
set one. A cookie-authenticated request is therefore rejected unless
`Sec-Fetch-Site` says `same-origin`. Fetch Metadata rather than a
synchronized token: every current browser sends it and a script cannot
forge it. A request without the header is not a browser (it uses the
header transport), and `SameSite=Strict` is the backstop that stopped the
cookie from being attached at all. Note `CORS` never sets
`Access-Control-Allow-Credentials` — do not add it.

The same gate guards `POST /auth/login`, which *mints* the cookie rather
than consuming one. `SameSite` is no help there: it governs whether a
cookie is sent, not whether one may be set, and a top-level form POST
lands in a first-party context. Ungated, a cross-site form carrying the
attacker's own credentials would silently sign the victim's browser into
the attacker's account — and since the portal derives identity solely
from the cookie, the victim's workspaces and clipboard would follow. The
OIDC callback also mints the cookie but is deliberately **not** gated: it
arrives as a cross-site navigation from the IdP, and the one-shot state
cookie is what authenticates it.

**A refused cookie is expired on the spot.** When `Auth` answers 401 to a
cookie-borne token — expired, revoked, account disabled or deleted — it
also sends a clearing `Set-Cookie`. The route that would otherwise do it,
`POST /auth/logout`, sits behind `Auth` itself, so a browser whose session
had already died could never reach it and would keep transmitting a dead
credential until the cookie's own `Expires` date. Two deliberate
exceptions: a **503** never clears (it says nothing about the session, and
clearing would turn a database hiccup into the fleet-wide sign-out the 503
exists to prevent), and neither does a **cross-site rejection**, which
would otherwise hand any page on the internet a one-request sign-out.

### Session revocation (`users.tokens_valid_after`)

Access tokens are JWTs, but their statelessness stops at the api-server:
`Auth`/`StreamAuth` re-read the bearer's account (one primary-key read,
deliberately uncached) on **every** request and answer 401 when the
account is gone, disabled, its role diverged from the token's claims, or
the token was issued before `users.tokens_valid_after`. That bound is
stamped to "now" by:

- `POST /api/v1/auth/logout` (audit `user.logged_out`);
- admin deactivation, role change or password reset (PATCH `/users/{id}`);
- a self-service password change (PATCH `/me`).

Deactivation, demotion and logout therefore take effect at the **next
request**, not at token expiry. Two semantics to know:

- **Logout is global, not per device**: the bound covers the whole
  account, so logging out on one browser ends the account's sessions
  everywhere. That is the intended default for a security control —
  per-device revocation would require per-session server state (`jti`
  denylist), deliberately not built.
- **An edit that revokes its own author signs them out on the spot.** Two
  paths reach it: a self-service password change (`PATCH /me`) and an
  admin demoting, deactivating or password-resetting their **own** account
  (`PATCH /users/{id}` with `id` = the caller). Both end the session in
  their own response — `middleware.EndSession`, the single writer:
  it expires the cookie **and** names the reason in an
  `X-Waas-Session-Ended` header. The header exists because a browser
  cannot observe the rest: the credential is HttpOnly and `Set-Cookie` is
  unreadable from JavaScript, so without it the SPA renders a dead
  session until some later request happens to 401 — and then blames a
  generic expiry for what the user deliberately did. The api layer is its
  only reader, so any endpoint that revokes its own caller is covered
  without repeating the rule client-side. Re-minting instead cannot work:
  a token issued in the same second as the bound is itself rejected (the
  second-truncated `iat` comparison below).
- **The last active administrator cannot lose their rights through
  `PATCH /users/{id}`.** A demotion or deactivation that would leave zero
  active admins is refused with `400` ("promote another account first").
  Enforced by the **write**, not by a count taken beforehand: the
  repository performs it inside a transaction that first locks the admin
  seats (`SELECT … FOR UPDATE`), because two admins dropping their rights
  at the same moment write two *different* rows — neither blocks the
  other, and both would count a seat the other is about to vacate. The
  service still pre-checks, but only to answer with the message instead
  of a rolled-back write.
  Two deliberate exemptions:
  - **The OIDC role sync is not covered.** When `adminGroups` is
    configured the IdP owns the role, and refusing its verdict would make
    the platform disagree with the directory it declares authoritative.
    Safe because the outcomes differ: an IdP-driven demotion is undone by
    re-adding the group and signing in again.
  - **`WAAS_LOGIN_OIDC_ONLY` switches the floor off entirely.** The floor
    exists because the loss has no way back; in that mode it does — the
    documented break-glass is a redeploy without the flag, signing in as
    the bootstrap admin. What the floor would do instead is block the
    cleanup of a local admin account nobody can sign into any more. Losing the last one has no
  in-product way back — it would take a database edit, or a redeploy
  against an empty database for `WAAS_ADMIN_PASSWORD` to seed a new one
  (`EnsureBootstrapAdmin` only ever creates when the users table is
  empty; it never re-applies the env password to an existing account).
  The rule compares the account's state before and after the edit, so a
  request touching `role` and `active` at once is judged on what it
  actually leaves behind.
- **Already-open connections survive revocation.** A desktop tunnel is
  authorized by a `waas-connection` token that wwt verifies **once**, at
  the WebSocket open — a revoked or deactivated user keeps an
  in-progress desktop until that connection closes. Likewise an SSE
  stream already open stays up (it only ever carries change *kinds*,
  never data; a revoked client can no longer re-fetch anything through
  the API). Revocation gates every **new** request, tunnel and stream.
- **The database becomes a hard dependency of every authenticated route.**
  The check is one primary-key read per request; when it fails the server
  answers 503, never 401 (a 401 would make the frontend drop its auth
  state, so a database blip would sign the whole fleet out). The accepted
  trade: routes that never touched Postgres — listing or pausing a
  workspace, `/meta/*`, all Kubernetes- or memory-backed — now fail with
  it. An outage that used to leave the portal partly usable takes it fully
  dark. A mere *slowdown*, however, stays a slowdown: the Postgres pool
  is capped (25 connections per replica, 30-minute lifetime), so slow
  reads queue in the pool instead of amplifying into connection
  exhaustion on the database server. Immediate revocation is worth that;
  caching the read would buy the
  availability back at the cost of reopening the window this closes.

The bound is never written at login: the token minted there would be
issued in the same second and die on the `iat` comparison (`iat` is
second-truncated; the bound keeps sub-second precision and the
comparison errs toward revocation).

### Clipboard policy

`spec.clipboard` gates the two clipboard directions independently
(`copyFromWorkspace`, `pasteToWorkspace`; absent = allowed). The
api-server resolves the CONNECTING user's policy at session start and
stamps the grant into the connection token; the wwt proxy enforces it by
filtering `clipboard` streams in both directions and clamps the
overlay's live toggles to the grant. No policy match = both directions
denied (fail closed) while the session itself still opens.

On the **kasmvnc** data plane there is no guacd tunnel to filter:
enforcement is container-side instead. The operator derives KasmVNC DLP
directives from the workspace **owner's** resolved policy at reconcile
and stamps them into the mounted `kasmvnc.yaml`, so a policy denial
actually disables copy/paste inside the container (see
`docs/kasmvnc.md` and the full precedence map in `docs/clipboard.md`).
Either way the policy stays the sole security authority — templates and
connection params can only restrict further, never widen.

### File transfer policy (`spec.fileTransfer`)

`spec.fileTransfer` gates the two file directions independently
(`upload`, `download`) and, unlike the clipboard, is **opt-in: absent =
both denied** — a wider channel, and the behavior every data plane had
before the field existed. Resolved like the clipboard: the api-server
reads the CONNECTING user's policy at `/connect` and stamps the grant
into the connection token (`fileTransfer`) and the session capabilities
(`fileUpload`/`fileDownload`); no params clamp it. Enforcement points:
on **kasmvnc**, wwt gates the portal's Files section (the `kasmvnc-sidecar`
routes: list needs either direction, download and upload their
own) on the CONNECTING user's grant — the governed path, enforced
outside the session container (`docs/kasmvnc.md` § Files, ADR 0003);
and the operator reads the workspace **owner's** policy at reconcile to
turn the image's printer service on when `download` is granted
(print-to-PDF then download, the same egress class — a soft,
in-container gate: `docs/kasmvnc.md` § File transfer, printing,
watermark). The kasmvnc downloads surface (`/api/downloads`,
`/Downloads`) stays blocked for everyone whatever the grant (one
auditable route), and so do the guacd sftp/drive parameters: guacd
protocols have no file-transfer route yet. Fail-closed on resolution
failure, like every right here.

### Audio policy (`spec.audio`)

`spec.audio` gates the session's sound per direction (`playback`: the
workspace's sound in the browser; `microphone`: the browser's microphone
into the workspace) and, like file transfer, is **opt-in: absent = both
denied**. Resolved the same way: the api-server reads the CONNECTING
user's policy at `/connect` and stamps the grant into the connection
token (`audio`) and the session capabilities (`audioPlayback`,
`microphone`); no params clamp it. Enforcement point: on **kasmvnc**,
wwt gates the session menu's audio links (the `kasmvnc-sidecar` container's
`/audio` and `/mic` WebSockets, one grant each) on the CONNECTING user's
grant — enforced outside the session container, the governed path
(`docs/kasmvnc.md` § Audio, ADR 0004). The guacd protocols do **not**
apply the grant (ADR 0005 § Unenforced decisions): vnc's audio is
`enable-audio` + the template's `exposeAudioPort`, with no microphone;
rdp's plays unless `disable-audio` is set. The chart's bootstrap default
policy grants `playback` (plain usability, no egress) and not the
microphone (a live capture of the user's surroundings); the admin
policies grant both. Fail-closed on resolution failure, like every right
here.

### Watermark (`spec.watermark`)

`spec.watermark` is a text template rendered over the desktop of the
governed users' **kasmvnc** sessions (no guacd equivalent). Xvnc expands
`strftime` directives live (`%H:%M`), and the WaaS token `{user}` is
replaced by the workspace **owner's** username at reconcile — the
operator stamps the result into the mounted `kasmvnc.yaml` next to the
clipboard DLP keys. Empty/absent = no watermark, also on resolution
failure (the deterrent is the permissive side; the hard gates are what
fail closed). Single quotes, `$` and control characters are refused by
the CRD (max 200 characters; the admin API mirrors both as a 400):
KasmVNC's `vncserver` expands `${NAME}` and hands the text to Xvnc
single-quoted and unescaped through a shell. It is a **soft control**: Xvnc renders it inside the
user's own container (`docs/kasmvnc.md` for the threat model and the
username sanitization).

### Override restriction (`spec.overrides`)

`spec.overrides.allowedFields` bounds instantiation-time template
overrides for the governed users; the effective allow-list is the
intersection with the template's own `overrides.allowedFields` (see
`docs/templates-and-protocols.md`). Block absent = no policy
restriction; empty list = all overrides forbidden. Admins bypass both
lists, template owners only the template one.

#### Governable fields — single registry

The list of valid `allowedFields` values lives in ONE place:
`AllOverridableFields()` + `OverridableFieldDescriptions()`
(`operator/api/v1alpha2/workspacetemplate_types.go`) and the enforcement
claims in `operator/pkg/policy/overrides.go`. The CRD enum (kubectl and
GitOps validation), the api-server's policy validation, the admin UI
(`GET /api/v1/meta/override-fields` feeds the policy and template
editors) and the enforcement all derive from it — no duplicated list
anywhere, guarded by tests (below).

| Field | Grants | Enforced at |
|---|---|---|
| `env` | merge env vars over the template's | admission (creation/update) |
| `securityContext` / `podSecurityContext` | replace the container / pod security context | admission |
| `volumes` | add volumes and mounts — no longer granted by the chart's bootstrap default policy (it used to be); re-grant it explicitly via `defaultPolicy.overrides.allowedFields` | admission |
| `nodeSelector` / `tolerations` | steer pod scheduling | admission |
| `resources` | choose the sizing — **`spec.resources` present = override, whatever its values**; policy limits keep bounding them separately | admission |
| `protocol` | pick the default protocol among the template's | admission |
| `protocolParams` | tune guacd parameters at connect time; the template's per-protocol `userParams` stays the fine-grained name filter | api-server `/connect` |
| `schedule` | replace the uptime/downtime crons | admission |
| `placement` | target a namespace deviating from the resolved default pattern (ownership still checked separately for every caller) | admission |
| `metadata` | add labels/annotations on the workload; the reserved-keys denylist (`pkg/metakeys`) applies on top, always | admission |

Fail-closed rules: a field absent from the template's list is denied
(owner/admin excepted); if the policy declares `overrides`, the field
must be in BOTH lists. **Pausing is exempt** — it only frees compute, so
a grandfathered workspace that no longer complies can always be paused;
resuming re-runs the full check.

#### Adding a new field to the Workspace spec

The registry tests (`operator/pkg/policy/overrides_registry_test.go`)
force the decision — the build stays red until the new field is either:

1. **governed**: add an `OverridableField` const + Enum marker + entry in
   `AllOverridableFields()` and `OverridableFieldDescriptions()`, claim
   the JSON field in `overrideClaims`/`specClaims`, run `make manifests`,
   add its case to the enforcement-matrix test; or
2. **exempt**: add it to `specExempt` with the reason (e.g. checked by a
   dedicated webhook rule, cosmetic only).

Nothing else to touch: CRD, api-server validation, UI editors and
enforcement follow automatically.

### Remote Workspaces opt-in (`spec.remoteWorkspaces`)

`spec.remoteWorkspaces: true` opts the governed users into the Remote
Workspaces feature (out-of-cluster machines via guacd, see
`docs/remote-workspaces.md`). Absent/false = the feature is invisible in
the portal and refused by the API (fail closed); platform admins always
have it. The flag reaches the portal through `GET /api/v1/me/quota`
(`features.remoteWorkspaces`).

### Debugging resolution

`GET /api/v1/admin/users/{id}/effective-policy` replays the exact
resolution the webhook performs and returns the resolved identity,
every policy with its match outcome (`via` = matching subject), the
winner and any tie warnings. The same view is embedded in the admin
Users page (edit dialog).

## Admission decision matrix

| # | Check (order) | Failure → reason code |
|---|---|---|
| 1 | owner / identity annotations unchanged (update) | `IdentityViolation` |
| 2 | spec unchanged on update → **admit** (grandfathering) | — |
| 3 | template missing → **admit with warning** (GitOps ordering; reconciler enforces before compute) | — |
| 4 | windows template without KubeVirt | denied (cluster fact, bypass included) |
| 5 | caller in `WAAS_POLICY_BYPASS` → **admit with warning** | — |
| 6 | identity resolution (trusted writer vs userInfo) | `IdentityViolation` |
| 7 | a policy matches | `NoPolicyMatches` |
| 8 | template image in catalog | `ImageNotInCatalog` |
| 9 | image enabled | `ImageDisabled` |
| 10 | image allowed (groups + policy subset) | `ImageNotAllowed` |
| 11 | template protocol served by image | `ProtocolMismatch` |
| 12 | sizing within image min/max and policy perWorkspace (desktop, then template sidecars against `perWorkspace.sidecars`) | `ResourcesOutOfBounds` |
| 13 | count + aggregates within policy | `QuotaExceeded` |

Denials read `[ReasonCode] human message with the numbers` — surfaced
verbatim by kubectl, mapped to HTTP 403 by the api-server, stored in the
CR's `Ready` condition by the reconciler, and shown by the portal.

**Second line (reconciler)**: the same evaluation re-runs just before
compute creation — covers the admission TOCTOU race, templates that
arrived after the workspace, and images disabled in between. Running
pods are **never** torn down by policy: pre-governance workspaces are
grandfathered until their next spec change, but they DO count toward
quotas. Lifecycle is the exception: `maxLifetime` deletes expired
workspaces (home included) from the operator; `idleSuspendAfter` pauses
session-less workspaces from the api-server's sweeper (it owns session
data), compute freed, home kept.

## Procedures

**Add an image to the catalog**: build/push via the
`waas-workspace-images` repo → add a `WorkspaceImage` in
`gitops/governance/images.yaml` (or admin console)
with the exact ref → create a `WorkspaceTemplate` using that ref →
reference it from policies (or leave `images: []`). Adding the template
without the catalog entry yields `ImageNotInCatalog` at workspace
creation.

**Change a quota**: edit the `WorkspacePolicy` (Git or console). Applies
to new creations/resumes immediately; running workspaces are untouched
until their next spec change.

**Emergency-disable an image**: `POST /api/v1/admin/images/{name}/disable`
or `kubectl patch wsi <name> --type=merge -p '{"spec":{"enabled":false}}'`.
New workspaces are blocked instantly; running ones keep working (pause
them via the console if the image is actively dangerous).

**Admin writes** (validated decision): the console edits CRDs directly —
CRDs are the source of truth, Git seeds them. Configure the ArgoCD app
with `selfHeal: false` or `ignoreDifferences` on these two kinds. A
PR-based flow can be added later for regulated setups.

## Admin console (editing model)

The image catalog **and** policies are editable from the admin UI. The
model is deliberately simple: the api-server **writes the CR directly**
(`AdminUpsertImage`/`AdminUpsertPolicy`, validated server-side, audited).

- If you run these objects through **GitOps/ArgoCD**, Git remains the
  source of truth: a UI edit is a manual override that ArgoCD overwrites
  on the next sync (keep selfHeal as you see fit). In manual/test setups
  the drift is negligible.
- Both YAML editors are **pre-filled with the whole schema** (every field,
  even empty), generated server-side from the PUT payload types
  (`GET /api/v1/meta/scaffold/{kind}`) — never a hand-maintained template.
  On edit the scaffold is deep-merged with the object (real values win),
  so admins discover every available field without leaving the editor.
- The image editor covers `spec.catalog` (the catalog-manifest sync
  source, payload key `catalog`) and **round-trips** it: the API echoes
  the spec block as `catalogSource` (the response key `catalog` already
  carries the read-only sync status) and the editor renames it back, so
  a full-spec save never wipes the sync source. An untouched all-empty
  `catalog:` scaffold block means "no catalog".
- Both sections expose a per-row **Delete** (confirm-guarded,
  `DELETE /api/v1/admin/images/{name}` / `/admin/policies/{name}`).
- **User creation** takes a group selection: chips from the known groups
  (`GET /api/v1/admin/groups` = policy Group subjects ∪ existing users'
  groups) plus free entry. No group ⇒ only subjects-less policies match
  (the `default` policy). The IdP stays the source of truth — the OIDC
  claim overwrites the mirror at the first SSO login.
- The **Fleet** dashboard has a *Remote workspaces* tab
  (`GET /api/v1/admin/remote-workspaces`, metadata only, never
  credentials): owner, target, protocol, MAC/WoL, session activity, last
  connection.

## API (portal contract)

`GET /api/v1/catalog`, `GET /api/v1/me/quota`, and under admin:
`GET/PUT/DELETE /admin/images[/{name}]`, `POST /admin/images/{name}/enable|disable`,
`GET/PUT/DELETE /admin/policies[/{name}]`, `GET /admin/usage`,
`GET /admin/groups`, `GET /admin/remote-workspaces`,
`GET /api/v1/meta/scaffold/{kind}`.
Request/response shapes are the Go models (`api-server/internal/model`),
mirrored to the frontend via tygo (`frontend/src/types.gen.ts`).

A policy's `limits.perWorkspace` follows the CR: the flat `cpu`,
`memory`, `home` keys (same names and values as before; the JSON key
order may differ) plus the nested `sidecars: {cpu, memory}`; quantities
are strings, and in this block an empty one is "no cap" (elsewhere, e.g.
`aggregate`, an empty quantity is a 400). `GET /api/v1/me/quota` keeps its flat `perWorkspace` map (the
desktop caps the sliders clamp to).

**Breaking (0.8.0, #386): `quota.sidecarOverhead` moved to
`template.sidecarOverhead`**, no alias. The overhead a workspace adds to
the aggregate on top of its desktop depends on its template (the
`kasmvnc-sidecar`, plus the template's own sidecars and restartable init
containers), so `GET /api/v1/me/quota` no longer carries it and each
template of `GET /api/v1/workspace-templates[/{name}]` does:
`sidecarOverhead: {cpu, memory}`, absent when nothing runs beside the
desktop. The create dialog subtracts it from the remaining aggregate
room. An init container run to completion that outweighs desktop +
sidecars is not in it (it depends on the chosen size); admission stays
authoritative.

A response to a successful write may carry top-level `warnings:
[string]` next to `data` (omitted when empty) — today on
`POST`/`PUT /api/v1/workspace-templates`, see
`templates-and-protocols.md` § Sidecars and init containers.

`GET /api/v1/workspace-templates[/{name}]` is **policy-scoped** (breaking
change, #342 — it used to return every template to any authenticated
user). An admin still gets every template. A user gets the templates
whose image their policy allows — the same computation as
`GET /api/v1/catalog`, so the list is what the admission webhook would
accept — plus the templates their existing workspaces still reference
(a workspace outlives a policy change; its card and settings keep
resolving its template). No applicable policy ⇒ empty list. A template
outside that set answers exactly like a missing one on every endpoint
that takes a template name: `404` on
`GET /api/v1/workspace-templates/{name}` and
`GET /api/v1/workspaces/namespace-preview`, `400 template "x" does not
exist` on `POST /api/v1/workspaces` (so a template whose image the
policy excludes is refused there, before the admission webhook — which
still judges every template the user can see). The create
dialog only offers the templates the catalog approves and shows "no
template available, contact your administrator" when there is none.

## Audit

- API server: `workspace.created/denied/paused/resumed/auto_paused`,
  `catalog.image_*`, `policy.*` in the audit table (who, what, when,
  which policy, client IP).
- Operator: `PolicyApplied` / denial-reason / `MaxLifetimeReached`
  Kubernetes Events on each Workspace + structured logs; denial reason
  and message land in `status.conditions[Ready]`.

## Threat model

| Threat | Mitigation |
|---|---|
| Bypass the portal with kubectl | Enforcement is the **admission webhook** (`FailurePolicy=Fail`, fail-closed) + reconciler re-check; the portal implements no rule of its own. |
| Spoof another owner (`spec.owner: bob`) | Untrusted callers must have `owner == userInfo.username`; owner immutable afterwards. |
| Self-grant groups via annotations | Identity annotations only accepted from `WAAS_TRUSTED_WRITERS` SAs; forged ones are denied, and they are immutable post-creation. |
| Escalate by editing the CR (bigger resources, other template) | Every spec change re-runs the full matrix above. |
| Quota race (two parallel creates) | Reconciler re-checks against *granted* capacity before creating compute; the loser goes `Failed/QuotaExceeded`. |
| Webhook outage | `FailurePolicy=Fail`: no workspace admission while down — availability traded for integrity, deliberately. |
| Rogue admin / compromised api-server SA | Its RBAC is namespace-scoped to the workspace namespace; catalog/policy edits are audited; bypass list is short, explicit and Helm-reviewed. |
| Stale groups (user removed from an IdP group) | Groups are frozen per-workspace at creation; the sweeper/reconciler re-evaluate with stored identity. Residual risk until OIDC login refresh lands — documented, and an admin can edit `users.groups` + pause offending workspaces today. |
| Stolen or outliving access token (deactivated / demoted / logged-out user) | Every authenticated request re-checks account state and the `tokens_valid_after` bound — revocation is immediate, not at token expiry. Residual: connections already open (wwt tunnel, SSE stream) last until they close — see "Session revocation". |

Residual gaps (assumed): identity annotations are not re-synced when a
user's groups change (next OIDC login will fix); `WAAS_POLICY_BYPASS`
holders are fully exempt — keep it to the GitOps SA and break-glass.

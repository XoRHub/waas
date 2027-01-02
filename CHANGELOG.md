# Changelog

## [0.10.0](https://github.com/XoRHub/waas/compare/v0.9.0...v0.10.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **operator:** on upgrade, a workspace whose latest schedule edge is 8 to 62 days old may be stopped, open session included, or started at the first reconcile. Review monthly, twice-monthly, quarterly and holiday crons before upgrading.

### Features

* **api-server:** add portalView and sessionMenuSide preferences ([#521](https://github.com/XoRHub/waas/issues/521)) ([b1b91b9](https://github.com/XoRHub/waas/commit/b1b91b963cb9df57137505600aa0b61dba3eec6f))
* **api-server:** add wallpaper modes and sign-in illustration settings to the branding ([#574](https://github.com/XoRHub/waas/issues/574)) ([b6c0e14](https://github.com/XoRHub/waas/commit/b6c0e14dcc6c48ceac0c53217554960b1792d3c1))
* **api-server:** expose the platform version on GET /api/v1/meta/version ([#520](https://github.com/XoRHub/waas/issues/520)) ([25761b0](https://github.com/XoRHub/waas/commit/25761b0a0366f5d819e18f4be6be688d89d6f62e))
* **api-server:** expose winning policy limits on admin usage rows ([#523](https://github.com/XoRHub/waas/issues/523)) ([5f2647c](https://github.com/XoRHub/waas/commit/5f2647c6a410d95516cb7a2a2dbbfc374c3ddb4f))
* **api-server:** limit and clean user display names ([#553](https://github.com/XoRHub/waas/issues/553)) ([49759c3](https://github.com/XoRHub/waas/commit/49759c353f508385726173f242bb29ce90be1e83))
* **api-server:** list a user's accessible templates and add their admin page ([#568](https://github.com/XoRHub/waas/issues/568)) ([ea1e83e](https://github.com/XoRHub/waas/commit/ea1e83e118a25fa18a894edf0f10d6e2638d7285))
* **api-server:** remember the admin templates view and redesign the list ([#554](https://github.com/XoRHub/waas/issues/554)) ([5b1e8b3](https://github.com/XoRHub/waas/commit/5b1e8b368d597a8e80bcda1bb047c5f06ccc4e88))
* **api-server:** report usage for every user and redesign the users list ([#565](https://github.com/XoRHub/waas/issues/565)) ([434b56b](https://github.com/XoRHub/waas/commit/434b56b7e22e61a2f79a2a5ab23a23a322148599))
* **api-server:** return the owner display name on admin listings ([#552](https://github.com/XoRHub/waas/issues/552)) ([483ba07](https://github.com/XoRHub/waas/commit/483ba070aa046581f4dcd044a7dc0496b3d9cf82))
* **api-server:** store and serve the instance appearance ([#550](https://github.com/XoRHub/waas/issues/550)) ([3a9ca61](https://github.com/XoRHub/waas/commit/3a9ca61269daabd4ff29be1df59ca0c19b938141)), refs [#425](https://github.com/XoRHub/waas/issues/425)
* **frontend:** new UI ([#596](https://github.com/XoRHub/waas/issues/596)) ([da42948](https://github.com/XoRHub/waas/commit/da429485d78a5de5f64c7cb6a58ab0f706381e79)), refs [#425](https://github.com/XoRHub/waas/issues/425)


### Bug Fixes

* **api-server:** answer portal requests only for the account it shows ([#579](https://github.com/XoRHub/waas/issues/579)) ([9429350](https://github.com/XoRHub/waas/commit/9429350cb900ed63fe39311e4f1d9b3fade23e85))
* **api-server:** clear a leftover delete-home stamp on a keep-volume delete ([#538](https://github.com/XoRHub/waas/issues/538)) ([d08c9c6](https://github.com/XoRHub/waas/commit/d08c9c6d25d4c3231f755a12d32e4b4212f9eece)), refs [#536](https://github.com/XoRHub/waas/issues/536)
* **api-server:** find a person's actions in the audit log ([#569](https://github.com/XoRHub/waas/issues/569)) ([3e4dcc0](https://github.com/XoRHub/waas/commit/3e4dcc0bfd0bd18cae8e4730f9d89b155d3c2e52))
* **api-server:** keep an empty override allow-list, and write the workspace sections once ([#591](https://github.com/XoRHub/waas/issues/591)) ([3cd8c3f](https://github.com/XoRHub/waas/commit/3cd8c3f6edce3b42535970c86f6bb62c647bca0a))
* **api-server:** validate account groups and machine names, and detail account changes ([#578](https://github.com/XoRHub/waas/issues/578)) ([62a53ca](https://github.com/XoRHub/waas/commit/62a53ca3f2c47af3ad813886e107b964fd15ec99))
* **deps:** bump github.com/jackc/pgx/v5 to 5.14.0 to fix a critical-severity vulnerability (CVE-2026-160082) ([#582](https://github.com/XoRHub/waas/issues/582)) ([7f32fa0](https://github.com/XoRHub/waas/commit/7f32fa006d9aa09322c74682433a115df5af5d26))
* **frontend:** align text sizes on the design and set the protocol sections apart ([#600](https://github.com/XoRHub/waas/issues/600)) ([6220bee](https://github.com/XoRHub/waas/commit/6220beef047a7e304cd0dba7e1201577130ca691))
* **frontend:** follow the design rules, described in the new DESIGN.md ([#601](https://github.com/XoRHub/waas/issues/601)) ([87a0de7](https://github.com/XoRHub/waas/commit/87a0de78fa956d03364a4e1c4ac3a42d5830d1b5))
* keep the keyboard on the desktop in use in the split view ([#598](https://github.com/XoRHub/waas/issues/598)) ([612d679](https://github.com/XoRHub/waas/commit/612d679733e384e2daf013d472626e254600a4e3))
* **operator:** announce the transition that happens, honor monthly schedules ([#522](https://github.com/XoRHub/waas/issues/522)) ([da7e490](https://github.com/XoRHub/waas/commit/da7e490a402bba55b8c3299400755d29182db07f))
* **operator:** apply the policy when a stopped workspace starts again ([#577](https://github.com/XoRHub/waas/issues/577)) ([8990640](https://github.com/XoRHub/waas/commit/8990640f3ff4d343647b8de0b9ccb57491042301))
* refuse a template, image or policy save over changes made meanwhile ([#599](https://github.com/XoRHub/waas/issues/599)) ([838fcb4](https://github.com/XoRHub/waas/commit/838fcb44980c6078dcda3dda0013725a7209100b))

## [0.9.0](https://github.com/XoRHub/waas/compare/v0.8.0...v0.9.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **helm:** a single-hostname install serving KasmVNC or Selkies must set desktops.host or desktops.allowSharedOrigin: true when upgrading.
* optional second hostname for KasmVNC and Selkies desktops ([#473](https://github.com/XoRHub/waas/issues/473))
* POST /workspaces refuses an ownerId other than the caller's own.
* a WorkspacePolicy without an audio block now mutes vnc and rdp sessions. Grant audio.playback in the policies whose users need sound; the chart's default policy already grants playback.
* without this policy field nothing disconnects for idleness, so KasmVNC sessions no longer drop after 20 minutes.
* a kasmvnc WorkspaceTemplate setting the clipboard size, session type or connection prompt keys is rejected at its next spec change. A second connection now closes the first one, and every KasmVNC workspace reports TemplateDrifted after the upgrade.
* a kasmvnc WorkspaceTemplate using a refused key, value or env var is rejected at its next spec change. Every KasmVNC workspace reports TemplateDrifted after the upgrade and is protected once resumed or reloaded.
* operator.agent.enabled and operator.agent.maxUploadSize are gone from the chart, set them per template. The Ingress no longer computes nginx proxy-body-size: with ingress-nginx, uploads above 1m fail until you set it in ingress.annotations (e.g. nginx.ingress.kubernetes.io/proxy-body-size: "1g").
* Helm operator.kasmvncSidecar.* is replaced, WAAS_KASMVNC_SIDECAR_* env is now WAAS_AGENT_*, the image and container are named waas-agent (a reserved container name in templates), and the chart requires app version 0.9.0 or later.

### Features

* add the registryAPI catalog source (Kasm registry adapter) ([#432](https://github.com/XoRHub/waas/issues/432)) ([6e0db80](https://github.com/XoRHub/waas/commit/6e0db805ebf07a14dfed1a246a9ef7f9bb2237a3))
* apply the user's key remap to KasmVNC sessions ([#510](https://github.com/XoRHub/waas/issues/510)) ([22f722b](https://github.com/XoRHub/waas/commit/22f722b12c86efa93e45b7b567c8925e6c9557b1))
* cap the upload size per WorkspacePolicy ([#454](https://github.com/XoRHub/waas/issues/454)) ([ae8f02c](https://github.com/XoRHub/waas/commit/ae8f02c071d6a69a9a487e81e5578a3a223ce042)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* configure waas-agent per template ([#443](https://github.com/XoRHub/waas/issues/443)) ([71879b5](https://github.com/XoRHub/waas/commit/71879b538bf4c3001f58f7c3806f6a4a84a68e26)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* disconnect idle sessions when the WorkspacePolicy asks for it ([#455](https://github.com/XoRHub/waas/issues/455)) ([55d0a30](https://github.com/XoRHub/waas/commit/55d0a30451ba6d4853d3f1004c7d9129ca08eca2))
* enforce the WorkspacePolicy audio grant on guacd vnc and rdp ([#457](https://github.com/XoRHub/waas/issues/457)) ([275bf48](https://github.com/XoRHub/waas/commit/275bf482464c0756c6c8f7210ebed8beba4fc81f))
* export a protocol support matrix for the website ([#456](https://github.com/XoRHub/waas/issues/456)) ([57ebef4](https://github.com/XoRHub/waas/commit/57ebef41a75872b2962d9e36803b6b263e60ff43))
* file transfer on in-cluster vnc desktops through the waas-agent ([#459](https://github.com/XoRHub/waas/issues/459)) ([703ac6f](https://github.com/XoRHub/waas/commit/703ac6f087a79470c437af679329113537bda359))
* file transfer on remote ssh workspaces over guacd's SFTP ([#460](https://github.com/XoRHub/waas/issues/460)) ([010579b](https://github.com/XoRHub/waas/commit/010579b394fba069cf9050e6fa45a2ae3b7feb41))
* file transfer on remote vnc workspaces over SFTP ([#461](https://github.com/XoRHub/waas/issues/461)) ([b32cf45](https://github.com/XoRHub/waas/commit/b32cf459a3803e0d5553124ff3bf4440e9d79889))
* flag experimental protocols in the template editor and on the portal card ([#519](https://github.com/XoRHub/waas/issues/519)) ([5990ff4](https://github.com/XoRHub/waas/commit/5990ff4c9071a4c07febd0bba329d65e0c558999))
* **frontend:** edit the home PVC spec as YAML in the template editor ([#441](https://github.com/XoRHub/waas/issues/441)) ([a4aa767](https://github.com/XoRHub/waas/commit/a4aa767ebe1ac23d4891532d804ee44220b2203d))
* **helm:** add an opt-in NetworkPolicy for the bundled PostgreSQL ([#495](https://github.com/XoRHub/waas/issues/495)) ([ebaf7cc](https://github.com/XoRHub/waas/commit/ebaf7ccd8fbe466552a650b8b691a50bc83476d0))
* **helm:** read the WaaS images catalog from the unified registry ([#435](https://github.com/XoRHub/waas/issues/435)) ([7546cd2](https://github.com/XoRHub/waas/commit/7546cd2098a5f8a5400d0c52abcc850f8df2d14f))
* **helm:** require desktops.host for annex protocols unless the shared origin is accepted ([#514](https://github.com/XoRHub/waas/issues/514)) ([140fa0f](https://github.com/XoRHub/waas/commit/140fa0f7c234870543531041e060efca4806d07e))
* let users set a bounded list of KasmVNC settings on their workspace ([#449](https://github.com/XoRHub/waas/issues/449)) ([15158c7](https://github.com/XoRHub/waas/commit/15158c70dc5127503959d19205a30395b8d913c0))
* limit the KasmVNC clipboard size per policy, one live session per desktop ([#445](https://github.com/XoRHub/waas/issues/445)) ([907eee3](https://github.com/XoRHub/waas/commit/907eee3ddcc37751f54b3e143c6d843f94bce108)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* link an SSO login to an existing local account through a claim ([#507](https://github.com/XoRHub/waas/issues/507)) ([9218e54](https://github.com/XoRHub/waas/commit/9218e54f9dcabf39067ee0fbc96f2f8da7589cd0))
* lock down the KasmVNC options that get around the WorkspacePolicy ([#444](https://github.com/XoRHub/waas/issues/444)) ([da21c80](https://github.com/XoRHub/waas/commit/da21c80f8c0a545ebf831ccbc7cfdc623d11524f)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* **operator:** make the metadata key denylist configurable ([#464](https://github.com/XoRHub/waas/issues/464)) ([7d1c10c](https://github.com/XoRHub/waas/commit/7d1c10cc94989f818ec7571bcb80c55611229640))
* **operator:** sync template namespace metadata on existing namespaces ([#462](https://github.com/XoRHub/waas/issues/462)) ([ac3e731](https://github.com/XoRHub/waas/commit/ac3e731785e856af3ba4243e9f24b44ea9cab753)), refs [#403](https://github.com/XoRHub/waas/issues/403)
* **operator:** sync workload metadata and report refused workload writes ([#463](https://github.com/XoRHub/waas/issues/463)) ([90bdc02](https://github.com/XoRHub/waas/commit/90bdc0231f1243302c7d4ffc85a3d0b350798351)), refs [#404](https://github.com/XoRHub/waas/issues/404)
* optional persistent home for workspace templates ([#440](https://github.com/XoRHub/waas/issues/440)) ([60fb27b](https://github.com/XoRHub/waas/commit/60fb27b2eca11998cb64151edb4533ba4e507249)), refs [#436](https://github.com/XoRHub/waas/issues/436)
* optional second hostname for KasmVNC and Selkies desktops ([#473](https://github.com/XoRHub/waas/issues/473)) ([3e20e64](https://github.com/XoRHub/waas/commit/3e20e64ed44d2f3379db7a5e86d59b5179ecfa90))
* per-version catalog entries (versions[], waas ranges, admin picker) ([#430](https://github.com/XoRHub/waas/issues/430)) ([f62494c](https://github.com/XoRHub/waas/commit/f62494c5b864a473d180ab78316c15c0bb901dcc))
* remove the empty personal namespace of a deleted user ([#508](https://github.com/XoRHub/waas/issues/508)) ([f74ba49](https://github.com/XoRHub/waas/commit/f74ba49ef788eb189b2df8f9d4993ff22ecb1277))
* Selkies protocol driver, linuxserver.io catalog source and template settings ([#426](https://github.com/XoRHub/waas/issues/426)) ([b3d58c0](https://github.com/XoRHub/waas/commit/b3d58c0e1fba4219635ddb255fb17badd30eae04))
* set the delegated KasmVNC settings from the portal ([#453](https://github.com/XoRHub/waas/issues/453)) ([fea460a](https://github.com/XoRHub/waas/commit/fea460a0536837074053721758146c7e4119eeee))
* tell the admin when a home volume is bigger than its template ([#506](https://github.com/XoRHub/waas/issues/506)) ([c94572c](https://github.com/XoRHub/waas/commit/c94572cd97fd51fd14822b306c7f55c66bafa21c))
* tick the KasmVNC settings users may set in the template editor ([#452](https://github.com/XoRHub/waas/issues/452)) ([8fa7755](https://github.com/XoRHub/waas/commit/8fa7755cd86ad72ac738c481b7048e8634dee260)), refs [#382](https://github.com/XoRHub/waas/issues/382)


### Bug Fixes

* a pause wins over the schedule until the next planned start ([#471](https://github.com/XoRHub/waas/issues/471)) ([4a9df6b](https://github.com/XoRHub/waas/commit/4a9df6b684eed731afd1f56f32720508b3f668b9))
* **api-server:** bind the portal's session cookies to its hostname ([#509](https://github.com/XoRHub/waas/issues/509)) ([177b7c7](https://github.com/XoRHub/waas/commit/177b7c72041b9f748286f33de3644e43265d6ceb))
* **api-server:** delete a user who has sessions or remote workspaces ([#505](https://github.com/XoRHub/waas/issues/505)) ([105684a](https://github.com/XoRHub/waas/commit/105684a3edf7d79ed17fa2f7b2baf79384c79af3))
* **api-server:** refuse the home mount paths the cluster refuses ([#492](https://github.com/XoRHub/waas/issues/492)) ([297bbe9](https://github.com/XoRHub/waas/commit/297bbe90b36727b323f4257fdef79b14a25537a2))
* **api-server:** report cluster refusals instead of a 500 ([#504](https://github.com/XoRHub/waas/issues/504)) ([eeb154a](https://github.com/XoRHub/waas/commit/eeb154a773dcca0c015aad036dd7d121747684c3))
* conflict retries, creation audit, name length, volume mounts and namespace ownership ([#479](https://github.com/XoRHub/waas/issues/479)) ([12a2b09](https://github.com/XoRHub/waas/commit/12a2b09a30da2fa83dc956663fabd1cacbd0d2f3))
* count an adopted home volume at its real size in the storage quota ([#470](https://github.com/XoRHub/waas/issues/470)) ([363d046](https://github.com/XoRHub/waas/commit/363d046f3643f920415c632c425558cb7542bbcb))
* **deps:** update go-non-major ([#477](https://github.com/XoRHub/waas/issues/477)) ([20e2c1b](https://github.com/XoRHub/waas/commit/20e2c1b7ed6cee08aba05029b55c36a6f1587ba4))
* do not re-pause a workspace that was just resumed ([#468](https://github.com/XoRHub/waas/issues/468)) ([33368dc](https://github.com/XoRHub/waas/commit/33368dc6dc9d9e4c053b01bcd1c4302833572cdb))
* drop forbidden connection params instead of refusing the connect ([#458](https://github.com/XoRHub/waas/issues/458)) ([bf4c782](https://github.com/XoRHub/waas/commit/bf4c7829fe67b93d2defbd656ab70805fe76fdec))
* **frontend:** accessible modal dialogs and shared dialog actions ([#485](https://github.com/XoRHub/waas/issues/485)) ([ac4fc71](https://github.com/XoRHub/waas/commit/ac4fc716409b01714d309cf02bdea8f9988afc04))
* **frontend:** close keyboard and screen reader gaps ([#486](https://github.com/XoRHub/waas/issues/486)) ([9a1bbce](https://github.com/XoRHub/waas/commit/9a1bbce575313fd26385a5a3463f731ad32542e6))
* **frontend:** confirm before dropping the other half of connection settings edits ([#487](https://github.com/XoRHub/waas/issues/487)) ([a9e117f](https://github.com/XoRHub/waas/commit/a9e117f11863363348149ec707802d5f1c071712))
* **frontend:** keep session sound and microphone across a reconnect ([#501](https://github.com/XoRHub/waas/issues/501)) ([91d2768](https://github.com/XoRHub/waas/commit/91d27681a1a3c0aa63f1f2ee38e6f38ed43b8308))
* **frontend:** keep split view sessions connected on split and close ([#484](https://github.com/XoRHub/waas/issues/484)) ([6149a9d](https://github.com/XoRHub/waas/commit/6149a9d428916646c408eb924b054fc42675168f))
* **frontend:** leave an untouched sizing to the template ([#503](https://github.com/XoRHub/waas/issues/503)) ([74c5f5d](https://github.com/XoRHub/waas/commit/74c5f5da1395514271dabf56d1c800194bb53f32))
* **frontend:** never resize a workspace the user did not resize ([#469](https://github.com/XoRHub/waas/issues/469)) ([db72b0e](https://github.com/XoRHub/waas/commit/db72b0e70e449bf4b7ce9298280490ab7d0f9dda))
* **frontend:** serve index.html with Cache-Control: no-cache ([#428](https://github.com/XoRHub/waas/issues/428)) ([2a23aeb](https://github.com/XoRHub/waas/commit/2a23aebc7106478b6106fd86e8454b30f8c4eaf7))
* **frontend:** surface silent errors and stop losing input ([#480](https://github.com/XoRHub/waas/issues/480)) ([882d902](https://github.com/XoRHub/waas/commit/882d9024136421a4ddd5d9c5f25dc15e0bebdfc5))
* harden ownership checks, request limits, orphan cleanup and dev targets ([#465](https://github.com/XoRHub/waas/issues/465)) ([eecda5b](https://github.com/XoRHub/waas/commit/eecda5b631e79efe0abbc7e58b41f7eab3bd1bd7))
* judge override changes by the caller's current rights, refuse creating for another user ([#467](https://github.com/XoRHub/waas/issues/467)) ([69ce955](https://github.com/XoRHub/waas/commit/69ce955cb08d7539e253100c31f39b5008254fab))
* **operator:** count and protect kept home volumes ([#502](https://github.com/XoRHub/waas/issues/502)) ([a1be0c1](https://github.com/XoRHub/waas/commit/a1be0c119c19165668b420c9455b54b1df65ad76))
* remove the KasmVNC session quality menu ([#448](https://github.com/XoRHub/waas/issues/448)) ([8f32d69](https://github.com/XoRHub/waas/commit/8f32d698da3e5c7fca747e64a75044346d83f6b2)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* show icons for Kasm registryAPI catalog entries ([#439](https://github.com/XoRHub/waas/issues/439)) ([0e327af](https://github.com/XoRHub/waas/commit/0e327af8edea20df9f75d7bc165f0697fe9ec478))
* **wwt:** throttle JWKS refetches and never block cached keys behind a fetch ([#466](https://github.com/XoRHub/waas/issues/466)) ([08a6634](https://github.com/XoRHub/waas/commit/08a6634f8ba4d783e52f61e0d3006c956c2cb6a5))


### Code Refactoring

* rename kasmvnc-sidecar to waas-agent ([#442](https://github.com/XoRHub/waas/issues/442)) ([eec51fb](https://github.com/XoRHub/waas/commit/eec51fbfb021a792f4fbf7580362282a09fe5917)), refs [#382](https://github.com/XoRHub/waas/issues/382)

## [0.8.0](https://github.com/XoRHub/waas/compare/v0.7.0...v0.8.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **operator:** 0.8.0 is a migration, not a Helm upgrade: the API moves from v1alpha1 to v1alpha2 with no conversion webhook, templates and REST fields change and the KasmVNC URLs move; back up first, check that no Workspace carries waas.xorhub.io/delete-home, and follow the upgrade guide (https://xorhub.github.io/website/installation/upgrade-0.8), which links a best-effort converter script.
* **api-server:** `GET /quota` no longer returns `sidecarOverhead`; read `sidecarOverhead` on the template instead. The `limits.perWorkspace` JSON object keeps the same keys but in a different order.
* **wwt:** the wwt session cookie is now waas_annex instead of waas_kasm; a proxy or WAF matching it by name must be updated (open sessions end at upgrade anyway).
* **api-server:** the REST field QuotaStatus.kasmvncSidecarOverhead is now sidecarOverhead, same value and shape; API clients must read the new name.
* **operator:** the template webhook now reports every refusal as [InvalidTemplate], no longer [InvalidProtocolParams]: update scripts or alerts that match the old text.
* **operator:** a WorkspaceTemplate must declare at least one protocol (no vnc/rdp entry is synthesized any more) and spec.port is removed; the REST template view and input lose the top-level port, and a create or update without protocols is a 400.
* **api-server:** carry the template home volume as the CR's homeVolume block
* **operator:** gather the template home volume fields into one claim block
* **operator:** a kasmvnc template with an empty homeMountPath now mounts the home volume at /home/kasm-user instead of /home/waas_user: the pod template changes, such workspaces roll at their next resume, and the PVC content appears under the new path. Set homeMountPath explicitly to keep the old mount.
* **operator:** move the kasmvnc config and sidebar into the protocol entry's config and options
* **operator:** the API version waas.xorhub.io/v1alpha1 is replaced by v1alpha2 as the only served and stored version, with no conversion webhook. Existing CRs must be exported, converted, deleted and re-created.
* **wwt:** KasmVNC session URLs move from /kasm/<session> to /p/kasmvnc/<session>; ingress or gateway rules not rendered by the chart must route /p/kasmvnc to wwt.
* **api-server:** serve a protocol's effective config from a generic route
* **api-server:** fold the kasmvnc managed keys into /meta/protocols
* **api-server:** report the kasmvnc sidebar as a generic session extra

### Features

* API protocol driver, capability registry, and generic REST surface ([95f15f2](https://github.com/XoRHub/waas/commit/95f15f27cc6d91553a84411ad5d0850319b99f32))
* **api-server:** carry the template home volume as the CR's homeVolume block ([f7e0bdb](https://github.com/XoRHub/waas/commit/f7e0bdb716b976fb7f499e8a8dd96e628ac2cb8b))
* **api-server:** expose each protocol's class and capabilities on /meta/protocols ([71e6cca](https://github.com/XoRHub/waas/commit/71e6cca3388fc9d4a8e5a6d8fbdc7eef9417977e))
* **api-server:** hide group-restricted templates and expose allowedGroups ([e8e7d7f](https://github.com/XoRHub/waas/commit/e8e7d7f54dc4747cf4911324fbcb8571effb0ecd))
* **api-server:** serve configAllowed and optionKeys in /meta/protocols ([8304e80](https://github.com/XoRHub/waas/commit/8304e8083aa03278129d3ca3c90cd744ae2b4cfc))
* **api-server:** serve each protocol's default user and profile-identity fact in /meta/protocols ([f93abae](https://github.com/XoRHub/waas/commit/f93abae0120d8dceb860be60fa02e1233c84f697))
* **api-server:** serve each protocol's placement rules and default ports in /meta/protocols ([756a7d7](https://github.com/XoRHub/waas/commit/756a7d79ffd9fb63b959695dacf5e024e7edd10f))
* **api-server:** serve the template imageProfile and connect as its user ([b0b197a](https://github.com/XoRHub/waas/commit/b0b197a3c211d6813aea96cf523068867f1ae4ae))
* **api-server:** sidecar footprint per template and save warnings ([0974f7c](https://github.com/XoRHub/waas/commit/0974f7cad9bf075756bf27647b7a831f41ccedb2))
* **api-server:** surface the denials a protocol does not enforce in the connect capabilities ([5f19913](https://github.com/XoRHub/waas/commit/5f19913036f8afa181b255cd46efa17de4e25e45))
* **frontend:** add the viewer registry with server-derived resize ([4ff5e04](https://github.com/XoRHub/waas/commit/4ff5e0498b6131390d9130f7d2170e33466bc772))
* **frontend:** derive the session menu from the capability matrix ([bb4f5eb](https://github.com/XoRHub/waas/commit/bb4f5eba8b38a309cf57b1aba597f1b898b9d66b))
* **frontend:** drive the image-profile inputs from the served protocol facts ([08b57b1](https://github.com/XoRHub/waas/commit/08b57b1c3db0af5354b4367e9b390e22f102e792))
* **frontend:** edit template allowedGroups with the shared GroupsPicker ([7ea72c1](https://github.com/XoRHub/waas/commit/7ea72c17f9e9b855998fa6344b9467c3f9a88f24))
* **frontend:** edit the template image profile ([3d6bb9a](https://github.com/XoRHub/waas/commit/3d6bb9afbd9def690fdcb27275f9aa4f118efb7b))
* **frontend:** frame the template's home fields in a Home volume fieldset ([355cf66](https://github.com/XoRHub/waas/commit/355cf6657a7a19383ffbe55a6ecb4c677f391df8))
* **frontend:** grouped sidebar navigation in the settings dialogs ([3fbfdc3](https://github.com/XoRHub/waas/commit/3fbfdc3684e13371359f01c1cfaf93d40411e9ab))
* **frontend:** grouped sidebar navigation in the settings dialogs ([d7865e4](https://github.com/XoRHub/waas/commit/d7865e4d1d73b9bf7b5d0ab495bab2dde781bdad))
* **frontend:** one pill per sidecar and init container in the templates list ([7445b7d](https://github.com/XoRHub/waas/commit/7445b7de9890346d5b9ce70538a233559cc30337))
* **frontend:** one pill per sidecar and init container in the templates list ([e97fd69](https://github.com/XoRHub/waas/commit/e97fd697e23a7b2f34de29ee03efb3466665b982))
* **frontend:** read a protocol's served default port and native config from the viewer registry ([b784b5b](https://github.com/XoRHub/waas/commit/b784b5b854af9ea0e87b8b4cb01abaa21929d5ff))
* **frontend:** render the session menu from the capability matrix ([dd6a76b](https://github.com/XoRHub/waas/commit/dd6a76bb95a2c6ebc9391c12db26f9df770c1864))
* **frontend:** sidecars editor, footprint badge and policy bound ([f6168ae](https://github.com/XoRHub/waas/commit/f6168aee5e5b534d71159a13c39c27580ae6950c))
* **frontend:** start a new template with a vnc entry and hold a save without protocols ([31696d2](https://github.com/XoRHub/waas/commit/31696d2a21c97a6038a774b69a15a60fe41ea9f1))
* **frontend:** take remote protocols and their default ports from /meta/protocols ([1d8cbe3](https://github.com/XoRHub/waas/commit/1d8cbe30fb782cd4e777e26cec7def856157773c))
* **frontend:** take template default ports and exclusivity from /meta/protocols ([4bb0baf](https://github.com/XoRHub/waas/commit/4bb0bafc51b47eb9fb39691e52cef1f44e5ac25c))
* **frontend:** type the placement rules and default ports /meta/protocols now serves ([d29d84b](https://github.com/XoRHub/waas/commit/d29d84b0fdabf8e15dea47d6a903eda4d3b29b22))
* **frontend:** viewer registry and capability-driven session menu (ADR 0005 lot 4) ([75263f1](https://github.com/XoRHub/waas/commit/75263f10d7248faa572c836e133b3a3a9d6a5eeb))
* **operator:** add allowedGroups to WorkspaceTemplate spec ([5250c7a](https://github.com/XoRHub/waas/commit/5250c7aea5abb1a459058e6ce4ab2afd729307b0))
* **operator:** add an optional template imageProfile (user, uid, gid) (ADR 0005 lot 5, part 4) ([d9df7ba](https://github.com/XoRHub/waas/commit/d9df7ba97265db77e7603365867e60a895d393a4))
* **operator:** add the guacd protocol driver and the driver registry ([d0ddd85](https://github.com/XoRHub/waas/commit/d0ddd85e24d2f9038d7d097858b1a8cc4363cd92))
* **operator:** add the kasmvnc protocol driver ([12dce44](https://github.com/XoRHub/waas/commit/12dce4404143fa6bf007ad7e30c291f7d41f026d))
* **operator:** add the protocol driver interface and conformance suite ([2192ef9](https://github.com/XoRHub/waas/commit/2192ef97059cd9829b0c6de3cdf1dd32fcb05067))
* **operator:** add the template imageProfile (user, uid, gid) ([fb252ff](https://github.com/XoRHub/waas/commit/fb252ff153924433ccd961a5a926f9b62c0665f1))
* **operator:** allow configuring groups on WorkspaceTemplate ([7742c9d](https://github.com/XoRHub/waas/commit/7742c9dd02ac4f779a038a50972fe285588b6f22))
* **operator:** configurable Pod Security levels per platform and per template ([6da9f18](https://github.com/XoRHub/waas/commit/6da9f18fbe17db8ed68138e979df2aaf784944bb))
* **operator:** configurable Pod Security levels per platform and per template ([96ad89d](https://github.com/XoRHub/waas/commit/96ad89df875a25ff23aca44619302d16239e48f6))
* **operator:** default a kasmvnc template's home to /home/kasm-user ([995b5fd](https://github.com/XoRHub/waas/commit/995b5fd07dbcfee0693c667d8f957d3cb958306a))
* **operator:** enforce template allowedGroups in policy, webhook and reconciler ([91a2ace](https://github.com/XoRHub/waas/commit/91a2ace5f05bc6f06925eed7b3bd8dc0ee218e51))
* **operator:** expand a workspace's home volume when its template size grows ([08c0609](https://github.com/XoRHub/waas/commit/08c0609cdc2d05a9476d1bdae92b7e31078e08dc))
* **operator:** fail closed on Pod Security mismatch of shared namespaces ([4b657e3](https://github.com/XoRHub/waas/commit/4b657e3c8f9385e0e1ec9aa9b8e1f30eae0706cb))
* **operator:** gather the template home volume fields into one claim block ([6199146](https://github.com/XoRHub/waas/commit/6199146cbc74b1ac9cd25703771cb953b2088492))
* **operator:** hold the template home claim to PVC update semantics ([3de2861](https://github.com/XoRHub/waas/commit/3de2861bb1acb444098a01f6c2bd165372891676))
* **operator:** move the kasmvnc config and sidebar into the protocol entry's config and options ([fb0ee92](https://github.com/XoRHub/waas/commit/fb0ee9247b7198f98daec3d273c27a9d8900e073))
* **operator:** name old v1alpha1 CRDs at startup instead of the generic missing-API error ([aad62a3](https://github.com/XoRHub/waas/commit/aad62a33da06087921d1357a10cd2bdc80bdf082))
* **operator:** point the chart README and the ADR at the 0.8 upgrade guide ([47ff13d](https://github.com/XoRHub/waas/commit/47ff13dc5ff341286048d5c24cf37e8ffe0d7da1))
* **operator:** refuse to start with a clear error when the WaaS CRDs are missing or too old ([ffa97bb](https://github.com/XoRHub/waas/commit/ffa97bb7ef3220c9e46c1e8e18d34004aa2a895a))
* **operator:** rename the WaaS API version from v1alpha1 to v1alpha2 ([235170e](https://github.com/XoRHub/waas/commit/235170e194589edf3696d448d7bb87bb194d3953))
* **operator:** require spec.protocols on WorkspaceTemplate and drop spec.port ([dd16896](https://github.com/XoRHub/waas/commit/dd168969fa4e8a9c391c11781cdb58a138de95b2))
* **operator:** sidecars and init containers in template workloads ([a501976](https://github.com/XoRHub/waas/commit/a50197600208ade915c1f4d3b2c7dc229ae95557))
* **operator:** sidecars and init containers in template workloads ([7f8b784](https://github.com/XoRHub/waas/commit/7f8b7843ec9ba056dede1b79714efb9f33e102d7))
* **shared:** add protocol metadata registry ([c7f390b](https://github.com/XoRHub/waas/commit/c7f390b4851f752a91d04f60c1f90fbecc64eb1f))
* **shared:** add the image profile's default user to the protocol registry ([2301a28](https://github.com/XoRHub/waas/commit/2301a28aafd60c5293ee9ed8b83981736fa3ca36))
* **shared:** add the static protocol capability matrix to the registry ([d49da92](https://github.com/XoRHub/waas/commit/d49da922b6c9d034dee7fa4e2fc7d360db869454))
* **shared:** declare which protocols take a config file and viewer options ([6f4e371](https://github.com/XoRHub/waas/commit/6f4e3711fd268f440e912f23a62c56c2f2276f96))
* **shared:** give each protocol its template and remote default ports ([dbd58d1](https://github.com/XoRHub/waas/commit/dbd58d1b0b301e166b917786ed742e45f1655ad6))
* **wwt:** add the gateway mux shared by annex protocols ([f8985ad](https://github.com/XoRHub/waas/commit/f8985ad375b29e6318cdc881da29f5a2fc55f583))


### Bug Fixes

* **api-server:** accept the empty legacy KasmVNC fields a pre-upgrade frontend still sends ([b470bf1](https://github.com/XoRHub/waas/commit/b470bf1db502cdc72a4bb7dc76ecca28de19728a))
* **api-server:** carry the template's locked params on workspace views ([bdb2c3b](https://github.com/XoRHub/waas/commit/bdb2c3bc1c75b2e57bb4a395fec19ca7a74fddec))
* **api-server:** flag an unenforced denial only when the session's params switch the direction on ([a276bd3](https://github.com/XoRHub/waas/commit/a276bd30dc377059d1bf46534f26c458a8f59a1f))
* **api-server:** keep the stored storage class when a template save sends none ([ecd39fa](https://github.com/XoRHub/waas/commit/ecd39fa1c88c228e0390a5d1d23d37561637d579))
* **api-server:** name the size field when a template's home size is not a quantity ([eab8b3d](https://github.com/XoRHub/waas/commit/eab8b3dfb98625ac80fd759b77483b0e82a1acd8))
* **api-server:** refuse the moved KasmVNC fields before other template validation ([cd6f39d](https://github.com/XoRHub/waas/commit/cd6f39d716f4cbc7eddb81eaea34f1eb8c884d49))
* **api-server:** refuse the old homeVolume labels and annotations instead of wiping the block ([5430ea2](https://github.com/XoRHub/waas/commit/5430ea2e51c0abc3a231872977a9839de3c17d2c))
* **ci:** trigger cache-cleanup on pull_request instead of pull_request_target ([9c73206](https://github.com/XoRHub/waas/commit/9c73206f9f72937de3dbd7b7069ebfbef9afab4e))
* **frontend:** align the hand-written ProtocolMeta type with /meta/protocols ([f9d7eb0](https://github.com/XoRHub/waas/commit/f9d7eb01306e2941d3eb5bec933358daabd1274e))
* **frontend:** deliver the unreachable cause as an event, not as stored state ([a5713fb](https://github.com/XoRHub/waas/commit/a5713fb6924012c879233d9af25a1043b68d8896))
* **frontend:** escape the dash in the name pattern so the v flag accepts it ([38c8e3b](https://github.com/XoRHub/waas/commit/38c8e3b60c371e5575600fc5df07c43a6e687a23))
* **frontend:** fall back to guacamole for protocol names that hit Object.prototype ([2ed1cbb](https://github.com/XoRHub/waas/commit/2ed1cbb4aae617362534daf13cc7c3230ab6234a))
* **frontend:** follow the protocol /connect answered in the session menu ([4417eb5](https://github.com/XoRHub/waas/commit/4417eb5d84189b34ba777029f1341fb0131ebd01))
* **frontend:** keep a guac viewer teardown from reporting disconnected ([dba6b42](https://github.com/XoRHub/waas/commit/dba6b42b0c7d7419e4f644b8e30e46b124961b08))
* **frontend:** keep a guacd error as failed over the disconnect that follows it ([ecc74dd](https://github.com/XoRHub/waas/commit/ecc74dd2ab8f2837291a56584218393120d21c49))
* **frontend:** keep catalog env hints to the OS protocols when no protocol is added ([8f1127d](https://github.com/XoRHub/waas/commit/8f1127d5aaaebda057a4095a9535e8a72e925cd6))
* **frontend:** keep grant-driven menu sections without the matrix and flag warning-only transfers ([21c3d3c](https://github.com/XoRHub/waas/commit/21c3d3c46c893a81c4f8d116fee86a945e255ba7))
* **frontend:** keep kasmvnc Files/Audio from the grants when the matrix cell is missing ([18ad690](https://github.com/XoRHub/waas/commit/18ad690f0ecd87f42ec5de8feac2f21ad444efb9))
* **frontend:** keep server-side resize off on remote machines ([22986c1](https://github.com/XoRHub/waas/commit/22986c1bde37c28ac04625a996c6908c022dec5b))
* **frontend:** link the image profile hint and scope the kasm_user placeholder ([7096815](https://github.com/XoRHub/waas/commit/70968156c46ac6363224e7fb40b075f64f6204d6))
* **frontend:** name the live protocol when Apply saves params the preference would file elsewhere ([c587799](https://github.com/XoRHub/waas/commit/c58779944279202acf3c1205677eed73e3a64c38))
* **frontend:** point the KasmVNC WebSocket path at /p/kasmvnc ([e99ab62](https://github.com/XoRHub/waas/commit/e99ab62e0b6c61dfbc011059686cd76d45cf3c9f))
* **frontend:** read the unreachable callback through a ref in the guac viewer ([6ed42ef](https://github.com/XoRHub/waas/commit/6ed42efc6e0d923592e712c2d72f2c2564ae1013))
* **frontend:** report a guac tunnel closed without a guacd instruction as disconnected ([d3304ad](https://github.com/XoRHub/waas/commit/d3304ad9344eb792f1e44bb33d07707d06db32b4))
* **frontend:** report a tunnel error as failed, not as a plain disconnect ([dc1bde7](https://github.com/XoRHub/waas/commit/dc1bde7035f8875839350e9c52fcfb111bb5d451))
* **frontend:** report guac errors as failed, wake a remote only when it is unreachable ([bf15772](https://github.com/XoRHub/waas/commit/bf15772502ce606ed4941e63578fb409f91f1c04))
* **frontend:** send a single /connect on Apply & reconnect ([5b959f9](https://github.com/XoRHub/waas/commit/5b959f9a2eea7f5337f8fa9616debca548dd6f9b))
* **frontend:** session follow-ups, batch B ([60984d1](https://github.com/XoRHub/waas/commit/60984d13934ccfd2893696f6e3ebd719e77636aa))
* **frontend:** state the OS and protocol relation the registry really defines ([7b145b4](https://github.com/XoRHub/waas/commit/7b145b44dd9687b094549dbe723e7517054e90c6))
* **frontend:** swap a new template's untouched starting protocol when its OS changes ([88ca497](https://github.com/XoRHub/waas/commit/88ca4976189bf3f53266b44a0ec12f4817c8e912))
* **frontend:** switch protocols against the live session, not the stored preference ([b421aba](https://github.com/XoRHub/waas/commit/b421aba8ab01b1f64f2a93558440531516ac2d83))
* **frontend:** trigger Wake-on-LAN on an unreachable upstream, not on any failure ([56609a7](https://github.com/XoRHub/waas/commit/56609a798eb6ffaee34de9060009a7cf2c8d18e3))
* **frontend:** type WorkspaceTemplate.homeVolume instead of any ([7c9441e](https://github.com/XoRHub/waas/commit/7c9441ea533b32d306777a41eff034cde5e57cea))
* **frontend:** unbind the guacamole mouse handlers on viewer teardown ([d22fb9f](https://github.com/XoRHub/waas/commit/d22fb9f0f7021fabf20f31014a23e949672521a7))
* harden workspace network and audio-session isolation ([bc3f47e](https://github.com/XoRHub/waas/commit/bc3f47e015281cf86b446a1fed8a797d86f04c70))
* image-profile identity facts and inherited param defaults, batch C ([10262bd](https://github.com/XoRHub/waas/commit/10262bd69452a4ea600d43b006053b3a30cf6514))
* **operator:** check template groups before the no-governance early return ([2d7f702](https://github.com/XoRHub/waas/commit/2d7f702458ee733341d9c585064758261c3f43f4))
* **operator:** fail a workspace whose stored template declares no protocol ([092a908](https://github.com/XoRHub/waas/commit/092a908e0cce66c390c97e4f29c63675d38c07b6))
* **operator:** generate the desktop password when a legacy valueFrom override is the only source ([fbaac4c](https://github.com/XoRHub/waas/commit/fbaac4c5ab71f5c4aa042a59c8601e662c858230))
* **operator:** generate the password when a legacy valueFrom override is the only source ([2307aa7](https://github.com/XoRHub/waas/commit/2307aa745bd7f7a785ccbaac74a1da9238bea4ac))
* **operator:** guard requiredKinds against the shipped CRDs and make the fix hint checkout-neutral ([a8c8355](https://github.com/XoRHub/waas/commit/a8c8355aa2fbb57f395a92fa8cf7f936d7f87d9a))
* **operator:** keep a template stored with a Block home claim updatable ([95fe1f7](https://github.com/XoRHub/waas/commit/95fe1f7269ec37a78bed46a9e5c16215f6384504))
* **operator:** keep an empty home claim metadata block out of the stored template ([79216bc](https://github.com/XoRHub/waas/commit/79216bc5fb8bf3276baebbd02c16465e9a201a6c))
* **operator:** keep the per-user ResourceQuota in sync with the owner's policy ([32ae35c](https://github.com/XoRHub/waas/commit/32ae35c3ada8b9cd4ff5a7310608f6a42b8e753d))
* **operator:** keep the per-user ResourceQuota in sync with the owner's policy ([fea7ba7](https://github.com/XoRHub/waas/commit/fea7ba7214f6b7c9dfd7981f96b362325459284d))
* **operator:** make the TeardownFailed message carry the manual last resort ([80e41ad](https://github.com/XoRHub/waas/commit/80e41ada180c7259863ca226570e19042e9f7590))
* **operator:** name every template refusal InvalidTemplate, not InvalidProtocolParams ([4dc27d3](https://github.com/XoRHub/waas/commit/4dc27d3a70a5b29dfff45cbb02efbd270595de84))
* **operator:** read an empty home storage class as unset in the immutability rule ([7fb3663](https://github.com/XoRHub/waas/commit/7fb366370bb07f43c5cf84c6f940d68ac9efa894))
* **operator:** refuse a Block home claim, the home is mounted as a filesystem ([2004db4](https://github.com/XoRHub/waas/commit/2004db4016b1a927a5ca88c064467bbb40f0d407))
* **operator:** refuse an explicit empty storage class on the template home claim ([f76ea5b](https://github.com/XoRHub/waas/commit/f76ea5b07863646d426e64411063b103f9738980))
* **operator:** report legacy CRDs when a half-migrated cluster lacks kinds at v1alpha2 ([fbf8e4c](https://github.com/XoRHub/waas/commit/fbf8e4cbb10b970323c874481b7c338402af0a87))
* **operator:** scope the placed-namespace ingress policy to the workspace service ports ([5d9e75a](https://github.com/XoRHub/waas/commit/5d9e75a365920e5d90393f1e45053f97f41808d2))
* **operator:** validate the role annotation like the other identity annotations ([#424](https://github.com/XoRHub/waas/issues/424)) ([c3935e3](https://github.com/XoRHub/waas/commit/c3935e3a703bae9915cc66c50111dfe0f0343aff))
* **wwt:** make audio-servername platform-managed like hostname and port ([30ac487](https://github.com/XoRHub/waas/commit/30ac4875aea507624b0b2e622fe553cc9c78ca55))


### Code Refactoring

* **api-server:** fold the kasmvnc managed keys into /meta/protocols ([a8ed226](https://github.com/XoRHub/waas/commit/a8ed226bf4063fadd4beec2caa1ce46ad86490b6))
* **api-server:** rename the quota status sidecar overhead field to sidecarOverhead ([63cb48f](https://github.com/XoRHub/waas/commit/63cb48f4c58afb63d270c5f07f23c2c8deefa5dc))
* **api-server:** report the kasmvnc sidebar as a generic session extra ([c2f1afc](https://github.com/XoRHub/waas/commit/c2f1afccf2a706729ae87a5923e9b2cb5a956c3f))
* **api-server:** serve a protocol's effective config from a generic route ([0bcf27b](https://github.com/XoRHub/waas/commit/0bcf27b04254177f68b139166fede305515fb684))
* **wwt:** rename the annex session cookie from waas_kasm to waas_annex ([e915c2b](https://github.com/XoRHub/waas/commit/e915c2bd9e74f1bdf63c82b864d8e378f88f100a))
* **wwt:** serve kasmvnc under /p/kasmvnc/ ([a74b1cf](https://github.com/XoRHub/waas/commit/a74b1cfe24b0f5cd513a84dbdf8319258535ca55))

## [0.7.0](https://github.com/XoRHub/waas/compare/v0.6.0...v0.7.0) (2026-12-20)


### ⚠ BREAKING CHANGES

* **api-server:** the template list API is policy-scoped for non-admin users; a non-admin POSTing a hidden template now gets the same 400 as a missing one instead of the webhook denial.
* rename the kasm-agent sidecar to kasmvnc-sidecar

### Features

* **api-server:** add keyRemap user preference ([025b7e7](https://github.com/XoRHub/waas/commit/025b7e77f7f24d11e1cbf2e84ca5334fe56613e3)), refs [#340](https://github.com/XoRHub/waas/issues/340)
* **api-server:** add the internal session heartbeat endpoint ([c243352](https://github.com/XoRHub/waas/commit/c243352654f088cfa17a622735f370daf4851666))
* **api-server:** carry the file-transfer grant in the connection token and capabilities ([9389bad](https://github.com/XoRHub/waas/commit/9389bad7f766cb20988c812cce039cc5e3227df1))
* **api-server:** end kasmvnc sessions whose heartbeat went stale ([dce152a](https://github.com/XoRHub/waas/commit/dce152af9a7d4e221098e05eabe6ca580b00cd24))
* **api-server:** expose the policy-managed kasmvnc.yaml keys ([dbb3608](https://github.com/XoRHub/waas/commit/dbb36084cf793ab5e037112b68fcbc8cd195fb1c))
* **api-server:** fileTransfer and watermark in the admin policy editor ([5c2382c](https://github.com/XoRHub/waas/commit/5c2382ca0811f4b80e7a9bade5f90444c70cc87b))
* **api-server:** mint a fresh connection token for an open session ([01de4f2](https://github.com/XoRHub/waas/commit/01de4f2eec82e3bb3de5e9feca08e79d05dc0bfe))
* **api-server:** record a session's last_seen_at ([b92e4b9](https://github.com/XoRHub/waas/commit/b92e4b991eb475a460df2f8d4aa6b953420f94b4))
* **api-server:** surface a catalog entry's KasmVNC defaults on discovered images ([e617e61](https://github.com/XoRHub/waas/commit/e617e61cfa8207abb311c6eecdfc1d7112382314))
* audio playback and microphone through the kasmvnc sidecar ([ccdb8a5](https://github.com/XoRHub/waas/commit/ccdb8a54ceb980de0072dbd83764f95b56f668ac))
* **frontend:** Files section in the kasmvnc session menu ([fa4a01f](https://github.com/XoRHub/waas/commit/fa4a01fef978ce12804c41286b2f09f7a39679c2))
* **frontend:** flag a policy-managed key found in the KasmVNC YAML ([4d97660](https://github.com/XoRHub/waas/commit/4d97660d03d45a8a84df72a64cb1dec3647afab9))
* **frontend:** hold Keyboard Lock while the session is fullscreen ([3e4a61e](https://github.com/XoRHub/waas/commit/3e4a61e4b0d14a4466245addf676214f363d1513)), refs [#340](https://github.com/XoRHub/waas/issues/340)
* **frontend:** integrate the embedded KasmVNC client with the portal ([4fbd83c](https://github.com/XoRHub/waas/commit/4fbd83cee45b45e40d8893325233e031bcb6fa83))
* **frontend:** integrate the embedded KasmVNC client with the portal ([1f0874d](https://github.com/XoRHub/waas/commit/1f0874d29e265e015bcb90bbdf3bc8d9521337db))
* **frontend:** keep the kasm session cookie fresh past the token TTL ([6587a5c](https://github.com/XoRHub/waas/commit/6587a5c434c3d7ede11677e68c9722284c615c5c))
* **frontend:** offer Retry on a closed or failed session ([32deee6](https://github.com/XoRHub/waas/commit/32deee647d892871d44897ae9d25071f598e9686))
* **frontend:** pre-fill the kasmweb home when kasmvnc is added ([2915aac](https://github.com/XoRHub/waas/commit/2915aac13b1ed1ae14406fa2d82dc1281f4da9c2))
* **frontend:** propagate preference changes across tabs ([eeb011a](https://github.com/XoRHub/waas/commit/eeb011a7ccb351c5ad8c99f170d7ea7fdad742ab)), refs [#340](https://github.com/XoRHub/waas/issues/340)
* **frontend:** remap keys client-side for guac sessions ([6ad8c24](https://github.com/XoRHub/waas/commit/6ad8c24a88d5748758633cb02e4466b9e1d7de77)), refs [#340](https://github.com/XoRHub/waas/issues/340)
* **frontend:** schema-driven KasmVNC configuration editor ([83f2550](https://github.com/XoRHub/waas/commit/83f255048d4de42e7c3fa1406ad526a76b422f56))
* **frontend:** speaker and microphone toggles in the kasmvnc session menu ([e27edfb](https://github.com/XoRHub/waas/commit/e27edfb918f3904bad255ddd54114a64eaa42a74))
* **frontend:** tell a KasmVNC idle timeout from a lost connection ([e4aff9c](https://github.com/XoRHub/waas/commit/e4aff9c9dc0bd71b1c367610aeace92fff1722fa))
* **helm:** fileTransfer and watermark on the bootstrap policies ([388e01c](https://github.com/XoRHub/waas/commit/388e01c7c8fa16819a37cc65d743bff5f45e9ba4))
* **helm:** size the ingress body limit from the kasm-agent upload cap ([801b61a](https://github.com/XoRHub/waas/commit/801b61aefbb586d45f3c098c10b5f23ee9d2cdd5))
* kasm-agent, the file-transfer sidecar of KasmVNC sessions ([09c0cef](https://github.com/XoRHub/waas/commit/09c0cefbb2c5a655c209908604b8d82c0b3d7ae5))
* **kasm-agent:** PulseAudio and the /audio and /mic WebSockets ([4428319](https://github.com/XoRHub/waas/commit/442831908c1bc6fb7b9f7ca6748664b74abd8b95))
* **kasmvnc:** harden the kasm proxy and keep sessions alive through reconnects ([75d50d6](https://github.com/XoRHub/waas/commit/75d50d67980bf8cd1f950e989eadabbcc0c22272))
* **kasmvnc:** make the native sidebar configurable per workspace template ([e782dd9](https://github.com/XoRHub/waas/commit/e782dd9d162f90cc83b0cde8a3b00256463da728))
* **kasmvnc:** opt in to the native viewer sidebar ([22d280f](https://github.com/XoRHub/waas/commit/22d280f25249a15a37ea859a7cdddac51261ac84))
* keep kasmvnc sessions alive through a reconnect grace ([a2c8543](https://github.com/XoRHub/waas/commit/a2c8543f23a8b591040cc98c8b360adb1f477eaf))
* Keyboard Lock in fullscreen and client-side key remapping for guac sessions ([ad1107f](https://github.com/XoRHub/waas/commit/ad1107f7665f20648fa0e53ddf2f0d719a9d60cb))
* **operator:** fileTransfer and watermark fields on WorkspacePolicy ([0dc9b1b](https://github.com/XoRHub/waas/commit/0dc9b1bc85bdcbef9b2e879218ab8be6789c984a))
* **operator:** force off the kasmweb side services WaaS does not proxy ([9f73ff7](https://github.com/XoRHub/waas/commit/9f73ff71f6fc169d49ee97f280eb545d3f27c8a8))
* **operator:** inject the kasm-agent sidecar on kasmvnc workloads ([50ebeb0](https://github.com/XoRHub/waas/commit/50ebeb0f8a06a975a5bd021ea94a0b7a945968d1))
* **operator:** mount a Memory /dev/shm on kasmvnc pods ([9883a20](https://github.com/XoRHub/waas/commit/9883a20c478a053aaa9e4f26f20bada92cf8aaf7))
* **operator:** share a Pulse emptyDir with the kasm-agent sidecar and stamp PULSE_SERVER ([387a691](https://github.com/XoRHub/waas/commit/387a691da40d887840f18571f23b1cf51cc8943f))
* **operator:** stamp the policy watermark and gate printing on kasmvnc containers ([2389fb5](https://github.com/XoRHub/waas/commit/2389fb580c8e2192301104f31728f4d98e154207))
* **policy:** file-transfer, watermark and printing gates for kasmvnc ([b9d7a92](https://github.com/XoRHub/waas/commit/b9d7a924c4949886127a5f1f517fd9ab71c6015a))
* **policy:** WorkspacePolicy.audio {playback, microphone} in the token and capabilities ([5b464b5](https://github.com/XoRHub/waas/commit/5b464b5ce954ce65c5799a442cb8e86c894b0d13))
* refresh the kasm session token and cookie past the TTL ([a93fef5](https://github.com/XoRHub/waas/commit/a93fef5014334dbed08247ecb40c640ff4689c3e))
* schema-driven KasmVNC configuration from the image's own defaults ([2352c16](https://github.com/XoRHub/waas/commit/2352c16bd463612e2ce4932754a1428527a6ebb5))
* **shared:** carry the image's KasmVNC version and defaults in a catalog entry ([3ee3010](https://github.com/XoRHub/waas/commit/3ee301035eebd033d3cfb17b097fbc1c1b2b21e5))
* sidecar for policy-gated file transfer in kasmvnc sessions ([65572b9](https://github.com/XoRHub/waas/commit/65572b93aa03e0ae722563674a28cedf60657ad9))
* **wwt:** cookie refresh route for kasm sessions ([d8e8e24](https://github.com/XoRHub/waas/commit/d8e8e24e3a07cac976dce2c9f171f7d57c7d1e88))
* **wwt:** gate the kasm-agent audio routes on the token's audio grant ([93d09be](https://github.com/XoRHub/waas/commit/93d09bee81068d6f9564c234a2c99dfb83d3a220))
* **wwt:** log kasm stream open and close per replica ([d254324](https://github.com/XoRHub/waas/commit/d254324c265e2efd8682d291e850f859b7db811d))
* **wwt:** route policy-gated file transfer to the kasm-agent sidecar ([37a2631](https://github.com/XoRHub/waas/commit/37a2631b2ef4b874f2f4db39acdd54226ba78990))


### Bug Fixes

* **api-server:** bound the catalog's KasmVNC version like the description ([8b166b3](https://github.com/XoRHub/waas/commit/8b166b3d285da323615382dfe530225453bf8711))
* **api-server:** keep the KasmVNC defaults off the end-user catalog ([71d5f8e](https://github.com/XoRHub/waas/commit/71d5f8ed2f2e7b18625f063ebba6f81695871c06))
* **api-server:** scope workspace template visibility to the caller's permissions ([0dc9409](https://github.com/XoRHub/waas/commit/0dc9409589d569a9a3a8c3b2d122b5cc7c763031)), refs [#342](https://github.com/XoRHub/waas/issues/342)
* block the kasmweb Downloads symlink at the kasm proxy ([776a6f4](https://github.com/XoRHub/waas/commit/776a6f43f597f1a62c94e89f2a7e433f34656bc0))
* **deps:** bump Go to 1.27.4 and golang.org/x/net to v0.62.0 ([57e1285](https://github.com/XoRHub/waas/commit/57e128555128bd265f9570bdb878acec66fa70a5))
* **deps:** bump Go to 1.27.5 and x/net to v0.64.0 ([5632f6a](https://github.com/XoRHub/waas/commit/5632f6a21558bea57c25351353928a5a094f8a32))
* **deps:** update dependency i18next to v27 ([#323](https://github.com/XoRHub/waas/issues/323)) ([d58f546](https://github.com/XoRHub/waas/commit/d58f54640599c54ee3ed2b5fb1adc4f1bcb6e6e3))
* **deps:** update dependency react-i18next to v18 ([#324](https://github.com/XoRHub/waas/issues/324)) ([4c907b3](https://github.com/XoRHub/waas/commit/4c907b3faba6b60326a6f4e05c2fe7c04cf9d73a))
* **deps:** update go-non-major ([#297](https://github.com/XoRHub/waas/issues/297)) ([bbe2709](https://github.com/XoRHub/waas/commit/bbe27098da4b10f332fd91e0da96eae4b706e658))
* **deps:** update go-non-major ([#310](https://github.com/XoRHub/waas/issues/310)) ([7f92d0e](https://github.com/XoRHub/waas/commit/7f92d0e6117195853a04938edc2e4326764ecb4e))
* **deps:** update go-non-major ([#326](https://github.com/XoRHub/waas/issues/326)) ([be22586](https://github.com/XoRHub/waas/commit/be22586510ab260303280d9525755d843b969781))
* **deps:** update go-non-major ([#360](https://github.com/XoRHub/waas/issues/360)) ([a587727](https://github.com/XoRHub/waas/commit/a5877270679a75e5bbbe77a1ca668af10849c949))
* **deps:** update k8s.io/utils digest to 0fdc4ec ([#350](https://github.com/XoRHub/waas/issues/350)) ([dc944e3](https://github.com/XoRHub/waas/commit/dc944e350ae694f0dbd3c683d62b204ccc9e2204))
* **deps:** update k8s.io/utils digest to ca04ba5 ([#312](https://github.com/XoRHub/waas/issues/312)) ([ec6ad74](https://github.com/XoRHub/waas/commit/ec6ad745e9874d0ad969011c59c5468a9ec291bb))
* **frontend:** fail a KasmVNC pane on any non-client iframe page ([54175ec](https://github.com/XoRHub/waas/commit/54175eceb0e7305d7d695abf6bea1248d34d2a38))
* **frontend:** KasmVNC editor polish — row groups, default separator, counts ([116b665](https://github.com/XoRHub/waas/commit/116b665b2a4ee00882b512cd78d14ec82b4b3677))
* **frontend:** keep the KasmVNC iframe focusable while it connects ([9766bfe](https://github.com/XoRHub/waas/commit/9766bfe4245665503909601f5b1bfbb40cb7eb6c))
* **frontend:** leave room for the kasm-agent sidecar on the create slider ([d7db94c](https://github.com/XoRHub/waas/commit/d7db94c5469c98255cd28a7b970227cd968cf988))
* **frontend:** offer full screen only where the page may use it ([e426d0b](https://github.com/XoRHub/waas/commit/e426d0b953c9cb3bf81463f37f21d991f74d400b))
* **frontend:** read the KasmVNC schema the way the image and vncserver mean it ([c15566d](https://github.com/XoRHub/waas/commit/c15566dbf16c7baf8911930d7ceaa1b1c957c15e))
* **frontend:** release the microphone when an audio link fails to set up ([b3a375a](https://github.com/XoRHub/waas/commit/b3a375a58b536ce00886548d5d67e52afbf32d2c))
* **frontend:** render the session menu with the dark color scheme ([a03ed1d](https://github.com/XoRHub/waas/commit/a03ed1d3c887515a921f4b85ef72e1423c9e7525)), refs [#340](https://github.com/XoRHub/waas/issues/340)
* **frontend:** repair vitest suite on Node 26 and jsdom 30 ([e329fd3](https://github.com/XoRHub/waas/commit/e329fd37e9a7bb260f08b9e6b5396dde55e38cec))
* **frontend:** show a retried session as connecting ([bca8755](https://github.com/XoRHub/waas/commit/bca87556af707009edea58fefcb7f33b268058c6))
* **kasm-agent:** list symlinks as their target and map I/O errors truthfully ([8c0f372](https://github.com/XoRHub/waas/commit/8c0f372f2f9ba08c9151fd559cc8068d356abb85))
* **kasm-agent:** lock the PulseAudio daemon and bound the audio routes ([e63565a](https://github.com/XoRHub/waas/commit/e63565a704a871c07932d880a8565db8e6cf6658))
* **kasm-agent:** never block on a FIFO download, serve files as inert attachments ([a4def1f](https://github.com/XoRHub/waas/commit/a4def1f014296527c90c2e599341c2f72686a20d))
* **kasmvnc-sidecar:** refresh debian base and apply security upgrades ([422dd6a](https://github.com/XoRHub/waas/commit/422dd6ab2180162364ac312ad3e5c453f4cf5467))
* **kasmvnc-sidecar:** ship the Debian copyright files of the copied PulseAudio binaries ([a72bec5](https://github.com/XoRHub/waas/commit/a72bec5e42f43d8da2f7bdd12bdfe27f289223f2))
* never leak a kasm stream count if ServeHTTP panics ([ad05c4a](https://github.com/XoRHub/waas/commit/ad05c4a21bb904ac9802eb032d92c5d997be5afd))
* **operator:** drop every duplicate side-service env entry before stamping ([3c1211e](https://github.com/XoRHub/waas/commit/3c1211e3e55cb5c207a022571e1d0dd490eeba3a))
* **operator:** give the kasm-agent sidecar a cpu limit ([bfdd586](https://github.com/XoRHub/waas/commit/bfdd586a26504540bad22de430da7debbdb107e4))
* **operator:** re-enqueue workspaces on WorkspacePolicy edits ([0cadd03](https://github.com/XoRHub/waas/commit/0cadd03307bec7b55ecce7243bcf887409b5e171))
* order kasm-catalog-dev before the WorkspaceImage that references it ([464a694](https://github.com/XoRHub/waas/commit/464a694886751c9c85254c238d1fcd69ea01490e))
* **policy:** bound per-workspace sizing on the desktop container only ([13304b9](https://github.com/XoRHub/waas/commit/13304b9334ee9f1c102bb50130c7bb6744cbdd00))
* refuse $, control characters and over-long policy watermarks ([a023dc1](https://github.com/XoRHub/waas/commit/a023dc1593252c97f43ff5eb08e7461034c155ee))
* reject NUL-byte paths before proxying a kasm request ([9bf9da8](https://github.com/XoRHub/waas/commit/9bf9da8323bed9024e09d274b1cdf79fe6212b5e))
* **shared:** name the sidecar Service port waas-files ([db99af1](https://github.com/XoRHub/waas/commit/db99af18401768319c99e6f598dc8fa2e0dd1b6a))
* **wwt:** heartbeat kasm sessions instead of an in-memory reconnect grace ([aa4c97c](https://github.com/XoRHub/waas/commit/aa4c97c4e70e3d4044987660c2480f98903c7df1)), refs [#286](https://github.com/XoRHub/waas/issues/286)
* **wwt:** make kasmvnc session end safe with several replicas ([36cf0a7](https://github.com/XoRHub/waas/commit/36cf0a7799b0bbe9f2f935065527f7121aeb36c2))
* **wwt:** refuse cross-origin WebSocket upgrades on /kasm ([94a8410](https://github.com/XoRHub/waas/commit/94a8410d5e5a57d1df4a77a0f4a6ac45c4ca194d))


### Code Refactoring

* rename the kasm-agent sidecar to kasmvnc-sidecar ([470393e](https://github.com/XoRHub/waas/commit/470393e9ce455cc848465e6439ce3e7c220763b2))

## [0.6.0](https://github.com/XoRHub/waas/compare/v0.5.0...v0.6.0) (2026-10-20)


### Features

* **helm:** add a NetworkPolicy pinning guacd ingress and egress ([#245](https://github.com/XoRHub/waas/issues/245)) ([dc4f333](https://github.com/XoRHub/waas/commit/dc4f33376026ea262f1dd8816b9edea599301b41))


### Bug Fixes

* **deps:** update go-non-major ([#260](https://github.com/XoRHub/waas/issues/260)) ([261b08a](https://github.com/XoRHub/waas/commit/261b08aaae869cd0ba61f5f315d12dce28110300))
* **frontend:** keep local build artifacts out of the image context ([f564fa0](https://github.com/XoRHub/waas/commit/f564fa0aaf715f573e3e5483a06e0d0b79432695))
* **frontend:** rescale the desktop when the remote size changes ([#254](https://github.com/XoRHub/waas/issues/254)) ([3106448](https://github.com/XoRHub/waas/commit/310644861d6c7c9c35a4cb0a680c8e30f4e7f1a7))
* skip clipboard rewrite on frames without clipboard instructions ([#251](https://github.com/XoRHub/waas/issues/251)) ([e42b9a8](https://github.com/XoRHub/waas/commit/e42b9a83f62bb9536fec40129f974d3f38f345dc))

## [0.5.0](https://github.com/XoRHub/waas/compare/v0.4.0...v0.5.0) (2026-10-15)


### ⚠ BREAKING CHANGES

* adopt the waas-core-images / waas-workspace-images split ([#243](https://github.com/XoRHub/waas/issues/243))

### Bug Fixes

* **deps:** update go-non-major ([#224](https://github.com/XoRHub/waas/issues/224)) ([a87962f](https://github.com/XoRHub/waas/commit/a87962fdbb2bcecc2ca1404b98587498cffaefd6))
* **deps:** update go-non-major ([#232](https://github.com/XoRHub/waas/issues/232)) ([c0d10f0](https://github.com/XoRHub/waas/commit/c0d10f00285836807e5872baccedc1fe9583269e))
* **deps:** update golang.org/x/net to v0.61.0 ([ce7261b](https://github.com/XoRHub/waas/commit/ce7261bb88cae88ed9124678bec42ea965572e7a))


### Code Refactoring

* adopt the waas-core-images / waas-workspace-images split ([#243](https://github.com/XoRHub/waas/issues/243)) ([5d79a1e](https://github.com/XoRHub/waas/commit/5d79a1e4ae67e048fed8887f54a5d90b0d184450))

## [0.4.0](https://github.com/XoRHub/waas/compare/v0.3.0...v0.4.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* restrict in-cluster workspace protocols to vnc and kasmvnc

### Features

* restrict in-cluster workspace protocols to vnc and kasmvnc ([ac9f5de](https://github.com/XoRHub/waas/commit/ac9f5deab2c58048c758ca516dafae164a74f0f6)), closes [#117](https://github.com/XoRHub/waas/issues/117)


### Bug Fixes

* **deps:** bump golang.org/x/crypto to v0.57.0 (CVE-2026-56854) ([68dd984](https://github.com/XoRHub/waas/commit/68dd9846ebce4fbf0a126a84c0268ea0c1c5185c))
* **deps:** update go-non-major ([d72e60b](https://github.com/XoRHub/waas/commit/d72e60b5d29006c9a0f86c27e41a983dc581de77))
* **deps:** update go-non-major ([475745f](https://github.com/XoRHub/waas/commit/475745f6d91646a7fe002150abb4061b9a42a8ce))
* **deps:** update go-non-major ([#131](https://github.com/XoRHub/waas/issues/131)) ([23eda62](https://github.com/XoRHub/waas/commit/23eda62b3713e54cae608564e31b1e215f79ebae))
* **deps:** update go-non-major ([#146](https://github.com/XoRHub/waas/issues/146)) ([574bda3](https://github.com/XoRHub/waas/commit/574bda3355bca9fb1b6a2dec70b744c2cb0aa4aa))

## [0.3.0](https://github.com/XoRHub/waas/compare/v0.2.0...v0.3.0) (2026-07-27)


### ⚠ BREAKING CHANGES

* **frontend:** the SSO callback redirect no longer carries a token in its fragment. Anything that scraped it must read GET /auth/me instead.
* **operator:** default workload placement to a per-user namespace
* **api-server:** stop accepting access_token query auth outside the SSE stream
* drop the v prefix from appVersion and promoted image tags

### Features

* **api-server:** accept the access token from a session cookie ([7d05385](https://github.com/XoRHub/waas/commit/7d053851a805e9561c73c95fbcbfde782c043203))
* **api-server:** discover the cluster DNS domain from resolv.conf ([82d60bd](https://github.com/XoRHub/waas/commit/82d60bd68b9babb5d0fbf1bd1bf14117a77f1bb4))
* **api-server:** end the session when an edit revokes its own author ([0a9e398](https://github.com/XoRHub/waas/commit/0a9e3983ae856b4ab6e86c406eed2c8e512a853a))
* **api-server:** fetch the catalog when an admin creates or repoints an image ([726c0ec](https://github.com/XoRHub/waas/commit/726c0ec55276242dfe4267539e78ef4102c29a07))
* **api-server:** hand browsers a session cookie at login and SSO callback ([616cb5b](https://github.com/XoRHub/waas/commit/616cb5ba5290f42179ff2af579c0bfdca0c0fe46))
* **api-server:** make the per-user namespace actually per-user ([4014cf7](https://github.com/XoRHub/waas/commit/4014cf7da8d232c4ffca34d85df350e717eee842))
* **api-server:** mint short-lived stream tokens via POST /auth/stream-token ([5572876](https://github.com/XoRHub/waas/commit/557287637aa913a8205916318e5868a515e8bee7))
* **api-server:** persist a per-user token-validity bound ([898b99e](https://github.com/XoRHub/waas/commit/898b99eae89bfad541a7345e0faf36cfbf8c5598))
* **api-server:** reject in-cluster targets for remote workspaces ([89979f3](https://github.com/XoRHub/waas/commit/89979f36b28d8e78c0c60156dc8781c7798a4e9f))
* **api-server:** revoke sessions on logout, deactivation, role and password change ([25ffb30](https://github.com/XoRHub/waas/commit/25ffb30a6373f07ed5bd978218cf3007c105a10d))
* **api-server:** sync manifest-created catalog sources from the shared image watch ([b7ac606](https://github.com/XoRHub/waas/commit/b7ac606398c858d7add0b504dc405e5433543a37))
* **frontend:** authenticate with the session cookie, store no credential ([6a55424](https://github.com/XoRHub/waas/commit/6a554248046aa0df37f5031321c512732be0a13b))
* **frontend:** revoke the session server-side on logout ([da30963](https://github.com/XoRHub/waas/commit/da3096341a9c9f124cbf378b0842c0a9be08d191))
* **helm:** parameterize the bundled postgres sslmode ([4394709](https://github.com/XoRHub/waas/commit/43947097a9f2fbc96c1a8430458359da45db7d58))
* **helm:** parameterize the bundled postgres sslmode ([4b0245c](https://github.com/XoRHub/waas/commit/4b0245c419713cae6c5b34e55c0ff010f7513fd5))
* **operator:** default workload placement to a per-user namespace ([aa76c9a](https://github.com/XoRHub/waas/commit/aa76c9ac25e43fb3d3072824ab23aaa0e991154c))
* **shared:** add waas-stream token audience for the SSE stream ([fff570c](https://github.com/XoRHub/waas/commit/fff570c2d69ba12fe4daf0653d31389b3e0f4078))


### Bug Fixes

* **api-server:** bound the admin catalog force-sync with a deadline ([8bd2907](https://github.com/XoRHub/waas/commit/8bd29074ad4d1b49283a37f63594593cdd5a13aa))
* **api-server:** cap the Postgres connection pool ([4b75a8a](https://github.com/XoRHub/waas/commit/4b75a8aac957421ef61e6a31fbfe4f72fb87f79b))
* **api-server:** cap the Postgres connection pool ([9c56ccc](https://github.com/XoRHub/waas/commit/9c56ccc474de2d191d04af49fa84d927124a9487))
* **api-server:** enforce immediate session revocation ([fa34294](https://github.com/XoRHub/waas/commit/fa3429494412fb72ee206cece4a9b3ac9f77257a))
* **api-server:** enforce the admin floor in the write, not in a pre-check ([007e91f](https://github.com/XoRHub/waas/commit/007e91f745fab61bf26f24dc0a705d34f31b6d9d))
* **api-server:** evaluate the catalog resync discriminant under the sync lock ([c59a14e](https://github.com/XoRHub/waas/commit/c59a14e3e5b5d4690a7594d42da9e3708f74275f))
* **api-server:** expire the session cookie when the caller changes their password ([aedbf78](https://github.com/XoRHub/waas/commit/aedbf7884a967eb91a9dae11190bee9b32df3902))
* **api-server:** keep a hanging catalog source a 502, not a busy 503 ([60b9b57](https://github.com/XoRHub/waas/commit/60b9b57b89ccc0c5b3cdac0b1d3d827b1a694d70))
* **api-server:** keep role and active out of full-row user writes ([acf15e4](https://github.com/XoRHub/waas/commit/acf15e4cab71187ba634cbfa70d4399235f59df7))
* **api-server:** keep role and active out of full-row user writes ([949f476](https://github.com/XoRHub/waas/commit/949f4765bab46acf05f6f44c7dd2b0110cef2879))
* **api-server:** keep the token bound out of full-row user writes ([c8d9268](https://github.com/XoRHub/waas/commit/c8d9268d9b55fd48fb35c2772b467be3e122cb3e))
* **api-server:** re-check user state on every authenticated request ([4fe23bb](https://github.com/XoRHub/waas/commit/4fe23bbd5678a71d9fb579a5f65e4b19eb3b5473))
* **api-server:** reject in-cluster targets for remote workspaces ([3a85015](https://github.com/XoRHub/waas/commit/3a85015560553a8c98f1622e7d02073954409eb8))
* **api-server:** reject valueFrom in override env input ([d878cdf](https://github.com/XoRHub/waas/commit/d878cdfc0bfa383887ee986bb1928677dfe6885d))
* **api-server:** restore modernc.org/libc to v1.74.1 ([e01ac1f](https://github.com/XoRHub/waas/commit/e01ac1f5c0d9494a32140c978d3f6db1da08d17c))
* **api-server:** retry lifecycle updates on conflict, surface 409 ([f42ad4f](https://github.com/XoRHub/waas/commit/f42ad4fbf961799d17c15e57ebf053d83c3bb84e))
* **api-server:** retry lifecycle updates on conflict, surface 409 ([436b9e3](https://github.com/XoRHub/waas/commit/436b9e34beebb433eb3fb3e4cd34b6301fdf4888))
* **api-server:** stop accepting access_token query auth outside the SSE stream ([d878b1e](https://github.com/XoRHub/waas/commit/d878b1e2788966eeffa56ae4b4a5e3c097d79ab7))
* **api-server:** sync the catalog when an image first becomes eligible ([1439797](https://github.com/XoRHub/waas/commit/14397971bab0d6047e34f17703afccc641f553ff))
* **deps:** update go-non-major ([eb51e04](https://github.com/XoRHub/waas/commit/eb51e04926b39985ad20ec6d769bb831f0b6d006))
* **deps:** update go-non-major ([ed084e3](https://github.com/XoRHub/waas/commit/ed084e3aa6622cd915765553ac3fade9c606ed0d))
* **dev:** pin dev-ssh to the shared namespace its seeded Secret lives in ([097e9ce](https://github.com/XoRHub/waas/commit/097e9cef710ce5f9f24082f026f83fe7a0333bf6))
* **frontend:** cite the per-user default in the placement hint ([1b6d914](https://github.com/XoRHub/waas/commit/1b6d9148869a1de63b02fa9e5c95b06bd73ebfe4))
* **frontend:** clear local auth state instead of revoking on error paths ([5e4b9fc](https://github.com/XoRHub/waas/commit/5e4b9fcd5286adf888ec07773341ec1ac6b00619))
* **frontend:** open the SSE stream with a minted stream token, not the API bearer ([d8a4d40](https://github.com/XoRHub/waas/commit/d8a4d409e7b5f7b51b618e33d06551f74c77f6bf))
* **frontend:** sign out explicitly after a password change ([7b6980b](https://github.com/XoRHub/waas/commit/7b6980b730cfcd80a6bd340bbeb33208e6a313a3))
* **frontend:** sign out from the server's session-ended announcement ([ce014d6](https://github.com/XoRHub/waas/commit/ce014d6c0c14fe498e820da4e45db8ce8f0a1f66))
* make the per-user namespace actually per-user ([f8870fe](https://github.com/XoRHub/waas/commit/f8870fe4bce4dfeafb7aa384f79e34a1ee74b6f1))
* **operator:** default-deny egress on placed namespaces ([70b8304](https://github.com/XoRHub/waas/commit/70b8304bef1bc7fc3d746ebd6c3acdc414cd125f))
* **operator:** refuse a deviation into another user's personal namespace ([d362ba6](https://github.com/XoRHub/waas/commit/d362ba6e5fa205a026cd8fe932aea0b442c2a87c))
* **operator:** reject valueFrom in workspace override env ([746dbb5](https://github.com/XoRHub/waas/commit/746dbb5dd6e97e597447b7a7ad108e26402bbf9a))
* **operator:** reject valueFrom in workspace override env ([976da9a](https://github.com/XoRHub/waas/commit/976da9abbf189c29775c61259f416c5f3eecea38))
* **operator:** resolve the personal namespace instead of rebuilding it ([00c1797](https://github.com/XoRHub/waas/commit/00c179760c2387cc051354bd5db4cfe33ef62f83))
* **operator:** stop auto-mounting the SA token in desktop pods ([4f664d8](https://github.com/XoRHub/waas/commit/4f664d8c5fd018f5b65047a18ba0e901a62c0007))
* **operator:** stop auto-mounting the SA token in desktop pods and netpol block on critical intern cluster stuff ([976e6d0](https://github.com/XoRHub/waas/commit/976e6d038fb88e98d570a2402f2d2edd9e078084))
* **wwt:** bound guacamole element length to stop remote crash of the  of the shared tunnel ([067536c](https://github.com/XoRHub/waas/commit/067536cd9a3118b8e2a8a9822343419cd5ff4625))
* **wwt:** bound guacamole element length to stop remote crash of the shared tunnel ([f60d9f9](https://github.com/XoRHub/waas/commit/f60d9f9c1a29c8bea0960de2da57f51ff90d6b76))


### Continuous Integration

* drop the v prefix from appVersion and promoted image tags ([d33c6f9](https://github.com/XoRHub/waas/commit/d33c6f9e5c60d8aac7e93083afc30a8eae759443))

## [0.2.0](https://github.com/XoRHub/waas/compare/v0.1.0...v0.2.0) (2026-07-19)


### ⚠ BREAKING CHANGES

* **operator:** desktop password env becomes WAAS_DESKTOP_PASSWORD
* **workspaces:** scope My Workspaces and every by-ID action to the owner
* split waas-images/ out into its own repository

### Features

* **admin:** choose groups at user creation ([d205317](https://github.com/XoRHub/waas/commit/d205317f22c01adf426872bd8ce9b64e5fef1c24))
* **admin:** editable image catalog + YAML editors scaffolded from the schema ([4a3f4be](https://github.com/XoRHub/waas/commit/4a3f4be1117b762dbd6c3219cd6b94462afe37b2))
* **admin:** Remote Workspaces tab in the Fleet ([0046c52](https://github.com/XoRHub/waas/commit/0046c52e910576782c2957dee41c01de910494b8))
* **admin:** server-side pagination and filters for the audit trail ([b1f2d9a](https://github.com/XoRHub/waas/commit/b1f2d9a9b2f2e33dbd439947e50a6ecbb93698c2))
* **api-server:** add admin endpoint to force catalog re-sync ([120c364](https://github.com/XoRHub/waas/commit/120c364ecde28f36b21b3179a89ca0f7232bf77f))
* **api-server:** add catalog_entries table and CatalogRepository ([54b10b3](https://github.com/XoRHub/waas/commit/54b10b34303cacda1cc26709d68b80928df75931))
* **api-server:** add CatalogSyncWorker, sync catalog_entries in-process ([e0546fe](https://github.com/XoRHub/waas/commit/e0546fec63d2437d76d3b1358d3a898db128026f))
* **api-server:** audit-2 order 6 — login hardening + toolchain pins (C11, C12, C6) ([f1d4876](https://github.com/XoRHub/waas/commit/f1d4876a40e1212a99817860ebf9a2a65c3606ba))
* **api-server:** bind SSO accounts to the OIDC subject ([bf1cfbe](https://github.com/XoRHub/waas/commit/bf1cfbec8ec227d4c22f1f4d28b8341c348d6594))
* **api-server:** derive per-image protocols from catalog env hints ([dfc672b](https://github.com/XoRHub/waas/commit/dfc672b6eb6939ae6d99097681b290691695d667))
* **api-server:** expose description on discovered images ([323e579](https://github.com/XoRHub/waas/commit/323e57980d888fb369a43e84e599ae7b663086b0))
* **api-server:** expose running workspace quota and accept paused creation ([1ecc00e](https://github.com/XoRHub/waas/commit/1ecc00e29ebbcfb5d72ab4c25ca18ca972423fa5))
* **api-server:** expose sso flag and lock profile identity/password for OIDC accounts ([433cf33](https://github.com/XoRHub/waas/commit/433cf332d56c2ed155d11d011330d14f81ff7d6c))
* **api-server:** homeVolume template passthrough ([4d90c7a](https://github.com/XoRHub/waas/commit/4d90c7aca8d2b919cf64c1880aa36e9dedd73d7a))
* **api-server:** metadata and schedule join the runtime overrides PATCH ([951ed19](https://github.com/XoRHub/waas/commit/951ed19c0b02db539f981f0764f84fe7496d0f94))
* **api-server:** multi-protocol remote workspaces — common interface with workspaces ([aeda9fb](https://github.com/XoRHub/waas/commit/aeda9fbc289a1a9b97cf9533d3eecbb4d4810407))
* **api-server:** OIDC login, effective-policy debug, registry validation ([7d75d74](https://github.com/XoRHub/waas/commit/7d75d74d36001d256ef128d2390952a6df327927))
* **api-server:** opt-in /metrics + HTTP, session, SSE and audit metrics ([10d8e37](https://github.com/XoRHub/waas/commit/10d8e37821330cf48e2a1d6aac205f22774db96d))
* **api-server:** persist and surface catalog deployment recommendations ([82a0b3b](https://github.com/XoRHub/waas/commit/82a0b3b7eafdde21eba42744fb44d31264480a57))
* **api-server:** PKCE and nonce on the OIDC login flow ([8a5376d](https://github.com/XoRHub/waas/commit/8a5376d176fe6ab9a54fadd2b5f455cf76fbc868))
* **api-server:** protocol choice and guacd params at connect, overrides passthrough ([81459b7](https://github.com/XoRHub/waas/commit/81459b7db05105a2c7733b977d9df9025af4ac72))
* **api-server:** resolve placement and workload name at creation time ([8704446](https://github.com/XoRHub/waas/commit/8704446916d1e166af7d0ce1668e5856b50824a6))
* **api-server:** resolve the generated ssh keypair at connect time ([d7588df](https://github.com/XoRHub/waas/commit/d7588df545bb597ed2d8b9efe9409cf51208c995))
* **api-server:** resolve the global namespace pattern at creation + preview and contextual hints ([9a425e9](https://github.com/XoRHub/waas/commit/9a425e9785ceefa03b0c6876c77b5b9300a641ee))
* **api-server:** REST API with local auth, embedded migrations and CRD-backed workspaces ([d3bfdb8](https://github.com/XoRHub/waas/commit/d3bfdb8607ca802a382ebe61210949d1a577a8e5))
* **api-server:** runtime overrides PATCH + workspace reload endpoint ([c671cbd](https://github.com/XoRHub/waas/commit/c671cbd40f55a141ccd5a0942b0c0c98cf98bcfa))
* **api-server:** support spec.catalog in image governance ([d4aa0b4](https://github.com/XoRHub/waas/commit/d4aa0b452a8fb407727a499c92386c467397a884))
* **api-server:** surface discovered catalog entries on /catalog ([c9cc64f](https://github.com/XoRHub/waas/commit/c9cc64ffbebdc7e757e268480aa0a0c4d6e35cb3))
* **api-server:** sync and persist catalog entry description ([cd92d23](https://github.com/XoRHub/waas/commit/cd92d234091b8d836d6b824bf6fd57dd10be7fda))
* **api-server:** sync per-image catalog architectures into catalog_entries and the API ([9b05634](https://github.com/XoRHub/waas/commit/9b05634eb20e15adf9e7637db94edcc368d546c9))
* **api-server:** user groups, self-service profile, governance API and idle sweeper ([ca93b3a](https://github.com/XoRHub/waas/commit/ca93b3a55fcb184edb8ca1a27237f93910793276))
* **api:** advanced instantiation mode — policy restriction, audit, projections ([90607aa](https://github.com/XoRHub/waas/commit/90607aa2d9b7f17c1b9c68c0b5888ac9429e68fc))
* **api:** Remote Workspaces — out-of-cluster machines via guacd ([6358d19](https://github.com/XoRHub/waas/commit/6358d193527a9d7a2fb0d8f6fb36b022965371ea))
* **audio:** expose the VNC PulseAudio port (4713) end to end ([85a22cb](https://github.com/XoRHub/waas/commit/85a22cbc3dc22d7d9b9d7fc898ae500508a539a3))
* **auth:** let deployments disable local login once OIDC is configured ([8aa5934](https://github.com/XoRHub/waas/commit/8aa5934e22a2d5c5c505331a96da167924c7e743))
* **catalog:** private-registry pull secrets propagated to workspaces ([d22b869](https://github.com/XoRHub/waas/commit/d22b8693d1f14759387e5a608068ea1c9f377e0a))
* **catalog:** registry entries and tag-pinning discipline ([4f93739](https://github.com/XoRHub/waas/commit/4f9373936e73f6c61fe2b13c0c5815f462a08200))
* **ci:** add edge and latest moving tags for images and the chart OCI artifact ([91b2d59](https://github.com/XoRHub/waas/commit/91b2d59d0e908d0a6147273d039b4192c1f079b7))
* **ci:** add per-component Codecov coverage (flags, PR comments, README badges) ([d7962e5](https://github.com/XoRHub/waas/commit/d7962e582afbf357430b4c378c7d100897161d30))
* **credentials:** generate per-workspace vnc/rdp passwords, default waas_user ([5d0ba29](https://github.com/XoRHub/waas/commit/5d0ba296fcf6fc53d14ddc1d0e2602ff0ef00bf0))
* cron-based uptime/downtime scheduling for workspaces (conflict rule B) ([59f7c47](https://github.com/XoRHub/waas/commit/59f7c479a7e56cae3f216aec455be6f146df66a1))
* **dev:** k3d seeds exercising crons, placement and custom metadata ([9297e27](https://github.com/XoRHub/waas/commit/9297e278992c810d8c0ebc6d4d9e3c4869c343ca))
* **dev:** one-shot dev-bootstrap and dev-reload-all targets ([cbea757](https://github.com/XoRHub/waas/commit/cbea75714a1673b0ac96b7b652b7aa436749d37f))
* **dev:** seed governed non-admin accounts (dev, user) for policy/quota smoke tests ([57c50ff](https://github.com/XoRHub/waas/commit/57c50ff18d5a55dcd9ffaa5eabd10710b58f297a))
* **events:** ArgoCD-style workspace events panel ([abb667b](https://github.com/XoRHub/waas/commit/abb667b286b12d26dcc82197c2a4a2ad42536f04))
* **events:** live updates for templates, catalog, policies and volumes ([a7bca40](https://github.com/XoRHub/waas/commit/a7bca409798afde84e861fabe1acc6c5fc20cacc))
* **fleet:** group other users' workspaces by owner in the admin fleet ([f0f3282](https://github.com/XoRHub/waas/commit/f0f3282ba16d8352283a3fd0493efa4b824a2b47))
* **frontend:** ● badge on Workspace/Workload tabs after a catalog prefill ([e0616e2](https://github.com/XoRHub/waas/commit/e0616e2c741dbceedf58dbc198123ee88d5edcf5))
* **frontend:** accept https URLs and file: paths as icon references ([bb2343d](https://github.com/XoRHub/waas/commit/bb2343d1e969a1f3c03cee05f72befe11869f338))
* **frontend:** add brand background, logos and login welcome heading ([54fa42e](https://github.com/XoRHub/waas/commit/54fa42eb4145a9c017bb4a2f8fa3c452783b7245))
* **frontend:** add catalog picker and fuzzy image search to the template form ([b8dfea6](https://github.com/XoRHub/waas/commit/b8dfea6401ee3b44ab06afac775f0e9559520885))
* **frontend:** add sync-now button and catalog sync status in governance ([bd2c387](https://github.com/XoRHub/waas/commit/bd2c3873ffa3f20528a5a251268621ca2a9ffab3))
* **frontend:** add-protocol-on-the-fly in the shared component ([a87931b](https://github.com/XoRHub/waas/commit/a87931b4197de40805640b971dad284954d08d8a))
* **frontend:** automatic wake on open-desktop click (in-cluster workspaces) ([3f7f250](https://github.com/XoRHub/waas/commit/3f7f250536522f73c12781231bc2e3c0e1705ec4))
* **frontend:** catalog prefill action styled as a compact button ([a5bc0ef](https://github.com/XoRHub/waas/commit/a5bc0ef8639d8f481653e7c4172b5781d86e2699))
* **frontend:** catalog selection prefills kubernetes.io/arch into the template nodeSelector ([dd9f6cd](https://github.com/XoRHub/waas/commit/dd9f6cd7beafdecfa2f6830944a387e22572d21d))
* **frontend:** creation dialog organized as Connection | Workspace sections ([9b21baa](https://github.com/XoRHub/waas/commit/9b21baa352238f928b31d7a22f20e82bfa320456))
* **frontend:** disable identity and password editing for SSO accounts ([ecbf10c](https://github.com/XoRHub/waas/commit/ecbf10ce37ba89509276d8f56efdd2779771f435))
* **frontend:** edit catalog sync source and delete governance entries ([f4e3769](https://github.com/XoRHub/waas/commit/f4e376954a6dfc6847d1f7cb7a87f95c2a7d8510))
* **frontend:** env prefill joins the catalog-prefill tab badges ([84f05f6](https://github.com/XoRHub/waas/commit/84f05f6069d06946cb73ac8ea337c1e3b39f1040))
* **frontend:** fetch catalog icons live from the dashboard-icons CDN ([0896789](https://github.com/XoRHub/waas/commit/08967894f73d5d97748b5d1110e8c2391e40ef9e))
* **frontend:** home volume metadata fieldset in the template form ([4ba5729](https://github.com/XoRHub/waas/commit/4ba57292139f33d919b142ab1dd4e8232664e0e6))
* **frontend:** hybrid default dropdown for int/string protocol params ([a9c8ec8](https://github.com/XoRHub/waas/commit/a9c8ec8c5a942ea173fb9cc8662e38a2b912553c))
* **frontend:** let admins apply catalog deployment recommendations ([8397cae](https://github.com/XoRHub/waas/commit/8397caeddaab84358c3d559e0a0af42c489e69a0))
* **frontend:** namespace metadata and homeMountPath in the template form ([9c7def8](https://github.com/XoRHub/waas/commit/9c7def836c92f6e8b9529f1a53aba9736ebf979f))
* **frontend:** portal — visible templates, legacy connection, skeletons, advanced mode, Remote tab ([aaf7d1f](https://github.com/XoRHub/waas/commit/aaf7d1f409424d27a3dbc37700fd61eb6c20f712))
* **frontend:** prefer per-image protocols in template prefill ([683210a](https://github.com/XoRHub/waas/commit/683210a31fe096952f1d73c62223628070b0fdba))
* **frontend:** prefill template identity from selected catalog image ([7f395d1](https://github.com/XoRHub/waas/commit/7f395d182fc55379dd9c5e5c6117f778b7ca1e81))
* **frontend:** profile page, avatar/account menu, governance admin console and portal catalog/quota ([f69f0c5](https://github.com/XoRHub/waas/commit/f69f0c5aa0b8a4a5208a19d56ff681465861b144))
* **frontend:** protocol-aware catalog prefill with suggested env vars ([9e15713](https://github.com/XoRHub/waas/commit/9e15713d1a784cd981e9c58419bcd4052d9a6c1c))
* **frontend:** React 19 user portal, desktop connect page and admin console (EN/FR) ([86d94f4](https://github.com/XoRHub/waas/commit/86d94f46cff975c823a914fae57abe2613597d4e))
* **frontend:** read-only mode and placeholder pass-through on YamlEditor ([ea9ed71](https://github.com/XoRHub/waas/commit/ea9ed71c594e17b509b10160ae9b03a9026f539e))
* **frontend:** running quota surfaced — banner chip, visible pause/resume denials, slot choice dialog on create ([b060cd1](https://github.com/XoRHub/waas/commit/b060cd114d9728c8b4a253fb03fd5debc32bd995))
* **frontend:** runtime workspace settings organized as tabs ([8b6e01e](https://github.com/XoRHub/waas/commit/8b6e01ec0740d29aacc2f0705bdd72b5e5c770db))
* **frontend:** security headers with a strict CSP in nginx ([ce9bf6b](https://github.com/XoRHub/waas/commit/ce9bf6bfd9711a296bcd32a18a3d17b1f0739ff5))
* **frontend:** shared KeyValueEditor, adopted by the runtime nodeSelector rows ([f72f33f](https://github.com/XoRHub/waas/commit/f72f33f36142e33ea689c1411d66dd80a07b624b))
* **frontend:** show template description tooltip on session cards ([25954c7](https://github.com/XoRHub/waas/commit/25954c7f9bd8136749429a0d917f79ca7a2ef486))
* **frontend:** show the resolved namespace (creation, fleet) + pattern editor with hints ([5c6e600](https://github.com/XoRHub/waas/commit/5c6e60017c1afac792393b5f63479ea1dddf547d))
* **frontend:** single-line scrollable tab row with overflow indicators ([24fe005](https://github.com/XoRHub/waas/commit/24fe0058f27a56bbcd99f5bff44dada6da1e30f1))
* **frontend:** single, stable creation action in the portal header ([161e5dc](https://github.com/XoRHub/waas/commit/161e5dc1ccf4dc825809d00d6566835953d05260))
* **frontend:** split view, workspace folders, protocol settings and theme toggle ([01496d1](https://github.com/XoRHub/waas/commit/01496d16705aab9871db27813099ace6f03a5e15))
* **frontend:** SSO login, groups editor, registry-driven forms, overlay ([9c62409](https://github.com/XoRHub/waas/commit/9c6240985aa7f5ed22e66e0cf2d004ce821a7f57))
* **frontend:** surface description via "?" tooltip on picker cards ([cd87688](https://github.com/XoRHub/waas/commit/cd8768888fbd3d6f1c2c585fc540a02738571a76))
* **frontend:** surface the metadata and schedule override rights user-side ([01ba39a](https://github.com/XoRHub/waas/commit/01ba39a4b3c77ea3a958f64832dfa750398cc138))
* **frontend:** TabbedPanels — shared section/tab organizer for settings dialogs ([a9d71a2](https://github.com/XoRHub/waas/commit/a9d71a26cf23d2d2cd89048cc5dc470fd5af032d))
* **frontend:** template editor organized as General | Protocols | Workspace sections ([35e19de](https://github.com/XoRHub/waas/commit/35e19dec10265b3150a56f81b4f42b864e7a12af))
* **frontend:** tri-state segmented control for bool protocol params ([9a26d63](https://github.com/XoRHub/waas/commit/9a26d63b4b7e218be00cc19f0d97fb1f8bd37cd3))
* **frontend:** unified dialogs, per-protocol tabs, single session menu, protocol switch, cron editing ([c99623d](https://github.com/XoRHub/waas/commit/c99623d0e4cee4f182ca53ce51ad558cb674742f))
* **frontend:** visual template picker with vendored icons ([6787a21](https://github.com/XoRHub/waas/commit/6787a21b98a007701d4f209e3b890c7314532e10))
* **frontend:** workspace cards morph into the connect screen on open ([fddab30](https://github.com/XoRHub/waas/commit/fddab30d98f99083fe79355b64d34f74418f677b))
* **frontend:** workspace cards show the template/catalog logo instead of the OS fallback ([1a1c41a](https://github.com/XoRHub/waas/commit/1a1c41a107851666bbaea4491b51e916ca5b3cfb))
* **frontend:** Workspace tab in connection settings + clickable drift badge ([4a9f41a](https://github.com/XoRHub/waas/commit/4a9f41a910c4f502759f959ff66c08af249e2c6c))
* **frontend:** YAML editor for policies and template workloads ([8101548](https://github.com/XoRHub/waas/commit/8101548abff87efff9de4aa405d7763ee8e74190))
* **frontend:** yaml editor indents with Tab/Shift+Tab ([b4498d1](https://github.com/XoRHub/waas/commit/b4498d13a9d46f4ae0198cfa7ebaa5edabbf4daa))
* **governance:** explicit all-rights admins policy bootstrap ([0ea0ea9](https://github.com/XoRHub/waas/commit/0ea0ea9b51445d67ef9d8e16eb1a5145b16a29bb))
* **helm:** dev-ssh-generated template exercises the implicit ssh keypair path ([e682e63](https://github.com/XoRHub/waas/commit/e682e63310a3f53948be60dd4ecaa253de00a37b))
* **helm:** generate chart README with helm-docs, add helm-unittest suites and CI gates ([0fed38a](https://github.com/XoRHub/waas/commit/0fed38af35740dc5baab1c278804996b68be60bd))
* **helm:** rename operator.catalogSyncInterval to apiServer.catalogSyncInterval ([503ae6d](https://github.com/XoRHub/waas/commit/503ae6d7dea719ed9dc200c487713e10ad928889))
* **helm:** single-chart install for operator, api-server, wwt, frontend, guacd and postgres ([9234047](https://github.com/XoRHub/waas/commit/92340472fbcd6d50156ec7de93c4059e3279f5cc))
* **helm:** split JWT signing key into its own job, add global/pod labels-annotations and a default policy ([001e88c](https://github.com/XoRHub/waas/commit/001e88cea31e4e4e325081d0fc2afcbe4ff717fc))
* home volume retention — choice at deletion, dashboards, quota ([a66282f](https://github.com/XoRHub/waas/commit/a66282fed1ebd560d4356cf803b908df5417cb5a))
* **images:** dev-ssh workspace image, entrypoint hooks, ssh smoke test ([be1b7aa](https://github.com/XoRHub/waas/commit/be1b7aa7417767f646b5801aafcf48a933e93732))
* **images:** VNC audio via an unprivileged PulseAudio ([61c8b29](https://github.com/XoRHub/waas/commit/61c8b29d184a3ad2bdc46eccc1d3a5dbb19f2297))
* **images:** workspace OCI images — layered builds, GitLab CI, hardening gates ([d7c2b09](https://github.com/XoRHub/waas/commit/d7c2b099680213ff8c10a6bf9bf19a816b91f9a4))
* **kasmvnc:** govern the config — policy-enforced clipboard DLP and admin-managed kasmvnc.yaml ([e39d092](https://github.com/XoRHub/waas/commit/e39d092c34f56b3f37039750a680e56cab7c6f3f))
* **kasmvnc:** phase 1 data plane — wwt reverse proxy, iframe client ([482c705](https://github.com/XoRHub/waas/commit/482c7058f1682f8cbbc23acdd57f4a30568aa753))
* **kasmvnc:** phase 2 — CRDs, generated VNC_PW secret, seeds, smoke ([4d7100f](https://github.com/XoRHub/waas/commit/4d7100fa4106ff4154b3eccb9c2cc59e013516fe))
* **kasmvnc:** show users the applied config read-only instead of 'no tunable parameters' ([28befe6](https://github.com/XoRHub/waas/commit/28befe6c4df48127a169a3ad05c51dccaae694d8))
* keyboard layout auto-detected by default (RDP server-layout from locale) ([2439ffb](https://github.com/XoRHub/waas/commit/2439ffb321ee084d1d444867f34f60a72855f944))
* **operator:** add catalog wire-format package and generated JSON schema ([db503cb](https://github.com/XoRHub/waas/commit/db503cb8d30f686d73a29f8aafbf77a408a22d6f))
* **operator:** add spec.catalog and status.catalog to WorkspaceImage ([72cdea0](https://github.com/XoRHub/waas/commit/72cdea0dbc8d3d65d8dd3a7e3cd134b349ed13ac))
* **operator:** add WorkspaceTemplate spec.logo for a configurable portal icon ([637359e](https://github.com/XoRHub/waas/commit/637359e5d2d8412e22572a824e6403d6c565869a))
* **operator:** business metrics on the controller-runtime registry ([51a3b2a](https://github.com/XoRHub/waas/commit/51a3b2acb0b2376aebe396a7735ad00e65bb6258))
* **operator:** dedicated-namespace workload placement, frozen naming, custom metadata ([0a47b95](https://github.com/XoRHub/waas/commit/0a47b95ec1a6700adfbe56c90437344a605b3996))
* **operator:** desktop password env becomes WAAS_DESKTOP_PASSWORD ([3eb984c](https://github.com/XoRHub/waas/commit/3eb984c02f70a2ac2ac634850b4b962d5d9ca6a7))
* **operator:** generate a per-workspace ssh keypair when nothing explicit is provided ([7e987f8](https://github.com/XoRHub/waas/commit/7e987f814368dbca8437398b8a7ba18955472c70))
* **operator:** global namespace pattern (WAAS_DEFAULT_NAMESPACE_PATTERN) + {templateName}/{os} placeholders ([ea569ff](https://github.com/XoRHub/waas/commit/ea569ff36a0b19017a7f66e35e41bd7796b3c894))
* **operator:** guacd params registry, template webhook, clipboard policy ([451d6df](https://github.com/XoRHub/waas/commit/451d6df34b5f6a7c90c7fa9a258d777364c70942))
* **operator:** homeVolume template metadata on the home PVC ([68b609b](https://github.com/XoRHub/waas/commit/68b609b37a76dce3955df4395f63d45da0362d17))
* **operator:** manual reload — one-shot annotation forcing a convergence boundary ([320d746](https://github.com/XoRHub/waas/commit/320d746ecaafc6c43b72b90544616fa7ca50b630))
* **operator:** maxRunningWorkspaces limit caps concurrently running workspaces per user ([c6fc3af](https://github.com/XoRHub/waas/commit/c6fc3af3c7a9446216d899dd35b8a71036862e26))
* **operator:** pause = scale-to-0 with a Paused phase distinct from Stopped ([3ccbb90](https://github.com/XoRHub/waas/commit/3ccbb90f25264c6cd6fef1859658714ad515b4d9))
* **operator:** policy — overrides allowlist + opt-in remoteWorkspaces ([8aeeb33](https://github.com/XoRHub/waas/commit/8aeeb33c75a4fa4b54bb231b21e09415b5d83385))
* **operator:** remove the catalog reconciler and status.catalog.entries ([f0a00dd](https://github.com/XoRHub/waas/commit/f0a00dd53d1ebdd4d71b208a18e07115e608f7b1))
* **operator:** sync catalog manifests into WorkspaceImage status ([600bb17](https://github.com/XoRHub/waas/commit/600bb17bb639fff5a7e9acc97e036a8f5573091a))
* **operator:** template edits converge at scale-up boundaries, drift surfaced end to end ([27bba2f](https://github.com/XoRHub/waas/commit/27bba2fa9f7283789ff9771b8f575d4e73e68360))
* **operator:** workload kinds, multi-protocol templates and creator overrides ([17d04ae](https://github.com/XoRHub/waas/commit/17d04ae67d4a29ebaab7532efceb27436466004d))
* **operator:** Workspace and WorkspaceTemplate CRDs with reconciler and KubeVirt-aware webhook ([ef0c5f5](https://github.com/XoRHub/waas/commit/ef0c5f5dc8dac26da148c590b1d3d5d20a74ba6d))
* **operator:** WorkspaceImage/WorkspacePolicy CRDs, policy engine and governance-aware webhook ([7686f57](https://github.com/XoRHub/waas/commit/7686f5717e5b456a5be1ae15fed8d2d026c7de10))
* **params:** delegate userParams by category and gate /connect on the template right ([5b1f1cf](https://github.com/XoRHub/waas/commit/5b1f1cf8073f4edad307f9cbfc91581eb3ca8035))
* **params:** extend the declarative guacd registry (simple/advanced mode) ([5282795](https://github.com/XoRHub/waas/commit/5282795cdf9389a6099c0d963df27911c58592ba))
* **params:** group the registry into thematic categories ([0838320](https://github.com/XoRHub/waas/commit/0838320f6e0dc14b2e0618bd7e9cd7fc55641d94))
* real-time notifications over SSE (GET /api/v1/events) ([1cfc34e](https://github.com/XoRHub/waas/commit/1cfc34ec132d11fcf0ccb38bc493a8fcb3927822))
* **resize:** real end-to-end VNC/RDP session resize via pod exec ([906017f](https://github.com/XoRHub/waas/commit/906017f3272e823f681aeec793cf90414394e246))
* **shared:** add description field to catalog wire format ([c032d27](https://github.com/XoRHub/waas/commit/c032d27657eebe84eaa3a3ab57fc01ff2ef38af7))
* **shared:** add profile/recommended fields to the catalog wire format ([0600e41](https://github.com/XoRHub/waas/commit/0600e4179ff0fda5c587dc97ab95b0f6ff1b6b65))
* **shared:** catalog manifest entries carry per-image architectures ([0a76445](https://github.com/XoRHub/waas/commit/0a764450fc5340a5b11fa90e1a46aa0840508f04))
* **shared:** move catalog wire-format and schema generator from operator/pkg ([3581fff](https://github.com/XoRHub/waas/commit/3581fffc095e577631ffdcc42d5721ad30aef339))
* **shared:** RS256 JWT signer, JWKS and access/connection claims ([6cc58e9](https://github.com/XoRHub/waas/commit/6cc58e93c95bab7f305c270dc249a6de13ec8d18))
* **status:** ConnectionReady condition, Ready printcolumn, condition generations ([3574b32](https://github.com/XoRHub/waas/commit/3574b3232b9ad2e76142381b920052e2461cea10))
* **template:** opaque KasmVNC user config mounted at ~/.vnc/kasmvnc.yaml ([78dd244](https://github.com/XoRHub/waas/commit/78dd2447557c1ae071ac4994d34feb759cd2057b))
* **types:** generated TypeScript API models (tygo), core slice migrated ([8b9a2ff](https://github.com/XoRHub/waas/commit/8b9a2ff053c53a14b98fb476712440fc07804dbe))
* **validation:** real per-protocol connection test — delivery gate ([0b135c3](https://github.com/XoRHub/waas/commit/0b135c395a72065c92c996faa8f43d8e6c9ad231))
* Wake-on-LAN for remote workspaces via an external relay ([d4376ee](https://github.com/XoRHub/waas/commit/d4376eeebd37a07042d803e8291749d2e648b37b))
* **wwt:** forward server-resolved guacd parameters in the handshake ([cd05cc2](https://github.com/XoRHub/waas/commit/cd05cc2c01c6089c14cedad0e873921e75ee65d0))
* **wwt:** tunnel, throughput, token and clipboard metrics + opt-in /metrics ([a7dd690](https://github.com/XoRHub/waas/commit/a7dd6902890e7518396c8d1e230b090f5318acc5))
* **wwt:** WebSocket proxy validating connection JWT before bridging to guacd ([bcc58f2](https://github.com/XoRHub/waas/commit/bcc58f268def5eb79a43779cd62255c5f5f6bd71))


### Bug Fixes

* **admin:** blank yaml scaffold now actually valid (policies + catalog) ([8ca7ee3](https://github.com/XoRHub/waas/commit/8ca7ee3d0462938561863f243e59fcabcf1f49cc))
* **admin:** one groups selector for user creation AND edition ([f889d5d](https://github.com/XoRHub/waas/commit/f889d5d6e5016286405b4129c7b937c6eb638b03))
* **api-server:** clamp clipboard grant with disable-copy/disable-paste params ([40e7512](https://github.com/XoRHub/waas/commit/40e7512c5c4722c53792fa629c93a8ee88b5dbbf))
* **api-server:** drop unknown catalog profile values at sync ([4785256](https://github.com/XoRHub/waas/commit/478525659841022c918b9a2f383080af69ffeee6))
* **api-server:** fall back to RemoteAddr for client IP in dev mode ([be46b1a](https://github.com/XoRHub/waas/commit/be46b1ab071c744f5310d43e34fb5aedcf87198e))
* **api-server:** mirror kasmvnc exclusivity and duplicate-protocol guards ([b16de21](https://github.com/XoRHub/waas/commit/b16de217efe96b6b1439c43ec3c95940e12b0c54))
* **api-server:** persist paramsByProtocol in connection prefs ([c35e0f7](https://github.com/XoRHub/waas/commit/c35e0f7e4f782957fd6b478b289294de943dbc6f))
* **api-server:** project catalog images from CatalogRepository, not status.catalog ([85489c4](https://github.com/XoRHub/waas/commit/85489c4566f7f9acfd89119cbad5a5b84626e9ec))
* **api-server:** regenerate go.mod/go.sum after adding go-oidc ([8c0985e](https://github.com/XoRHub/waas/commit/8c0985e3c15deb2c7c728298b5a1e919560f591a))
* **api-server:** resolve client IP via chi's trusted-proxy middleware ([a7aaa5b](https://github.com/XoRHub/waas/commit/a7aaa5b88f2387324ae22cf95816bb650ab6c94f))
* **api:** complete http.Server timeouts without breaking SSE ([f62882c](https://github.com/XoRHub/waas/commit/f62882c331cc61087cfef7f04b9da61405c9cacc))
* **build:** helm-check scratch files under dist, clear of the tracked crd-schemas ([5a94441](https://github.com/XoRHub/waas/commit/5a9444114c8d7649871f2997df90dc5fc497a4db))
* **ci:** point dind at localhost, not the service alias ([aca3780](https://github.com/XoRHub/waas/commit/aca3780ae3248dade5691487d4ad9dad57d1a169))
* **ci:** scope Chart.yaml appVersion bump to the generic marker updater ([dfc1992](https://github.com/XoRHub/waas/commit/dfc199290ad4cc447badd45a3314e1147e5c3281))
* **ci:** tag the app release vX.Y.Z instead of waas-vX.Y.Z ([13ec0cf](https://github.com/XoRHub/waas/commit/13ec0cf685d44112f39e99cc8911d9af7a57c7ea))
* **connect:** enable KasmVNC clipboard in the embedded iframe ([afc081d](https://github.com/XoRHub/waas/commit/afc081dacb98b7835dae2bf9d40012c9fd77815b))
* **crds:** drift based on sigs.k8s.io controller ([bb03e10](https://github.com/XoRHub/waas/commit/bb03e100554fd42a034504445e5909f5d2ba4beb))
* **deps:** update dependency i18next to v26 ([1918fc4](https://github.com/XoRHub/waas/commit/1918fc457b444dbb296e5b4b976e3a85ba0227b9))
* **deps:** update dependency i18next to v26 ([b6973c4](https://github.com/XoRHub/waas/commit/b6973c4b2dcd16ceee92ffb764905079618902d7))
* **deps:** update dependency react-i18next to v17 ([f2d61b7](https://github.com/XoRHub/waas/commit/f2d61b7658d72b1de651f41e1c8bfda9f52639df))
* **deps:** update dependency react-i18next to v17 ([73dfa28](https://github.com/XoRHub/waas/commit/73dfa2897c0ca01efbe7ac7763450be81e6a40d5))
* **deps:** update dependency react-router to v8 ([5de656a](https://github.com/XoRHub/waas/commit/5de656a2fa60d6e596eec575bfa39e5e80a288c7))
* **deps:** update dependency react-router to v8 ([e2e904c](https://github.com/XoRHub/waas/commit/e2e904c348e95d44cda5cb2b835c67aebb7567de))
* **deps:** update go-non-major ([7b70fd6](https://github.com/XoRHub/waas/commit/7b70fd6939d792d63edcee9d30d17ba8592d1343))
* **deps:** update go-non-major ([3a1d84e](https://github.com/XoRHub/waas/commit/3a1d84e271700cda1c13797b5abb0fc371a1f95d))
* **deps:** update module github.com/golang-jwt/jwt/v5 to v5.3.1 ([#7](https://github.com/XoRHub/waas/issues/7)) ([d60aa9f](https://github.com/XoRHub/waas/commit/d60aa9f9cd01c18925710e176e7fd444dde96d52))
* **deps:** update module github.com/golang-migrate/migrate/v4 to v4.19.1 ([#8](https://github.com/XoRHub/waas/issues/8)) ([6f907de](https://github.com/XoRHub/waas/commit/6f907de0ce45bf43b185aa2d9ea0da2405232821))
* **dev:** apply CRDs explicitly in dev-deploy before helm upgrade ([c89b253](https://github.com/XoRHub/waas/commit/c89b253eb26da4036c1814538e5bb50a3f5c4025))
* **dev:** gitops policy seeds become the single owner of WorkspacePolicies ([e29ffdd](https://github.com/XoRHub/waas/commit/e29ffdd7e53152f0bbec1a0ddf8c5d18cc664d80))
* **dev:** make dev-load-images use the registry by default ([f287021](https://github.com/XoRHub/waas/commit/f2870214df30c7dc748d9886d6b75a47b724dd53))
* **dev:** point k3d dev workspace catalog at published registry images ([70c7c4b](https://github.com/XoRHub/waas/commit/70c7c4be7c5dd2a2721b0528db0b254ef4a40d32))
* **dev:** serve the dev env over self-signed HTTPS for seamless clipboard ([89f007d](https://github.com/XoRHub/waas/commit/89f007d709c332a10f77c1c4162627327652c548))
* **events:** skip Secret/ConfigMap kinds in child discovery ([f2f98d1](https://github.com/XoRHub/waas/commit/f2f98d114468438b1b809424924273a765a83bf8))
* **frontend:** 'show advanced parameters' toggle was a no-op on cards ([6668591](https://github.com/XoRHub/waas/commit/66685911d8682d3b4a2d6dbdcdf056934717c800))
* **frontend:** allow removing the last protocol in the template editor ([7073a30](https://github.com/XoRHub/waas/commit/7073a30a0ac3ed2acbb9da95315b389391958da2))
* **frontend:** capture the pointer on the split divider instead of window listeners ([5965311](https://github.com/XoRHub/waas/commit/5965311fdf9c263213c71812fdd2722bf82b43b6))
* **frontend:** clear the WOL boot-wait timer on unmount ([8425a70](https://github.com/XoRHub/waas/commit/8425a709dbb1a59679aa3d41f87501e54386aa94))
* **frontend:** clipboard now actually works on the web client ([689d88e](https://github.com/XoRHub/waas/commit/689d88e7b2e873c8039ffd318b1b9aaee7e291c3))
* **frontend:** close only the top-most surface on Escape ([002561a](https://github.com/XoRHub/waas/commit/002561a8d0c9b4f49b7144bf03bd1f7bc6a3b8ef))
* **frontend:** expose-audio-port control renders inside the audio section ([dcf5d5d](https://github.com/XoRHub/waas/commit/dcf5d5d498e0978c4c9a878d743a0fe9e49d4c36))
* **frontend:** honest clipboard section on kasmvnc sessions ([87464e8](https://github.com/XoRHub/waas/commit/87464e8a786555e7f7b3097c68cfa83584507805))
* **frontend:** keep env suggestions from widening the template dialog ([c7da9b7](https://github.com/XoRHub/waas/commit/c7da9b7d76ca8a91c22544f845308d0ce60c1acb))
* **frontend:** keep kasmvnc out of combined templates at the picker ([88c813f](https://github.com/XoRHub/waas/commit/88c813fe352876961130401f501e51aebe4cc165))
* **frontend:** leave bar no longer swallows clicks across the top band ([cdf62e1](https://github.com/XoRHub/waas/commit/cdf62e174f1e494537170a5feb171d3e0e59df3a))
* **frontend:** let users delete their own workspace from the portal ([a168b4f](https://github.com/XoRHub/waas/commit/a168b4ff2ad8067980d6754b31859444cc53948e))
* **frontend:** missing default port TemplatesPage for KASMVNC ([62dee5b](https://github.com/XoRHub/waas/commit/62dee5b1da1786194e53f70d0bbdc3f5096daad4))
* **frontend:** render the profile badge only for known values ([f0aa2d8](https://github.com/XoRHub/waas/commit/f0aa2d87f4a9ccad9502d358d12b100f3caff488))
* **frontend:** restore the WorkspacePhase union the operator drift guard parses ([9fc1b4a](https://github.com/XoRHub/waas/commit/9fc1b4a6b6e2fd90bf68381b374d96026e5f50fc))
* **frontend:** ScheduleEditor no longer eats spaces while typing crons ([69891ea](https://github.com/XoRHub/waas/commit/69891eaca00118de3daecc5c4be4f565c9897f98))
* **frontend:** session menu shows template-locked params as the inherited default ([177e67c](https://github.com/XoRHub/waas/commit/177e67cb364275fd3354f4fbebf63b3a79a07221))
* **frontend:** visible error states for governance, create dialog and connect failures ([c457e03](https://github.com/XoRHub/waas/commit/c457e03f719ab80881cf344ea50d12a96d5c18ed))
* **governance:** fix image refs to match the real waas-images catalog ([42201cf](https://github.com/XoRHub/waas/commit/42201cfbc7da5a8a117dcadfe091568399401cd3))
* **governance:** make SSH templates visible at creation ([cd6a190](https://github.com/XoRHub/waas/commit/cd6a1902156660ee4bad4d682fcd358f759015fe))
* **governance:** one shared OwnerLoads — kills the quota N+1 AND a view/enforcement divergence ([e8caf9c](https://github.com/XoRHub/waas/commit/e8caf9c6378b658219d27bff7cc2dd299d3e9135))
* **governance:** single overridable-fields registry — no more duplicated list ([e28c65f](https://github.com/XoRHub/waas/commit/e28c65ff0cd71a34fedd8767fae51d63a723c586))
* **helm:** align tag policy with kasm-catalog ([8fabb9c](https://github.com/XoRHub/waas/commit/8fabb9c3a1ca3862a79968fad044691e711e68be))
* **images:** RDP authentication enabled by default at build time (RDP_AUTH_ENABLED) ([b98a6dd](https://github.com/XoRHub/waas/commit/b98a6dd9da95316843073aed14578bb6ddc61d14))
* **kasmvnc:** mount .vnc as an emptyDir so the kubelet never root-owns it on the home PVC ([6aef34f](https://github.com/XoRHub/waas/commit/6aef34fe26216537404e803ad9a6fc11524308b3))
* lifecycle actions now actually reflect in the UI ([95ab2aa](https://github.com/XoRHub/waas/commit/95ab2aa1e95d8a09c61c6e90f013f3e8a3cffd91))
* **lifecycle:** complete teardown on workspace deletion ([d3cf422](https://github.com/XoRHub/waas/commit/d3cf4223c7debe03e4236089eb78fe534e70da86))
* **meta:** protocol params must never serialize as null ([4f29d44](https://github.com/XoRHub/waas/commit/4f29d4403418c63e89b5318d7202e710c2651c17))
* name the gate that denied a clipboard direction in the session menu ([a29e99d](https://github.com/XoRHub/waas/commit/a29e99d627f442c079d65253428825a62eadf17e))
* **operator:** avoid gofmt doc-comment quote mangling in a CEL rule ([52ca39a](https://github.com/XoRHub/waas/commit/52ca39a52ddaeb00e7b9c177165772c2f7dd0ef4))
* **operator:** drop unused shared dependency breaking the docker build ([f4d2d27](https://github.com/XoRHub/waas/commit/f4d2d273e6241f0b77c0b28815c72f445573e739))
* **operator:** placed-namespace netpol must let guacd/wwt in ([cb3b34f](https://github.com/XoRHub/waas/commit/cb3b34fd76081b8ba5b9de545517927aa8437f1c))
* **operator:** rbac update verb on workloads — pause/resume and crons weren't scaling ([94ceafa](https://github.com/XoRHub/waas/commit/94ceafa9a190cbbc9f312b678757bdb8bcbea732))
* **operator:** surface workload container errors as PhaseFailed ([efab34d](https://github.com/XoRHub/waas/commit/efab34db4c6dd3717150505bc5c8cb7b9dbe1014))
* **operator:** VNC/RDP regression — placed-namespace netpol now self-heals ([8f4c952](https://github.com/XoRHub/waas/commit/8f4c9525f60ff3e0a307ea4e7b823adbf1c82f60))
* **operator:** watch WorkspaceImage so catalog edits re-evaluate drift ([bde6153](https://github.com/XoRHub/waas/commit/bde61538d24f52a4bed547a401bdfb5f7e72a0b2))
* **operator:** watch WorkspaceTemplate so drift is detected on edit ([495bc3f](https://github.com/XoRHub/waas/commit/495bc3f3ba89da53931a922913ab4eeaca30a14a))
* point waas-images references at the GitHub repo ([94f5ae3](https://github.com/XoRHub/waas/commit/94f5ae3b2552f8628db0fa5503392fae4040ae1a))
* quiet shellcheck SC2010 in vendor-icons.sh ([24ca927](https://github.com/XoRHub/waas/commit/24ca92782f659b1639ab35d3796246cf338a3532))
* **remote-workspaces:** reject kasmvnc explicitly (in-cluster only) ([5e1e737](https://github.com/XoRHub/waas/commit/5e1e737d9a008e497c5d5577d7c228e7537c849b))
* **security:** remediate the HIGH/CRITICAL CVEs blocking the trivy gates ([83ff307](https://github.com/XoRHub/waas/commit/83ff30752b16025c1a87bfa8e7bc77120c704b58))
* **shared:** bump golang.org/x/net to v0.57.0 to clear HIGH CVEs ([fceed4c](https://github.com/XoRHub/waas/commit/fceed4c078b908999dc4257079b8227187541830))
* **vnc:** blacklist issue ([7c3e709](https://github.com/XoRHub/waas/commit/7c3e70908aa208e327ec24adc2a56101f70eb62e))
* **webhook:** reject templates combining kasmvnc with guacd protocols ([4edf114](https://github.com/XoRHub/waas/commit/4edf1144156aa4b2c5c9fc05e3b4723197dbc1f8))
* **workspaces:** scope My Workspaces and every by-ID action to the owner ([a7b1a40](https://github.com/XoRHub/waas/commit/a7b1a4049c4e34ec350f6c5976afe8ce859d942b))
* **wwt:** frame guacd stream on instruction boundaries; enforce clipboard ([4a713df](https://github.com/XoRHub/waas/commit/4a713df0245732440f3e2636c6ff127ac2b030ca))


### Code Refactoring

* split waas-images/ out into its own repository ([22642c1](https://github.com/XoRHub/waas/commit/22642c1afbaf74c341a3f68b33235443e56631fa))

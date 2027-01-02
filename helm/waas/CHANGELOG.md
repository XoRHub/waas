# Changelog

## [0.10.0](https://github.com/XoRHub/waas/compare/chart-0.9.0...chart-0.10.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **operator:** on upgrade, a workspace whose latest schedule edge is 8 to 62 days old may be stopped, open session included, or started at the first reconcile. Review monthly, twice-monthly, quarterly and holiday crons before upgrading.

### Features

* **api-server:** expose the platform version on GET /api/v1/meta/version ([#520](https://github.com/XoRHub/waas/issues/520)) ([25761b0](https://github.com/XoRHub/waas/commit/25761b0a0366f5d819e18f4be6be688d89d6f62e))
* **api-server:** store and serve the instance appearance ([#550](https://github.com/XoRHub/waas/issues/550)) ([3a9ca61](https://github.com/XoRHub/waas/commit/3a9ca61269daabd4ff29be1df59ca0c19b938141)), refs [#425](https://github.com/XoRHub/waas/issues/425)
* **frontend:** new UI ([#596](https://github.com/XoRHub/waas/issues/596)) ([da42948](https://github.com/XoRHub/waas/commit/da429485d78a5de5f64c7cb6a58ab0f706381e79)), refs [#425](https://github.com/XoRHub/waas/issues/425)


### Bug Fixes

* **api-server:** validate account groups and machine names, and detail account changes ([#578](https://github.com/XoRHub/waas/issues/578)) ([62a53ca](https://github.com/XoRHub/waas/commit/62a53ca3f2c47af3ad813886e107b964fd15ec99))
* **operator:** announce the transition that happens, honor monthly schedules ([#522](https://github.com/XoRHub/waas/issues/522)) ([da7e490](https://github.com/XoRHub/waas/commit/da7e490a402bba55b8c3299400755d29182db07f))


### Chores

* **deps:** update bitnami/kubectl:latest docker digest to c6149e8 ([#575](https://github.com/XoRHub/waas/issues/575)) ([a74c365](https://github.com/XoRHub/waas/commit/a74c36587f29b43537c5425caafbf9468b11c2f8))
* **frontend-next:** build the portal redesign as a second image ([#527](https://github.com/XoRHub/waas/issues/527)) ([224c82f](https://github.com/XoRHub/waas/commit/224c82ffa56a84966a5e9d390dbb8f0897e330bd))

## [0.9.0](https://github.com/XoRHub/waas/compare/chart-0.8.0...chart-0.9.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **helm:** a single-hostname install serving KasmVNC or Selkies must set desktops.host or desktops.allowSharedOrigin: true when upgrading.
* optional second hostname for KasmVNC and Selkies desktops ([#473](https://github.com/XoRHub/waas/issues/473))
* a WorkspacePolicy without an audio block now mutes vnc and rdp sessions. Grant audio.playback in the policies whose users need sound; the chart's default policy already grants playback.
* without this policy field nothing disconnects for idleness, so KasmVNC sessions no longer drop after 20 minutes.
* a kasmvnc WorkspaceTemplate setting the clipboard size, session type or connection prompt keys is rejected at its next spec change. A second connection now closes the first one, and every KasmVNC workspace reports TemplateDrifted after the upgrade.
* a kasmvnc WorkspaceTemplate using a refused key, value or env var is rejected at its next spec change. Every KasmVNC workspace reports TemplateDrifted after the upgrade and is protected once resumed or reloaded.
* operator.agent.enabled and operator.agent.maxUploadSize are gone from the chart, set them per template. The Ingress no longer computes nginx proxy-body-size: with ingress-nginx, uploads above 1m fail until you set it in ingress.annotations (e.g. nginx.ingress.kubernetes.io/proxy-body-size: "1g").
* Helm operator.kasmvncSidecar.* is replaced, WAAS_KASMVNC_SIDECAR_* env is now WAAS_AGENT_*, the image and container are named waas-agent (a reserved container name in templates), and the chart requires app version 0.9.0 or later.

### refactor

* rename kasmvnc-sidecar to waas-agent ([#442](https://github.com/XoRHub/waas/issues/442)) ([eec51fb](https://github.com/XoRHub/waas/commit/eec51fbfb021a792f4fbf7580362282a09fe5917)), refs [#382](https://github.com/XoRHub/waas/issues/382)


### Features

* add the registryAPI catalog source (Kasm registry adapter) ([#432](https://github.com/XoRHub/waas/issues/432)) ([6e0db80](https://github.com/XoRHub/waas/commit/6e0db805ebf07a14dfed1a246a9ef7f9bb2237a3))
* cap the upload size per WorkspacePolicy ([#454](https://github.com/XoRHub/waas/issues/454)) ([ae8f02c](https://github.com/XoRHub/waas/commit/ae8f02c071d6a69a9a487e81e5578a3a223ce042)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* configure waas-agent per template ([#443](https://github.com/XoRHub/waas/issues/443)) ([71879b5](https://github.com/XoRHub/waas/commit/71879b538bf4c3001f58f7c3806f6a4a84a68e26)), refs [#382](https://github.com/XoRHub/waas/issues/382)
* disconnect idle sessions when the WorkspacePolicy asks for it ([#455](https://github.com/XoRHub/waas/issues/455)) ([55d0a30](https://github.com/XoRHub/waas/commit/55d0a30451ba6d4853d3f1004c7d9129ca08eca2))
* enforce the WorkspacePolicy audio grant on guacd vnc and rdp ([#457](https://github.com/XoRHub/waas/issues/457)) ([275bf48](https://github.com/XoRHub/waas/commit/275bf482464c0756c6c8f7210ebed8beba4fc81f))
* file transfer on in-cluster vnc desktops through the waas-agent ([#459](https://github.com/XoRHub/waas/issues/459)) ([703ac6f](https://github.com/XoRHub/waas/commit/703ac6f087a79470c437af679329113537bda359))
* file transfer on remote ssh workspaces over guacd's SFTP ([#460](https://github.com/XoRHub/waas/issues/460)) ([010579b](https://github.com/XoRHub/waas/commit/010579b394fba069cf9050e6fa45a2ae3b7feb41))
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


### Bug Fixes

* **api-server:** bind the portal's session cookies to its hostname ([#509](https://github.com/XoRHub/waas/issues/509)) ([177b7c7](https://github.com/XoRHub/waas/commit/177b7c72041b9f748286f33de3644e43265d6ceb))
* conflict retries, creation audit, name length, volume mounts and namespace ownership ([#479](https://github.com/XoRHub/waas/issues/479)) ([12a2b09](https://github.com/XoRHub/waas/commit/12a2b09a30da2fa83dc956663fabd1cacbd0d2f3))
* show icons for Kasm registryAPI catalog entries ([#439](https://github.com/XoRHub/waas/issues/439)) ([0e327af](https://github.com/XoRHub/waas/commit/0e327af8edea20df9f75d7bc165f0697fe9ec478))


### Chores

* **main:** release 0.9.0 ([#429](https://github.com/XoRHub/waas/issues/429)) ([50aec74](https://github.com/XoRHub/waas/commit/50aec74dfc6b9684c8ee0a2d48afe3c6683de578))

## [0.8.0](https://github.com/XoRHub/waas/compare/chart-0.7.0...chart-0.8.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **operator:** 0.8.0 is a migration, not a Helm upgrade: the API moves from v1alpha1 to v1alpha2 with no conversion webhook, templates and REST fields change and the KasmVNC URLs move; back up first, check that no Workspace carries waas.xorhub.io/delete-home, and follow the upgrade guide (https://xorhub.github.io/website/installation/upgrade-0.8), which links a best-effort converter script.
* **operator:** REST clients: template fields moved the same way (an old field with data gets a 400) and the kasmvnc-config and kasmvnc-managed-keys routes are replaced by /workspaces/{id}/protocols/{protocol}/config and /meta/protocols.
* **operator:** a WorkspaceTemplate must declare at least one protocol (no vnc/rdp entry is synthesized any more) and spec.port is removed; the REST template view and input lose the top-level port, and a create or update without protocols is a 400.
* **operator:** gather the template home volume fields into one claim block
* **operator:** a kasmvnc template with an empty homeMountPath now mounts the home volume at /home/kasm-user instead of /home/waas_user: the pod template changes, such workspaces roll at their next resume, and the PVC content appears under the new path. Set homeMountPath explicitly to keep the old mount.
* **operator:** move the kasmvnc config and sidebar into the protocol entry's config and options
* **operator:** the API version waas.xorhub.io/v1alpha1 is replaced by v1alpha2 as the only served and stored version, with no conversion webhook. Existing CRs must be exported, converted, deleted and re-created.
* **wwt:** KasmVNC session URLs move from /kasm/<session> to /p/kasmvnc/<session>; ingress or gateway rules not rendered by the chart must route /p/kasmvnc to wwt.
* **api-server:** serve a protocol's effective config from a generic route

### refactor

* **api-server:** serve a protocol's effective config from a generic route ([0bcf27b](https://github.com/XoRHub/waas/commit/0bcf27b04254177f68b139166fede305515fb684))
* **wwt:** serve kasmvnc under /p/kasmvnc/ ([a74b1cf](https://github.com/XoRHub/waas/commit/a74b1cfe24b0f5cd513a84dbdf8319258535ca55))


### Features

* API protocol driver, capability registry, and generic REST surface ([95f15f2](https://github.com/XoRHub/waas/commit/95f15f27cc6d91553a84411ad5d0850319b99f32))
* **operator:** add allowedGroups to WorkspaceTemplate spec ([5250c7a](https://github.com/XoRHub/waas/commit/5250c7aea5abb1a459058e6ce4ab2afd729307b0))
* **operator:** add an optional template imageProfile (user, uid, gid) (ADR 0005 lot 5, part 4) ([d9df7ba](https://github.com/XoRHub/waas/commit/d9df7ba97265db77e7603365867e60a895d393a4))
* **operator:** add the template imageProfile (user, uid, gid) ([fb252ff](https://github.com/XoRHub/waas/commit/fb252ff153924433ccd961a5a926f9b62c0665f1))
* **operator:** allow configuring groups on WorkspaceTemplate ([7742c9d](https://github.com/XoRHub/waas/commit/7742c9dd02ac4f779a038a50972fe285588b6f22))
* **operator:** configurable Pod Security levels per platform and per template ([6da9f18](https://github.com/XoRHub/waas/commit/6da9f18fbe17db8ed68138e979df2aaf784944bb))
* **operator:** configurable Pod Security levels per platform and per template ([96ad89d](https://github.com/XoRHub/waas/commit/96ad89df875a25ff23aca44619302d16239e48f6))
* **operator:** default a kasmvnc template's home to /home/kasm-user ([995b5fd](https://github.com/XoRHub/waas/commit/995b5fd07dbcfee0693c667d8f957d3cb958306a))
* **operator:** fail closed on Pod Security mismatch of shared namespaces ([4b657e3](https://github.com/XoRHub/waas/commit/4b657e3c8f9385e0e1ec9aa9b8e1f30eae0706cb))
* **operator:** gather the template home volume fields into one claim block ([6199146](https://github.com/XoRHub/waas/commit/6199146cbc74b1ac9cd25703771cb953b2088492))
* **operator:** hold the template home claim to PVC update semantics ([3de2861](https://github.com/XoRHub/waas/commit/3de2861bb1acb444098a01f6c2bd165372891676))
* **operator:** move the kasmvnc config and sidebar into the protocol entry's config and options ([fb0ee92](https://github.com/XoRHub/waas/commit/fb0ee9247b7198f98daec3d273c27a9d8900e073))
* **operator:** name old v1alpha1 CRDs at startup instead of the generic missing-API error ([aad62a3](https://github.com/XoRHub/waas/commit/aad62a33da06087921d1357a10cd2bdc80bdf082))
* **operator:** point the chart README and the ADR at the 0.8 upgrade guide ([47ff13d](https://github.com/XoRHub/waas/commit/47ff13dc5ff341286048d5c24cf37e8ffe0d7da1))
* **operator:** rename the WaaS API version from v1alpha1 to v1alpha2 ([235170e](https://github.com/XoRHub/waas/commit/235170e194589edf3696d448d7bb87bb194d3953))
* **operator:** require spec.protocols on WorkspaceTemplate and drop spec.port ([dd16896](https://github.com/XoRHub/waas/commit/dd168969fa4e8a9c391c11781cdb58a138de95b2))
* **operator:** ship the v1alpha2 protocol-driver API ([205b42a](https://github.com/XoRHub/waas/commit/205b42a9d95028385ba8f0eee7b1e2f029b91d0f))
* **operator:** sidecars and init containers in template workloads ([a501976](https://github.com/XoRHub/waas/commit/a50197600208ade915c1f4d3b2c7dc229ae95557))
* **operator:** sidecars and init containers in template workloads ([7f8b784](https://github.com/XoRHub/waas/commit/7f8b7843ec9ba056dede1b79714efb9f33e102d7))


### Bug Fixes

* **helm:** default the policy's proposed memory to 512Mi, not 0.5Mi ([bb5ae80](https://github.com/XoRHub/waas/commit/bb5ae80dde79070016d74af315cc5f05742fc287))
* **helm:** default the policy's proposed memory to 512Mi, not 0.5Mi ([d223194](https://github.com/XoRHub/waas/commit/d2231949b73ce9c6183c0689d02b6db98159b03d))
* **operator:** keep the per-user ResourceQuota in sync with the owner's policy ([32ae35c](https://github.com/XoRHub/waas/commit/32ae35c3ada8b9cd4ff5a7310608f6a42b8e753d))
* **operator:** keep the per-user ResourceQuota in sync with the owner's policy ([fea7ba7](https://github.com/XoRHub/waas/commit/fea7ba7214f6b7c9dfd7981f96b362325459284d))
* **operator:** make the TeardownFailed message carry the manual last resort ([80e41ad](https://github.com/XoRHub/waas/commit/80e41ada180c7259863ca226570e19042e9f7590))
* **operator:** refuse a Block home claim, the home is mounted as a filesystem ([2004db4](https://github.com/XoRHub/waas/commit/2004db4016b1a927a5ca88c064467bbb40f0d407))
* **operator:** refuse an explicit empty storage class on the template home claim ([f76ea5b](https://github.com/XoRHub/waas/commit/f76ea5b07863646d426e64411063b103f9738980))


### Chores

* **main:** release 0.8.0 ([#378](https://github.com/XoRHub/waas/issues/378)) ([43edbe9](https://github.com/XoRHub/waas/commit/43edbe92e206ef70c19a9f428146c34fdbcfe37b))

## [0.7.0](https://github.com/XoRHub/waas/compare/chart-0.6.0...chart-0.7.0) (2026-12-20)


### ⚠ BREAKING CHANGES

* rename the kasm-agent sidecar to kasmvnc-sidecar

### refactor

* rename the kasm-agent sidecar to kasmvnc-sidecar ([470393e](https://github.com/XoRHub/waas/commit/470393e9ce455cc848465e6439ce3e7c220763b2))


### Features

* audio playback and microphone through the kasmvnc sidecar ([ccdb8a5](https://github.com/XoRHub/waas/commit/ccdb8a54ceb980de0072dbd83764f95b56f668ac))
* **helm:** add extraEnv/extraVolumes to waas components ([73e7938](https://github.com/XoRHub/waas/commit/73e79385a7b9492014f7d41cd1b49d4fe5f697e4))
* **helm:** add extraEnv/extraVolumes to waas components ([3253b2e](https://github.com/XoRHub/waas/commit/3253b2ee0acca89e0f30cc8f56c737125b1b8a18))
* **helm:** fileTransfer and watermark on the bootstrap policies ([388e01c](https://github.com/XoRHub/waas/commit/388e01c7c8fa16819a37cc65d743bff5f45e9ba4))
* **helm:** kasm-agent sidecar image and upload cap ([7dbf4dd](https://github.com/XoRHub/waas/commit/7dbf4dd770d5c0ab1e45e9edeb5304189a6f2ae8))
* **helm:** size the ingress body limit from the kasm-agent upload cap ([801b61a](https://github.com/XoRHub/waas/commit/801b61aefbb586d45f3c098c10b5f23ee9d2cdd5))
* **kasmvnc:** harden the kasm proxy and keep sessions alive through reconnects ([75d50d6](https://github.com/XoRHub/waas/commit/75d50d67980bf8cd1f950e989eadabbcc0c22272))
* **kasmvnc:** make the native sidebar configurable per workspace template ([e782dd9](https://github.com/XoRHub/waas/commit/e782dd9d162f90cc83b0cde8a3b00256463da728))
* **kasmvnc:** opt in to the native viewer sidebar ([22d280f](https://github.com/XoRHub/waas/commit/22d280f25249a15a37ea859a7cdddac51261ac84))
* **operator:** fileTransfer and watermark fields on WorkspacePolicy ([0dc9b1b](https://github.com/XoRHub/waas/commit/0dc9b1bc85bdcbef9b2e879218ab8be6789c984a))
* **policy:** file-transfer, watermark and printing gates for kasmvnc ([b9d7a92](https://github.com/XoRHub/waas/commit/b9d7a924c4949886127a5f1f517fd9ab71c6015a))
* **policy:** WorkspacePolicy.audio {playback, microphone} in the token and capabilities ([5b464b5](https://github.com/XoRHub/waas/commit/5b464b5ce954ce65c5799a442cb8e86c894b0d13))
* sidecar for policy-gated file transfer in kasmvnc sessions ([65572b9](https://github.com/XoRHub/waas/commit/65572b93aa03e0ae722563674a28cedf60657ad9))


### Bug Fixes

* refuse $, control characters and over-long policy watermarks ([a023dc1](https://github.com/XoRHub/waas/commit/a023dc1593252c97f43ff5eb08e7461034c155ee))
* **wwt:** make kasmvnc session end safe with several replicas ([36cf0a7](https://github.com/XoRHub/waas/commit/36cf0a7799b0bbe9f2f935065527f7121aeb36c2))


### Chores

* **deps:** batch dependency updates and unblock security gates ([4189208](https://github.com/XoRHub/waas/commit/41892082a71ba6712be00e314e10734b389e4b59))
* **deps:** pin guacd image digest ([30128a7](https://github.com/XoRHub/waas/commit/30128a7aaabfdd60bed13866a936d3c280114b06))
* **deps:** update bitnami/kubectl:latest docker digest to 0f8dfc7 ([#346](https://github.com/XoRHub/waas/issues/346)) ([255f83f](https://github.com/XoRHub/waas/commit/255f83faa27662784dfd9f7ab99649f35574fa26))
* **deps:** update bitnami/kubectl:latest docker digest to 6d9e8ad ([#281](https://github.com/XoRHub/waas/issues/281)) ([638b99c](https://github.com/XoRHub/waas/commit/638b99ce274980be54f4b2682c574ea6c2b4e1e8))
* **deps:** update bitnami/kubectl:latest docker digest to 8919c14 ([#330](https://github.com/XoRHub/waas/issues/330)) ([5c91a0b](https://github.com/XoRHub/waas/commit/5c91a0b62a1e410749a96a5e4b21c8c2a340289f))
* **deps:** update bitnami/kubectl:latest docker digest to 8f59408 ([#315](https://github.com/XoRHub/waas/issues/315)) ([ca002f7](https://github.com/XoRHub/waas/commit/ca002f70664234dc525ce8fbe58f9fe73c8930e1))
* **deps:** update bitnami/kubectl:latest docker digest to bedd34c ([#305](https://github.com/XoRHub/waas/issues/305)) ([bcd9395](https://github.com/XoRHub/waas/commit/bcd93951e857cb6df5e9da3e4f2ec55d5cb1d899))
* **deps:** update bitnami/kubectl:latest docker digest to eaf4424 ([#300](https://github.com/XoRHub/waas/issues/300)) ([45f54c7](https://github.com/XoRHub/waas/commit/45f54c7d95db6ec9abc2a794031a90e029ce6e89))
* **deps:** update controller-tools to v0.23.0 ([4230421](https://github.com/XoRHub/waas/commit/4230421e0ed7fb4645c8d621e4099231536295c2))
* **deps:** update postgres docker tag to v18.7 ([#359](https://github.com/XoRHub/waas/issues/359)) ([fd2e416](https://github.com/XoRHub/waas/commit/fd2e41693022d2ce8b87f003f2e1ac50819dab11))
* **deps:** update postgres:18.6-alpine docker digest to 10a5c69 ([#298](https://github.com/XoRHub/waas/issues/298)) ([4f8727b](https://github.com/XoRHub/waas/commit/4f8727bacfe0f2e7ee0dbbdfe37414c123fec332))
* **deps:** update postgres:18.6-alpine docker digest to 123b179 ([#319](https://github.com/XoRHub/waas/issues/319)) ([b5eae72](https://github.com/XoRHub/waas/commit/b5eae72b8e4dd8981a93071870dc280a18709282))
* **deps:** update postgres:18.6-alpine docker digest to 83148c0 ([#277](https://github.com/XoRHub/waas/issues/277)) ([f9a7bdd](https://github.com/XoRHub/waas/commit/f9a7bddc0271760266892d77c2cd0ce916506448))
* **deps:** update postgres:18.6-alpine docker digest to 898c60c ([#280](https://github.com/XoRHub/waas/issues/280)) ([5f4fdbf](https://github.com/XoRHub/waas/commit/5f4fdbf045e6a19911a3c5f00fca7689069b2e72))
* **deps:** update postgres:18.6-alpine docker digest to 9ba53c7 ([#333](https://github.com/XoRHub/waas/issues/333)) ([4e54784](https://github.com/XoRHub/waas/commit/4e5478432351ff6c56c5674992da06a878990d29))
* **main:** release 0.7.0 ([042c550](https://github.com/XoRHub/waas/commit/042c550cc3dca1ca83285badcc7d964011948e9b))
* **main:** release 0.7.0 ([b7a34cc](https://github.com/XoRHub/waas/commit/b7a34ccc530c1392987b72fd4c046cdc27a18a5d))

## [0.6.0](https://github.com/XoRHub/waas/compare/chart-0.5.0...chart-0.6.0) (2026-10-20)


### Features

* **helm:** add a NetworkPolicy pinning guacd ingress and egress ([#245](https://github.com/XoRHub/waas/issues/245)) ([dc4f333](https://github.com/XoRHub/waas/commit/dc4f33376026ea262f1dd8816b9edea599301b41))


### Chores

* **deps:** update bitnami/kubectl:latest docker digest to 2683786 ([#248](https://github.com/XoRHub/waas/issues/248)) ([c9ec65f](https://github.com/XoRHub/waas/commit/c9ec65f4cbbc4ab79c58bd314bdf2c6b63f11320))
* **deps:** update bitnami/kubectl:latest docker digest to 599e67d ([#261](https://github.com/XoRHub/waas/issues/261)) ([85ba32f](https://github.com/XoRHub/waas/commit/85ba32f433ed5616deafa0b2086b15f96270defc))
* **deps:** update bitnami/kubectl:latest docker digest to 9b58231 ([#265](https://github.com/XoRHub/waas/issues/265)) ([e7d4802](https://github.com/XoRHub/waas/commit/e7d4802882ab6eae77450e90fe630aed1b97532d))
* **main:** release 0.6.0 ([#252](https://github.com/XoRHub/waas/issues/252)) ([ce2d715](https://github.com/XoRHub/waas/commit/ce2d7159d7a147eeab5b64c7986e481487836b5f))

## [0.5.0](https://github.com/XoRHub/waas/compare/chart-0.4.0...chart-0.5.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* adopt the waas-core-images / waas-workspace-images split ([#243](https://github.com/XoRHub/waas/issues/243))

### refactor

* adopt the waas-core-images / waas-workspace-images split ([#243](https://github.com/XoRHub/waas/issues/243)) ([5d79a1e](https://github.com/XoRHub/waas/commit/5d79a1e4ae67e048fed8887f54a5d90b0d184450))


### Bug Fixes

* **helm:** keep image digests out of the generated values table ([dd56fd7](https://github.com/XoRHub/waas/commit/dd56fd7331dcf45ffd0e5c2d304b7bd9f8724c94))


### Chores

* **deps:** update bitnami/kubectl:latest docker digest to 9962c17 ([#242](https://github.com/XoRHub/waas/issues/242)) ([270e7cd](https://github.com/XoRHub/waas/commit/270e7cd209ba0d094032cdb3c42ae75743e68c7c))
* **deps:** update bitnami/kubectl:latest docker digest to dbe04f4 ([#181](https://github.com/XoRHub/waas/issues/181)) ([632192b](https://github.com/XoRHub/waas/commit/632192bb7de916c64daa2af0322a7e78f885ad29))
* **deps:** update postgres:18.6-alpine docker digest to 77f5851 ([#190](https://github.com/XoRHub/waas/issues/190)) ([bb668a6](https://github.com/XoRHub/waas/commit/bb668a6c00c49dbb5e4a3d54b20cc8eb334a4370))
* **deps:** update sigs.k8s.io/controller-tools to v0.22.0 ([4e419be](https://github.com/XoRHub/waas/commit/4e419be48bf9114813937a4bd6fdbf269a4f6517))
* **main:** release 0.5.0 ([#226](https://github.com/XoRHub/waas/issues/226)) ([a33686a](https://github.com/XoRHub/waas/commit/a33686a51bcbad68a6891824f080cc7f8a8810fc))

## [0.4.0](https://github.com/XoRHub/waas/compare/chart-0.3.0...chart-0.4.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* restrict in-cluster workspace protocols to vnc and kasmvnc

### Features

* restrict in-cluster workspace protocols to vnc and kasmvnc ([ac9f5de](https://github.com/XoRHub/waas/commit/ac9f5deab2c58048c758ca516dafae164a74f0f6)), closes [#117](https://github.com/XoRHub/waas/issues/117)


### Bug Fixes

* **deps:** update go-non-major ([d72e60b](https://github.com/XoRHub/waas/commit/d72e60b5d29006c9a0f86c27e41a983dc581de77))


### Chores

* **deps:** regenerate CRDs and schemas after go-non-major bump ([9fea029](https://github.com/XoRHub/waas/commit/9fea029e22f5995f425b9d3b88ae14b283b26724))
* **deps:** update bitnami/kubectl:latest docker digest to 1a86ba5 ([4cec13c](https://github.com/XoRHub/waas/commit/4cec13c5534fc2c90a8700adc28203b072371eed))
* **deps:** update bitnami/kubectl:latest docker digest to 1a86ba5 ([5c8d4ee](https://github.com/XoRHub/waas/commit/5c8d4ee3726e0185b0b49d537062c64fe90fa334))
* **deps:** update bitnami/kubectl:latest docker digest to 65447dc ([e40bc29](https://github.com/XoRHub/waas/commit/e40bc290db80727c429e883ff3a870f10573f64f))
* **deps:** update bitnami/kubectl:latest docker digest to 65447dc ([0ac5324](https://github.com/XoRHub/waas/commit/0ac532450fae7a327311bd74a557f7cd3d4a9ffb))
* **deps:** update bitnami/kubectl:latest docker digest to c12989b ([60d8f55](https://github.com/XoRHub/waas/commit/60d8f55bd030472fa36456cc2a27ebcaad6c80bf))
* **deps:** update bitnami/kubectl:latest docker digest to c12989b ([65b4300](https://github.com/XoRHub/waas/commit/65b43007f51ba5257096aa59f2b1094298bebb14))
* **deps:** update postgres docker tag to v18 ([c015de3](https://github.com/XoRHub/waas/commit/c015de3bfd469f55eb20d41f863d635e406deba0))
* **deps:** update postgres docker tag to v18 ([f77e0d5](https://github.com/XoRHub/waas/commit/f77e0d5248c22079f4498fde17b11767576ccfce))
* **main:** release 0.4.0 ([f68c0b8](https://github.com/XoRHub/waas/commit/f68c0b82ba9fbcb29c472cd3264248ced234ae89))
* **main:** release 0.4.0 ([154af08](https://github.com/XoRHub/waas/commit/154af0809a796ae6674a6fc170950a7ecbb16bd1))

## [0.3.0](https://github.com/XoRHub/waas/compare/chart-0.2.0...chart-0.3.0) (2026-07-27)


### ⚠ BREAKING CHANGES

* **helm:** with workspaces.defaultNamespacePattern unset, new workspaces now land in "waas-{user}" instead of the shared "waas-workspaces". Existing workspaces keep their frozen spec.targetNamespace; set defaultNamespacePattern to "waas-workspaces" to keep the previous shared behavior.
* **helm:** users covered only by the bootstrap default policy can no longer set `spec.overrides.volumes` at creation. Deployments that relied on it must grant the right explicitly via defaultPolicy.overrides.allowedFields or a higher-priority WorkspacePolicy, and should read the implications in docs/accepted-limitations.md first.
* drop the v prefix from appVersion and promoted image tags

### ci

* drop the v prefix from appVersion and promoted image tags ([d33c6f9](https://github.com/XoRHub/waas/commit/d33c6f9e5c60d8aac7e93083afc30a8eae759443))


### Features

* **helm:** default workload placement to a per-user namespace ([60532d2](https://github.com/XoRHub/waas/commit/60532d2de871193a064bc374c8b193ab5d6c43e3))
* **helm:** expose apiServer.clusterDomain and remoteBlockedCIDRs ([637a45d](https://github.com/XoRHub/waas/commit/637a45dabb847af1db2a8ce18938e1fede5c3a46))
* **helm:** expose apiServer.streamTokenTTL ([9688144](https://github.com/XoRHub/waas/commit/9688144bd263ca23df070915230eec2ae06c88e0))
* **helm:** expose operator.desktopEgress values ([463dea4](https://github.com/XoRHub/waas/commit/463dea4c7ae958fc1141ab2c36d6ff2cd7947590))
* **helm:** parameterize the bundled postgres sslmode ([4394709](https://github.com/XoRHub/waas/commit/43947097a9f2fbc96c1a8430458359da45db7d58))
* **helm:** parameterize the bundled postgres sslmode ([4b0245c](https://github.com/XoRHub/waas/commit/4b0245c419713cae6c5b34e55c0ff010f7513fd5))


### Bug Fixes

* **api-server:** reject in-cluster targets for remote workspaces ([3a85015](https://github.com/XoRHub/waas/commit/3a85015560553a8c98f1622e7d02073954409eb8))
* **helm:** stop granting the volumes override in the default policy ([fc614eb](https://github.com/XoRHub/waas/commit/fc614eb2a368f8caaee408db3c086bc31e9a5504))
* **operator:** stop auto-mounting the SA token in desktop pods and netpol block on critical intern cluster stuff ([976e6d0](https://github.com/XoRHub/waas/commit/976e6d038fb88e98d570a2402f2d2edd9e078084))


### Chores

* **deps:** update bitnami/kubectl:latest docker digest to 95de17e ([8903648](https://github.com/XoRHub/waas/commit/8903648f6e64689c06eb6b6f3215621464d2cb84))
* **deps:** update bitnami/kubectl:latest docker digest to 95de17e ([f558af9](https://github.com/XoRHub/waas/commit/f558af95cf2767e2935131476156235436dce8db))
* **main:** release 0.3.0 ([dad86d0](https://github.com/XoRHub/waas/commit/dad86d043f8768672302759dd432c853000ae903))
* **main:** release 0.3.0 ([35b3c17](https://github.com/XoRHub/waas/commit/35b3c1788bbb2a0405a047cf8f286a146da222fa))

## [0.2.0](https://github.com/XoRHub/waas/compare/waas-chart-0.1.0...waas-chart-0.2.0) (2026-07-19)


### ⚠ BREAKING CHANGES

* **operator:** desktop password env becomes WAAS_DESKTOP_PASSWORD

### Features

* **api-server:** OIDC login, effective-policy debug, registry validation ([7d75d74](https://github.com/XoRHub/waas/commit/7d75d74d36001d256ef128d2390952a6df327927))
* **api:** Remote Workspaces — out-of-cluster machines via guacd ([6358d19](https://github.com/XoRHub/waas/commit/6358d193527a9d7a2fb0d8f6fb36b022965371ea))
* **audio:** expose the VNC PulseAudio port (4713) end to end ([85a22cb](https://github.com/XoRHub/waas/commit/85a22cbc3dc22d7d9b9d7fc898ae500508a539a3))
* **auth:** let deployments disable local login once OIDC is configured ([8aa5934](https://github.com/XoRHub/waas/commit/8aa5934e22a2d5c5c505331a96da167924c7e743))
* **catalog:** private-registry pull secrets propagated to workspaces ([d22b869](https://github.com/XoRHub/waas/commit/d22b8693d1f14759387e5a608068ea1c9f377e0a))
* **catalog:** registry entries and tag-pinning discipline ([4f93739](https://github.com/XoRHub/waas/commit/4f9373936e73f6c61fe2b13c0c5815f462a08200))
* **credentials:** generate per-workspace vnc/rdp passwords, default waas_user ([5d0ba29](https://github.com/XoRHub/waas/commit/5d0ba296fcf6fc53d14ddc1d0e2602ff0ef00bf0))
* cron-based uptime/downtime scheduling for workspaces (conflict rule B) ([59f7c47](https://github.com/XoRHub/waas/commit/59f7c479a7e56cae3f216aec455be6f146df66a1))
* **events:** ArgoCD-style workspace events panel ([abb667b](https://github.com/XoRHub/waas/commit/abb667b286b12d26dcc82197c2a4a2ad42536f04))
* **events:** live updates for templates, catalog, policies and volumes ([a7bca40](https://github.com/XoRHub/waas/commit/a7bca409798afde84e861fabe1acc6c5fc20cacc))
* **frontend:** show the resolved namespace (creation, fleet) + pattern editor with hints ([5c6e600](https://github.com/XoRHub/waas/commit/5c6e60017c1afac792393b5f63479ea1dddf547d))
* **governance:** explicit all-rights admins policy bootstrap ([0ea0ea9](https://github.com/XoRHub/waas/commit/0ea0ea9b51445d67ef9d8e16eb1a5145b16a29bb))
* **helm:** add default waas catalgby default and optional kasm catalog ([de89179](https://github.com/XoRHub/waas/commit/de891796afb101ddeb7a349876b4fb2505b49757))
* **helm:** add missing spec in GrafnaDashboard ([78dcbdf](https://github.com/XoRHub/waas/commit/78dcbdfa9e2f097994c77ac09a509d425cf5ba94))
* **helm:** add ssh protocol to waas catalog ([67a2c31](https://github.com/XoRHub/waas/commit/67a2c312afc922ed477edea520335e241c527746))
* **helm:** add support for httpRoute ([02315d0](https://github.com/XoRHub/waas/commit/02315d0f20858206e3c57b145b2350cbe7724dea))
* **helm:** expose full WorkspacePolicy spec on admin/default policies, rename OIDC client secret to clientSecretRef ([1359c24](https://github.com/XoRHub/waas/commit/1359c24a4059dff105338e3a8647f76df00d8cf3))
* **helm:** generate chart README with helm-docs, add helm-unittest suites and CI gates ([0fed38a](https://github.com/XoRHub/waas/commit/0fed38af35740dc5baab1c278804996b68be60bd))
* **helm:** Grafana dashboards, configmap and grafana-operator modes ([5ade91f](https://github.com/XoRHub/waas/commit/5ade91fc9ff072411150a671b128b292b7c2e114))
* **helm:** maxRunningWorkspaces in bootstrap policies, null limits pruned from the render ([1cc895b](https://github.com/XoRHub/waas/commit/1cc895b4340ffb873ce77d54b0e801164c8ed21a))
* **helm:** opt-in metrics — scrape annotations, PodMonitor, ServiceMonitor ([ff155c2](https://github.com/XoRHub/waas/commit/ff155c2c810ec7576ae9f201b4aaecaa1d5ff1fd))
* **helm:** RBAC and env wiring for workspace governance ([242e114](https://github.com/XoRHub/waas/commit/242e11453d4edf3bf3dac4505939347ca6f83ace))
* **helm:** rename operator.catalogSyncInterval to apiServer.catalogSyncInterval ([503ae6d](https://github.com/XoRHub/waas/commit/503ae6d7dea719ed9dc200c487713e10ad928889))
* **helm:** single-chart install for operator, api-server, wwt, frontend, guacd and postgres ([9234047](https://github.com/XoRHub/waas/commit/92340472fbcd6d50156ec7de93c4059e3279f5cc))
* **helm:** source internal-token from an existing secret via internalTokenSecretRef ([27fb115](https://github.com/XoRHub/waas/commit/27fb1153e8679d928a33c35c80a9ddf0339a6bb0))
* **helm:** source postgres/admin/OIDC secrets per-field and make the secrets-job hook disableable ([72b6b20](https://github.com/XoRHub/waas/commit/72b6b2018c0d17b070e80b9e48ad3f4186b1bf26))
* **helm:** split JWT signing key into its own job, add global/pod labels-annotations and a default policy ([001e88c](https://github.com/XoRHub/waas/commit/001e88cea31e4e4e325081d0fc2afcbe4ff717fc))
* home volume retention — choice at deletion, dashboards, quota ([a66282f](https://github.com/XoRHub/waas/commit/a66282fed1ebd560d4356cf803b908df5417cb5a))
* **kasmvnc:** govern the config — policy-enforced clipboard DLP and admin-managed kasmvnc.yaml ([e39d092](https://github.com/XoRHub/waas/commit/e39d092c34f56b3f37039750a680e56cab7c6f3f))
* **kasmvnc:** phase 1 data plane — wwt reverse proxy, iframe client ([482c705](https://github.com/XoRHub/waas/commit/482c7058f1682f8cbbc23acdd57f4a30568aa753))
* **kasmvnc:** phase 2 — CRDs, generated VNC_PW secret, seeds, smoke ([4d7100f](https://github.com/XoRHub/waas/commit/4d7100fa4106ff4154b3eccb9c2cc59e013516fe))
* **kasmvnc:** show users the applied config read-only instead of 'no tunable parameters' ([28befe6](https://github.com/XoRHub/waas/commit/28befe6c4df48127a169a3ad05c51dccaae694d8))
* **operator:** add spec.catalog and status.catalog to WorkspaceImage ([72cdea0](https://github.com/XoRHub/waas/commit/72cdea0dbc8d3d65d8dd3a7e3cd134b349ed13ac))
* **operator:** add WorkspaceTemplate spec.logo for a configurable portal icon ([637359e](https://github.com/XoRHub/waas/commit/637359e5d2d8412e22572a824e6403d6c565869a))
* **operator:** dedicated-namespace workload placement, frozen naming, custom metadata ([0a47b95](https://github.com/XoRHub/waas/commit/0a47b95ec1a6700adfbe56c90437344a605b3996))
* **operator:** desktop password env becomes WAAS_DESKTOP_PASSWORD ([3eb984c](https://github.com/XoRHub/waas/commit/3eb984c02f70a2ac2ac634850b4b962d5d9ca6a7))
* **operator:** global namespace pattern (WAAS_DEFAULT_NAMESPACE_PATTERN) + {templateName}/{os} placeholders ([ea569ff](https://github.com/XoRHub/waas/commit/ea569ff36a0b19017a7f66e35e41bd7796b3c894))
* **operator:** guacd params registry, template webhook, clipboard policy ([451d6df](https://github.com/XoRHub/waas/commit/451d6df34b5f6a7c90c7fa9a258d777364c70942))
* **operator:** homeVolume template metadata on the home PVC ([68b609b](https://github.com/XoRHub/waas/commit/68b609b37a76dce3955df4395f63d45da0362d17))
* **operator:** maxRunningWorkspaces limit caps concurrently running workspaces per user ([c6fc3af](https://github.com/XoRHub/waas/commit/c6fc3af3c7a9446216d899dd35b8a71036862e26))
* **operator:** pause = scale-to-0 with a Paused phase distinct from Stopped ([3ccbb90](https://github.com/XoRHub/waas/commit/3ccbb90f25264c6cd6fef1859658714ad515b4d9))
* **operator:** policy — overrides allowlist + opt-in remoteWorkspaces ([8aeeb33](https://github.com/XoRHub/waas/commit/8aeeb33c75a4fa4b54bb231b21e09415b5d83385))
* **operator:** remove the catalog reconciler and status.catalog.entries ([f0a00dd](https://github.com/XoRHub/waas/commit/f0a00dd53d1ebdd4d71b208a18e07115e608f7b1))
* **operator:** sync catalog manifests into WorkspaceImage status ([600bb17](https://github.com/XoRHub/waas/commit/600bb17bb639fff5a7e9acc97e036a8f5573091a))
* **operator:** template edits converge at scale-up boundaries, drift surfaced end to end ([27bba2f](https://github.com/XoRHub/waas/commit/27bba2fa9f7283789ff9771b8f575d4e73e68360))
* **operator:** workload kinds, multi-protocol templates and creator overrides ([17d04ae](https://github.com/XoRHub/waas/commit/17d04ae67d4a29ebaab7532efceb27436466004d))
* **operator:** Workspace and WorkspaceTemplate CRDs with reconciler and KubeVirt-aware webhook ([ef0c5f5](https://github.com/XoRHub/waas/commit/ef0c5f5dc8dac26da148c590b1d3d5d20a74ba6d))
* **params:** delegate userParams by category and gate /connect on the template right ([5b1f1cf](https://github.com/XoRHub/waas/commit/5b1f1cf8073f4edad307f9cbfc91581eb3ca8035))
* **resize:** real end-to-end VNC/RDP session resize via pod exec ([906017f](https://github.com/XoRHub/waas/commit/906017f3272e823f681aeec793cf90414394e246))
* **status:** ConnectionReady condition, Ready printcolumn, condition generations ([3574b32](https://github.com/XoRHub/waas/commit/3574b3232b9ad2e76142381b920052e2461cea10))
* **template:** opaque KasmVNC user config mounted at ~/.vnc/kasmvnc.yaml ([78dd244](https://github.com/XoRHub/waas/commit/78dd2447557c1ae071ac4994d34feb759cd2057b))
* Wake-on-LAN for remote workspaces via an external relay ([d4376ee](https://github.com/XoRHub/waas/commit/d4376eeebd37a07042d803e8291749d2e648b37b))


### Bug Fixes

* **crds:** drift based on sigs.k8s.io controller ([bb03e10](https://github.com/XoRHub/waas/commit/bb03e100554fd42a034504445e5909f5d2ba4beb))
* **deps:** update go-non-major ([7b70fd6](https://github.com/XoRHub/waas/commit/7b70fd6939d792d63edcee9d30d17ba8592d1343))
* **helm:** align tag policy with kasm-catalog ([8fabb9c](https://github.com/XoRHub/waas/commit/8fabb9c3a1ca3862a79968fad044691e711e68be))
* **helm:** audit-2 order 5 — in-cluster secret bootstrap, no lookup (C13) ([052ce3f](https://github.com/XoRHub/waas/commit/052ce3f86548830d18be9cebcd38529722461b53))
* **helm:** declare the waasImages catalog tagPolicy in values ([86f7d96](https://github.com/XoRHub/waas/commit/86f7d96d23a1cca2392915117fab6b4410b11391))
* **helm:** drop the operator's residual workspaceimages/status grant ([51d0854](https://github.com/XoRHub/waas/commit/51d0854c060b2e65e039d05eb4ae426a9591ac2a))
* **lifecycle:** complete teardown on workspace deletion ([d3cf422](https://github.com/XoRHub/waas/commit/d3cf4223c7debe03e4236089eb78fe534e70da86))
* **operator:** avoid gofmt doc-comment quote mangling in a CEL rule ([52ca39a](https://github.com/XoRHub/waas/commit/52ca39a52ddaeb00e7b9c177165772c2f7dd0ef4))
* **operator:** placed-namespace netpol must let guacd/wwt in ([cb3b34f](https://github.com/XoRHub/waas/commit/cb3b34fd76081b8ba5b9de545517927aa8437f1c))
* **operator:** rbac update verb on workloads — pause/resume and crons weren't scaling ([94ceafa](https://github.com/XoRHub/waas/commit/94ceafa9a190cbbc9f312b678757bdb8bcbea732))
* **operator:** VNC/RDP regression — placed-namespace netpol now self-heals ([8f4c952](https://github.com/XoRHub/waas/commit/8f4c9525f60ff3e0a307ea4e7b823adbf1c82f60))
* **webhook:** reject templates combining kasmvnc with guacd protocols ([4edf114](https://github.com/XoRHub/waas/commit/4edf1144156aa4b2c5c9fc05e3b4723197dbc1f8))


### Chores

* **deps:** update module sigs.k8s.io/controller-tools to v0.21.0 ([4af32c0](https://github.com/XoRHub/waas/commit/4af32c09bbc115037b39d1ec8fab01c92f262bc2))
* **helm:** pin postgres to 17.10-alpine by digest ([280d895](https://github.com/XoRHub/waas/commit/280d895bd1b3d58ab0476749eb89ea001fff7923))
* **main:** release 0.2.0 ([fdb3bf5](https://github.com/XoRHub/waas/commit/fdb3bf5e1cc47b2dd5f8bcc3fb101008b22e3d94))
* **main:** release 0.2.0 ([3659f84](https://github.com/XoRHub/waas/commit/3659f84490a92fd0885efe512a84a80c3e410d96))
* **operator:** regenerate CRDs and schemas for k8s.io 0.36 ([31b464b](https://github.com/XoRHub/waas/commit/31b464b6ac3225721c0efaddd1620050e0dac764))

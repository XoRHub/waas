<!-- release-notice: v0.8.0 -->
## Upgrade notice: 0.7.x to 0.8.0

0.8.0 is a **migration, not a Helm upgrade**. The API version `waas.xorhub.io/v1alpha2` replaces `v1alpha1`, with no conversion webhook, and the operator refuses to start while the old CRDs are installed. Read this notice before upgrading: the Workspaces and the other WaaS custom resources are deleted and re-created, and some manifests must be rewritten first.

### What changed in your manifests

**1. The API version.** Every WaaS manifest you own (templates, policies, images, workspaces, GitOps) moves to the new version:

```yaml
# 0.7.x
apiVersion: waas.xorhub.io/v1alpha1
# 0.8.0
apiVersion: waas.xorhub.io/v1alpha2
```

**2. A template declares its protocols.** The operator no longer invents `vnc` on 5901 (Linux) or `rdp` on 3389 (Windows) for a template without protocols, and `spec.port` is removed. A template without `protocols` is refused.

```yaml
# 0.7.x
spec:
  os: linux
  image: ghcr.io/xorhub/waas-workspace-images/ubuntu-desktop-noble:0.6.1
  port: 5901            # optional, only moved the implicit entry
# 0.8.0
spec:
  os: linux
  image: ghcr.io/xorhub/waas-workspace-images/ubuntu-desktop-noble:0.6.1
  protocols:
    - name: vnc
      port: 5901
      default: true
```

**3. KasmVNC config and sidebar move into the protocol entry.**

```yaml
# 0.7.x
spec:
  kasmvncConfig: |
    # your kasmvnc.yaml content
  kasmvncShowSidebar: true
# 0.8.0
spec:
  protocols:
    - name: kasmvnc
      port: 6901
      default: true
      config: |            # the same content as kasmvncConfig
        # your kasmvnc.yaml content
      options:
        showSidebar: "true"   # a quoted string, "true" or "false"
```

**4. The home volume is one block.** `homeSize`, `storageClassName`, `homeMountPath` and the PVC labels and annotations move into `homeVolume`, which carries a standard `PersistentVolumeClaimSpec`:

```yaml
# 0.7.x
spec:
  homeSize: 20Gi
  storageClassName: longhorn
  homeMountPath: /home/waas_user
  homeVolume:
    labels:
      backup: daily
# 0.8.0
spec:
  homeVolume:
    mountPath: /home/waas_user
    volumeClaimTemplate:
      metadata:
        labels:
          backup: daily
      spec:
        storageClassName: longhorn
        resources:
          requests:
            storage: 20Gi
```

The home PVC follows the rules of a PVC: the storage class cannot change once set (leave it unset for the cluster default class), the size can only grow, and growing it now also expands the existing home volumes in place when their storage class allows volume expansion. An empty `storageClassName: ""` and `volumeMode: Block` are refused.

**5. Where KasmVNC sessions live.** Sessions move from `/kasm/<session>` to `/p/kasmvnc/<session>`. Update bookmarks, proxies, WAF and path allow-lists, and any custom Ingress or gateway rule on `/kasm` (the chart's own Ingress and HTTPRoute are updated). A KasmVNC template without `homeVolume.mountPath` now mounts its home at `/home/kasm-user`, the home of the `kasmweb/*` images; set `mountPath: /home/waas_user` to keep the old path.

**6. The REST API.** The template fields moved the same way: `kasmvncConfig`, `kasmvncShowSidebar`, `homeSize`, `storageClassName`, `homeMountPath` and the old `homeVolume.labels` / `.annotations` are replaced, and a request that still sends one with data gets a `400` naming the new place. The top-level `port` is gone from templates; read the port from each `protocols` entry. `GET /workspaces/{id}/kasmvnc-config` and `GET /meta/kasmvnc-managed-keys` are replaced by `GET /workspaces/{id}/protocols/{protocol}/config` and the `managedConfigKeys` of `GET /meta/protocols`. The capability `kasmvncShowSidebar` is now `extras.showSidebar`.

### Some stored resources are refused when you re-apply them

The admission webhook is on by default, and it refuses these 0.7.x objects. Fix them before re-applying:

- a Workspace override that sets the desktop password (`VNC_PW`, `WAAS_DESKTOP_PASSWORD`) with `valueFrom`: use a literal value, or drop the override;
- a template that combines `kasmvnc` with `vnc` or `rdp`;
- a kasmvnc template whose `env` lists a name the operator manages;
- a template with no protocol (see 2), an explicit empty `storageClassName`, or a Block `volumeMode`.

Apply the Workspaces as a caller listed in `operator.policyBypass` (default `system:masters`).

### How to migrate

1. **With 0.7.x still running**, set `spec.placement.cleanup: Retain` on **every** template. With `DeleteWhenEmpty`, the 0.7.x operator deletes an emptied namespace and the home volumes with it.
2. Export every WaaS custom resource (`workspaceimages`, `workspacepolicies`, `workspacetemplates`, `workspaces`).
3. Rewrite the export for `v1alpha2`, following the examples above. `kubectl` refuses a `v1alpha2` object that still has a removed field (`strict decoding error: unknown field`); a client that does not validate would silently drop it.
4. **Delete the Workspaces** (their home volumes are retained, with the 0.7.x operator still running), then the other WaaS resources. Wait until their Deployments, Services, Secrets and ConfigMaps are gone, then delete the four CRDs.
5. Apply the new CRDs, then upgrade the release with your usual `helm upgrade`:

   ```sh
   kubectl apply --server-side --force-conflicts -f <chart>/crds/
   ```

6. Re-apply the converted resources. A re-created Workspace gets a new UID and re-adopts its retained home volume by name and owner, and a template that asks for a larger size grows it.

Open sessions end during the migration, and the portal has no workspaces between steps 4 and 6. Plan a maintenance window.

Every change, with the full before and after: [ADR 0005, before/after matrix](https://github.com/XoRHub/waas/blob/v0.8.0/docs/adr/0005-protocol-driver-contract.md#beforeafter-matrix).

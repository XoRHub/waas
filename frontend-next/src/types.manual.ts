// Hand-curated shapes referenced by the GENERATED types (types.gen.ts):
// Kubernetes passthrough types (stable upstream forms the Go models
// embed) and the auth role. Everything else API-shaped lives in
// types.gen.ts — do not add app models here.

export type Role = 'admin' | 'user';

/** k8s corev1.EnvVar passthrough (value or secret/configmap reference). */
export interface EnvVar {
  name: string;
  value?: string;
  valueFrom?: {
    secretKeyRef?: { name: string; key: string };
    configMapKeyRef?: { name: string; key: string };
  };
}

/** k8s corev1.Toleration passthrough (operator/effect are upstream
 *  enums: Exists/Equal, NoSchedule/PreferNoSchedule/NoExecute). */
export interface Toleration {
  key?: string;
  operator?: string;
  value?: string;
  effect?: string;
  tolerationSeconds?: number;
}

export interface WorkspaceSchedule {
  timezone?: string;
  uptime?: string[];
  downtime?: string[];
}

/** Template workload passthrough (kind + pod-spec fragments), kept
 *  loose on purpose: the operator/webhook validate, the UI displays. */
export interface WorkspaceWorkload {
  kind?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  serviceAccountName?: string;
  nodeSelector?: Record<string, string>;
  tolerations?: unknown[];
  securityContext?: unknown;
  podSecurityContext?: unknown;
  volumes?: unknown[];
  volumeMounts?: unknown[];
  sidecars?: unknown[];
  initContainers?: unknown[];
}

export interface WorkspacePlacement {
  namespace?: string;
  namespaceLabels?: Record<string, string>;
  namespaceAnnotations?: Record<string, string>;
  cleanup?: string;
  podSecurity?: PodSecuritySpec;
}

/** Pod Security Admission levels (privileged | baseline | restricted) of
 * operator-created namespaces; an unset mode follows the platform default. */
export interface PodSecuritySpec {
  enforce?: string;
  warn?: string;
  audit?: string;
}

/** The template's imageProfile: user replaces the protocol's default
 * username (kasmvnc: the KasmVNC web-auth user); uid/gid replace only
 * the waas-agent's 1000/1000 fallback, never a pod runAsUser. */
export interface ImageProfile {
  user?: string;
  uid?: number;
  gid?: number;
}

/** A template protocol entry's agent block, the CR shape verbatim: the
 * waas-agent's switch (unset means true), its resources (merged over the
 * defaults) and its upload cap. */
export interface ProtocolAgent {
  enabled?: boolean;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
  files?: { maxUploadSize?: string };
}

/** k8s corev1.PersistentVolumeClaimSpec passthrough, kept loose on
 * purpose: the UI has controls for the size and the class, and edits the
 * rest (accessModes, volumeName, selector, dataSource, ...) as YAML. */
export interface PersistentVolumeClaimSpec {
  storageClassName?: string;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
  [key: string]: unknown;
}

export interface HomeVolumeMetadata {
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

export interface HomeVolumeClaimTemplate {
  metadata?: HomeVolumeMetadata;
  spec?: PersistentVolumeClaimSpec;
}

/** The template's homeVolume block, the CR shape verbatim. */
export interface WorkspaceHomeVolume {
  /** Unset means true; false makes the home an emptyDir. */
  enabled?: boolean;
  emptyDir?: { medium?: string; sizeLimit?: string };
  mountPath?: string;
  volumeClaimTemplate?: HomeVolumeClaimTemplate;
}

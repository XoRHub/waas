// Facade over the API types. The app imports from '@/types' only:
//  - types.gen.ts   — GENERATED from api-server/internal/model (tygo,
//                     `make generate-types`, drift-checked in CI);
//  - types.manual.ts — hand-curated k8s passthrough shapes + Role;
//  - below          — types not yet migrated to generation (see the
//                     migration plan in the T8 commit).
import type {
  EnvVar,
  PersistentVolumeClaimSpec,
  ProtocolAgent,
  Role,
  Toleration,
  WorkspacePlacement,
  WorkspaceSchedule,
  WorkspaceWorkload,
} from './types.manual';
import type {
  AuditLog,
  Branding,
  BrandingLink,
  CatalogImage,
  DeploymentRecommendation,
  DiscoveredImage,
  EffectivePolicy,
  EvaluatedPolicy,
  ObjectVersion,
  PolicyModel,
  PolicySubject,
  ProtocolCapability,
  QuotaStatus,
  RecommendedEnvVar,
  RecommendedVolume,
  RemoteProtocol,
  RemoteWorkspace,
  RemoteWorkspaceAdmin,
  RetainedVolume,
  ScheduledTransition,
  Session,
  SessionCapabilities,
  User,
  UserPreferences,
  UserUsage,
  VersionInfo,
  Workspace,
  WorkspaceConnectionPrefs,
  WorkspaceEvent,
  WorkspaceProtocol,
  WorkspaceRuntime,
  WorkspaceTemplate,
} from './types.gen';
export type {
  EnvVar,
  PersistentVolumeClaimSpec,
  ProtocolAgent,
  Role,
  Toleration,
  WorkspacePlacement,
  WorkspaceSchedule,
  WorkspaceWorkload,
  AuditLog,
  Branding,
  BrandingLink,
  CatalogImage,
  DeploymentRecommendation,
  DiscoveredImage,
  EffectivePolicy,
  EvaluatedPolicy,
  ObjectVersion,
  PolicyModel,
  PolicySubject,
  ProtocolCapability,
  QuotaStatus,
  RecommendedEnvVar,
  RecommendedVolume,
  RemoteProtocol,
  RemoteWorkspace,
  RemoteWorkspaceAdmin,
  RetainedVolume,
  ScheduledTransition,
  Session,
  SessionCapabilities,
  User,
  UserPreferences,
  UserUsage,
  VersionInfo,
  Workspace,
  WorkspaceConnectionPrefs,
  WorkspaceEvent,
  WorkspaceProtocol,
  WorkspaceRuntime,
  WorkspaceTemplate,
};
// Value re-exports (generated constants, not types).
export { ClipboardLockParams, ClipboardLockPolicy } from './types.gen';

export type Theme = 'light' | 'dark' | 'system';

// Mirrors the kubebuilder phase enum on the Workspace CRD. Parsed by
// operator/pkg/params/phase_sync_test.go as the anti-drift anchor — keep
// this declaration even while no TS code imports it.
export type WorkspacePhase =
  'Pending' | 'Provisioning' | 'Running' | 'Paused' | 'Stopped' | 'Failed' | 'Terminating';

// ---- Platform metadata (GET /api/v1/meta/protocols) ----
// The guacd parameter registry, served verbatim from the operator's
// single source of truth; every form derives from it.

export type ParamTier = 'ui' | 'advanced' | 'platform';
export type ParamKind = 'string' | 'bool' | 'int' | 'enum';
export type ParamCategory =
  'display' | 'audio' | 'input' | 'clipboard' | 'session' | 'security' | 'connection';

export interface ParamMeta {
  name: string;
  protocols: string[];
  kind: ParamKind;
  enum?: string[];
  min?: number;
  max?: number;
  default?: string;
  tier: ParamTier;
  /** Thematic form section; the payload arrives already sorted by it. */
  category: ParamCategory;
  /** Toggleable mid-session; everything else needs a reconnect. */
  live: boolean;
  description: string;
}

/** One GET /meta/protocols entry; hand-written because the Go struct is
 * handler-local (tygo only generates the model package). */
export interface ProtocolMeta {
  name: string;
  /** How the protocol reaches the browser: guacd or annex. */
  class: string;
  params: ParamMeta[];
  capabilities: ProtocolCapability[];
  /** Dotted keys of the protocol's config the policy owns (kasmvnc). */
  managedConfigKeys: string[];
  /** The protocol's own settings a template may open to its users
   * (userParams) for their workspace's protocolSettings; optional: a
   * browser-cached older body lacks it. Never a key of `params`. */
  settings?: ParamMeta[];
  // Lot-4 fields, optional: a browser-cached pre-lot-4 body lacks them.
  /** A template declaring it declares no other protocol (kasmvnc). */
  exclusive?: boolean;
  /** A remote workspace may declare it. */
  remoteAllowed?: boolean;
  /** A remote endpoint of it may enable Files (SFTP). */
  remoteSftp?: boolean;
  /** That SFTP needs its own SSH port, host key and credentials. */
  remoteSftpLogin?: boolean;
  /** Template OSes the admission webhook accepts it on; empty = remote-only. */
  inClusterOs?: string[];
  /** Port a new template entry starts with; 0 when templates cannot declare it. */
  templateDefaultPort?: number;
  /** Port a new remote entry starts with; 0 when remotes cannot declare it. */
  remoteDefaultPort?: number;
  // Lot-5 fields, optional for the same reason.
  /** A template entry may carry `config`, the protocol's own config file. */
  configAllowed?: boolean;
  /** The viewer options a template entry may set, each a "true"/"false" flag. */
  optionKeys?: string[];
  // waas-agent facts, optional for the same reason.
  /** What the waas-agent serves on the protocol ("files", "audio"); empty
   * when it has no agent, and a template entry then takes no agent block. */
  agentFeatures?: string[];
  /** The agent only runs once a template entry declares the block. */
  agentOptIn?: boolean;
  /** What an entry's agent block falls back on; absent without an agent. */
  agentDefaults?: { resources: NonNullable<ProtocolAgent['resources']>; maxUploadSize: string };
  // Image-profile identity facts, optional for the same reason.
  /** The fixed account its in-cluster images run; empty when it has none. */
  defaultUser?: string;
  /** Its sidecar reads the image profile's uid/gid. */
  readsProfileIdentity?: boolean;
  /** Where a template's home volume is mounted by default when it serves
   * the protocol; empty for the platform default. */
  homeDir?: string;
  /** May change without a migration path. Optional for the same reason. */
  experimental?: boolean;
}

/** One env var of a template — alias of the k8s EnvVar passthrough
 * (references only, never secret values). */
export type TemplateEnvVar = EnvVar;

export interface LoginResult {
  accessToken: string;
  expiresAt: string;
  user: User;
}

export interface WorkspaceEventsPayload {
  events: WorkspaceEvent[];
  /** Server-driven refresh cadence for the panel. */
  pollIntervalSeconds: number;
}

export interface ConnectResult {
  sessionId: string;
  connectionToken: string;
  protocol: string;
  capabilities?: SessionCapabilities;
  /** The hostname of the desktops' own pages (KasmVNC, Selkies), when the
   *  platform keeps them off the portal's (lib/desktopRoute.ts). */
  desktopsHost?: string;
}

export interface ListMeta {
  total: number;
  page: number;
  page_size: number;
}

// ---- Remote workspaces (out-of-cluster machines via guacd) ----

/** Write-only credential payload; omitted field = keep, '' = delete. */
export interface RemoteCredentialsInput {
  username?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /** The SSH login of an endpoint's Files (SFTP), where it needs its own. */
  sftpUsername?: string;
  sftpPassword?: string;
  sftpPrivateKey?: string;
  sftpPassphrase?: string;
}

export interface RemoteWorkspaceInput {
  name: string;
  hostname: string;
  /** Multi-endpoint shape; the legacy port/protocol/params fields stay
   * accepted server-side when this is empty. */
  protocols?: RemoteProtocol[];
  port?: number;
  protocol?: string;
  macAddress?: string;
  params?: Record<string, string>;
  credentials?: RemoteCredentialsInput;
}

/** Which login methods the login page should offer. */
export interface AuthProviders {
  local: boolean;
  oidc: {
    enabled: boolean;
    name?: string;
    startUrl?: string;
  };
}

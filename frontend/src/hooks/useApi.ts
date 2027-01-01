import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import i18n from '@/i18n';
import { isTransient } from '@/lib/lifecycle';
import {
  normalizeBranding,
  storeBranding,
  storedBranding,
  type BrandingSlot,
} from '@/lib/branding';
import { applyChange } from '@/lib/preferences';
import { messageReason } from '@/lib/workspaceEvents';
import { useAuthStore, type ProfileSave } from '@/stores/authStore';
import { isUnauthorized, toastError, toastSuccess } from '@/stores/toastStore';
import { broadcastPreferences } from '@/hooks/usePreferencesSync';
import type {
  WorkspaceEventsPayload,
  AuditLog,
  AuthProviders,
  Branding,
  CatalogImage,
  EffectivePolicy,
  EnvVar,
  LoginResult,
  ObjectVersion,
  ProtocolAgent,
  ProtocolMeta,
  RemoteWorkspace,
  RemoteWorkspaceAdmin,
  RemoteWorkspaceInput,
  RetainedVolume,
  TemplateEnvVar,
  Toleration,
  PolicyModel,
  QuotaStatus,
  User,
  UserPreferences,
  UserUsage,
  VersionInfo,
  Workspace,
  WorkspaceSchedule,
  WorkspaceTemplate,
  WorkspaceWorkload,
} from '@/types';

// Poll fast while any workspace is converging (provisioning, terminating,
// or a lifecycle action whose spec intent the operator has not reconciled
// yet — see lib/lifecycle), slow otherwise.
export function useWorkspaces() {
  return useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/v1/workspaces'),
    refetchInterval: (query) => {
      const items = query.state.data?.data ?? [];
      return items.some(isTransient) ? 3000 : 15000;
    },
    gcTime: Infinity, // with useUsers
  });
}

export function useTemplates() {
  return useQuery({
    queryKey: ['workspace-templates'],
    queryFn: () => api.get<WorkspaceTemplate[]>('/api/v1/workspace-templates'),
    gcTime: Infinity, // with useUsers
  });
}

export function useUsers() {
  return useQuery({
    queryKey: ['users'],
    queryFn: () => api.get<User[]>('/api/v1/users?page_size=200'),
    // Kept while no page holds it, for the way back to find the list as it
    // was, scroll included, however long that took.
    gcTime: Infinity,
  });
}

/** One account, read on its own: the list is capped. */
export function useUser(id?: string) {
  return useQuery({
    queryKey: ['users', id],
    // The id may come from the address bar (audit filter).
    queryFn: () => api.get<User>(`/api/v1/users/${encodeURIComponent(id!)}`),
    enabled: id !== undefined,
  });
}

export interface AuditQuery {
  page: number;
  pageSize?: number;
  actor?: string;
  /** That account alone: a username is part of another's. */
  actorId?: string;
  action?: string;
  from?: string;
  to?: string;
}

// Server-side pagination: the filters travel with the query so switching
// pages keeps them, and the query key makes each (filters, page) cacheable.
export function useAuditLogs(q: AuditQuery) {
  const params = new URLSearchParams({
    page: String(q.page),
    page_size: String(q.pageSize ?? 25),
  });
  if (q.actor) params.set('actor', q.actor);
  if (q.actorId) params.set('actorId', q.actorId);
  if (q.action) params.set('action', q.action);
  if (q.from) params.set('from', q.from);
  if (q.to) params.set('to', q.to);
  return useQuery({
    queryKey: ['audit-logs', q],
    queryFn: () => api.get<AuditLog[]>(`/api/v1/audit-logs?${params.toString()}`),
    placeholderData: (prev) => prev,
  });
}

export function useLogin() {
  return useMutation({
    mutationFn: async (input: { username: string; password: string }) => {
      const { data } = await api.post<LoginResult>('/api/v1/auth/login', input);
      // Keep only the profile. The body also carries the access token —
      // that is how a non-browser client gets one — and returning it here
      // would park a live credential in the mutation cache, which is
      // exactly the reach finding #13 took it out of. The browser is
      // already authenticated by the cookie the response set.
      return { data: { user: data.user } };
    },
  });
}

export function useAuthProviders() {
  return useQuery({
    queryKey: ['auth-providers'],
    queryFn: () => api.get<AuthProviders>('/api/v1/auth/providers'),
    staleTime: Infinity,
  });
}

const BRANDING_FRESH = 5 * 60_000;

/**
 * The instance appearance, never missing: the last one read in this
 * browser (the portal's own without one) until the server answers, and for
 * good when it does not. A visitor is sent the public part only; signing
 * in or out keeps what shows until the other read answers. Read again
 * every five minutes and when the tab comes back, for an announcement to
 * reach the tabs left open. Nothing is kept of the other side of the
 * sign-in (gcTime): what it held may have changed since.
 */
export function useBranding(): Branding {
  const signedIn = useAuthStore((s) => s.user !== null);
  const { data } = useQuery({
    queryKey: ['branding', signedIn],
    queryFn: async () => {
      const { data } = await api.get<unknown>(`/api/v1/branding${signedIn ? '' : '/public'}`);
      const branding = normalizeBranding(data);
      storeBranding(branding);
      return branding;
    },
    staleTime: BRANDING_FRESH,
    gcTime: 0,
    refetchInterval: BRANDING_FRESH,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });
  return data ?? storedBranding();
}

/** The appearance as the server holds it, for its editor: never the local
 * copy, which leaves out what is reserved to signed-in users. Read again
 * each time the editor opens. */
export function useStoredBranding() {
  return useQuery({
    queryKey: ['branding', 'stored'],
    queryFn: async () => normalizeBranding((await api.get<unknown>('/api/v1/branding')).data),
    gcTime: 0,
  });
}

/**
 * Saves the appearance: the settings when there are any to send, then each
 * image, sent (a file) or removed (null). The API has one call for each.
 * `settings` makes what to send out of the appearance read just before.
 * Refused settings stop it there, with nothing saved. An image that fails
 * does not hold the others back: the answer names the ones that failed and
 * gives the appearance as the server holds it after the rest.
 */
export function useSaveBranding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      stored,
      settings,
      images,
    }: {
      stored: Branding;
      settings?: (fresh: Branding) => object;
      images: [BrandingSlot, File | null][];
    }) => {
      let branding = stored;
      if (settings) {
        // The PUT replaces the whole document, and the API has no ETag to
        // send it under: reading again first does not rule out undoing what
        // another admin saves meanwhile, it only narrows that to the instant
        // between the two calls.
        const fresh = normalizeBranding((await api.get<unknown>('/api/v1/branding')).data);
        branding = normalizeBranding(
          (await api.put<unknown>('/api/v1/admin/branding', settings(fresh))).data,
        );
      }
      const failed: { slot: BrandingSlot; message: string }[] = [];
      for (const [slot, file] of images) {
        const path = `/api/v1/admin/branding/images/${slot}`;
        try {
          if (file) {
            branding = normalizeBranding((await api.put<unknown>(path, file)).data);
            continue;
          }
          await api.delete(path).catch((error: unknown) => {
            // Already gone: what was asked for.
            if ((error as { problem?: { status?: number } } | null)?.problem?.status !== 404) {
              throw error;
            }
          });
          const { [slot]: _removed, ...images } = branding.images ?? {};
          void _removed;
          branding = { ...branding, images };
        } catch (error) {
          // This tab shows no one from here on: what is left is not sent.
          if (isUnauthorized(error)) throw error;
          // 413 without the API's own problem document: a proxy in front of
          // it turned the upload down, with a page of its own.
          const problem = (error as { problem?: { status?: number; detail?: string } } | null)
            ?.problem;
          failed.push({
            slot,
            message:
              problem?.status === 413 && !problem.detail
                ? i18n.t('admin.appearancePage.imageBodyLimit')
                : (error as Error).message,
          });
        }
      }
      return { branding, failed };
    },
    // Whatever went through shows in the portal at once.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['branding'] }),
  });
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      templateRef: string;
      name?: string;
      displayName?: string;
      resources?: { cpu: string; memory: string };
      // Template deviations (protocol, env, schedule…); the admission
      // webhook is the single judge of what this creator may override.
      overrides?: {
        protocol?: string;
        env?: TemplateEnvVar[];
        schedule?: { timezone?: string; uptime?: string[]; downtime?: string[] };
        nodeSelector?: Record<string, string>;
        tolerations?: Toleration[];
        labels?: Record<string, string>;
        annotations?: Record<string, string>;
        protocolSettings?: Record<string, string>;
      };
      /** Reattach a retained volume as home (webhook-vetted). */
      homeVolumeName?: string;
      /** Create without starting: takes no running-quota slot. */
      paused?: boolean;
    }) => api.post<Workspace>('/api/v1/workspaces', input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      void queryClient.invalidateQueries({ queryKey: ['quota'] });
    },
  });
}

// ---- Remote workspaces (policy-gated, see quota.features) ----

export function useRemoteWorkspaces(enabled: boolean) {
  return useQuery({
    queryKey: ['remote-workspaces'],
    queryFn: () => api.get<RemoteWorkspace[]>('/api/v1/remote-workspaces'),
    enabled,
    // Remote entries carry no lifecycle phase, but edits from another
    // tab/device should still land without a manual reload.
    refetchInterval: 30000,
    gcTime: Infinity, // with useUsers
  });
}

// No mutation fails in silence: a hook whose callers render its error next
// to the form leaves it to them; every other one sends it to the error
// toast (`onError: toastError`), which also outlives the caller. A hook
// with callers of both kinds takes `inlineError` from those that render it.
// A success whose word is the same for every caller is said here too
// (toastSuccess); one that depends on what the caller knows is said there.
export function useSaveRemoteWorkspace({ inlineError = false } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    onError: inlineError ? undefined : toastError,
    mutationFn: ({ id, input }: { id?: string; input: RemoteWorkspaceInput }) =>
      id
        ? api.put<RemoteWorkspace>(`/api/v1/remote-workspaces/${id}`, input)
        : api.post<RemoteWorkspace>('/api/v1/remote-workspaces', input),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['remote-workspaces'] }),
  });
}

export function useDeleteRemoteWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (id: string) => api.delete<void>(`/api/v1/remote-workspaces/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['remote-workspaces'] });
      toastSuccess(i18n.t('toast.remoteDeleted'));
    },
  });
}

// Wake-on-LAN a remote workspace via the platform relay.
export function useWakeRemoteWorkspace() {
  return useMutation({
    onError: toastError,
    mutationFn: (id: string) => api.post<void>(`/api/v1/remote-workspaces/${id}/wake`),
  });
}

export function useWorkspaceAction({ inlineError = false } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    onError: inlineError ? undefined : toastError,
    mutationFn: ({ id, action }: { id: string; action: 'pause' | 'resume' }) =>
      api.post<Workspace>(`/api/v1/workspaces/${id}/${action}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      // Pause/resume moves the running-quota needle.
      void queryClient.invalidateQueries({ queryKey: ['quota'] });
    },
  });
}

// Pause, then wait until the operator reports the desktop stopped: until
// then it still holds its running slot, and a start would be refused.
export function usePauseAndWait() {
  const pause = useWorkspaceAction({ inlineError: true });
  return useMutation({
    mutationFn: async (id: string) => {
      await pause.mutateAsync({ id, action: 'pause' });
      for (let tries = 0; tries < 30; tries++) {
        const { data } = await api.get<Workspace[]>('/api/v1/workspaces');
        const ws = data.find((w) => w.id === id);
        if (!ws || ws.phase === 'Paused' || ws.phase === 'Stopped') return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      throw new Error(i18n.t('portal.runningLimit.pauseTimeout'));
    },
  });
}

// Manual reload: ONE immediate convergence boundary — the desktop
// restarts now on its pending configuration (template edit or override
// change). Deliberately not a pause/resume: it never touches the pause
// intent or the schedule conflict resolution (docs/adr/0001).
export function useReloadWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (id: string) => api.post<Workspace>(`/api/v1/workspaces/${id}/reload`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      toastSuccess(i18n.t('toast.restartRequested'));
    },
  });
}

/** Runtime-reconfiguration payload: a PROVIDED field replaces the stored
 * override wholesale (empty clears it), absent fields stay untouched. */
export interface UpdateOverridesInput {
  env?: EnvVar[];
  nodeSelector?: Record<string, string>;
  tolerations?: Toleration[];
  resources?: Record<string, string>;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  /** An empty struct clears the override (back to the template's). */
  schedule?: WorkspaceSchedule;
  /** Replaces the whole map: send only the names currently delegated. */
  protocolSettings?: Record<string, string>;
}

// Reconfigures an instantiated workspace (env, node placement, sizing).
// The admission webhook is the judge of what the caller may override;
// the change reaches the desktop at the next boundary or manual reload.
export function useUpdateWorkspaceOverrides() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateOverridesInput }) =>
      api.patch<Workspace>(`/api/v1/workspaces/${id}/overrides`, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      void queryClient.invalidateQueries({ queryKey: ['quota'] });
    },
  });
}

export function useDeleteWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    // keepVolume is EXPLICIT: the dialog always decides; the server keeps
    // the volume unless told otherwise (never a silent deletion).
    // `said`: the word of its success, which depends on what the caller knows
    // and is due even once the caller is gone.
    mutationFn: ({ id, keepVolume }: { id: string; keepVolume: boolean; said: string }) =>
      api.delete<void>(`/api/v1/workspaces/${id}?keepVolume=${keepVolume}`),
    onSuccess: (_, { said }) => {
      toastSuccess(said);
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      void queryClient.invalidateQueries({ queryKey: ['volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['quota'] });
    },
  });
}

// ---- Admin fleet (fleet-wide list + delete ONLY; the live-session
// actions — connect, pause, overrides… — are strictly owner-only and
// deliberately have no admin route) ----

export function useAdminWorkspaces() {
  return useQuery({
    queryKey: ['admin-workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/v1/admin/workspaces'),
    refetchInterval: (query) => {
      const items = query.state.data?.data ?? [];
      return items.some(isTransient) ? 3000 : 15000;
    },
  });
}

export function useAdminDeleteWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    // `said`: the word of its success, which depends on what the caller knows
    // and is due even once the caller is gone.
    mutationFn: ({ id, keepVolume }: { id: string; keepVolume: boolean; said: string }) =>
      api.delete<void>(`/api/v1/admin/workspaces/${id}?keepVolume=${keepVolume}`),
    onSuccess: (_, { said }) => {
      toastSuccess(said);
      void queryClient.invalidateQueries({ queryKey: ['admin-workspaces'] });
      // Fleet deletes retain the home volume: it reappears on the
      // volumes tab right away.
      void queryClient.invalidateQueries({ queryKey: ['admin-volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-usage'] });
    },
  });
}

// ---- Retained volumes (home volumes kept after workspace deletion) ----

export function useVolumes() {
  return useQuery({
    queryKey: ['volumes'],
    queryFn: () => api.get<RetainedVolume[]>('/api/v1/volumes'),
    gcTime: Infinity, // with useUsers
  });
}

export function useDeleteVolume() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: ({ namespace, name }: { namespace: string; name: string }) =>
      api.delete<void>(`/api/v1/volumes/${namespace}/${name}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['quota'] });
    },
  });
}

export function useAdminVolumes() {
  return useQuery({
    queryKey: ['admin-volumes'],
    queryFn: () => api.get<RetainedVolume[]>('/api/v1/admin/volumes'),
  });
}

export function useAdminDeleteVolume() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: ({ namespace, name }: { namespace: string; name: string }) =>
      api.delete<void>(`/api/v1/admin/volumes/${namespace}/${name}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-usage'] });
      toastSuccess(i18n.t('toast.volumeDeleted'));
    },
  });
}

// The effective kasmvnc.yaml the operator materialized for a workspace
// (admin template config + policy clipboard layer) — read-only display
// data; editing stays admin-only on the template. 404 (non-kasmvnc, or
// not reconciled yet) is a normal answer, not a retryable failure.
export function useWorkspaceKasmVNCConfig(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['workspace-kasmvnc-config', workspaceId],
    queryFn: () =>
      api.get<{ config: string }>(`/api/v1/workspaces/${workspaceId}/protocols/kasmvnc/config`),
    enabled,
    retry: false,
  });
}

export interface NamespacePlaceholder {
  token: string;
  source: string;
  description: string;
}

// Namespace pattern placeholders (contextual help of the pattern
// editor) — served from the naming engine, cached hard.
export function usePlaceholders() {
  return useQuery({
    queryKey: ['placeholders'],
    queryFn: () => api.get<NamespacePlaceholder[]>('/api/v1/meta/placeholders'),
    staleTime: Infinity,
  });
}

// The namespace a creation WOULD land in for the caller, resolved
// SERVER-SIDE (precedence template > global env > built-in) — the UI
// displays it, never computes it.
export function useNamespacePreview(templateRef: string, displayName: string) {
  const params = new URLSearchParams({ template: templateRef, displayName });
  return useQuery({
    queryKey: ['namespace-preview', templateRef, displayName],
    queryFn: () =>
      api.get<{ namespace: string }>(`/api/v1/workspaces/namespace-preview?${params.toString()}`),
    enabled: templateRef !== '',
    placeholderData: (prev) => prev,
  });
}

export interface OverrideFieldMeta {
  name: string;
  description: string;
}

// The governable override fields (policy/template allowedFields) with
// their semantics — served from the operator's single registry so the
// admin editors can never drift from what the server enforces.
export function useOverrideFields() {
  return useQuery({
    queryKey: ['override-fields'],
    queryFn: () => api.get<OverrideFieldMeta[]>('/api/v1/meta/override-fields'),
    staleTime: Infinity,
  });
}

// The protocol registry (guacd parameters, capabilities, policy-managed
// config keys) — cached hard: it only changes with a platform deployment.
export function useProtocolMeta() {
  return useQuery({
    queryKey: ['protocol-meta'],
    queryFn: () => api.get<ProtocolMeta[]>('/api/v1/meta/protocols'),
    staleTime: Infinity,
  });
}

// Empty when the api-server runs outside the chart. Only changes with a
// platform deployment.
export function useVersion() {
  return useQuery({
    queryKey: ['version'],
    queryFn: () => api.get<VersionInfo>('/api/v1/meta/version'),
    staleTime: Infinity,
  });
}

export interface TemplateProtocolInput {
  name: string;
  port: number;
  default?: boolean;
  params?: Record<string, string>;
  /** Raw delegation list as stored on the CR: exact names and/or cat:
   * category selectors (resolved server-side, never in the browser). */
  userParams?: string[];
  credentialsSecretRef?: string;
  /** vnc only: expose the workspace's PulseAudio port (4713). */
  exposeAudioPort?: boolean;
  /** The protocol's own config file (kasmvnc: the raw ~/.vnc/kasmvnc.yaml
   * override); only where /meta/protocols says configAllowed. Clipboard
   * DLP keys are policy-owned and rejected server-side. */
  config?: string;
  /** Viewer options, "true"/"false" flags; keys from the served optionKeys. */
  options?: Record<string, string>;
  /** The waas-agent block; only where /meta/protocols lists agentFeatures. */
  agent?: ProtocolAgent;
}

export interface TemplateInput {
  name: string;
  displayName: string;
  description?: string;
  /** Icon reference: https URL, file:<path>, or dashboard-icons slug.
   * Empty falls back to the catalog icon, then the OS icon. */
  logo?: string;
  /** IdP groups allowed to deploy this template (any one suffices, ANDed
   * with the image's own); empty/absent = no extra restriction. */
  allowedGroups?: string[];
  os: string;
  image: string;
  requests?: Record<string, string>;
  limits?: Record<string, string>;
  env?: TemplateEnvVar[];
  /** Parsed YAML mapping from the editor, or the CR block round-tripped
   * verbatim when the admin left it untouched. */
  workload?: WorkspaceWorkload | Record<string, unknown>;
  protocols?: TemplateProtocolInput[];
  overrides?: { allowedFields?: string[]; owner?: string };
  schedule?: { timezone?: string; uptime?: string[]; downtime?: string[] };
  /** The CR block: keys the form has no control for (podSecurity) must
   * survive an edit. */
  placement?: WorkspaceTemplate['placement'];
  /** The CR block verbatim: mount path (empty = /home/kasm-user for
   * kasmvnc, /home/waas_user otherwise; applies to pods deployed AFTER
   * the save) and the home PVC's claim template. Sent back whole: the
   * keys the form has no control for must survive an edit. */
  homeVolume?: WorkspaceTemplate['homeVolume'];
  /** User, uid, gid overriding the protocol drivers' image defaults
   * (ADR 0005 § 5); the CR block verbatim. */
  imageProfile?: WorkspaceTemplate['imageProfile'];
}

/** A stored item changed, or was deleted, since its form was opened: the server
 * refused to write over that. */
const sayChanged = (error: unknown): never => {
  if (error instanceof ApiError && error.problem.status === 409) {
    throw new Error(i18n.t('admin.editor.changedMeanwhile'));
  }
  if (error instanceof ApiError && error.problem.status === 404) {
    throw new Error(i18n.t('admin.editor.deletedMeanwhile'));
  }
  throw error;
};

export function useSaveTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ isNew, input }: { isNew: boolean; input: TemplateInput & ObjectVersion }) =>
      isNew
        ? api.post<WorkspaceTemplate>('/api/v1/workspace-templates', input)
        : api
            .put<WorkspaceTemplate>(`/api/v1/workspace-templates/${input.name}`, input)
            .catch(sayChanged),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['workspace-templates'] }),
  });
}

export function useDeleteTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (name: string) => api.delete<void>(`/api/v1/workspace-templates/${name}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspace-templates'] });
      toastSuccess(i18n.t('toast.templateDeleted'));
    },
  });
}

export interface UpdateProfileInput {
  displayName?: string;
  email?: string;
  preferences?: UserPreferences;
  currentPassword?: string;
  newPassword?: string;
}

// One save that hangs would hold back those queued behind it.
const PROFILE_SAVE_TIMEOUT_MS = 30_000;

// Updates the caller's own profile and refreshes the signed-in user. PATCH
// replaces the whole preferences object: saves go one at a time, each one
// redoing its caller's change on what this tab last knows of the server's
// (a change made elsewhere since then is overwritten).
export function useUpdateProfile({ inlineError = false } = {}) {
  // Read in the caller's render: what it spreads its change over.
  const seen = useAuthStore((s) => s.user?.preferences) ?? {};
  const session = useAuthStore((s) => s.epoch);
  const mutation = useMutation({
    // A new key detaches the hook from a save under way. Without it, that
    // save would move to the new scope and strand those queued behind it.
    mutationKey: ['profile', session],
    scope: { id: `profile-${session}` },
    mutationFn: async ({
      input,
      save,
    }: {
      input: UpdateProfileInput;
      save: ProfileSave;
      said?: string;
    }) => {
      const { epoch, savedPreferences } = useAuthStore.getState();
      // Queued before a sign-out: not to be sent for whoever is there now.
      if (epoch !== save.epoch)
        throw new ApiError({ type: 'about:blank', title: 'Unauthorized', status: 401 });
      const preferences =
        input.preferences && applyChange(savedPreferences, save.before, save.after);
      return api.patch<User>(
        '/api/v1/me',
        preferences ? { ...input, preferences } : input,
        AbortSignal.timeout(PROFILE_SAVE_TIMEOUT_MS),
      );
    },
    onError: (error, { save }) => {
      useAuthStore.getState().endSave(save);
      if (!inlineError) toastError(error);
    },
    onSuccess: (res, { save, said }) => {
      // A password change revokes every session of the account, this
      // browser's included: the server says so in the response and the
      // api layer has already signed us out. Do not put the user back
      // from a body that describes an account we can no longer act as.
      const { epoch, user, setUser, endSave } = useAuthStore.getState();
      const answer = res.sessionEnded || epoch !== save.epoch ? undefined : res.data;
      // A changed account is adopted through setUser, like a sign-in.
      if (answer && user && answer.id !== user.id) {
        setUser(answer);
        return;
      }
      endSave(save, answer);
      if (answer) broadcastPreferences(answer);
      if (answer && said) toastSuccess(said);
    },
  });
  /** `said`: the word of its success, for a caller that may be gone by then
   * (a card the save moves to another folder). */
  const mutate = (
    input: UpdateProfileInput,
    options?: Parameters<typeof mutation.mutate>[1] & { said?: string },
  ) => {
    const { epoch, startSave } = useAuthStore.getState();
    const save = { epoch, before: seen, after: input.preferences ?? seen };
    startSave(save);
    mutation.mutate({ input, save, said: options?.said }, options);
  };
  return { ...mutation, mutate };
}

export interface CreateUserInput {
  username: string;
  email?: string;
  password: string;
  role: string;
  /** IdP (OIDC) groups seeded at creation (overwritten at first SSO login). */
  groups?: string[];
}

// What the admin lists show of an account beyond its row: its policy and
// usage, and the groups known.
const invalidateAccounts = (queryClient: QueryClient) => {
  for (const queryKey of [['users'], ['admin-usage'], ['known-groups']]) {
    void queryClient.invalidateQueries({ queryKey });
  }
};

// Groups the platform already knows (policy Group subjects + existing
// users' groups) — the suggestions when assigning groups.
export function useKnownGroups() {
  return useQuery({
    queryKey: ['known-groups'],
    queryFn: () => api.get<string[]>('/api/v1/admin/groups'),
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateUserInput) => api.post<User>('/api/v1/users', input),
    onSuccess: () => {
      invalidateAccounts(queryClient);
      toastSuccess(i18n.t('toast.userCreated'));
    },
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (id: string) => api.delete<void>(`/api/v1/users/${id}`),
    onSuccess: () => {
      invalidateAccounts(queryClient);
      toastSuccess(i18n.t('toast.userDeleted'));
    },
  });
}

export interface UpdateUserInput {
  email?: string;
  password?: string;
  role?: string;
  active?: boolean;
  groups?: string[];
}

export function useUpdateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateUserInput }) =>
      api.patch<User>(`/api/v1/users/${id}`, input),
    onSuccess: (_res, { id }) => {
      invalidateAccounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['effective-policy', id] });
      toastSuccess(i18n.t('toast.saved'));
    },
  });
}

// Admin debug: which policy governs this user, and why.
export function useEffectivePolicy(userId: string | null) {
  return useQuery({
    queryKey: ['effective-policy', userId],
    queryFn: () => api.get<EffectivePolicy>(`/api/v1/admin/users/${userId}/effective-policy`),
    enabled: userId !== null,
  });
}

// ---- Governance ----

export function useCatalog() {
  return useQuery({
    queryKey: ['catalog'],
    queryFn: () => api.get<CatalogImage[]>('/api/v1/catalog'),
  });
}

const getWorkspaceEvents = (workspaceId: string) =>
  api.get<WorkspaceEventsPayload>(`/api/v1/workspaces/${workspaceId}/events`);

/**
 * Aggregated Kubernetes events of one workspace (CR + children),
 * authorized and sorted server-side. The refetch cadence is
 * server-driven: the response carries pollIntervalSeconds
 * (WAAS_EVENTS_POLL_INTERVAL), so operators tune it without a rebuild.
 */
export function useWorkspaceEvents(workspaceId: string) {
  return useQuery({
    queryKey: ['workspace-events', workspaceId],
    queryFn: () => getWorkspaceEvents(workspaceId),
    refetchInterval: (query) => (query.state.data?.data.pollIntervalSeconds ?? 10) * 1000,
  });
}

/**
 * The reason code behind the message of a failed workspace: the one the
 * message names, else the one the events give. They are read once per message,
 * under a key of their own: a card neither polls nor follows the live updates.
 */
export function useFailureReason({ id, message }: Workspace, failed: boolean) {
  const named = messageReason(message, []);
  const events = useQuery({
    enabled: failed && !!message && !named,
    queryKey: ['workspace-failure', id, message],
    queryFn: () => getWorkspaceEvents(id),
    // Not found yet: the next visit asks again.
    staleTime: (query) =>
      messageReason(message, query.state.data?.data.events ?? []) ? Infinity : 0,
  });
  return named ?? messageReason(message, events.data?.data.events ?? []);
}

export function useQuota() {
  return useQuery({
    queryKey: ['quota'],
    queryFn: () => api.get<QuotaStatus>('/api/v1/me/quota'),
    // Quota moves with every create/pause/delete; keep it fresh.
    refetchInterval: 15000,
  });
}

export function useAdminImages() {
  return useQuery({
    queryKey: ['admin-images'],
    queryFn: () => api.get<CatalogImage[]>('/api/v1/admin/images'),
    gcTime: Infinity, // with useUsers
  });
}

// YAML scaffold (all schema fields) for a governance object, generated
// server-side from the PUT payload types — never a hand-maintained
// template. Cached hard: it only changes with a deployment.
export function useScaffold(kind: 'workspacepolicy' | 'workspaceimage') {
  return useQuery({
    queryKey: ['scaffold', kind],
    queryFn: () => api.get<{ scaffold: string }>(`/api/v1/meta/scaffold/${kind}`),
    staleTime: Infinity,
  });
}

/** `create`: the name must be free, a stored image is never written over. */
export function useUpsertImage(create = false) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, body }: { name: string; body: unknown }) =>
      api[create ? 'post' : 'put']<CatalogImage>(`/api/v1/admin/images/${name}`, body).catch(
        (error: unknown) => {
          // Taken since the list was read: said as the editor says it.
          if (create && error instanceof ApiError && error.problem.status === 409) {
            throw new Error(i18n.t('admin.imagesPage.nameTaken', { name }));
          }
          return sayChanged(error);
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-images'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

export function useToggleImage() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      api.post<CatalogImage>(`/api/v1/admin/images/${name}/${enabled ? 'enable' : 'disable'}`),
    // Returned: the switch stays pending until the list shows the new state.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-images'] }),
        queryClient.invalidateQueries({ queryKey: ['catalog'] }),
      ]),
  });
}

// useSyncImage forces an immediate catalog re-fetch of one entry instead
// of waiting for the server's periodic sync ticker (admin-only).
export function useSyncImage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.post<CatalogImage>(`/api/v1/admin/images/${name}/sync`),
    onSuccess: () => toastSuccess(i18n.t('toast.catalogSynced')),
    // A failed sync changes the stored status too.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-images'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

export function useDeleteImage() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (name: string) => api.delete<void>(`/api/v1/admin/images/${name}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-images'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      toastSuccess(i18n.t('toast.imageDeleted'));
    },
  });
}

export function useAdminPolicies() {
  return useQuery({
    queryKey: ['admin-policies'],
    queryFn: () => api.get<PolicyModel[]>('/api/v1/admin/policies'),
    gcTime: Infinity, // with useUsers
  });
}

export function useUpsertPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, body }: { name: string; body: unknown }) =>
      api.put<PolicyModel>(`/api/v1/admin/policies/${name}`, body).catch(sayChanged),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin-policies'] }),
  });
}

export function useDeletePolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    onError: toastError,
    mutationFn: (name: string) => api.delete<void>(`/api/v1/admin/policies/${name}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-policies'] });
      toastSuccess(i18n.t('toast.policyDeleted'));
    },
  });
}

export function useAdminRemoteWorkspaces() {
  return useQuery({
    queryKey: ['admin-remote-workspaces'],
    queryFn: () => api.get<RemoteWorkspaceAdmin[]>('/api/v1/admin/remote-workspaces'),
    refetchInterval: 15000,
  });
}

export function useAdminUsage() {
  return useQuery({
    queryKey: ['admin-usage'],
    queryFn: () => api.get<UserUsage[]>('/api/v1/admin/usage'),
    gcTime: Infinity, // with useUsers
  });
}

import { useRef, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DialogActions } from '@/components/DialogActions';
import { FormFooter, FormPage, FormStatus } from '@/components/FormPage';
import { AppIcon } from '@/components/ImageOptionCard';
import { sectionedParams } from '@/components/ParamField';
import {
  delegatedSettings,
  ProtocolParamsForm,
  ProtocolTabs,
  UserSettingsForm,
} from '@/components/ProtocolTabs';
import { RightsPanel } from '@/components/RightsPanel';
import { TabbedPanels } from '@/components/TabbedPanels';
import {
  useCatalog,
  useProtocolMeta,
  useQuota,
  useTemplates,
  useUpdateProfile,
  useUpdateWorkspaceOverrides,
  useWorkspaceKasmVNCConfig,
  useWorkspaces,
} from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { useLatch } from '@/hooks/useLatch';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useToPortal } from '@/hooks/usePortalTabs';
import { useRuntimeSettings } from '@/hooks/useRuntimeSettings';
import { useWorkspaceTarget } from '@/hooks/useWorkspaceTarget';
import { effectivePhase } from '@/lib/lifecycle';
import { sameOverride } from '@/lib/overrides';
import { allowedParams } from '@/lib/userParams';
import { hasNativeConfig } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import { toastSuccess } from '@/stores/toastStore';
import type { Workspace } from '@/types';

export function WorkspaceSettingsPage() {
  const { id } = useParams();
  return <WorkspaceSettingsOf key={id} id={id} />;
}

function WorkspaceSettingsOf({ id }: { id?: string }) {
  const { t } = useTranslation();
  useEvents(); // rights and quota move while the form is open
  const workspaces = useWorkspaces();
  // The sections follow the rights: until these are known, the one of the
  // address may look absent.
  const rights = [useTemplates(), useCatalog(), useQuota(), useProtocolMeta()];
  const loading = rights.some((query) => query.isPending);
  // The form keeps the workspace it opens on, and a save sends whole groups
  // back: not one cached before the page opened.
  const ready = useLatch(!loading && workspaces.isSuccess && workspaces.isFetchedAfterMount);
  const workspace = workspaces.data?.data.find((ws) => ws.id === id);
  const toTarget = useWorkspaceTarget();
  const target = workspace && toTarget(workspace);
  const failed = !ready && workspaces.isError;
  // Meanwhile the cached one is shown, and the form starts over once read.
  const locked = !ready && !loading && !!workspace && !failed;
  // A new page per Retry: the title takes the focus back from the button. Not
  // one per failure, which a background poll repeats.
  const [tries, setTries] = useState(0);

  return (
    <FormPage
      key={tries}
      locked={locked}
      tab="workspaces"
      icon={target && <AppIcon icon={target.icon} os={target.os} size={28} />}
      title={
        target
          ? t('portal.settings.title', { name: target.displayName })
          : t('portal.settings.menu')
      }
    >
      {workspace && (ready || locked) ? (
        <WorkspaceSettings key={String(locked)} locked={locked} workspace={workspace} />
      ) : (
        <FormStatus
          pending={!ready}
          error={failed && t('portal.loadError')}
          notFound={t('connect.notFound')}
          onRetry={() => {
            setTries(tries + 1);
            void workspaces.refetch();
          }}
        />
      )}
    </FormPage>
  );
}

// One navigation, two kinds of sections. "Connection" tunes the guacd
// parameters per protocol (VNC/RDP/SSH) and the connection choice, saved in
// the profile and re-validated server-side at connect time. A protocol's
// delegated settings (KasmVNC) sit there too but are workspace overrides. The
// runtime sections (useRuntimeSettings) reconfigure the instantiated
// workspace itself through PATCH /workspaces/{id}/overrides — applied at the
// next stop/start boundary or via the drift badge reload. One Save sends what
// changed in both, the overrides first.
function WorkspaceSettings({ workspace, locked }: { workspace: Workspace; locked: boolean }) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile({ inlineError: true });
  const updateOverrides = useUpdateWorkspaceOverrides();
  const meta = useProtocolMeta();
  const toPortal = useToPortal();
  const runtime = useRuntimeSettings(workspace);
  // In the address, for a reload; not in the history: back leaves the page.
  const [params, setParams] = useSearchParams();
  const section = params.get('section') ?? 'connection';
  const saved = user?.preferences?.workspaceSettings?.[workspace.id];
  const protocols = workspace.protocols ?? [];
  const names = protocols.map((p) => p.name);
  const defaultProtocol = protocols.find((p) => p.default)?.name ?? workspace.protocol ?? '';
  const savedProtocol = saved?.protocol || defaultProtocol;
  // A protocol no longer offered must not be saved back; an empty list says nothing.
  const initialChosen =
    names.length === 0 || names.includes(savedProtocol) ? savedProtocol : defaultProtocol;
  const [openedChosen] = useState(initialChosen);
  const [chosen, setChosen] = useState(initialChosen);
  const [tab, setTab] = useState(initialChosen || (names[0] ?? ''));
  // Params kept per protocol so switching tabs never loses edits.
  const [openedParams] = useState<Record<string, Record<string, string>>>(() => ({
    ...saved?.paramsByProtocol,
    ...(saved?.params ? { [savedProtocol]: saved.params } : {}),
  }));
  const [paramsByProto, setParamsByProto] = useState(openedParams);

  const selected = protocols.find((p) => p.name === tab);
  const isAdmin = user?.role === 'admin';
  // Existing workspace: the value that matters is the EFFECTIVE config
  // the operator materialized (template + policy clipboard layer), read
  // from its per-workspace ConfigMap through the API — not the template's
  // raw text.
  const kasmCfg = useWorkspaceKasmVNCConfig(
    workspace.id,
    protocols.some((p) => hasNativeConfig(p.name)),
  );

  const templates = useTemplates();
  const template = templates.data?.data.find((tpl) => tpl.name === workspace.templateRef);
  // What was just saved stands until the polled workspace moves.
  const polledSettings = workspace.runtime?.protocolSettings;
  const [savedSettings, setSavedSettings] = useState<{
    over: typeof polledSettings;
    settings: Record<string, string>;
  }>();
  const storedSettings =
    (savedSettings?.over === polledSettings ? savedSettings?.settings : undefined) ??
    polledSettings ??
    {};
  // Only what the user touched: the workspace prop is polled, a full copy
  // would write stale values back over it.
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({});
  const settingsShown = { ...storedSettings, ...settingsDraft };
  // The server's own judgment (the owner's current rights, template
  // owner, policy), not something to derive from the signed-in user.
  const settable = workspace.settableProtocolSettings ?? [];
  // Set by an admin the owner no longer is: still applied, and accepted
  // back unchanged, where any other unsettable name is refused.
  const kept = workspace.keptProtocolSettings ?? [];
  const settingNames = protocols.flatMap((p) =>
    delegatedSettings(meta.data?.data, p.name, settable).map((s) => s.name),
  );
  // Stored but no longer settable: one of them gets the whole map refused.
  const staleNames = Object.keys(storedSettings).filter((n) => !settable.includes(n));
  const [dropStale, setDropStale] = useState(false);

  const settingsChanged =
    Object.keys(settingsDraft).some((n) => settingsDraft[n] !== (storedSettings[n] ?? '')) ||
    (dropStale && staleNames.length > 0);

  const paramsAllowList = (p: (typeof protocols)[number]) =>
    isAdmin ? undefined : (p.resolvedUserParams ?? []);
  // The params as a save would file them.
  const cleanParams = (byProto: Record<string, Record<string, string>>) => {
    const cleanedByProto: Record<string, Record<string, string>> = {};
    for (const [proto, params] of Object.entries(byProto)) {
      const allowList = isAdmin
        ? undefined
        : protocols.find((p) => p.name === proto)?.resolvedUserParams;
      const cleaned = allowedParams(params, allowList);
      if (Object.keys(cleaned).length > 0) cleanedByProto[proto] = cleaned;
    }
    return cleanedByProto;
  };

  const profileChanged =
    chosen !== openedChosen || !sameOverride(cleanParams(paramsByProto), cleanParams(openedParams));
  const changed = profileChanged || settingsChanged || runtime.input !== null;
  // What this page already saved on the workspace: a retry of the profile
  // alone still has to say what that needs.
  const [applied, setApplied] = useState<'live' | 'restart'>();
  const sending = [
    ...Object.keys(runtime.input ?? {}),
    ...(settingsChanged ? ['protocolSettings'] : []),
  ];
  // The operator reads the schedule live; the rest takes a restart.
  const needs =
    applied === 'restart' || sending.some((field) => field !== 'schedule')
      ? 'restart'
      : sending.length > 0
        ? 'live'
        : applied;
  // When a save applies: the connection alone at the next one. A restart
  // erases a home pending deletion: never suggested then.
  const savedWord = t(
    !needs
      ? 'toast.settingsNextConnection'
      : needs === 'live' || workspace.homeDeletionPending
        ? 'toast.saved'
        : effectivePhase(workspace) === 'Running'
          ? 'toast.settingsRestart'
          : 'toast.settingsNextStart',
  );
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('portal.settings.leaveTitle'),
  });
  /** `saved`: what the server took, in the words of when it applies. */
  const done = (saved?: string) => {
    guard.release();
    // Back must not reopen what was just saved.
    toPortal('workspaces', { replace: true });
    if (saved) toastSuccess(saved);
  };

  // Taken by a save, given back only by its failure: isPending comes a render
  // late, and a saved page is still there for the length of the transition.
  const sent = useRef(false);
  const onError = () => (sent.current = false);

  const saveProfile = () => {
    const cleanedByProto = cleanParams(paramsByProto);
    const chosenParams = cleanedByProto[chosen];
    const settings = { ...user?.preferences?.workspaceSettings };
    if (chosen === defaultProtocol && Object.keys(cleanedByProto).length === 0) {
      delete settings[workspace.id];
    } else {
      settings[workspace.id] = {
        protocol: chosen !== defaultProtocol ? chosen : undefined,
        params: chosenParams,
        paramsByProtocol: Object.keys(cleanedByProto).length > 0 ? cleanedByProto : undefined,
      };
    }
    updateProfile.mutate(
      { preferences: { ...user?.preferences, workspaceSettings: settings } },
      { onSuccess: () => done(savedWord), onError },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (sent.current) return;
    sent.current = true;
    const finish = profileChanged ? saveProfile : () => done(savedWord);
    if (!runtime.input && !settingsChanged) {
      // A refused change that was undone since.
      if (updateOverrides.isError) updateOverrides.reset();
      // Nothing left to send: nothing to say either.
      if (profileChanged) saveProfile();
      else done(applied && savedWord);
      return;
    }
    // PATCH replaces the whole map. Unset = not sent.
    const protocolSettings = Object.fromEntries(
      Object.entries(settingsShown).filter(
        ([n, v]) => v && (settable.includes(n) || (!dropStale && kept.includes(n))),
      ),
    );
    const input = { ...runtime.input, ...(settingsChanged && { protocolSettings }) };
    updateProfile.reset();
    updateOverrides.mutate(
      { id: workspace.id, input },
      {
        onSuccess: () => {
          // A profile refused next must not have these sent again.
          runtime.markSaved(input);
          setApplied(needs);
          if (settingsChanged)
            setSavedSettings({ over: polledSettings, settings: protocolSettings });
          finish();
        },
        onError,
      },
    );
  };
  const profileError = updateProfile.error?.message;
  const saving = updateOverrides.isPending || updateProfile.isPending;

  // Something to choose about the connection, not only to read.
  const connectionChoice =
    names.length > 1 ||
    settingNames.length > 0 ||
    protocols.some((p) => sectionedParams(meta.data?.data, p.name, paramsAllowList(p)).length > 0);
  const rights = [
    ...(connectionChoice ? [t('portal.settingsTabConnection')] : []),
    ...runtime.tabs.filter((tab) => !tab.locked).map((tab) => tab.label),
  ];
  // No runtime section at all: say so rather than leave the user wondering
  // where the settings went.
  const nothingEditable =
    runtime.tabs.length === 0 &&
    templates.isSuccess &&
    settingNames.length === 0 &&
    staleNames.length === 0;

  return (
    <>
      {/* One section must not hold back the others; the server validates all. */}
      <form onSubmit={onSubmit} noValidate>
        <div className="pb-8">
          <TabbedPanels
            active={section}
            // A section the cached workspace lacks may be there once it is read.
            onSelect={(next) => {
              if (!locked) setParams({ section: next }, { replace: true });
            }}
            tabs={[
              {
                id: 'connection',
                label: t('portal.settingsTabConnection'),
                changed: profileChanged || settingsChanged,
                content: (
                  <div className="max-w-xl space-y-4">
                    {names.length > 0 ? (
                      <>
                        <ProtocolTabs
                          protocols={names}
                          active={tab}
                          onSelect={setTab}
                          badge={(p) =>
                            p === chosen ? <span className="text-[10px]">●</span> : null
                          }
                        />
                        {selected && (
                          <div className="space-y-3">
                            <label className="flex items-center gap-2 text-sm text-muted">
                              <input
                                type="radio"
                                name="chosen-protocol"
                                checked={chosen === tab}
                                onChange={() => setChosen(tab)}
                              />
                              {t('portal.useThisProtocol')}
                              {tab === defaultProtocol && (
                                <span className="text-xs text-muted">
                                  ({t('portal.protocolDefault')})
                                </span>
                              )}
                            </label>
                            <UserSettingsForm
                              meta={meta.data?.data}
                              protocol={tab}
                              allowList={settable}
                              templateConfig={
                                template &&
                                (template.protocols?.find((p) => p.name === tab)?.config ?? '')
                              }
                              values={settingsShown}
                              onChange={(name, value) =>
                                setSettingsDraft((prev) => ({ ...prev, [name]: value }))
                              }
                            />
                            {staleNames.length > 0 && (
                              <div className="space-y-1 text-xs text-wait-fg">
                                <p>
                                  {t(
                                    kept.length > 0
                                      ? 'portal.keptSettings'
                                      : 'portal.staleSettings',
                                    {
                                      list: staleNames
                                        .map((n) => `${n} = ${storedSettings[n]}`)
                                        .join(', '),
                                    },
                                  )}
                                </p>
                                <label className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={dropStale}
                                    onChange={(e) => setDropStale(e.target.checked)}
                                  />
                                  {t('portal.staleSettingsRemove')}
                                </label>
                              </div>
                            )}
                            <ProtocolParamsForm
                              key={tab}
                              meta={meta.data?.data}
                              protocol={tab}
                              values={paramsByProto[tab] ?? {}}
                              onChange={(name, value) =>
                                setParamsByProto((prev) => ({
                                  ...prev,
                                  [tab]: { ...prev[tab], [name]: value },
                                }))
                              }
                              allowList={paramsAllowList(selected)}
                              placeholders={selected.params}
                              columns={1}
                              audioPortExposed={selected.exposeAudioPort ?? false}
                              kasmvncConfig={
                                hasNativeConfig(tab)
                                  ? {
                                      content: kasmCfg.data?.data.config ?? '',
                                      variant: 'effective',
                                    }
                                  : undefined
                              }
                            />
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="text-sm text-muted">
                        {t('portal.protocol')}: {(workspace.protocol || 'vnc').toUpperCase()}
                      </p>
                    )}
                    {nothingEditable && (
                      <p className="text-xs text-muted">{t('portal.runtime.nothingEditable')}</p>
                    )}
                  </div>
                ),
              },
              ...runtime.tabs,
              // An edit made during a save would be left behind with the page.
              // The section buttons stay usable.
            ].map((tab) => ({
              ...tab,
              content: (
                <fieldset disabled={saving} className="contents">
                  {tab.content}
                </fieldset>
              ),
            }))}
            aside={
              <RightsPanel title={t('portal.settings.rights')} rights={rights} isAdmin={isAdmin} />
            }
          />
        </div>
        <FormFooter className="-mx-4 sm:-mx-9">
          <DialogActions
            error={
              updateOverrides.error?.message ??
              (profileError && updateOverrides.isSuccess
                ? t('portal.settings.partlySaved', { error: profileError })
                : profileError)
            }
            onCancel={() => toPortal('workspaces')}
            label={t('app.save')}
            disabled={saving}
            changed={changed}
          />
        </FormFooter>
      </form>
      {guard.dialog}
    </>
  );
}

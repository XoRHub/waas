import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import {
  delegatedSettings,
  ProtocolParamsForm,
  ProtocolTabs,
  UserSettingsForm,
} from '@/components/ProtocolTabs';
import {
  useProtocolMeta,
  useTemplates,
  useUpdateProfile,
  useUpdateWorkspaceOverrides,
  useWorkspaceKasmVNCConfig,
} from '@/hooks/useApi';
import { WorkspaceRuntimeForm } from '@/dialogs/WorkspaceRuntimeForm';
import { allowedParams } from '@/lib/userParams';
import { hasNativeConfig } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import type { Workspace } from '@/types';

const RUNTIME_FORM_ID = 'workspace-runtime-form';

// ConnectionSettingsDialog: one navigation, two kinds of sections.
// "Connection" tunes the guacd parameters per protocol (VNC/RDP/SSH) and
// the connection choice, saved in the profile and re-validated
// server-side at connect time. A protocol's delegated settings (KasmVNC)
// sit there too but are workspace overrides. The runtime sections (WorkspaceRuntimeForm)
// reconfigure the instantiated workspace itself (env, node placement,
// sizing) through PATCH /workspaces/{id}/overrides — applied at the next
// stop/start boundary or via the drift badge reload.
export function ConnectionSettingsDialog({
  workspace,
  onClose,
}: {
  workspace: Workspace;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile({ inlineError: true });
  const updateOverrides = useUpdateWorkspaceOverrides();
  const meta = useProtocolMeta();
  const [section, setSection] = useState('connection');
  const onConnection = section === 'connection';
  const saved = user?.preferences?.workspaceSettings?.[workspace.id];
  const protocols = workspace.protocols ?? [];
  const names = protocols.map((p) => p.name);
  const defaultProtocol = protocols.find((p) => p.default)?.name ?? workspace.protocol ?? '';
  const savedProtocol = saved?.protocol || defaultProtocol;
  // A protocol no longer offered must not be saved back; an empty list says nothing.
  const initialChosen =
    names.length === 0 || names.includes(savedProtocol) ? savedProtocol : defaultProtocol;
  const [chosen, setChosen] = useState(initialChosen);
  const [tab, setTab] = useState(initialChosen || (names[0] ?? ''));
  // Params kept per protocol so switching tabs never loses edits.
  const [paramsByProto, setParamsByProto] = useState<Record<string, Record<string, string>>>(
    () => ({
      ...saved?.paramsByProtocol,
      ...(saved?.params ? { [savedProtocol]: saved.params } : {}),
    }),
  );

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

  const template = useTemplates().data?.data.find((tpl) => tpl.name === workspace.templateRef);
  const storedSettings = workspace.runtime?.protocolSettings ?? {};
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

  const onSave = () => {
    updateOverrides.reset();
    const touched = Object.keys(settingsDraft).some(
      (n) => settingsDraft[n] !== (storedSettings[n] ?? ''),
    );
    if (touched || (dropStale && staleNames.length > 0)) {
      // PATCH replaces the whole map. Unset = not sent.
      const protocolSettings = Object.fromEntries(
        Object.entries(settingsShown).filter(
          ([n, v]) => v && (settable.includes(n) || (!dropStale && kept.includes(n))),
        ),
      );
      updateOverrides.mutate(
        { id: workspace.id, input: { protocolSettings } },
        { onSuccess: saveProfile },
      );
      return;
    }
    saveProfile();
  };

  const saveProfile = () => {
    const cleanedByProto: Record<string, Record<string, string>> = {};
    for (const [proto, params] of Object.entries(paramsByProto)) {
      const allowList = isAdmin
        ? undefined
        : protocols.find((p) => p.name === proto)?.resolvedUserParams;
      const cleaned = allowedParams(params, allowList);
      if (Object.keys(cleaned).length > 0) cleanedByProto[proto] = cleaned;
    }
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
      { onSuccess: onClose },
    );
  };

  const cancelButton = (
    <button
      onClick={onClose}
      className="rounded-md border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
    >
      {t('app.cancel')}
    </button>
  );

  return (
    <Dialog
      title={t('portal.connectionSettings')}
      onClose={onClose}
      maxWidth="max-w-3xl"
      tall
      footer={
        onConnection ? (
          <>
            {(updateOverrides.error ?? updateProfile.error) && (
              <p className="mr-auto text-sm text-red-600">
                {(updateOverrides.error ?? updateProfile.error)?.message}
              </p>
            )}
            {cancelButton}
            <button
              onClick={onSave}
              disabled={updateProfile.isPending || updateOverrides.isPending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {t('app.save')}
            </button>
          </>
        ) : (
          <>
            {updateOverrides.isError && (
              <p className="mr-auto text-sm text-red-600">{updateOverrides.error.message}</p>
            )}
            {cancelButton}
            {/* Submits the runtime form living in the scrollable body. */}
            <button
              type="submit"
              form={RUNTIME_FORM_ID}
              disabled={updateOverrides.isPending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {t('app.apply')}
            </button>
          </>
        )
      }
    >
      {/* Controlled: the dialog footer depends on the active section
          (Save profile vs Apply overrides). The runtime form hosts the
          whole navigation, the Connection section included. */}
      <WorkspaceRuntimeForm
        workspace={workspace}
        formId={RUNTIME_FORM_ID}
        hostHasSettings={meta.isPending || settingNames.length > 0 || staleNames.length > 0}
        active={section}
        onSelect={(next) => {
          // The two kinds of sections share the mutation, not its error.
          updateOverrides.reset();
          setSection(next);
        }}
        onApply={(input) => {
          // Enter in a Connection field submits the hosting form too:
          // there it means what the visible button says — disabled
          // while a save is in flight, like the button.
          if (onConnection) {
            if (!updateProfile.isPending && !updateOverrides.isPending) onSave();
            return;
          }
          if (!input) {
            onClose();
            return;
          }
          updateOverrides.mutate({ id: workspace.id, input }, { onSuccess: onClose });
        }}
        leadingTabs={[
          {
            id: 'connection',
            label: t('portal.settingsTabConnection'),
            group: t('tabs.groups.general'),
            content:
              names.length > 0 ? (
                <>
                  <ProtocolTabs
                    protocols={names}
                    active={tab}
                    onSelect={setTab}
                    badge={(p) => (p === chosen ? <span className="text-[10px]">●</span> : null)}
                  />
                  {selected && (
                    <div className="space-y-3">
                      <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                        <input
                          type="radio"
                          name="chosen-protocol"
                          checked={chosen === tab}
                          onChange={() => setChosen(tab)}
                        />
                        {t('portal.useThisProtocol')}
                        {tab === defaultProtocol && (
                          <span className="text-xs text-slate-400">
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
                        <div className="space-y-1 text-xs text-amber-700 dark:text-amber-400">
                          <p>
                            {t(kept.length > 0 ? 'portal.keptSettings' : 'portal.staleSettings', {
                              list: staleNames.map((n) => `${n} = ${storedSettings[n]}`).join(', '),
                            })}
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
                        allowList={isAdmin ? undefined : (selected.resolvedUserParams ?? [])}
                        placeholders={selected.params}
                        columns={1}
                        audioPortExposed={selected.exposeAudioPort ?? false}
                        kasmvncConfig={
                          hasNativeConfig(tab)
                            ? { content: kasmCfg.data?.data.config ?? '', variant: 'effective' }
                            : undefined
                        }
                      />
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t('portal.protocol')}: {(workspace.protocol || 'vnc').toUpperCase()}
                </p>
              ),
          },
        ]}
      />
    </Dialog>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useProtocolMeta,
  useSaveRemoteWorkspace,
  useUpdateProfile,
  useWorkspaceKasmVNCConfig,
} from '@/hooks/useApi';
import { agentFiles, type FilesTransport } from '@/lib/sessionFiles';
import { watchActivity } from '@/components/viewers/activity';
import { connectionKey } from '@/lib/connectionKey';
import { allowedParams } from '@/lib/userParams';
import { bindKeyboardLock } from '@/lib/keyboard';
import { startMicrophone, startPlayback } from '@/lib/kasmAudio';
import { useAudioLink } from '@/hooks/useAudioLink';
import { ClipboardSection } from '@/components/sessionOverlay/ClipboardSection';
import { FilesSection } from '@/components/sessionOverlay/FilesSection';
import { AudioSection } from '@/components/sessionOverlay/AudioSection';
import { ParamsSection } from '@/components/sessionOverlay/ParamsSection';
import { ViewSection } from '@/components/sessionOverlay/ViewSection';
import { KeyRemapSection } from '@/components/sessionOverlay/KeyRemapSection';
import { ProtocolSwitchSection } from '@/components/sessionOverlay/ProtocolSwitchSection';
import { ConfigSection } from '@/components/sessionOverlay/ConfigSection';
import { useAuthStore } from '@/stores/authStore';
import { useEscape, useMenuShortcut } from '@/hooks/useEscape';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { paramsFor } from '@/components/ParamField';
import { targetFromRemote, targetFromWorkspace, type SessionTarget } from '@/lib/target';
import type { DesktopPaneHandle } from '@/components/DesktopPane';
import { menu, type MenuSection } from '@/lib/viewers/menu';
import type { RemoteWorkspace, SessionCapabilities, Workspace } from '@/types';

// Placeholder keeping the hook order stable while neither prop is set.
const EMPTY_TARGET: SessionTarget = {
  id: '',
  kind: 'workspace',
  displayName: '',
  subtitle: '',
  connectUrl: '',
  protocols: [],
  defaultProtocol: '',
  capabilities: {
    pause: false,
    wake: false,
    splitView: false,
    connectionSettings: false,
    editEndpoint: false,
    hasPhase: false,
    reload: false,
  },
};

/**
 * In-session overlay: the SINGLE session menu for every desktop kind —
 * in-cluster workspaces and remote machines share this exact component,
 * parameterized by the session's capabilities. Options that do not apply
 * to a kind are disabled with the reason, never silently different.
 * Toggle with the floating button or Ctrl+Alt+M; Escape closes it.
 *
 * Every control only REFLECTS rights: clipboard toggles are clamped by
 * wwt to the policy grant, params are re-validated server-side at
 * connect time. The sections come from the protocol's capability-driven
 * menu (lib/viewers/menu.ts); this component only gates what needs the
 * live session (protocol count, reconnect params, session id).
 */
export function SessionOverlay({
  workspace,
  remote,
  capabilities,
  protocol: sessionProtocol,
  pane,
}: {
  workspace?: Workspace;
  remote?: RemoteWorkspace;
  capabilities: SessionCapabilities | null;
  /** The protocol /connect answered; the preference stands in until then. */
  protocol?: string;
  pane: React.RefObject<DesktopPaneHandle | null>;
}) {
  const { t } = useTranslation();
  const meta = useProtocolMeta();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const updateRemap = useUpdateProfile({ inlineError: true }); // own instance: its error is the remap editor's alone
  const saveRemote = useSaveRemoteWorkspace();
  const [open, setOpen] = useState(false);
  // Live clipboard state starts at the grant (wwt starts there too).
  const [copyOn, setCopyOn] = useState<boolean | null>(null);
  const [pasteOn, setPasteOn] = useState<boolean | null>(null);
  const [paramDraft, setParamDraft] = useState<Record<string, string>>({});
  // Manual clipboard exchange (the only remote→local path without the
  // Clipboard API). Refreshed each time the overlay opens.
  const [receivedClip, setReceivedClip] = useState('');
  const [clipDraft, setClipDraft] = useState('');
  // The live session id the Files section and the kasmvnc audio links
  // address. Re-read on every (re)connect — capabilities is handed over
  // per connect — so an audio link follows the session it belongs to.
  const [sid, setSid] = useState<string | null>(null);
  // A remote machine's files: the transport of the live viewer.
  const [sftp, setSftp] = useState<FilesTransport | null>(null);
  useEffect(() => {
    // Reading an imperative handle: the value is not reactive state, and
    // reading it at every toggle CALL SITE would duplicate this line
    // across the app.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSid(pane.current?.readSessionId() ?? null);
    setSftp(pane.current?.readFiles() ?? null);
    if (!open) return;
    setReceivedClip(pane.current?.readRemoteClipboard() ?? '');
  }, [open, pane, capabilities]);
  // kasmvnc: audio links, each alive while its toggle is on and the
  // session is up (lib/kasmAudio.ts).
  const workspaceId = workspace?.id ?? '';
  const audio = useAudioLink(workspaceId, sid, startPlayback, !!capabilities?.audioPlayback);
  const mic = useAudioLink(workspaceId, sid, startMicrophone, !!capabilities?.microphone);

  useMenuShortcut(() => setOpen((o) => !o));
  useEscape(open, () => setOpen(false));
  // The menu is a sibling of the pane, which cannot see input here: it
  // is the user's presence all the same, for this pane's session only.
  const markActive = () => pane.current?.markActive();
  const watchMenu = (el: HTMLDivElement | null) => (el ? watchActivity(el, markActive) : undefined);
  // The lock lets OS-reserved shortcuts (Alt+Tab, Cmd+Tab…) reach the remote desktop.
  useEffect(bindKeyboardLock, []);

  // ---- unified session descriptor: ONE shape for both kinds -----------
  // (built before the early return: hooks below must run unconditionally)
  const maybeTarget = workspace
    ? targetFromWorkspace(workspace)
    : remote
      ? targetFromRemote(remote)
      : null;
  const protoSwitch = useProtocolSwitch(maybeTarget ?? EMPTY_TARGET, {
    confirm: true,
    live: sessionProtocol,
  });
  const protocol = protoSwitch.active;
  // In-cluster: the waas-agent's routes, addressed by the live session id.
  const agent = useMemo(() => (sid ? agentFiles(workspaceId, sid) : null), [workspaceId, sid]);
  const isRemote = !!remote;
  const sections = menu(protocol, capabilities, meta.data?.data, { remote: isRemote });
  // In-cluster kasmvnc sessions: the EFFECTIVE config the operator
  // materialized for this workspace (template + policy clipboard layer),
  // shown read-only below. Only fetched while the panel is open on a
  // menu that has it; remote machines manage their own config.
  const kasmCfg = useWorkspaceKasmVNCConfig(
    workspaceId,
    open && sections.some((s) => s.id === 'config'),
  );

  if (!maybeTarget) return null;
  const target = maybeTarget;
  const saved = user?.preferences?.workspaceSettings?.[target.id];
  const entry = target.protocols.find((p) => p.name === protocol);
  const isAdmin = user?.role === 'admin';
  // Remote machines belong to the user: every non-platform parameter is
  // tunable. Workspaces follow the template allow-list — the flat
  // server-resolved list (cat: already expanded; admins bypass). An
  // absent list means nothing delegated, never "everything".
  const allowList = isRemote || isAdmin ? undefined : (entry?.resolvedUserParams ?? []);
  // In-cluster tuning lives in the profile; remote tuning lives on the
  // chosen endpoint server-side.
  // saved.params belong to the preferred protocol; the session may run another.
  const profileParams =
    protocol === protoSwitch.preferred ? saved?.params : saved?.paramsByProtocol?.[protocol];
  const savedParams = (isRemote ? entry?.params : profileParams) ?? {};
  // Template-locked values are the session's inherited defaults: surfaced
  // on the "Default" segment exactly like the connection-settings dialog
  // does (ProtocolParamsForm placeholders) — otherwise the two menus show
  // contradictory defaults for the same param. Remote machines have no
  // template layer: entry.params ARE the saved values there.
  const lockedParams = isRemote ? undefined : entry?.params;
  // Reconnect-scoped tunables (live ones — the clipboard — have their own
  // switches above).
  const reconnectParams = paramsFor(
    meta.data?.data,
    protocol,
    ['ui', 'advanced'],
    allowList,
  ).filter((p) => !p.live);

  const toggleClipboard = (direction: 'copy' | 'paste', enabled: boolean) => {
    pane.current?.setClipboard(direction, enabled);
    if (direction === 'copy') setCopyOn(enabled);
    else setPasteOn(enabled);
  };

  const applyAndReconnect = () => {
    const merged = { ...savedParams, ...paramDraft };
    // An absent list is unknown, not "nothing": purge nothing then.
    const cleaned = allowedParams(merged, allowList && entry?.resolvedUserParams);
    if (isRemote) {
      // Remote params live server-side on the entry itself; omitting the
      // credentials keeps the stored Secret untouched. The tweaks land on
      // the endpoint being used — other protocols keep their own params.
      saveRemote.mutate(
        {
          id: remote!.id,
          input: {
            name: remote!.name,
            hostname: remote!.hostname,
            protocols: target.protocols.map((p) => ({
              name: p.name,
              port: p.port ?? 0,
              default: p.default,
              files: p.files,
              sftp: p.sftp,
              params:
                p.name === protocol
                  ? Object.keys(cleaned).length > 0
                    ? cleaned
                    : undefined
                  : p.params,
            })),
            macAddress: remote!.macAddress,
          },
        },
        {
          onSuccess: () => {
            setParamDraft({});
            pane.current?.reconnect();
          },
        },
      );
      return;
    }
    const settings = { ...user?.preferences?.workspaceSettings };
    settings[workspace!.id] = {
      ...saved,
      // The params are tuned for the protocol the session runs: when the
      // preference resolves to another one, name it, or they would read
      // as that other protocol's.
      ...(protocol !== protoSwitch.preferred && { protocol }),
      params: cleaned,
      paramsByProtocol: {
        ...saved?.paramsByProtocol,
        ...(saved?.params && { [protoSwitch.preferred]: saved.params }),
        [protocol]: cleaned,
      },
    };
    updateProfile.mutate(
      { preferences: { ...user?.preferences, workspaceSettings: settings } },
      {
        onSuccess: () => {
          setParamDraft({});
          // The store already holds the answer. A changed key has re-run
          // the pane's connection effect: that IS the reconnect, a second
          // one would mint a second session.
          const now = useAuthStore.getState().user?.preferences?.workspaceSettings;
          if (
            connectionKey(now?.[workspace!.id], 'workspace') === connectionKey(saved, 'workspace')
          ) {
            pane.current?.reconnect();
          }
        },
      },
    );
  };

  const pending =
    updateProfile.isPending || updateRemap.isPending || saveRemote.isPending || protoSwitch.pending;

  const renderSection = (s: MenuSection) => {
    switch (s.id) {
      case 'view':
        return <ViewSection key={s.id} target={target} />;

      case 'keyRemap':
        return (
          <KeyRemapSection
            key={s.id}
            section={s}
            value={user?.preferences?.keyRemap ?? {}}
            onChange={(keyRemap) =>
              updateRemap.mutate({ preferences: { ...user?.preferences, keyRemap } })
            }
            error={updateRemap.error}
          />
        );

      case 'protocolSwitch':
        return (
          <ProtocolSwitchSection
            key={s.id}
            protocols={target.protocols}
            active={protocol}
            disabled={pending}
            onSwitch={protoSwitch.switchTo}
          />
        );

      case 'clipboard':
        return (
          <ClipboardSection
            key={s.id}
            section={s}
            protocol={protocol}
            copyOn={copyOn}
            pasteOn={pasteOn}
            onToggle={toggleClipboard}
            received={receivedClip}
            draft={clipDraft}
            onDraftChange={setClipDraft}
            onSend={() => {
              pane.current?.sendClipboard(clipDraft);
              setClipDraft('');
            }}
          />
        );

      case 'files':
        return (
          <FilesSection
            key={s.id}
            section={s}
            protocol={protocol}
            transport={remote ? sftp : agent}
            maxUploadBytes={capabilities?.fileUploadMaxBytes}
            onActivity={markActive}
          />
        );

      case 'audio':
        return (
          <AudioSection
            key={s.id}
            section={s}
            protocol={protocol}
            connected={!!sid}
            audio={audio}
            mic={mic}
          />
        );

      case 'config':
        return <ConfigSection key={s.id} config={kasmCfg.data?.data.config ?? ''} />;

      case 'params':
        return (
          <ParamsSection
            key={s.id}
            protocol={protocol}
            params={reconnectParams}
            inherited={lockedParams}
            saved={savedParams}
            draft={paramDraft}
            pending={pending}
            onChange={(name, value) => setParamDraft((d) => ({ ...d, [name]: value }))}
            onApply={applyAndReconnect}
          />
        );
    }
  };

  return (
    <div ref={watchMenu} className="contents">
      {/* Floating toggle: discreet until hovered. */}
      <button
        onClick={() => setOpen((o) => !o)}
        title={`${t('overlay.title')} (Ctrl+Alt+M)`}
        aria-label={t('overlay.title')}
        aria-expanded={open}
        className="absolute bottom-4 right-4 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/70 text-white opacity-40 shadow-lg backdrop-blur transition hover:opacity-100"
      >
        ⚙
      </button>

      {open && (
        <div className="absolute bottom-16 right-4 z-20 max-h-[80vh] w-80 space-y-4 overflow-y-auto rounded-xl dark scheme-dark bg-slate-900/95 p-4 text-sm text-slate-100 shadow-2xl backdrop-blur">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">{t('overlay.title')}</h3>
            <span className="text-xs text-slate-400">Ctrl+Alt+M · Esc</span>
          </div>
          {sections.map(renderSection)}
        </div>
      )}
    </div>
  );
}

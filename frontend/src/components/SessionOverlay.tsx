import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  useProtocolMeta,
  useSaveRemoteWorkspace,
  useUpdateProfile,
  useWorkspaceKasmVNCConfig,
} from '@/hooks/useApi';
import { KasmVNCConfigView } from '@/components/ProtocolTabs';
import { InfoTip } from '@/components/InfoTip';
import { KeyRemapEditor } from '@/components/KeyRemapEditor';
import { SessionFiles } from '@/components/SessionFiles';
import { agentFiles, type FilesTransport } from '@/lib/sessionFiles';
import { watchActivity } from '@/components/viewers/activity';
import { hasClipboardApi } from '@/lib/clipboard';
import { connectionKey } from '@/lib/connectionKey';
import { allowedParams } from '@/lib/userParams';
import { toggleFullscreen } from '@/lib/fullscreen';
import { bindKeyboardLock } from '@/lib/keyboard';
import {
  CaptureRefused,
  startMicrophone,
  startPlayback,
  type AudioEnd,
  type AudioLink,
} from '@/lib/kasmAudio';
import { useAuthStore } from '@/stores/authStore';
import { useEscape } from '@/hooks/useEscape';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { ParamField, paramsFor } from '@/components/ParamField';
import { targetFromRemote, targetFromWorkspace, type SessionTarget } from '@/lib/target';
import type { DesktopPaneHandle } from '@/components/DesktopPane';
import { menu, type ClipboardDirection, type MenuSection } from '@/lib/viewers/menu';
import { agentPath } from '@/lib/viewers/registry';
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
  const navigate = useNavigate();
  const meta = useProtocolMeta();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const updateRemap = useUpdateProfile(); // own instance: its error is the remap editor's alone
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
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
  const agent = useMemo(
    () => (sid ? agentFiles(agentPath(protocol, encodeURIComponent(sid)), workspaceId, sid) : null),
    [protocol, workspaceId, sid],
  );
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

  // A denied direction names its gate: the user's own disable-* connection
  // setting (undoable: re-enable there, reconnect) reads differently from
  // an admin policy denial — mislabeling one as the other was a bug.
  const deniedText = (d: ClipboardDirection) =>
    t(d.deniedBy === 'settings' ? 'overlay.disabledBySettings' : 'overlay.deniedByPolicy');
  // § 4.2: a denial nothing applies on this protocol is never shown as protected.
  const unenforcedWarning = (s: { unenforced?: true }) =>
    s.unenforced && (
      <p className="text-[11px] text-amber-300/90">
        {t('overlay.unenforcedDenial', { protocol: protocol.toUpperCase() })}
      </p>
    );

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
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.view')}</h4>
            <button
              onClick={() => target.capabilities.splitView && navigate(`/view?ws=${target.id}`)}
              disabled={!target.capabilities.splitView}
              title={!target.capabilities.splitView ? t('overlay.notAvailableRemote') : undefined}
              className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t('overlay.openSplitView')}
              {!target.capabilities.splitView && <span className="ml-1 text-xs">🔒</span>}
            </button>
            {/* The whole page, not the pane: the overlay must stay
                reachable in full screen. */}
            {document.fullscreenEnabled && (
              <button
                onClick={() => void toggleFullscreen()}
                className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600"
              >
                {t('overlay.fullscreen')}
              </button>
            )}
          </section>
        );

      // DesktopPane applies the remap per key where the protocol offers it;
      // elsewhere the server's reason is shown, never a silent absence.
      case 'keyRemap':
        return (
          <section key={s.id} className="relative space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">
              {t('keyRemap.title')}{' '}
              <InfoTip label={t('keyRemap.helpLabel')}>{t('keyRemap.help')}</InfoTip>
            </h4>
            {s.state === 'unavailable' ? (
              <p className="flex gap-1.5 rounded-md bg-slate-800/60 px-3 py-1.5 text-[11px] text-slate-400">
                <span className="text-xs">🔒</span>
                <span>{s.reason}</span>
              </p>
            ) : (
              <>
                <KeyRemapEditor
                  value={user?.preferences?.keyRemap ?? {}}
                  onChange={(keyRemap) =>
                    updateRemap.mutate({ preferences: { ...user?.preferences, keyRemap } })
                  }
                />
                {updateRemap.isError && (
                  <p className="text-xs text-red-500">{updateRemap.error.message}</p>
                )}
                <p className="text-[11px] text-slate-500">{t('keyRemap.hint')}</p>
              </>
            )}
          </section>
        );

      // Quick switch, any kind.
      case 'protocolSwitch':
        if (target.protocols.length < 2) return null;
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">
              {t('overlay.protocol')}
            </h4>
            <div className="flex gap-1">
              {target.protocols.map((p) => (
                <button
                  key={p.name}
                  onClick={() => protoSwitch.switchTo(p.name)}
                  disabled={pending}
                  className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium uppercase ${
                    p.name === protocol
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-700/70 text-slate-300 hover:bg-slate-600'
                  }`}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">{t('overlay.switchHint')}</p>
          </section>
        );

      case 'clipboard': {
        const effCopy = copyOn ?? s.copy.allowed;
        const effPaste = pasteOn ?? s.paste.allowed;
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">
              {t('overlay.clipboard')}
            </h4>
            {s.live ? (
              <>
                <OverlayToggle
                  label={t('overlay.clipboardCopy')}
                  live
                  checked={effCopy}
                  allowed={s.copy.allowed}
                  deniedReason={deniedText(s.copy)}
                  onChange={(v) => toggleClipboard('copy', v)}
                />
                <OverlayToggle
                  label={t('overlay.clipboardPaste')}
                  live
                  checked={effPaste}
                  allowed={s.paste.allowed}
                  deniedReason={deniedText(s.paste)}
                  onChange={(v) => toggleClipboard('paste', v)}
                />
              </>
            ) : (
              /* Enforced in the desktop itself (kasmvnc: data_loss_prevention
                 in kasmvnc.yaml), so wwt cannot flip it live: the enforced
                 state is shown read-only instead of dead toggles, straight
                 from the grants so it never drifts from what is enforced. */
              <div className="space-y-1.5">
                <ClipboardStatus
                  label={t('overlay.clipboardCopy')}
                  allowed={s.copy.allowed}
                  allowedText={t('overlay.clipboardAllowed')}
                  deniedText={deniedText(s.copy)}
                />
                <ClipboardStatus
                  label={t('overlay.clipboardPaste')}
                  allowed={s.paste.allowed}
                  allowedText={t('overlay.clipboardAllowed')}
                  deniedText={deniedText(s.paste)}
                />
                <p className="text-[11px] text-slate-500">
                  {t('overlay.clipboardNative', { client: s.nativeClient })}
                </p>
              </div>
            )}
            {unenforcedWarning(s)}

            {/* Manual exchange: the fallback wherever the portal reaches the
                session's clipboard, kasmvnc included (through the client's
                clipboardsnd/clipboardrx messages); not on selkies (menu.ts).
                Remote→local has no other path without the Clipboard API
                (plain HTTP, or Firefox denying readText); it also makes
                clipboard flows verifiable regardless of browser
                permissions. */}
            {s.manual && (
              <details className="rounded-md bg-slate-800/60 px-3 py-1.5">
                <summary className="cursor-pointer text-slate-300">
                  {t('overlay.clipboardManual')}
                </summary>
                <div className="mt-2 space-y-2">
                  {!hasClipboardApi() && (
                    <p className="text-[11px] text-amber-300/90">
                      {t('overlay.clipboardInsecureHint')}
                    </p>
                  )}
                  <div className="space-y-1">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">
                      {t('overlay.clipboardReceived')}
                    </p>
                    {effCopy && receivedClip ? (
                      <textarea
                        readOnly
                        value={receivedClip}
                        rows={3}
                        onFocus={(e) => e.target.select()}
                        className="w-full rounded-md bg-slate-950/60 p-2 text-xs text-slate-100"
                      />
                    ) : (
                      <p className="text-[11px] text-slate-500">
                        {effCopy ? t('overlay.clipboardReceivedEmpty') : deniedText(s.copy)}
                      </p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <textarea
                      value={clipDraft}
                      onChange={(e) => setClipDraft(e.target.value)}
                      placeholder={t('overlay.clipboardSendPlaceholder')}
                      rows={2}
                      disabled={!effPaste}
                      className="w-full rounded-md bg-slate-950/60 p-2 text-xs text-slate-100 disabled:opacity-40"
                    />
                    <button
                      onClick={() => {
                        pane.current?.sendClipboard(clipDraft);
                        setClipDraft('');
                      }}
                      disabled={!effPaste || clipDraft === ''}
                      className="w-full rounded-md bg-slate-700/70 px-3 py-1.5 text-left hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {t('overlay.clipboardSend')}
                    </button>
                  </div>
                </div>
              </details>
            )}
          </section>
        );
      }

      case 'files': {
        const transport = remote ? sftp : agent;
        const controls = s.controls && !!transport;
        if (!controls && !s.unenforced) return null;
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.files')}</h4>
            {controls && (
              <SessionFiles
                transport={transport}
                canUpload={s.upload}
                canDownload={s.download}
                maxUploadBytes={capabilities?.fileUploadMaxBytes}
                onActivity={markActive}
              />
            )}
            {unenforcedWarning(s)}
          </section>
        );
      }

      case 'audio': {
        const controls = s.controls && !!sid;
        if (!controls && !s.unenforced) return null;
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">{t('overlay.audio')}</h4>
            {controls && (
              <>
                {s.playback && (
                  <OverlayToggle
                    label={t('overlay.audioPlayback')}
                    checked={audio.on}
                    allowed
                    deniedReason=""
                    onChange={audio.toggle}
                  />
                )}
                {audio.error && <p className="text-[11px] text-amber-300/90">{t(audio.error)}</p>}
                {s.microphone && (
                  <OverlayToggle
                    label={t('overlay.microphone')}
                    checked={mic.on}
                    allowed
                    deniedReason=""
                    onChange={mic.toggle}
                  />
                )}
                {mic.error && <p className="text-[11px] text-amber-300/90">{t(mic.error)}</p>}
                <p className="text-[11px] text-slate-500">{t('overlay.audioHint')}</p>
              </>
            )}
            {unenforcedWarning(s)}
          </section>
        );
      }

      // The effective admin-managed config.
      case 'config':
        return (
          <section key={s.id} className="space-y-2">
            <KasmVNCConfigView config={kasmCfg.data?.data.config ?? ''} variant="effective" />
          </section>
        );

      // Reconnect-scoped protocol params.
      case 'params':
        if (reconnectParams.length === 0) return null;
        return (
          <section key={s.id} className="space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-slate-400">
              {t('overlay.protocolParams', { protocol: protocol.toUpperCase() })}
            </h4>
            {reconnectParams.map((pm) => (
              <ParamField
                key={pm.name}
                meta={pm}
                inherited={lockedParams?.[pm.name]}
                value={paramDraft[pm.name] ?? savedParams[pm.name] ?? ''}
                onChange={(value) => setParamDraft((d) => ({ ...d, [pm.name]: value }))}
              />
            ))}
            <button
              onClick={applyAndReconnect}
              disabled={Object.keys(paramDraft).length === 0 || pending}
              className="w-full rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {t('overlay.applyReconnect')}
            </button>
            <p className="text-[11px] text-slate-500">{t('overlay.reconnectHint')}</p>
          </section>
        );
    }
  };

  return (
    <div ref={watchMenu} className="contents">
      {/* Floating toggle: discreet until hovered. */}
      <button
        onClick={() => setOpen((o) => !o)}
        title={`${t('overlay.title')} (Ctrl+Alt+M)`}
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

// useAudioLink keeps one audio link (playback or microphone) open while
// its toggle is on, the policy grants it and a session id is known,
// restarting it when the session changes (reconnect) and reporting why
// it ended on its own as an i18n key. Turning the toggle on clears the
// last error; losing the grant (a reconnect under a stricter policy)
// turns it off, so a later grant does not silently reopen the link.
function useAudioLink(
  workspaceId: string,
  sessionId: string | null,
  start: (
    workspaceId: string,
    sessionId: string,
    onEnd: (reason: AudioEnd) => void,
  ) => Promise<AudioLink>,
  granted: boolean,
) {
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Adjusted during render, not in an effect: the link's effect below
  // never runs with on && !granted.
  if (on && !granted) setOn(false);
  useEffect(() => {
    if (!on || !sessionId) return;
    let link: AudioLink | undefined;
    let cancelled = false;
    const fail = (key: string) => {
      setOn(false);
      setError(key);
    };
    start(workspaceId, sessionId, (reason) =>
      fail(reason === 'closed' ? 'overlay.audioClosed' : 'overlay.audioUnavailable'),
    ).then(
      (l) => {
        if (cancelled) l.stop();
        else link = l;
      },
      (e: unknown) =>
        fail(e instanceof CaptureRefused ? 'overlay.micDenied' : 'overlay.audioUnavailable'),
    );
    return () => {
      cancelled = true;
      link?.stop();
    };
  }, [on, sessionId, workspaceId, start]);
  return {
    on,
    error,
    toggle: (v: boolean) => {
      setError(null);
      setOn(v);
    },
  };
}

// ClipboardStatus renders a read-only allowed/blocked line — for the
// kasmvnc path, where the container enforces the clipboard and there is no
// live toggle to flip. Same visual grammar as OverlayToggle (🔒 + dimming)
// minus the checkbox.
function ClipboardStatus({
  label,
  allowed,
  allowedText,
  deniedText,
}: {
  label: string;
  allowed: boolean;
  allowedText: string;
  deniedText: string;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-md bg-slate-800/60 px-3 py-1.5 ${
        allowed ? '' : 'opacity-50'
      }`}
    >
      <span className="flex items-center gap-1.5">
        {label}
        {!allowed && <span className="text-xs">🔒</span>}
      </span>
      <span className={`text-[11px] ${allowed ? 'text-emerald-300' : 'text-slate-400'}`}>
        {allowed ? allowedText : deniedText}
      </span>
    </div>
  );
}

function OverlayToggle({
  label,
  live,
  checked,
  allowed,
  deniedReason,
  onChange,
}: {
  label: string;
  live?: boolean;
  checked: boolean;
  allowed: boolean;
  deniedReason: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <label
      className={`flex items-center justify-between gap-2 rounded-md bg-slate-800/60 px-3 py-1.5 ${
        allowed ? '' : 'opacity-50'
      }`}
      title={allowed ? undefined : deniedReason}
    >
      <span className="flex items-center gap-1.5">
        {label}
        {live && allowed && (
          <span className="rounded bg-emerald-900/60 px-1 text-[10px] uppercase text-emerald-300">
            live
          </span>
        )}
        {!allowed && <span className="text-xs">🔒</span>}
      </span>
      <input
        type="checkbox"
        className="accent-blue-500"
        checked={checked}
        disabled={!allowed}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

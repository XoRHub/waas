import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useProtocolMeta,
  useSaveRemoteWorkspace,
  useUpdateProfile,
  useWorkspaceAction,
  useWorkspaceKasmVNCConfig,
} from '@/hooks/useApi';
import { Icon } from '@/components/Icon';
import { TargetLogo } from '@/components/SessionCard';
import { agentFiles, FILES_AT_ROOT, type FilesTransport } from '@/lib/sessionFiles';
import { watchActivity } from '@/components/viewers/activity';
import { connectionKey } from '@/lib/connectionKey';
import { allowedParams } from '@/lib/userParams';
import { profileWithParams, remoteParamsInput } from '@/lib/sessionParams';
import { bindKeyboardLock, NEW_KEY_RULE } from '@/lib/keyboard';
import { confirmPause } from '@/lib/lifecycle';
import { startMicrophone, startPlayback } from '@/lib/kasmAudio';
import { useAudioLink, type AudioWish } from '@/hooks/useAudioLink';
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
import type { SessionTarget } from '@/lib/target';
import type { DesktopPaneHandle } from '@/components/DesktopPane';
import { menu, nativeMenu, type MenuSection } from '@/lib/viewers/menu';
import { viewerFor } from '@/lib/viewers/registry';
import type { RemoteWorkspace, SessionCapabilities } from '@/types';

/**
 * In-session overlay: the SINGLE session menu for every desktop kind —
 * in-cluster workspaces and remote machines share this exact component,
 * parameterized by the session's capabilities. Options that do not apply
 * to a kind are disabled with the reason, never silently different.
 * Toggle with the handle or Ctrl+Alt+M; Escape closes it, and so does going
 * back to the desktop unless the menu is pinned. It sits on the right edge or
 * at the top (the user's preference), never over a desktop client's own menu.
 *
 * Every control only REFLECTS rights: clipboard toggles are clamped by
 * wwt to the policy grant, params are re-validated server-side at
 * connect time. The sections come from the protocol's capability-driven
 * menu (lib/viewers/menu.ts). They unmount when the menu closes: whatever
 * must outlive it (drafts, toggles, audio links, mutations) lives here.
 */
export function SessionOverlay({
  target,
  remote,
  capabilities,
  protocol: sessionProtocol,
  pane,
  audioWish,
  micWish,
  onLeave,
}: {
  target: SessionTarget;
  /** The machine behind a remote target. */
  remote?: RemoteWorkspace;
  capabilities: SessionCapabilities | null;
  /** The protocol /connect answered; the preference stands in until then. */
  protocol?: string;
  pane: React.RefObject<DesktopPaneHandle | null>;
  /** Sound and microphone asked for: kept by the page across reconnects. */
  audioWish: AudioWish;
  micWish: AudioWish;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const meta = useProtocolMeta();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const updateRemap = useUpdateProfile({ inlineError: true }); // own instance: its error is the remap editor's alone
  const saveRemote = useSaveRemoteWorkspace();
  const pause = useWorkspaceAction();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  // Live clipboard state starts at the grant (wwt starts there too).
  const [copyOn, setCopyOn] = useState<boolean | null>(null);
  const [pasteOn, setPasteOn] = useState<boolean | null>(null);
  const [paramDraft, setParamDraft] = useState<Record<string, string>>({});
  // Manual clipboard exchange (the only remote→local path without the
  // Clipboard API).
  const receivedClip = useSyncExternalStore(
    useCallback(
      (onChange) => {
        const { current } = pane;
        return current ? current.watchRemoteClipboard(onChange) : () => undefined;
      },
      [pane],
    ),
    () => pane.current?.readRemoteClipboard() ?? '',
  );
  const [clipDraft, setClipDraft] = useState('');
  const keyRuleDraft = useState(NEW_KEY_RULE);
  const files = useState(FILES_AT_ROOT);
  // The live session id the Files section and the kasmvnc audio links
  // address. Read at mount and at each menu toggle (the effect depends on
  // `open`). The overlay only exists while connected, so a reconnect
  // remounts it and the audio links start over.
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
  }, [open, pane, capabilities]);
  const isRemote = target.kind === 'remote';
  const workspaceId = isRemote ? '' : target.id;

  const close = () => {
    setOpen(false);
    pane.current?.focusDesktop();
  };
  const menuRef = useRef<HTMLDivElement>(null);
  const [focusInside, setFocusInside] = useState(true);
  const toggle = () => {
    if (open) return close();
    setFocusInside(true);
    setOpen(true);
  };
  useMenuShortcut(toggle);
  // Beside a pinned menu the user works in the desktop: Escape is its key.
  useEscape(open && (!pinned || focusInside), close);
  // The menu takes the keyboard, or Tab would stay the desktop's.
  useEffect(() => {
    if (open) menuRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const followFocus = () => {
      const focused = document.activeElement;
      setFocusInside(!!menuRef.current?.contains(focused));
      if (!pinned && focused?.closest('[role=application]')) setOpen(false);
    };
    // A press in a client's iframe only tells this page that it lost the
    // focus, before naming the iframe.
    const onBlur = () => setTimeout(followFocus);
    document.addEventListener('focusin', followFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('focusin', followFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, pinned]);
  // The menu is a sibling of the pane, which cannot see input here: it
  // is the user's presence all the same, for this pane's session only.
  const markActive = () => pane.current?.markActive();
  const watchMenu = (el: HTMLDivElement | null) => (el ? watchActivity(el, markActive) : undefined);
  // The lock lets OS-reserved shortcuts (Alt+Tab, Cmd+Tab…) reach the remote desktop.
  useEffect(bindKeyboardLock, []);

  const protoSwitch = useProtocolSwitch(target, { confirm: true, live: sessionProtocol });
  const protocol = protoSwitch.active;
  // In-cluster: the waas-agent's routes, addressed by the live session id.
  const agent = useMemo(() => (sid ? agentFiles(workspaceId, sid) : null), [workspaceId, sid]);
  const sections = menu(protocol, capabilities, meta.data?.data, { remote: isRemote });
  // kasmvnc: audio links, each alive while wanted, offered by the menu and
  // the session is up (lib/kasmAudio.ts).
  const offered = sections.find((s) => s.id === 'audio');
  const audio = useAudioLink(
    workspaceId,
    sid,
    startPlayback,
    !!offered?.controls && offered.playback,
    audioWish,
    // A server cut closes the socket before the viewer reports it. The
    // microphone gets no grace: it never reopens by itself after a cut.
    2000,
  );
  const mic = useAudioLink(
    workspaceId,
    sid,
    startMicrophone,
    !!offered?.controls && offered.microphone,
    micWish,
  );
  // In-cluster kasmvnc sessions: the EFFECTIVE config the operator
  // materialized for this workspace (template + policy clipboard layer),
  // shown read-only below. Only fetched while the panel is open on a
  // menu that has it; remote machines manage their own config.
  const kasmCfg = useWorkspaceKasmVNCConfig(
    workspaceId,
    open && sections.some((s) => s.id === 'config'),
  );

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
  // on the "Default" segment exactly like the workspace settings page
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
      saveRemote.mutate(
        { id: remote!.id, input: remoteParamsInput(remote!, target.protocols, protocol, cleaned) },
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
    settings[target.id] = profileWithParams(saved, protocol, protoSwitch.preferred, cleaned);
    updateProfile.mutate(
      { preferences: { ...user?.preferences, workspaceSettings: settings } },
      {
        onSuccess: () => {
          setParamDraft({});
          // The store already holds the answer. A changed key has re-run
          // the pane's connection effect: that IS the reconnect, a second
          // one would mint a second session.
          const now = useAuthStore.getState().user?.preferences?.workspaceSettings;
          if (connectionKey(now?.[target.id], 'workspace') === connectionKey(saved, 'workspace')) {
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
            draft={keyRuleDraft}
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
            transport={isRemote ? sftp : agent}
            maxUploadBytes={capabilities?.fileUploadMaxBytes}
            onActivity={markActive}
            state={files}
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

  const top = user?.preferences?.sessionMenuSide === 'top';
  // The client's own menu comes out of the left edge: 405 px at most with a
  // panel open (KasmVNC), its handle alone on a phone.
  const native = nativeMenu(protocol, capabilities);
  const place = top
    ? `top-2.5 right-2.5 mx-auto max-h-[calc(100%-1.25rem)] max-w-[70rem] starting:-translate-y-6 ${
        native ? 'left-12 md:left-[26rem]' : 'left-2.5'
      }`
    : `inset-y-2.5 right-2.5 starting:translate-x-6 ${
        native
          ? 'w-[min(27.5rem,calc(100%-3.625rem))] md:w-[min(27.5rem,calc(100%-26.625rem))]'
          : 'w-[min(27.5rem,calc(100%-1.25rem))]'
      }`;

  const actions = (
    <>
      {target.capabilities.pause && (
        <button
          type="button"
          onClick={() => {
            if (confirmPause(target)) pause.mutate({ id: target.id, action: 'pause' });
          }}
          // The page follows once the workspace is down.
          disabled={pause.isPending || pause.isSuccess}
          className="btn-outline flex-1 px-4 py-2 text-base whitespace-nowrap"
        >
          {t('portal.pause')}
        </button>
      )}
      <button
        type="button"
        onClick={onLeave}
        className="btn-primary flex-1 px-4 py-2 text-base whitespace-nowrap"
      >
        {t('overlay.leave')}
      </button>
    </>
  );

  return (
    <div ref={watchMenu} className="contents">
      {/* Out of the way of the native menus: their handles are on the left
          edge, the figures of Selkies at the top center. */}
      <button
        type="button"
        onClick={toggle}
        title={`${t('overlay.title')} (Ctrl+Alt+M)`}
        aria-label={t('overlay.title')}
        aria-expanded={open}
        className={`session-handle group absolute z-20 flex outline-none ${
          top
            ? 'top-0 right-1/4 h-2.5 w-32 translate-x-1/2 items-start pointer-coarse:h-7'
            : 'top-1/2 right-0 h-32 w-2.5 -translate-y-1/2 justify-end pointer-coarse:w-7'
        }`}
      >
        <span
          className={`border border-glass bg-frame opacity-80 transition-[width,height] group-hover:bg-accent group-hover:opacity-100 group-focus-visible:bg-accent group-focus-visible:opacity-100 group-focus-visible:outline-2 group-focus-visible:outline-frame motion-reduce:transition-none ${
            top
              ? 'h-1.5 w-full rounded-b-control border-t-0 group-hover:h-2.5 group-focus-visible:h-2.5 pointer-coarse:h-2'
              : 'h-full w-1.5 rounded-l-control border-r-0 group-hover:w-2.5 group-focus-visible:w-2.5 pointer-coarse:w-2'
          }`}
        />
      </button>

      {open && (
        <div
          ref={menuRef}
          role="dialog"
          aria-label={t('overlay.title')}
          tabIndex={-1}
          className={`absolute z-20 flex flex-col rounded-menu border border-line-strong bg-surface text-sm text-ink shadow-card outline-none transition duration-200 starting:opacity-0 motion-reduce:transition-none ${place}`}
        >
          <div className="flex flex-wrap items-center gap-2 px-4.5 pt-3.5 pb-3">
            <TargetLogo target={target} protocol={protocol} size={34} />
            <div className="min-w-0 flex-1 pl-1">
              <h2 title={target.displayName} className="truncate text-lg leading-snug font-bold">
                {target.displayName}
              </h2>
              <p className="truncate text-muted">
                {target.subtitle}, {viewerFor(protocol).nativeClient ?? protocol.toUpperCase()}
              </p>
            </div>
            {top && <div className="flex gap-2 max-md:order-1 max-md:w-full">{actions}</div>}
            <button
              type="button"
              aria-pressed={pinned}
              aria-label={t('overlay.pin')}
              title={t('overlay.pin')}
              onClick={() => setPinned(!pinned)}
              className={`focus-ring rounded-control p-2.5 ${
                pinned ? 'bg-tint text-on-tint' : 'hover:bg-soft'
              }`}
            >
              <Icon name="pin" className="size-4.5" />
            </button>
            <button
              type="button"
              aria-label={t('app.close')}
              title={`${t('app.close')} (Esc)`}
              onClick={close}
              className="focus-ring rounded-control p-2.5 hover:bg-soft"
            >
              <Icon name="close" className="size-4.5" />
            </button>
          </div>
          <div
            className={`min-h-0 flex-1 overflow-y-auto px-4.5 ${
              top
                ? 'grid grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] items-start gap-x-8'
                : ''
            }`}
          >
            {native && (
              <p className="col-span-full mb-3 flex gap-2 rounded-control bg-soft px-3 py-2">
                <Icon name="info" className="size-4.5" />
                {t('overlay.nativeMenu', { client: native })}
              </p>
            )}
            {sections.map(renderSection)}
          </div>
          {!top && <div className="flex gap-2 border-t border-line p-4.5 pt-3">{actions}</div>}
        </div>
      )}
    </div>
  );
}

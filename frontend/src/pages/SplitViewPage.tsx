import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DesktopPane, type DesktopPaneHandle } from '@/components/DesktopPane';
import { Icon } from '@/components/Icon';
import { TargetLogo } from '@/components/SessionCard';
import { SessionLoader } from '@/components/SessionLoader';
import { StatusBadge } from '@/components/StatusBadge';
import type { ConnectionState } from '@/components/viewers/types';
import { useWorkspaces } from '@/hooks/useApi';
import { useWorkspaceBoot } from '@/hooks/useWorkspaceBoot';
import { useWorkspaceTarget } from '@/hooks/useWorkspaceTarget';
import { effectivePhase } from '@/lib/lifecycle';
import { canMorph } from '@/lib/openWorkspace';
import type { SessionTarget } from '@/lib/target';

// ---- Layout model: a binary split tree with at most MAX_PANES leaves ----

const MAX_PANES = 3;

type LeafNode = { type: 'leaf'; id: number; workspaceId: string | null };
type SplitNode = {
  type: 'split';
  id: number;
  dir: 'row' | 'col';
  ratio: number;
  a: PaneNode;
  b: PaneNode;
};
type PaneNode = LeafNode | SplitNode;

let nextId = 1;
const newLeaf = (workspaceId: string | null = null): LeafNode => ({
  type: 'leaf',
  id: nextId++,
  workspaceId,
});

function countLeaves(node: PaneNode): number {
  return node.type === 'leaf' ? 1 : countLeaves(node.a) + countLeaves(node.b);
}

// splitLeaf replaces the target leaf with a split holding it plus a fresh
// empty leaf (the user then picks a workspace in place).
function splitLeaf(node: PaneNode, leafId: number, dir: 'row' | 'col'): PaneNode {
  if (node.type === 'leaf') {
    if (node.id !== leafId) return node;
    return { type: 'split', id: nextId++, dir, ratio: 0.5, a: node, b: newLeaf() };
  }
  return { ...node, a: splitLeaf(node.a, leafId, dir), b: splitLeaf(node.b, leafId, dir) };
}

const firstLeaf = (node: PaneNode): LeafNode => (node.type === 'leaf' ? node : firstLeaf(node.a));

// closeLeaf removes the leaf and promotes its sibling.
function closeLeaf(node: PaneNode, leafId: number): PaneNode | null {
  if (node.type === 'leaf') {
    return node.id === leafId ? null : node;
  }
  const a = closeLeaf(node.a, leafId);
  const b = closeLeaf(node.b, leafId);
  if (a === null) return b;
  if (b === null) return a;
  return { ...node, a, b };
}

function setLeafWorkspace(node: PaneNode, leafId: number, workspaceId: string | null): PaneNode {
  if (node.type === 'leaf') {
    return node.id === leafId ? { ...node, workspaceId } : node;
  }
  return {
    ...node,
    a: setLeafWorkspace(node.a, leafId, workspaceId),
    b: setLeafWorkspace(node.b, leafId, workspaceId),
  };
}

function setSplitRatio(node: PaneNode, splitId: number, ratio: number): PaneNode {
  if (node.type === 'leaf') return node;
  if (node.id === splitId) return { ...node, ratio };
  return {
    ...node,
    a: setSplitRatio(node.a, splitId, ratio),
    b: setSplitRatio(node.b, splitId, ratio),
  };
}

// ---- Geometry: every pane and divider is placed from the tree ----

// A length along the container: a fraction of its size plus a pixel offset
// (the dividers have a fixed width).
type Len = { f: number; px: number };
type Rect = { x: Len; y: Len; w: Len; h: Len };

const DIVIDER_PX = 6;
// The bar on top of a pane (its h-9).
const BAR_PX = 36;
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;
// The least of a pane: the width of its bar with every button, the height of
// the bar and of what its loader says.
const MIN_PANE_PX = { w: 224, h: 120 };
const KEY_STEP = 0.05;
type Bounds = { min: number; max: number };
const clampRatio = (ratio: number, { min, max }: Bounds) => Math.min(max, Math.max(min, ratio));
const ZERO: Len = { f: 0, px: 0 };
const FULL: Len = { f: 1, px: 0 };
const add = (a: Len, b: Len, px = 0): Len => ({ f: a.f + b.f, px: a.px + b.px + px });
const scale = (a: Len, k: number): Len => ({ f: a.f * k, px: a.px * k });
const inPx = (l: Len, total: number) => l.f * total + l.px;
const css = (l: Len) => `calc(${+(l.f * 100).toFixed(4)}% + ${+l.px.toFixed(4)}px)`;
const rectStyle = (r: Rect) => ({
  left: css(r.x),
  top: css(r.y),
  width: css(r.w),
  height: css(r.h),
});
const axis = (dir: 'row' | 'col') =>
  dir === 'row' ? (['x', 'w'] as const) : (['y', 'h'] as const);

// The desktop's part of a pane.
const underBar = (r: Rect): Rect => ({
  ...r,
  y: add(r.y, ZERO, BAR_PX),
  h: add(r.h, ZERO, -BAR_PX),
});

// The least length of a subtree along an axis.
function minLength(node: PaneNode, size: 'w' | 'h', stacked: boolean): number {
  if (node.type === 'leaf') return MIN_PANE_PX[size];
  const a = minLength(node.a, size, stacked);
  const b = minLength(node.b, size, stacked);
  return axis(stacked ? 'col' : node.dir)[1] === size ? a + DIVIDER_PX + b : Math.max(a, b);
}

function ratioBounds(split: SplitNode, length: number, stacked: boolean): Bounds {
  const [, size] = axis(split.dir);
  const a = minLength(split.a, size, stacked);
  const b = minLength(split.b, size, stacked);
  const min = Math.max(MIN_RATIO, a / length);
  const max = Math.min(MAX_RATIO, 1 - (b + DIVIDER_PX) / length);
  if (min <= max) return { min, max };
  // No room for both: each gets its share.
  const share = ((a / (a + b)) * (length - DIVIDER_PX)) / length;
  return { min: share, max: share };
}

type PlacedDivider = { split: SplitNode; rect: Rect; bounds: Bounds };

// layout walks the tree in order, so surviving leaves keep their relative
// order across splits and closes: React never has to move them in the DOM.
// `stacked` puts every pane under the previous one, whatever its split.
// The ratios are bounded here, not only when dragged: a pane also shrinks with
// the window, with the split around it, and when it is split.
function layout(
  node: PaneNode,
  rect: Rect,
  stacked: boolean,
  view: { w: number; h: number },
  leaves: { leaf: LeafNode; rect: Rect }[],
  dividers: PlacedDivider[],
) {
  if (node.type === 'leaf') {
    leaves.push({ leaf: node, rect });
    return;
  }
  const dir = stacked ? 'col' : node.dir;
  const [pos, size] = axis(dir);
  const length = inPx(rect[size], view[size]);
  const bounds = ratioBounds({ ...node, dir }, length, stacked);
  const ratio = clampRatio(node.ratio, bounds);
  dividers.push({ split: { ...node, dir, ratio }, rect, bounds });
  const a = scale(rect[size], ratio);
  layout(node.a, { ...rect, [size]: a }, stacked, view, leaves, dividers);
  layout(
    node.b,
    {
      ...rect,
      [pos]: add(rect[pos], a, DIVIDER_PX),
      [size]: add(rect[size], scale(a, -1), -DIVIDER_PX),
    },
    stacked,
    view,
    leaves,
    dividers,
  );
}

const watchSize = (onChange: () => void) => {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
};

// Too narrow for two desktops side by side.
const phone = () => window.matchMedia('(max-width: 40rem)');
const watchPhone = (onChange: () => void) => {
  const media = phone();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};

// ---- Page ----

// Multi-desktop split view: 1 to 3 workspaces side by side, split
// horizontally or vertically per pane (Termius/Termix style), each divider
// draggable. Every pane keeps its own keyboard focus.
export function SplitViewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [root, setRoot] = useState<PaneNode>(() => newLeaf(search.get('ws')));
  // Read once: a reload must not start again a workspace whose pane was closed.
  useEffect(() => {
    if (!search.has('ws')) return;
    setSearch(
      (params) => {
        params.delete('ws');
        return params;
      },
      { replace: true },
    );
  }, [search, setSearch]);
  const stacked = useSyncExternalStore(watchPhone, () => phone().matches);
  // The page fills the window.
  const view = {
    w: useSyncExternalStore(watchSize, () => window.innerWidth),
    h: useSyncExternalStore(watchSize, () => window.innerHeight),
  };
  const workspaces = useWorkspaces();
  const targetOf = useWorkspaceTarget();

  const containerRef = useRef<HTMLDivElement>(null);
  const handles = useRef(new Map<number, DesktopPaneHandle>());
  const [states, setStates] = useState<Record<number, ConnectionState>>({});
  const onHandle = useCallback((leafId: number, handle: DesktopPaneHandle | null) => {
    if (handle) handles.current.set(leafId, handle);
    else handles.current.delete(leafId);
  }, []);
  // The panes that may connect: 'asked' by a pick, a retry or a resume here,
  // 'open' once the workspace runs. Going down ends it: a KasmVNC desktop goes
  // to the last connection, and whoever resumes it elsewhere wants it there.
  const [access, setAccess] = useState<Record<number, 'asked' | 'open' | undefined>>({
    [root.id]: 'asked',
  });
  // The last pane asked for: the one the keyboard is meant for.
  const lastAsked = useRef(root.id);
  const ask = (leafId: number) => {
    lastAsked.current = leafId;
    setAccess((a) => ({ ...a, [leafId]: 'asked' }));
    handles.current.get(leafId)?.reconnect();
  };
  // Stable: DesktopPane reconnects when its onStateChange changes.
  const onState = useCallback((leafId: number, state: ConnectionState) => {
    setStates((s) => ({ ...s, [leafId]: state }));
    // What the user last asked for takes the keyboard, unless they have
    // since put it elsewhere.
    if (
      state === 'connected' &&
      leafId === lastAsked.current &&
      document.activeElement === document.body
    ) {
      handles.current.get(leafId)?.focusDesktop();
    }
  }, []);

  // The pane whose desktop has the keyboard. Polled: no event tells this
  // page that the focus went from the iframe of a client to another one.
  const [typing, setTyping] = useState<string>();
  // Outlives `typing`: pressing a button of a bar takes the focus.
  const lastTyped = useRef<number>(undefined);
  useEffect(() => {
    const timer = setInterval(() => {
      const pane = document.activeElement?.closest<HTMLElement>('[data-pane]')?.dataset.pane;
      if (pane) lastTyped.current = Number(pane);
      setTyping(pane);
    }, 250);
    return () => clearInterval(timer);
  }, []);

  const leaves: { leaf: LeafNode; rect: Rect }[] = [];
  const dividers: PlacedDivider[] = [];
  layout(root, { x: ZERO, y: ZERO, w: FULL, h: FULL }, stacked, view, leaves, dividers);
  const full = leaves.length >= MAX_PANES;
  const shown = leaves.map(({ leaf }) => leaf.workspaceId);
  const workspaceOf = (leaf: LeafNode) =>
    workspaces.data?.data.find((ws) => ws.id === leaf.workspaceId);
  for (const { leaf } of leaves) {
    const running = workspaceOf(leaf)?.phase === 'Running';
    if (access[leaf.id] === (running ? 'asked' : 'open')) {
      setAccess((a) => ({ ...a, [leaf.id]: running ? 'open' : undefined }));
    }
  }

  // The panes move to their new places, where the browser can (index.css). One
  // comes in or leaves from `by` times the length of the pane `leafId` away.
  const transition = useRef<ViewTransition>(null);
  const move = (leafId: number, dir: 'row' | 'col', by: number, update: () => void) => {
    const container = containerRef.current;
    const rect = leaves.find(({ leaf }) => leaf.id === leafId)?.rect;
    if (!container || !rect || !canMorph()) return update();
    const [pos, size] = axis(dir);
    const { style } = document.documentElement;
    style.setProperty('--pane-x', '0px');
    style.setProperty('--pane-y', '0px');
    style.setProperty(`--pane-${pos}`, `${by * inPx(rect[size], view[size])}px`);
    container.dataset.moving = '';
    const current = document.startViewTransition(() => flushSync(update));
    transition.current = current;
    // Rejected when it is cut short: nothing to report.
    current.ready.catch(() => undefined);
    void current.finished.finally(() => {
      // The next one may have cut in: the names are its own by now.
      if (transition.current === current) delete container.dataset.moving;
    });
  };
  const onSplit = (leafId: number, dir: 'row' | 'col') =>
    move(leafId, dir, 0.5, () =>
      setRoot((r) => (countLeaves(r) < MAX_PANES ? splitLeaf(r, leafId, dir) : r)),
    );
  const onClose = (leafId: number) => {
    const close = () => setRoot((r) => closeLeaf(r, leafId) ?? newLeaf());
    const parent = dividers.find(({ split: { a, b } }) => a.id === leafId || b.id === leafId);
    if (!parent) return close();
    const { a, b } = parent.split;
    const next = firstLeaf(a.id === leafId ? b : a).id;
    // The button goes with its pane: a connected one gets the keyboard, the one
    // last typed in first, or the keys would go to another machine.
    const target = [lastTyped.current, next, ...leaves.map(({ leaf }) => leaf.id)].find(
      (id) =>
        id !== undefined && id !== leafId && states[id] === 'connected' && handles.current.has(id),
    );
    if (target !== undefined) {
      lastAsked.current = target;
      handles.current.get(target)?.focusDesktop();
    } else {
      if (lastAsked.current === leafId) lastAsked.current = next;
      // The pane may go later than this: a connect in between must find the focus free.
      (document.activeElement as HTMLElement | null)?.blur();
    }
    move(leafId, parent.split.dir, a.id === leafId ? -1 : 1, close);
  };
  const onPick = (leafId: number, workspaceId: string) => {
    setRoot((r) => setLeafWorkspace(r, leafId, workspaceId));
    ask(leafId);
  };
  // A pane that moves gets no pointer: the press lands on the container. It ends
  // the movement and puts the keyboard in the pane that is there, or the next
  // desktop that connects would take it. The click itself is not replayed.
  const onPressMoving = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.currentTarget.dataset.moving === undefined) return;
    transition.current?.skipTransition();
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const { pane, toolbar } =
      under?.closest<HTMLElement>('[data-pane], [data-toolbar]')?.dataset ?? {};
    handles.current.get(Number(pane ?? toolbar))?.focusDesktop();
  };
  const onRatio = (splitId: number, ratio: number) => {
    transition.current?.skipTransition();
    setRoot((r) => setSplitRatio(r, splitId, ratio));
  };

  const splitButton = (leafId: number, dir: 'row' | 'col') => {
    const label = t(dir === 'row' ? 'splitView.splitRight' : 'splitView.splitDown');
    return (
      <ToolButton
        label={label}
        title={full ? t('splitView.maxPanes', { max: MAX_PANES }) : label}
        disabled={full}
        onClick={() => onSplit(leafId, dir)}
      >
        <Icon name="split" className={`size-4.5 ${dir === 'col' ? 'rotate-90' : ''}`} />
      </ToolButton>
    );
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- not a control: a press meant for a pane
    <div
      ref={containerRef}
      onPointerDown={onPressMoving}
      // Or the press would take the focus back. No test of data-moving: it may be gone by now.
      onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      className="relative h-dvh overflow-hidden bg-black"
    >
      {/* The desktops capture Tab: every control comes before every pane
          in the DOM, and is stacked over them by z-index. */}
      {leaves.map(({ leaf, rect }, i) => {
        const workspace = workspaceOf(leaf);
        const focused = typing === String(leaf.id);
        return (
          <div
            key={leaf.id}
            className="pointer-events-none absolute z-40 flex flex-col"
            style={rectStyle(rect)}
          >
            <div
              role="group"
              aria-label={t('splitView.paneControls', { index: i + 1 })}
              data-toolbar={leaf.id}
              className="dark pointer-events-auto @container flex h-9 shrink-0 items-center gap-1 bg-canvas px-1.5 text-sm text-muted"
            >
              {i === 0 && (
                <button
                  type="button"
                  aria-label={t('connect.back')}
                  title={t('connect.back')}
                  onClick={() => navigate('/')}
                  className={`${TOOL_CLASS} gap-1`}
                >
                  <Icon name="chevron" className="size-4.5 rotate-90" />
                  <span className="hidden pr-1 whitespace-nowrap @lg:inline">
                    {t('connect.back')}
                  </span>
                </button>
              )}
              {focused && (
                <span
                  aria-hidden="true"
                  className="ml-1.5 size-2 shrink-0 rounded-[2px] bg-accent"
                />
              )}
              <span
                className={`min-w-0 flex-1 truncate px-1.5 ${focused ? 'font-bold text-ink' : ''}`}
              >
                {leaf.workspaceId
                  ? workspace && targetOf(workspace).displayName
                  : t('splitView.empty')}
              </span>
              {!stacked && splitButton(leaf.id, 'row')}
              {splitButton(leaf.id, 'col')}
              {leaf.workspaceId && (
                <ToolButton
                  label={t('splitView.changeWorkspace')}
                  onClick={() => setRoot((r) => setLeafWorkspace(r, leaf.id, null))}
                >
                  <Icon name="swap" className="size-4.5" />
                </ToolButton>
              )}
              <ToolButton label={t('splitView.closePane')} onClick={() => onClose(leaf.id)}>
                <Icon name="close" className="size-4.5" />
              </ToolButton>
            </div>
            <div className="relative min-h-0 flex-1">
              {leaf.workspaceId ? (
                <PaneStatus
                  key={leaf.workspaceId}
                  workspaceId={leaf.workspaceId}
                  state={access[leaf.id] ? states[leaf.id] : 'closed'}
                  onAsk={() => ask(leaf.id)}
                />
              ) : (
                <WorkspacePicker shown={shown} onPick={(id) => onPick(leaf.id, id)} />
              )}
            </div>
          </div>
        );
      })}
      {dividers.map(({ split, rect, bounds }) => (
        <Divider
          key={split.id}
          split={split}
          rect={rect}
          bounds={bounds}
          containerRef={containerRef}
          onRatio={onRatio}
        />
      ))}
      {leaves.map(({ leaf, rect }) => {
        const workspace = workspaceOf(leaf);
        return (
          workspace?.phase === 'Running' &&
          access[leaf.id] && (
            <Leaf
              key={leaf.id}
              leafId={leaf.id}
              target={targetOf(workspace)}
              style={rectStyle(underBar(rect))}
              onHandle={onHandle}
              onState={onState}
            />
          )
        );
      })}
    </div>
  );
}

// What covers a pane whose desktop does not show.
function PaneStatus({
  workspaceId,
  state,
  onAsk,
}: {
  workspaceId: string;
  /** 'closed': the pane may not connect until the user asks. */
  state?: ConnectionState | 'closed';
  onAsk: () => void;
}) {
  const { t } = useTranslation();
  const boot = useWorkspaceBoot(workspaceId);
  let { step } = boot;
  if (step?.action) {
    const { label, onClick } = step.action;
    const onAction = () => {
      onAsk();
      onClick();
    };
    step = { ...step, action: { label, onClick: onAction } };
  } else if (!step && state === 'closed') {
    step = {
      phase: 'off',
      text: t('connect.disconnected'),
      action: { label: t('app.retry'), onClick: onAsk },
    };
  }
  if (step) {
    return (
      <div className="pointer-events-auto absolute inset-0">
        <SessionLoader {...step} logo={boot.target && <PaneLogo target={boot.target} />} />
      </div>
    );
  }
  // A pane does not reconnect by itself (a KasmVNC desktop goes to the last
  // connection): the user asks for it.
  return (
    (state === 'disconnected' || state === 'failed') && (
      <div className="absolute inset-x-0 bottom-3 flex justify-center">
        <button type="button" onClick={onAsk} className="btn-primary pointer-events-auto px-4 py-2">
          {t('app.retry')}
        </button>
      </div>
    )
  );
}

// The panes only hold workspaces, drawn by their template's logo.
function PaneLogo({ target, size }: { target: SessionTarget; size?: number }) {
  return <TargetLogo target={target} protocol={target.defaultProtocol} size={size} />;
}

function Divider({
  split,
  rect,
  bounds,
  containerRef,
  onRatio,
}: {
  split: SplitNode;
  rect: Rect;
  bounds: Bounds;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onRatio: (splitId: number, ratio: number) => void;
}) {
  const { t } = useTranslation();
  // The split's own extent in viewport pixels, along its axis.
  const dragRef = useRef<{ start: number; length: number } | null>(null);
  const horizontal = split.dir === 'row';
  const [pos, size] = axis(split.dir);

  // Pointer capture instead of window listeners: move/up stay on the
  // divider element, so an unmount mid-drag releases everything with the
  // node — nothing to leak.
  const onDividerDown = (down: React.PointerEvent) => {
    down.preventDefault();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    const [origin, total] = horizontal ? [box.left, box.width] : [box.top, box.height];
    dragRef.current = {
      start: origin + inPx(rect[pos], total),
      length: inPx(rect[size], total),
    };
    down.currentTarget.setPointerCapture(down.pointerId);
  };
  const onDividerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const ratio = ((horizontal ? e.clientX : e.clientY) - drag.start) / drag.length;
    onRatio(split.id, clampRatio(ratio, bounds));
  };
  const onDividerUp = (e: React.PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  };
  const onDividerKey = (e: React.KeyboardEvent) => {
    const [back, forward] = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (e.key !== back && e.key !== forward) return;
    e.preventDefault();
    const step = e.key === back ? -KEY_STEP : KEY_STEP;
    onRatio(split.id, clampRatio(split.ratio + step, bounds));
  };

  return (
    // A focusable separator is a widget (window splitter).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="separator"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-label={t('splitView.resize')}
      title={t('splitView.resizeHint')}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(split.ratio * 100)}
      aria-valuemin={Math.round(bounds.min * 100)}
      aria-valuemax={Math.round(bounds.max * 100)}
      onKeyDown={onDividerKey}
      onDoubleClick={() => onRatio(split.id, 0.5)}
      onPointerDown={onDividerDown}
      onPointerMove={onDividerMove}
      onPointerUp={onDividerUp}
      style={rectStyle({
        ...rect,
        [pos]: add(rect[pos], scale(rect[size], split.ratio)),
        [size]: { f: 0, px: DIVIDER_PX },
      })}
      className={`dark absolute z-10 touch-none bg-line outline-none transition-colors hover:bg-focus focus-visible:bg-focus focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none pointer-coarse:before:absolute pointer-coarse:before:-inset-2 ${
        horizontal ? 'cursor-col-resize' : 'cursor-row-resize'
      }`}
    />
  );
}

function Leaf({
  leafId,
  target,
  style,
  onHandle,
  onState,
}: {
  leafId: number;
  target: SessionTarget;
  style: React.CSSProperties;
  onHandle: (leafId: number, handle: DesktopPaneHandle | null) => void;
  onState: (leafId: number, state: ConnectionState) => void;
}) {
  const ref = useCallback(
    (handle: DesktopPaneHandle | null) => onHandle(leafId, handle),
    [onHandle, leafId],
  );
  const onStateChange = useCallback(
    (state: ConnectionState) => onState(leafId, state),
    [onState, leafId],
  );

  return (
    // isolate: what a pane stacks stays under the dividers.
    <div className="absolute isolate" style={style} data-pane={leafId}>
      <DesktopPane
        ref={ref}
        workspaceId={target.id}
        onStateChange={onStateChange}
        loader={{ logo: <PaneLogo target={target} /> }}
      />
    </div>
  );
}

const TOOL_CLASS =
  'focus-ring flex h-8 min-w-8 shrink-0 items-center justify-center rounded-control text-ink hover:bg-soft focus-visible:-outline-offset-2 disabled:opacity-40 disabled:hover:bg-transparent';

function ToolButton({
  label,
  title = label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={TOOL_CLASS}
    >
      {children}
    </button>
  );
}

// WorkspacePicker fills an empty pane. A workspace that is down starts once
// picked; one in another pane cannot be picked: a KasmVNC desktop goes to its
// last connection.
function WorkspacePicker({
  shown,
  onPick,
}: {
  shown: (string | null)[];
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const targetOf = useWorkspaceTarget();
  // The button that opened the picker is gone: focus would drop to body.
  const focusOnMount = useCallback((node: HTMLDivElement | null) => node?.focus(), []);
  const items = workspaces.data?.data ?? [];

  return (
    <div
      ref={focusOnMount}
      role="group"
      aria-label={t('splitView.pickWorkspace')}
      tabIndex={-1}
      className="pointer-events-auto absolute inset-0 flex overflow-y-auto bg-surface p-4 text-sm text-muted outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
    >
      <div className="m-auto w-full max-w-110 text-center">
        <h2 className="mb-4 text-xl font-bold text-ink">{t('splitView.pickWorkspace')}</h2>
        {workspaces.isPending && <p>{t('app.loading')}</p>}
        {workspaces.isLoadingError && (
          <>
            <p>{t('portal.loadError')}</p>
            <button
              type="button"
              onClick={() => void workspaces.refetch()}
              className="btn-primary mt-3 px-4 py-2"
            >
              {t('app.retry')}
            </button>
          </>
        )}
        {workspaces.isSuccess && items.length === 0 && <p>{t('portal.empty')}</p>}
        {items.length > 0 && (
          <ul className="divide-y divide-line overflow-hidden rounded-card border border-line text-left">
            {items.map((ws) => {
              const target = targetOf(ws);
              const phase = effectivePhase(ws);
              const taken = shown.includes(ws.id);
              return (
                <li key={ws.id}>
                  <button
                    type="button"
                    disabled={taken || phase === 'Failed' || phase === 'Terminating'}
                    onClick={() => onPick(ws.id)}
                    className="focus-ring flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-soft focus-visible:-outline-offset-2 disabled:opacity-50 disabled:hover:bg-transparent"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-control border border-line bg-glass">
                      <PaneLogo target={target} size={28} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-bold text-ink">
                        {target.displayName}
                      </span>
                      <span className="block truncate">{target.subtitle}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <StatusBadge phase={phase} />
                      {taken
                        ? t('splitView.shown')
                        : (phase === 'Paused' || phase === 'Stopped') && t('splitView.willStart')}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

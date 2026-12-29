import { useCallback, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DesktopPane, type DesktopPaneHandle } from '@/components/DesktopPane';
import type { ConnectionState } from '@/components/viewers/types';
import { useWorkspaces } from '@/hooks/useApi';
import type { Workspace } from '@/types';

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
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;
const KEY_STEP = 0.05;
const clampRatio = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
const ZERO: Len = { f: 0, px: 0 };
const FULL: Len = { f: 1, px: 0 };
const add = (a: Len, b: Len, px = 0): Len => ({ f: a.f + b.f, px: a.px + b.px + px });
const scale = (a: Len, k: number): Len => ({ f: a.f * k, px: a.px * k });
const css = (l: Len) => `calc(${+(l.f * 100).toFixed(4)}% + ${+l.px.toFixed(4)}px)`;
const rectStyle = (r: Rect) => ({
  left: css(r.x),
  top: css(r.y),
  width: css(r.w),
  height: css(r.h),
});
const axis = (dir: 'row' | 'col') =>
  dir === 'row' ? (['x', 'w'] as const) : (['y', 'h'] as const);

// layout walks the tree in order, so surviving leaves keep their relative
// order across splits and closes: React never has to move them in the DOM.
function layout(
  node: PaneNode,
  rect: Rect,
  leaves: { leaf: LeafNode; rect: Rect }[],
  dividers: { split: SplitNode; rect: Rect }[],
) {
  if (node.type === 'leaf') {
    leaves.push({ leaf: node, rect });
    return;
  }
  dividers.push({ split: node, rect });
  const [pos, size] = axis(node.dir);
  const a = scale(rect[size], node.ratio);
  layout(node.a, { ...rect, [size]: a }, leaves, dividers);
  layout(
    node.b,
    {
      ...rect,
      [pos]: add(rect[pos], a, DIVIDER_PX),
      [size]: add(rect[size], scale(a, -1), -DIVIDER_PX),
    },
    leaves,
    dividers,
  );
}

// ---- Page ----

// Multi-desktop split view: 1 to 3 workspaces side by side, split
// horizontally or vertically per pane (Termius/Termix style), each divider
// draggable. Every pane keeps its own keyboard focus.
export function SplitViewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [root, setRoot] = useState<PaneNode>(() => newLeaf(search.get('ws')));

  const containerRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const handles = useRef(new Map<number, DesktopPaneHandle>());
  const [states, setStates] = useState<Record<number, ConnectionState>>({});
  const onHandle = useCallback((leafId: number, handle: DesktopPaneHandle | null) => {
    if (handle) handles.current.set(leafId, handle);
    else handles.current.delete(leafId);
  }, []);
  // Stable: DesktopPane reconnects when its onStateChange changes.
  const onState = useCallback(
    (leafId: number, state: ConnectionState) => setStates((s) => ({ ...s, [leafId]: state })),
    [],
  );

  const leaves: { leaf: LeafNode; rect: Rect }[] = [];
  const dividers: { split: SplitNode; rect: Rect }[] = [];
  layout(root, { x: ZERO, y: ZERO, w: FULL, h: FULL }, leaves, dividers);
  const canSplit = leaves.length < MAX_PANES;

  const onSplit = (leafId: number, dir: 'row' | 'col') =>
    setRoot((r) => (countLeaves(r) < MAX_PANES ? splitLeaf(r, leafId, dir) : r));
  const onClose = (leafId: number) => setRoot((r) => closeLeaf(r, leafId) ?? newLeaf());
  const onPick = (leafId: number, workspaceId: string | null) =>
    setRoot((r) => setLeafWorkspace(r, leafId, workspaceId));
  const onRatio = (splitId: number, ratio: number) =>
    setRoot((r) => setSplitRatio(r, splitId, ratio));

  return (
    <div className="flex h-screen flex-col bg-black">
      <header className="flex h-9 shrink-0 items-center justify-between bg-slate-900 px-3 text-sm text-slate-200">
        <button onClick={() => navigate('/')} className="text-blue-400 hover:text-blue-300">
          ← {t('connect.back')}
        </button>
        <span className="text-xs text-slate-400">{t('splitView.hint', { max: MAX_PANES })}</span>
      </header>
      <div ref={containerRef} className="relative min-h-0 flex-1">
        {/* The desktops capture Tab: every control comes before every pane
            in the DOM, and is stacked over them by z-index. */}
        {leaves.map(({ leaf, rect }, i) => (
          // Mouse events, not pointer ones: a tap keeps the toolbar shown.
          <div
            key={leaf.id}
            className="pointer-events-none absolute z-40"
            style={rectStyle(rect)}
            onMouseEnter={() => setHovered(leaf.id)}
            onMouseLeave={() => setHovered(null)}
          >
            <div
              role="group"
              aria-label={t('splitView.paneControls', { index: i + 1 })}
              data-toolbar={leaf.id}
              className={`pointer-events-auto absolute right-2 top-2 z-10 flex gap-1 rounded-md bg-slate-900/85 p-1 shadow transition-opacity focus-within:opacity-100 ${
                hovered === leaf.id ? 'opacity-100' : 'opacity-0'
              }`}
            >
              {canSplit && (
                <>
                  <ToolButton
                    title={t('splitView.splitRight')}
                    onClick={() => onSplit(leaf.id, 'row')}
                  >
                    ◫
                  </ToolButton>
                  <ToolButton
                    title={t('splitView.splitDown')}
                    onClick={() => onSplit(leaf.id, 'col')}
                  >
                    ⬒
                  </ToolButton>
                </>
              )}
              {leaf.workspaceId && (
                <ToolButton
                  title={t('splitView.changeWorkspace')}
                  onClick={() => onPick(leaf.id, null)}
                >
                  ⇄
                </ToolButton>
              )}
              <ToolButton title={t('splitView.closePane')} onClick={() => onClose(leaf.id)}>
                ✕
              </ToolButton>
            </div>
            {!leaf.workspaceId && <WorkspacePicker onPick={(id) => onPick(leaf.id, id)} />}
            {/* A pane does not reconnect by itself (a KasmVNC desktop goes
                to the last connection): the user asks for it. */}
            {leaf.workspaceId &&
              (states[leaf.id] === 'disconnected' || states[leaf.id] === 'failed') && (
                <div className="absolute inset-x-0 bottom-10 flex justify-center">
                  <button
                    onClick={() => handles.current.get(leaf.id)?.reconnect()}
                    className="pointer-events-auto rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    {t('app.retry')}
                  </button>
                </div>
              )}
          </div>
        ))}
        {dividers.map(({ split, rect }) => (
          <Divider
            key={split.id}
            split={split}
            rect={rect}
            containerRef={containerRef}
            onRatio={onRatio}
          />
        ))}
        {leaves.map(
          ({ leaf, rect }) =>
            leaf.workspaceId && (
              <Leaf
                key={leaf.id}
                leafId={leaf.id}
                workspaceId={leaf.workspaceId}
                style={rectStyle(rect)}
                onHandle={onHandle}
                onState={onState}
                onHover={setHovered}
              />
            ),
        )}
      </div>
    </div>
  );
}

function Divider({
  split,
  rect,
  containerRef,
  onRatio,
}: {
  split: SplitNode;
  rect: Rect;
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
      start: origin + rect[pos].f * total + rect[pos].px,
      length: rect[size].f * total + rect[size].px,
    };
    down.currentTarget.setPointerCapture(down.pointerId);
  };
  const onDividerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const ratio = ((horizontal ? e.clientX : e.clientY) - drag.start) / drag.length;
    onRatio(split.id, clampRatio(ratio));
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
    onRatio(split.id, clampRatio(split.ratio + (e.key === back ? -KEY_STEP : KEY_STEP)));
  };

  return (
    // A focusable separator is a widget (window splitter).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="separator"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-label={t('splitView.resize')}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(split.ratio * 100)}
      aria-valuemin={MIN_RATIO * 100}
      aria-valuemax={MAX_RATIO * 100}
      onKeyDown={onDividerKey}
      onPointerDown={onDividerDown}
      onPointerMove={onDividerMove}
      onPointerUp={onDividerUp}
      style={rectStyle({
        ...rect,
        [pos]: add(rect[pos], scale(rect[size], split.ratio)),
        [size]: { f: 0, px: DIVIDER_PX },
      })}
      className={`absolute z-10 touch-none bg-slate-700 outline-none transition-colors hover:bg-blue-500 focus-visible:bg-blue-500 focus-visible:ring-2 focus-visible:ring-blue-300 ${
        horizontal ? 'cursor-col-resize' : 'cursor-row-resize'
      }`}
    />
  );
}

function Leaf({
  leafId,
  workspaceId,
  style,
  onHandle,
  onState,
  onHover,
}: {
  leafId: number;
  workspaceId: string;
  style: React.CSSProperties;
  onHandle: (leafId: number, handle: DesktopPaneHandle | null) => void;
  onState: (leafId: number, state: ConnectionState) => void;
  onHover: (leafId: number | null) => void;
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
    <div
      className="absolute"
      style={style}
      data-pane={leafId}
      onMouseEnter={() => onHover(leafId)}
      onMouseLeave={() => onHover(null)}
    >
      <DesktopPane ref={ref} workspaceId={workspaceId} onStateChange={onStateChange} />
    </div>
  );
}

function ToolButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      title={title}
      aria-label={title}
      onClick={onClick}
      className="rounded px-1.5 py-0.5 text-sm text-slate-200 hover:bg-slate-700 hover:text-white"
    >
      {children}
    </button>
  );
}

// WorkspacePicker fills an empty pane: choose among running workspaces.
function WorkspacePicker({ onPick }: { onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const running = (workspaces.data?.data ?? []).filter((ws: Workspace) => ws.phase === 'Running');
  // The button that opened the picker is gone: focus would drop to body.
  const focusOnMount = useCallback((node: HTMLDivElement | null) => node?.focus(), []);

  return (
    <div
      ref={focusOnMount}
      role="group"
      aria-label={t('splitView.pickWorkspace')}
      tabIndex={-1}
      className="pointer-events-auto flex h-full flex-col items-center justify-center gap-3 bg-slate-950 p-4 text-sm text-slate-300 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
    >
      <p className="text-slate-400">{t('splitView.pickWorkspace')}</p>
      {workspaces.isPending && <p>{t('app.loading')}</p>}
      {workspaces.isSuccess && running.length === 0 && <p>{t('splitView.noRunning')}</p>}
      <div className="flex max-h-64 w-full max-w-xs flex-col gap-2 overflow-y-auto">
        {running.map((ws) => (
          <button
            key={ws.id}
            onClick={() => onPick(ws.id)}
            className="rounded-md border border-slate-700 px-3 py-2 text-left hover:border-blue-500 hover:bg-slate-900"
          >
            <span className="block font-medium text-white">{ws.displayName || ws.name}</span>
            <span className="block text-xs text-slate-400">{ws.templateRef}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

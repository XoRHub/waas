import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { LockMark } from '@/components/Icon';
import { isFirstInvalid } from '@/lib/invalid';
import { reducedMotion } from '@/lib/openWorkspace';

export interface PanelTab {
  id: string;
  label: string;
  /** Read-only tab (right absent but a value is stored): a lock on the tab,
   *  content rendered as the consumer passed it (disabled fields are the
   *  consumer's job). Dropped entirely under hideLocked. */
  locked?: boolean;
  /** Optional extra marker inside the tab button. */
  badge?: ReactNode;
  /** Count pill after the label (e.g. number of rows inside); nothing when 0. */
  count?: number;
  /** Holds a change not saved yet: a dot on the tab, until it is saved or
   *  undone. */
  changed?: boolean;
  content: ReactNode;
}

/**
 * The shared section/tab organizer of every settings-style surface: a
 * horizontal tab row and one panel per entry, instead of an endless
 * vertical form. For a page (new workspace, workspace settings, admin
 * template editor) or a VIEW selector inside a panel (KasmVNC
 * Essentials/Advanced/YAML).
 *
 * - Panels are MOUNTED but hidden: editor drafts (KeyValueEditor,
 *   ScheduleEditor) and native form validation survive tab switches.
 * - A required field left invalid in an inactive panel auto-activates
 *   its tab on submit — without this the browser aborts on an
 *   unfocusable hidden control and the form fails silently.
 * - Unauthorized tabs are simply ABSENT from `tabs` (the consumer
 *   filters via canOverrideField; admins pass everything). `locked`
 *   covers the in-between: no right but a stored value to show.
 * - Controlled (`active`+`onSelect`, e.g. to keep the section in the
 *   address) or uncontrolled. A controlled id that is not (or no longer)
 *   a visible entry is reported back through `onSelect(fallback)`, so
 *   the parent never computes from a section that is not the one shown.
 *
 * Nesting is supported (a tab whose content is another TabbedPanels);
 * keep tab ids distinct across levels — the invalid-capture walk stops
 * at the closest ancestor panel whose id belongs to THIS instance.
 */
export function TabbedPanels({
  tabs,
  active,
  onSelect,
  hideLocked,
  aside,
  asideFrom = 'lg',
  asideWide,
}: {
  tabs: PanelTab[];
  /** Controlled active tab id; leave unset for internal state. */
  active?: string;
  onSelect?: (id: string) => void;
  /** Policy switch: drop locked tabs instead of showing them read-only.
   *  Default false — stored state stays visible. */
  hideLocked?: boolean;
  /** What stands beside the panels, under them when narrow. */
  aside?: ReactNode;
  /** The width it stands beside from: later where the page has a side nav. */
  asideFrom?: 'lg' | 'xl';
  /** For an aside that is a picture of the page, from xl. */
  asideWide?: boolean;
}) {
  const { t } = useTranslation();
  const visible = hideLocked ? tabs.filter((tab) => !tab.locked) : tabs;
  const [internal, setInternal] = useState(visible[0]?.id ?? '');
  const current = active ?? internal;
  // Reconciliation: rights load async and tabs may disappear — an
  // active id no longer in the list falls back to the first tab.
  const effective = visible.some((tab) => tab.id === current) ? current : (visible[0]?.id ?? '');

  const select = (id: string) => {
    setInternal(id);
    onSelect?.(id);
  };

  // Controlled + fallback: tell the parent which entry is really shown.
  // Keyed on the pair alone — once per mismatch, whatever the identity
  // of the parent's callback.
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  });
  useEffect(() => {
    if (active !== undefined && effective !== '' && active !== effective) {
      onSelectRef.current?.(effective);
    }
  }, [active, effective]);

  // Entry <-> panel wiring (aria-controls / aria-labelledby).
  const uid = useId();
  const entryId = (id: string) => `${uid}-entry-${id}`;
  const panelId = (id: string) => `${uid}-panel-${id}`;

  // The tab row never wraps: it scrolls horizontally, with clickable
  // fade indicators when tabs overflow on either side. State updates are
  // equality-guarded so the every-render measurement can never loop.
  const rowRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const measureOverflow = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const left = row.scrollLeft > 1;
    const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  useEffect(measureOverflow);
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureOverflow);
    observer.observe(row);
    return () => observer.disconnect();
  }, [measureOverflow]);
  // Keep the active tab in view — the invalid-control jump or a
  // controlled switch may target a tab scrolled out of sight. Scrolls
  // the row ONLY: scrollIntoView would also move the page.
  useEffect(() => {
    const row = rowRef.current;
    const el = row?.querySelector<HTMLElement>(`[data-tab="${effective}"]`);
    if (!row || !el) return;
    const entry = el.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (entry.left < box.left) row.scrollLeft += entry.left - box.left;
    else if (entry.right > box.right) row.scrollLeft += entry.right - box.right;
  }, [effective]);

  const scrollRow = (direction: -1 | 1) =>
    rowRef.current?.scrollBy?.({
      left: direction * 160,
      behavior: reducedMotion() ? 'auto' : 'smooth',
    });

  const edgeIndicator = (side: 'left' | 'right') => (
    <button
      type="button"
      aria-label={t(side === 'left' ? 'tabs.scrollLeft' : 'tabs.scrollRight')}
      onClick={() => scrollRow(side === 'left' ? -1 : 1)}
      className={`focus-ring absolute inset-y-0 z-10 flex w-8 items-center text-muted ${
        side === 'left'
          ? 'left-0 justify-start bg-gradient-to-r'
          : 'right-0 justify-end bg-gradient-to-l'
      } from-surface via-surface/80 to-transparent`}
    >
      {side === 'left' ? '‹' : '›'}
    </button>
  );

  // Native validation vs hidden panels: activate the panel owning the
  // invalid control, unhiding it IMMEDIATELY (before React re-renders)
  // so the browser can focus it and show its bubble.
  const onInvalidCapture = (event: FormEvent) => {
    let el = event.target as HTMLElement | null;
    // A later one would take the panel away from the first.
    if (el && !isFirstInvalid(el)) return;
    while (el) {
      const panel = el.closest('[data-panel]');
      if (!(panel instanceof HTMLElement) || !panel.dataset.panel) return;
      if (visible.some((tab) => tab.id === panel.dataset.panel)) {
        if (panel.dataset.panel !== effective) {
          panel.hidden = false;
          select(panel.dataset.panel);
        }
        return;
      }
      // A nested TabbedPanels' panel: keep walking up to OUR level.
      el = panel.parentElement;
    }
  };

  if (visible.length === 0) return null;

  const activeTab = visible.find((tab) => tab.id === effective);
  // Admin pages never pass locked tabs, so the user's wording is the only
  // one it ever needs.
  const lock = <LockMark label={t('portal.runtime.locked')} />;
  const lockedNote = activeTab?.locked && (
    <span className="text-xs text-muted">
      <LockMark /> {t('portal.runtime.locked')}
    </span>
  );

  const panels = (
    <div onInvalidCapture={onInvalidCapture} className="flex flex-1 flex-col">
      {visible.map((tab) => (
        <div
          key={tab.id}
          id={panelId(tab.id)}
          role="group"
          aria-labelledby={entryId(tab.id)}
          data-panel={tab.id}
          hidden={tab.id !== effective}
          // Flex column so a panel can hand its free height to a child
          // (flex-1, e.g. the Workload YAML editor). Tailwind's preflight
          // `[hidden] { display: none !important }` keeps hidden ones hidden.
          className="flex flex-1 flex-col gap-4"
        >
          {tab.content}
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="relative">
        {overflow.left && edgeIndicator('left')}
        <div
          ref={rowRef}
          onScroll={measureOverflow}
          className="flex items-center gap-1 overflow-x-auto border-b border-line [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {visible.map((tab) => (
            <button
              key={tab.id}
              id={entryId(tab.id)}
              data-tab={tab.id}
              type="button"
              aria-current={tab.id === effective ? 'true' : undefined}
              aria-controls={panelId(tab.id)}
              onClick={() => select(tab.id)}
              className={`focus-ring flex shrink-0 items-center gap-1.5 border-b-3 px-3 py-2 text-sm font-semibold whitespace-nowrap pointer-coarse:min-h-11 focus-visible:-outline-offset-2 ${
                tab.id === effective
                  ? 'border-primary text-ink'
                  : `border-transparent text-muted hover:border-line-strong hover:text-ink ${
                      tab.locked ? 'bg-soft' : ''
                    }`
              }`}
            >
              {tab.label}
              {/* A real space: the accessible name reads "Label not allowed…". */}
              {tab.locked && <> {lock}</>}
              {tab.badge}
              {tab.count ? (
                <>
                  {/* A real space: the accessible name reads "Label 3". */}{' '}
                  <span className="rounded-chip bg-line px-1.5 text-xs text-ink">{tab.count}</span>
                </>
              ) : null}
              {tab.changed && (
                <>
                  {/* A real space: the accessible name reads "Label changed". */}{' '}
                  <span
                    role="img"
                    aria-label={t('tabs.changed')}
                    title={t('tabs.changed')}
                    className="size-2 shrink-0 rounded-xs bg-primary"
                  />
                </>
              )}
            </button>
          ))}
        </div>
        {overflow.right && edgeIndicator('right')}
      </div>
      {lockedNote}
      {aside ? (
        <div
          className={`grid grid-cols-1 gap-x-9 gap-y-8 ${
            asideWide
              ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,470px)]'
              : asideFrom === 'xl'
                ? 'xl:grid-cols-[minmax(0,1fr)_236px]'
                : 'lg:grid-cols-[minmax(0,1fr)_236px]'
          }`}
        >
          <div className="min-w-0">{panels}</div>
          {aside}
        </div>
      ) : (
        panels
      )}
    </div>
  );
}

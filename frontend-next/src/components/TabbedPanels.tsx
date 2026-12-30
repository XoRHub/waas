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

export interface PanelTab {
  id: string;
  label: string;
  /** Read-only tab (right absent but a value is stored): 🔒 on the tab,
   *  content rendered as the consumer passed it (disabled fields are the
   *  consumer's job). Dropped entirely under hideLocked. */
  locked?: boolean;
  /** Optional extra marker inside the tab button. */
  badge?: ReactNode;
  /** Sidebar heading the entry sits under; entries sharing a name are
   *  gathered (first appearance orders the groups), none = no heading. */
  group?: string;
  /** Sidebar count pill (e.g. number of rows inside); nothing when 0. */
  count?: number;
  content: ReactNode;
}

/**
 * The shared section/tab organizer of every settings-style dialog
 * (connection settings, workspace creation, admin template editor):
 * one grouped side navigation + one panel per entry, instead of an
 * endless vertical form. Same presentation for everybody: the
 * navigation shows even with a single entry; under `md` it collapses
 * into a <select>. `variant="inline"` is the horizontal tab row, for a
 * VIEW selector inside a panel (KasmVNC Essentials/Advanced/YAML) — a
 * sidebar inside a sidebar would be unreadable.
 *
 * - Panels are MOUNTED but hidden: editor drafts (KeyValueEditor,
 *   ScheduleEditor) and native form validation survive tab switches.
 * - A required field left invalid in an inactive panel auto-activates
 *   its tab on submit — without this the browser aborts on an
 *   unfocusable hidden control and the form fails silently.
 * - Unauthorized tabs are simply ABSENT from `tabs` (the consumer
 *   filters via canOverrideField; admins pass everything). `locked`
 *   covers the in-between: no right but a stored value to show.
 * - Controlled (`active`+`onSelect`, e.g. for a tab-dependent dialog
 *   footer) or uncontrolled. A controlled id that is not (or no longer)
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
  variant = 'sidebar',
}: {
  tabs: PanelTab[];
  /** Controlled active tab id; leave unset for internal state. */
  active?: string;
  onSelect?: (id: string) => void;
  /** Policy switch: drop locked tabs instead of showing them read-only.
   *  Default false — stored state stays visible. */
  hideLocked?: boolean;
  /** 'inline' = horizontal tab row (groups and counts are not shown). */
  variant?: 'sidebar' | 'inline';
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
  // (Inline variant only; in the sidebar the ref holds the entry list.)
  const rowRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const measureOverflow = useCallback(() => {
    const row = rowRef.current;
    if (!row || variant !== 'inline') return;
    const left = row.scrollLeft > 1;
    const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [variant]);
  useEffect(measureOverflow);
  useEffect(() => {
    const row = rowRef.current;
    if (variant !== 'inline' || !row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureOverflow);
    observer.observe(row);
    return () => observer.disconnect();
  }, [variant, measureOverflow]);
  // Keep the active tab in view — the invalid-control jump or a
  // controlled switch may target a tab scrolled out of sight. Scrolls
  // the row / the nav ONLY: scrollIntoView would also move the dialog
  // body.
  useEffect(() => {
    const row = rowRef.current;
    const el = row?.querySelector<HTMLElement>(`[data-tab="${effective}"]`);
    if (!row || !el) return;
    const entry = el.getBoundingClientRect();
    if (variant === 'inline') {
      const box = row.getBoundingClientRect();
      if (entry.left < box.left) row.scrollLeft += entry.left - box.left;
      else if (entry.right > box.right) row.scrollLeft += entry.right - box.right;
      return;
    }
    const nav = row.closest('nav');
    if (!nav) return;
    // Both edges are the nav's padding edges, so the heading keeps its
    // breathing room. An entry scrolled above is brought back aligned on
    // its group heading; the first group goes back to 0.
    const box = nav.getBoundingClientRect();
    const style = getComputedStyle(nav);
    const topEdge = box.top + (parseFloat(style.paddingTop) || 0);
    const bottomEdge = box.bottom - (parseFloat(style.paddingBottom) || 0);
    if (entry.top < topEdge) {
      const group = el.parentElement;
      const heading = group?.querySelector('[data-group-heading]') ?? el;
      nav.scrollTop =
        group === row.firstElementChild
          ? 0
          : nav.scrollTop + heading.getBoundingClientRect().top - topEdge;
    } else if (entry.bottom > bottomEdge) {
      nav.scrollTop += entry.bottom - bottomEdge;
    }
  }, [effective, variant]);

  const scrollRow = (direction: -1 | 1) =>
    rowRef.current?.scrollBy?.({ left: direction * 160, behavior: 'smooth' });

  const edgeIndicator = (side: 'left' | 'right') => (
    <button
      type="button"
      aria-label={t(side === 'left' ? 'tabs.scrollLeft' : 'tabs.scrollRight')}
      onClick={() => scrollRow(side === 'left' ? -1 : 1)}
      className={`absolute inset-y-0 z-10 flex w-8 items-center text-slate-500 dark:text-slate-300 ${
        side === 'left'
          ? 'left-0 justify-start bg-gradient-to-r'
          : 'right-0 justify-end bg-gradient-to-l'
      } from-white via-white/80 to-transparent dark:from-slate-800 dark:via-slate-800/80`}
    >
      {side === 'left' ? '‹' : '›'}
    </button>
  );

  // Native validation vs hidden panels: activate the panel owning the
  // invalid control, unhiding it IMMEDIATELY (before React re-renders)
  // so the browser can focus it and show its bubble.
  const onInvalidCapture = (event: FormEvent) => {
    let el = event.target as HTMLElement | null;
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

  if (variant === 'inline') {
    return (
      <div className="space-y-4">
        <div className="relative">
          {overflow.left && edgeIndicator('left')}
          <div
            ref={rowRef}
            onScroll={measureOverflow}
            className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-700 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
                className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-md border-x border-t px-3 py-1.5 text-sm font-medium ${
                  tab.id === effective
                    ? 'border-slate-200 bg-white text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
                {tab.locked && (
                  // Admin dialogs never pass locked tabs, so the user-dialog
                  // wording is the only one this title ever needs.
                  <span className="text-[11px]" title={t('portal.runtime.locked')}>
                    🔒
                  </span>
                )}
                {tab.badge}
              </button>
            ))}
          </div>
          {overflow.right && edgeIndicator('right')}
        </div>
        {panels}
      </div>
    );
  }

  const groups: { name?: string; tabs: PanelTab[] }[] = [];
  for (const tab of visible) {
    const group = groups.find((g) => g.name === tab.group);
    if (group) group.tabs.push(tab);
    else groups.push({ name: tab.group, tabs: [tab] });
  }
  const activeTab = visible.find((tab) => tab.id === effective);
  const options = (group: { tabs: PanelTab[] }) =>
    group.tabs.map((tab) => (
      <option key={tab.id} value={tab.id}>
        {/* Reads like the desktop entry: the lock and its reason. */}
        {tab.locked ? `🔒 ${tab.label} — ${t('portal.runtime.locked')}` : tab.label}
      </option>
    ));

  return (
    // data-sidenav: a tall Dialog bleeds the navigation to its edges.
    // The 1fr row lets the panel scroll alone once the parent fixes a
    // height, and simply grows with its content otherwise.
    <div
      data-sidenav
      className="grid min-h-64 flex-1 grid-rows-[auto_minmax(0,1fr)] border-t border-slate-200 dark:border-slate-700 md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]"
    >
      <div className="border-b border-slate-200 p-3 dark:border-slate-700 md:hidden">
        <select
          aria-label={t('tabs.section')}
          value={effective}
          onChange={(event) => select(event.target.value)}
          className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
        >
          {groups.map((group) =>
            group.name ? (
              <optgroup key={group.name} label={group.name}>
                {options(group)}
              </optgroup>
            ) : (
              options(group)
            ),
          )}
        </select>
      </div>
      <nav
        aria-label={t('tabs.sections')}
        className="hidden min-h-0 overflow-y-auto border-r border-slate-200 p-3 dark:border-slate-700 md:block"
      >
        <div ref={rowRef} className="space-y-4">
          {groups.map((group) => (
            <div key={group.name ?? ''} className="space-y-1">
              {group.name && (
                <p
                  data-group-heading
                  className="px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500"
                >
                  {group.name}
                </p>
              )}
              {group.tabs.map((tab) => (
                <button
                  key={tab.id}
                  id={entryId(tab.id)}
                  data-tab={tab.id}
                  type="button"
                  aria-current={tab.id === effective ? 'true' : undefined}
                  aria-controls={panelId(tab.id)}
                  onClick={() => select(tab.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
                    tab.id === effective
                      ? 'bg-blue-50 font-medium text-blue-600 dark:bg-blue-900/30 dark:text-blue-400'
                      : `hover:bg-slate-100 dark:hover:bg-slate-700/50 ${
                          tab.locked
                            ? 'text-slate-400 dark:text-slate-500'
                            : 'text-slate-600 dark:text-slate-300'
                        }`
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.locked || tab.badge || tab.count ? (
                    <>
                      {/* A real space: the accessible name reads "Label 3". */}{' '}
                      <span className="flex items-center gap-1">
                        {tab.locked && (
                          <span
                            role="img"
                            className="text-[11px]"
                            aria-label={t('portal.runtime.locked')}
                            title={t('portal.runtime.locked')}
                          >
                            🔒
                          </span>
                        )}
                        {tab.badge}
                        {tab.count ? (
                          <span className="rounded-full bg-slate-200 px-1.5 text-xs text-slate-700 dark:bg-slate-600 dark:text-slate-100">
                            {tab.count}
                          </span>
                        ) : null}
                      </span>
                    </>
                  ) : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto px-6 py-4">
        <div className="flex flex-wrap items-baseline gap-2">
          {/* A group named like its only entry ("General / General") would
              just stutter: the heading in the navigation is enough. */}
          {activeTab?.group && activeTab.group.toLowerCase() !== activeTab.label.toLowerCase() && (
            <>
              <span className="text-xs uppercase tracking-wide text-slate-400 dark:text-slate-500">
                {activeTab.group}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                /
              </span>
            </>
          )}
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            {activeTab?.label}
          </h3>
          {activeTab?.locked && (
            <span className="text-xs text-slate-400 dark:text-slate-500">
              🔒 {t('portal.runtime.locked')}
            </span>
          )}
        </div>
        {panels}
      </div>
    </div>
  );
}

// @vitest-environment jsdom
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { TabbedPanels, type PanelTab } from './TabbedPanels';

const twoTabs: PanelTab[] = [
  { id: 'a', label: 'Alpha', content: <p>alpha content</p> },
  { id: 'b', label: 'Beta', content: <input aria-label="beta-input" /> },
];

const grouped: PanelTab[] = [
  { id: 'a', label: 'Alpha', group: 'One', content: <p>alpha content</p> },
  { id: 'b', label: 'Beta', group: 'Two', content: <input aria-label="beta-input" /> },
  // Same group as Alpha, declared later: gathered under "One".
  { id: 'c', label: 'Gamma', group: 'One', content: <p>gamma content</p> },
];

const nav = () => screen.getByRole('navigation', { name: 'Sections' });
const entries = () =>
  within(nav())
    .getAllByRole('button')
    .map((button) => button.textContent);

// Behaviours both variants share run against each of them.
describe.each(['sidebar', 'inline'] as const)('TabbedPanels (%s)', (variant) => {
  it('switches panels, keeping inactive ones mounted but hidden', async () => {
    renderWithProviders(<TabbedPanels variant={variant} tabs={twoTabs} />);

    expect(screen.getByText('alpha content')).toBeVisible();
    // Mounted-but-hidden: drafts and validation state must survive.
    const beta = screen.getByLabelText('beta-input');
    expect(beta).not.toBeVisible();

    // A hidden control cannot take focus (jsdom 30 enforces it, as browsers
    // do): type while Beta is shown, then check the draft survives hiding.
    await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(screen.getByText('alpha content')).not.toBeVisible();
    await userEvent.type(beta, 'draft');
    await userEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(screen.getByText('alpha content')).toBeVisible();
    expect(beta).not.toBeVisible();
    expect(beta).toHaveValue('draft');
  });

  it('marks locked tabs, content still readable, and drops them under hideLocked', async () => {
    const tabs: PanelTab[] = [
      ...twoTabs,
      { id: 'c', label: 'Gamma', locked: true, content: <p>gamma</p> },
    ];
    const { unmount } = renderWithProviders(<TabbedPanels variant={variant} tabs={tabs} />);
    const locked = screen.getByRole('button', { name: /Gamma/ });
    expect(locked.textContent).toContain('🔒');
    await userEvent.click(locked);
    expect(screen.getByText('gamma')).toBeVisible();
    unmount();

    renderWithProviders(<TabbedPanels variant={variant} tabs={tabs} hideLocked />);
    expect(screen.queryByRole('button', { name: /Gamma/ })).toBeNull();
    expect(screen.queryByText('gamma')).toBeNull();
  });

  it('falls back to the first tab when the active one disappears', async () => {
    // Same shape as rights loading async: the tab list shrinks in place.
    function Harness() {
      const [all, setAll] = useState(true);
      return (
        <>
          <TabbedPanels variant={variant} tabs={all ? twoTabs : [twoTabs[0]]} />
          <button type="button" onClick={() => setAll(false)}>
            shrink
          </button>
        </>
      );
    }
    renderWithProviders(<Harness />);

    await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(screen.getByLabelText('beta-input')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'shrink' }));
    expect(screen.getByText('alpha content')).toBeVisible();
    // An absent tab leaves neither an entry nor a panel behind.
    expect(screen.queryByRole('button', { name: 'Beta' })).toBeNull();
    expect(screen.queryByLabelText('beta-input')).toBeNull();
  });

  it('supports controlled mode', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <TabbedPanels variant={variant} tabs={twoTabs} active="b" onSelect={onSelect} />,
    );

    expect(screen.getByLabelText('beta-input')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(onSelect).toHaveBeenCalledWith('a');
    // Controlled: the parent did not follow, the panel stays.
    expect(screen.getByLabelText('beta-input')).toBeVisible();
  });

  it('activates the panel owning an invalid control on submit', () => {
    renderWithProviders(
      <form>
        <TabbedPanels
          variant={variant}
          tabs={[
            twoTabs[0],
            {
              id: 'req',
              label: 'Required',
              content: <input aria-label="req-input" required />,
            },
          ]}
        />
      </form>,
    );
    expect(screen.getByText('alpha content')).toBeVisible();

    // What the browser does on submit with an invalid hidden control.
    fireEvent.invalid(screen.getByLabelText('req-input'));
    expect(screen.getByLabelText('req-input')).toBeVisible();
    expect(screen.getByText('alpha content')).not.toBeVisible();
  });

  it('renders nothing without any tab', () => {
    const { container } = renderWithProviders(<TabbedPanels variant={variant} tabs={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('TabbedPanels — inline row', () => {
  it('marks the active tab with aria-current', async () => {
    renderWithProviders(<TabbedPanels variant="inline" tabs={twoTabs} />);
    const alpha = screen.getByRole('button', { name: 'Alpha' });
    const beta = screen.getByRole('button', { name: 'Beta' });
    expect(alpha).toHaveAttribute('aria-current', 'true');
    await userEvent.click(beta);
    expect(beta).toHaveAttribute('aria-current', 'true');
    expect(alpha).not.toHaveAttribute('aria-current');
  });

  it('shows clickable overflow indicators when the single-line row scrolls', () => {
    renderWithProviders(<TabbedPanels variant="inline" tabs={twoTabs} />);
    const row = screen.getByRole('button', { name: 'Alpha' }).parentElement as HTMLElement;
    row.scrollBy = vi.fn();

    // No layout in jsdom: simulate a row wider than its viewport.
    Object.defineProperty(row, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(row, 'clientWidth', { value: 200, configurable: true });
    fireEvent.scroll(row);

    // At the far left only the right indicator shows; clicking it scrolls.
    expect(screen.queryByRole('button', { name: 'More tabs to the left' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More tabs to the right' }));
    expect(row.scrollBy).toHaveBeenCalledWith({ left: 160, behavior: 'smooth' });

    // Scrolled into the middle: both sides overflow.
    Object.defineProperty(row, 'scrollLeft', { value: 100, configurable: true });
    fireEvent.scroll(row);
    expect(screen.getByRole('button', { name: 'More tabs to the left' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More tabs to the right' })).toBeInTheDocument();
  });

  it('scrolls the row horizontally (never scrollIntoView) to reveal the active tab', async () => {
    renderWithProviders(<TabbedPanels variant="inline" tabs={twoTabs} />);
    const row = screen.getByRole('button', { name: 'Alpha' }).parentElement as HTMLElement;
    Object.defineProperty(row, 'scrollLeft', { value: 0, writable: true });
    row.getBoundingClientRect = () => ({ left: 0, right: 200 }) as DOMRect;
    screen.getByRole('button', { name: 'Beta' }).getBoundingClientRect = () =>
      ({ left: 250, right: 350 }) as DOMRect;
    await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(row.scrollLeft).toBe(150);
  });

  it('has no side navigation, section select nor breadcrumb', () => {
    renderWithProviders(<TabbedPanels variant="inline" tabs={grouped} />);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByText('One')).toBeNull();
  });
});

describe('TabbedPanels — sidebar', () => {
  it('is the default: entries gathered under their group, in first-appearance order', () => {
    renderWithProviders(<TabbedPanels tabs={grouped} />);

    expect(entries()).toEqual(['Alpha', 'Gamma', 'Beta']);
    const headings = within(nav())
      .getAllByText(/^(One|Two)$/)
      .map((heading) => heading.textContent);
    expect(headings).toEqual(['One', 'Two']);
    // No overflow arrows: that is the inline row's business.
    expect(screen.queryByRole('button', { name: /More tabs/ })).toBeNull();
  });

  it('starts the nav at scrollTop 0 and never scrollIntoView-es (it would scroll the dialog body)', async () => {
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      renderWithProviders(<TabbedPanels tabs={grouped} />);
      expect(nav().scrollTop).toBe(0);
      await userEvent.click(screen.getByRole('button', { name: 'Gamma' }));
      expect(nav().scrollTop).toBe(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  describe('keeps the active entry in view by scrolling the nav alone', () => {
    // jsdom has no layout: fake the geometry. The nav spans 100..300 with
    // 12px of padding, so entries must sit within 112..288.
    const stub = (el: Element, top: number, bottom: number) => {
      el.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 0 }) as DOMRect;
    };
    const setup = (scrollTop: number) => {
      renderWithProviders(<TabbedPanels tabs={grouped} />);
      const el = nav();
      el.style.padding = '12px';
      Object.defineProperty(el, 'scrollTop', { value: scrollTop, writable: true });
      stub(el, 100, 300);
      return el;
    };

    it('leaves an already visible entry alone', async () => {
      const el = setup(50);
      stub(screen.getByRole('button', { name: 'Beta' }), 150, 180);
      await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
      expect(el.scrollTop).toBe(50);
    });

    it('scrolls down just enough to clear the bottom padding', async () => {
      const el = setup(0);
      stub(screen.getByRole('button', { name: 'Beta' }), 280, 310);
      await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
      expect(el.scrollTop).toBe(22);
    });

    it('scrolls up aligned on the group heading, below the top padding', async () => {
      const el = setup(200);
      stub(within(el).getByText('Two'), 60, 80);
      stub(screen.getByRole('button', { name: 'Beta' }), 90, 120);
      await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
      expect(el.scrollTop).toBe(148);
    });

    it('goes back to 0 for the first group', async () => {
      const el = setup(200);
      stub(screen.getByRole('button', { name: 'Beta' }), 150, 180);
      await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
      stub(screen.getByRole('button', { name: 'Alpha' }), 20, 50);
      await userEvent.click(screen.getByRole('button', { name: 'Alpha' }));
      expect(el.scrollTop).toBe(0);
    });
  });

  it('lists ungrouped entries under no heading', () => {
    renderWithProviders(
      <TabbedPanels
        tabs={[{ id: 'x', label: 'Loose', content: <p>loose</p> }, ...grouped.slice(0, 1)]}
      />,
    );
    expect(entries()).toEqual(['Loose', 'Alpha']);
    expect(nav().querySelectorAll('p')).toHaveLength(1);
    // The breadcrumb names the section alone.
    expect(screen.getByRole('heading', { name: 'Loose' }).parentElement?.textContent).toBe('Loose');
  });

  it('highlights the active entry (aria-current) and names it in the breadcrumb', async () => {
    renderWithProviders(<TabbedPanels tabs={grouped} />);

    const alpha = screen.getByRole('button', { name: 'Alpha' });
    const beta = screen.getByRole('button', { name: 'Beta' });
    expect(alpha).toHaveAttribute('aria-current', 'true');
    expect(alpha.className).toContain('bg-blue-50');
    expect(beta).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { name: 'Alpha' }).parentElement?.textContent).toBe(
      'One/Alpha',
    );

    await userEvent.click(beta);
    expect(beta).toHaveAttribute('aria-current', 'true');
    expect(alpha).not.toHaveAttribute('aria-current');
    expect(alpha.className).not.toContain('bg-blue-50');
    expect(screen.getByRole('heading', { name: 'Beta' }).parentElement?.textContent).toBe(
      'Two/Beta',
    );
  });

  it('greys a locked entry and explains the lock in its accessible name', async () => {
    renderWithProviders(
      <TabbedPanels
        tabs={[
          ...twoTabs,
          { id: 'c', label: 'Gamma', locked: true, content: <input aria-label="gamma-input" /> },
        ]}
      />,
    );
    const locked = screen.getByRole('button', { name: /^Gamma/ });
    expect(locked).toHaveAccessibleName('Gamma not allowed by this template or your policy');
    expect(locked.className).toContain('text-slate-400');
    expect(screen.getByRole('button', { name: 'Alpha' }).className).not.toContain('text-slate-400');

    // Still navigable: its content is shown as the consumer passed it.
    await userEvent.click(locked);
    expect(screen.getByLabelText('gamma-input')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Gamma' }).parentElement?.textContent).toContain(
      '🔒',
    );
  });

  it('drops a group whose every entry is hidden or absent', () => {
    const tabs: PanelTab[] = [
      grouped[0],
      { id: 'l', label: 'Locked', group: 'Two', locked: true, content: <p>locked</p> },
    ];
    const { unmount } = renderWithProviders(<TabbedPanels tabs={tabs} />);
    expect(within(nav()).getByText('Two')).toBeInTheDocument();
    unmount();

    renderWithProviders(<TabbedPanels tabs={tabs} hideLocked />);
    expect(entries()).toEqual(['Alpha']);
    expect(within(nav()).queryByText('Two')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Two' })).toBeNull();
  });

  it('still shows the navigation with a single visible entry', () => {
    renderWithProviders(<TabbedPanels tabs={grouped.slice(0, 1)} />);
    expect(entries()).toEqual(['Alpha']);
    expect(within(nav()).getByText('One')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Section' })).toHaveValue('a');
    expect(screen.getByText('alpha content')).toBeVisible();
  });

  it('shows the count pill and the badge after the label, nothing for a zero count', () => {
    renderWithProviders(
      <TabbedPanels
        tabs={[
          { id: 'a', label: 'Alpha', count: 3, badge: <span>●</span>, content: <p>a</p> },
          { id: 'b', label: 'Beta', count: 0, content: <p>b</p> },
          { id: 'c', label: 'Gamma', badge: <span>●</span>, content: <p>c</p> },
        ]}
      />,
    );
    expect(entries()).toEqual(['Alpha ●3', 'Beta', 'Gamma ●']);
    // The label leads the accessible name: /^Alpha/ style queries hold.
    expect(screen.getByRole('button', { name: /^Alpha/ })).toBeInTheDocument();
    expect(screen.getByText('3').className).toContain('rounded-full');
  });

  it('offers the same sections as a labelled <select> with one optgroup per group', async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <TabbedPanels
        onSelect={onSelect}
        tabs={[
          { id: 'x', label: 'Loose', content: <p>loose</p> },
          ...grouped,
          { id: 'l', label: 'Locked', group: 'Two', locked: true, content: <p>locked</p> },
        ]}
      />,
    );
    const select = screen.getByRole('combobox', { name: 'Section' });
    expect(select).toHaveValue('x');
    expect(
      within(select)
        .getAllByRole('group')
        .map((group) => [
          group.getAttribute('label'),
          within(group)
            .getAllByRole('option')
            .map((option) => option.textContent),
        ]),
    ).toEqual([
      ['One', ['Alpha', 'Gamma']],
      ['Two', ['Beta', '🔒 Locked — not allowed by this template or your policy']],
    ]);
    // The ungrouped entry sits outside any optgroup.
    expect(screen.getByRole('option', { name: 'Loose' }).parentElement).toBe(select);

    // Selecting changes the panel, exactly like a click on the entry.
    await userEvent.selectOptions(select, 'b');
    expect(onSelect).toHaveBeenCalledWith('b');
    expect(screen.getByLabelText('beta-input')).toBeVisible();
    expect(screen.getByText('loose')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Beta' })).toHaveAttribute('aria-current', 'true');

    // And the other way round: the select follows the navigation.
    await userEvent.click(screen.getByRole('button', { name: 'Gamma' }));
    expect(select).toHaveValue('c');
  });

  it('follows a controlled active id, falling back when it is not a visible entry', () => {
    const { rerender } = renderWithProviders(<TabbedPanels tabs={grouped} active="c" />);
    expect(screen.getByText('gamma content')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Gamma' })).toHaveAttribute('aria-current', 'true');

    rerender(<TabbedPanels tabs={grouped} active="gone" />);
    expect(screen.getByText('alpha content')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Alpha' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('combobox', { name: 'Section' })).toHaveValue('a');
  });

  it('reports the fallback to a controlling parent whose active entry disappears, once', async () => {
    // Without this the parent keeps computing (footer, guards) from an
    // id that is no longer the section shown.
    const onSelect = vi.fn();
    function Harness() {
      const [active, setActive] = useState('b');
      const [all, setAll] = useState(true);
      return (
        <>
          <TabbedPanels
            tabs={all ? grouped : [grouped[0], grouped[2]]}
            active={active}
            onSelect={(id) => {
              onSelect(id);
              setActive(id);
            }}
          />
          <button type="button" onClick={() => setAll(false)}>
            shrink
          </button>
          <output>{active}</output>
        </>
      );
    }
    renderWithProviders(<Harness />);
    expect(onSelect).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'shrink' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('a');
    expect(screen.getByRole('status')).toHaveTextContent('a');
    expect(screen.getByText('alpha content')).toBeVisible();
  });

  it('wires each entry to its panel, the panel named after its entry', () => {
    renderWithProviders(<TabbedPanels tabs={grouped} />);
    const alpha = screen.getByRole('button', { name: 'Alpha' });
    const panel = screen.getByRole('group', { name: 'Alpha' });
    expect(alpha).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toContainElement(screen.getByText('alpha content'));
  });

  it('drops the group from the breadcrumb when it only repeats the entry label', () => {
    renderWithProviders(
      <TabbedPanels tabs={[{ id: 'g', label: 'General', group: 'general', content: <p>g</p> }]} />,
    );
    // Still a heading in the navigation.
    expect(within(nav()).getByText('general')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'General' }).parentElement?.textContent).toBe(
      'General',
    );
  });

  it('activates the entry owning an invalid control in another group', () => {
    renderWithProviders(
      <form>
        <TabbedPanels
          tabs={[
            ...grouped,
            {
              id: 'req',
              label: 'Required',
              group: 'Three',
              content: <input aria-label="req-input" required />,
            },
          ]}
        />
      </form>,
    );
    fireEvent.invalid(screen.getByLabelText('req-input'));
    expect(screen.getByLabelText('req-input')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Required' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('heading', { name: 'Required' }).parentElement?.textContent).toBe(
      'Three/Required',
    );
  });

  it('walks up from a nested inline TabbedPanels: both levels reveal the invalid control', () => {
    renderWithProviders(
      <form>
        <TabbedPanels
          tabs={[
            grouped[0],
            {
              id: 'outer',
              label: 'Outer',
              group: 'Two',
              content: (
                <TabbedPanels
                  variant="inline"
                  tabs={[
                    { id: 'inner-a', label: 'Inner A', content: <p>inner a</p> },
                    {
                      id: 'inner-b',
                      label: 'Inner B',
                      content: <input aria-label="nested-input" required />,
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </form>,
    );
    const nested = screen.getByLabelText('nested-input');
    expect(nested).not.toBeVisible();

    fireEvent.invalid(nested);
    expect(nested).toBeVisible();
    expect(screen.getByText('inner a')).not.toBeVisible();
    expect(screen.getByText('alpha content')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Outer' })).toHaveAttribute('aria-current', 'true');
    // One navigation only: the nested level stays a plain tab row.
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });
});

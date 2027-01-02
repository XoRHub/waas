// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { TabbedPanels, type PanelTab } from './TabbedPanels';

const twoTabs: PanelTab[] = [
  { id: 'a', label: 'Alpha', content: <p>alpha content</p> },
  { id: 'b', label: 'Beta', content: <input aria-label="beta-input" /> },
];

describe('TabbedPanels', () => {
  it('switches panels, keeping inactive ones mounted but hidden', async () => {
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);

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
    const { unmount } = renderWithProviders(<TabbedPanels tabs={tabs} />);
    const locked = screen.getByRole('button', { name: /Gamma/ });
    expect(
      within(locked).getByRole('img', { name: 'not allowed by this template or your policy' }),
    ).toBeInTheDocument();
    await userEvent.click(locked);
    expect(screen.getByText('gamma')).toBeVisible();
    unmount();

    renderWithProviders(<TabbedPanels tabs={tabs} hideLocked />);
    expect(screen.queryByRole('button', { name: /Gamma/ })).toBeNull();
    expect(screen.queryByText('gamma')).toBeNull();
  });

  it('falls back to the first tab when the active one disappears', async () => {
    // Same shape as rights loading async: the tab list shrinks in place.
    function Harness() {
      const [all, setAll] = useState(true);
      return (
        <>
          <TabbedPanels tabs={all ? twoTabs : [twoTabs[0]]} />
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
    renderWithProviders(<TabbedPanels tabs={twoTabs} active="b" onSelect={onSelect} />);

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
    const { container } = renderWithProviders(<TabbedPanels tabs={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('TabbedPanels — tab row', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('marks the active tab with aria-current', async () => {
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);
    const alpha = screen.getByRole('button', { name: 'Alpha' });
    const beta = screen.getByRole('button', { name: 'Beta' });
    expect(alpha).toHaveAttribute('aria-current', 'true');
    await userEvent.click(beta);
    expect(beta).toHaveAttribute('aria-current', 'true');
    expect(alpha).not.toHaveAttribute('aria-current');
  });

  it('shows clickable overflow indicators when the single-line row scrolls', () => {
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);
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

  it('jumps instead of gliding under prefers-reduced-motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);
    const row = screen.getByRole('button', { name: 'Alpha' }).parentElement as HTMLElement;
    row.scrollBy = vi.fn();
    Object.defineProperty(row, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(row, 'clientWidth', { value: 200, configurable: true });
    fireEvent.scroll(row);
    fireEvent.click(screen.getByRole('button', { name: 'More tabs to the right' }));
    expect(row.scrollBy).toHaveBeenCalledWith({ left: 160, behavior: 'auto' });
  });

  it('scrolls the row horizontally (never scrollIntoView) to reveal the active tab', async () => {
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);
    const row = screen.getByRole('button', { name: 'Alpha' }).parentElement as HTMLElement;
    Object.defineProperty(row, 'scrollLeft', { value: 0, writable: true });
    row.getBoundingClientRect = () => ({ left: 0, right: 200 }) as DOMRect;
    screen.getByRole('button', { name: 'Beta' }).getBoundingClientRect = () =>
      ({ left: 250, right: 350 }) as DOMRect;
    await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(row.scrollLeft).toBe(150);
  });

  it('shows the count and the badge after the label, nothing for a zero count', () => {
    renderWithProviders(
      <TabbedPanels
        tabs={[
          { id: 'a', label: 'Alpha', count: 3, badge: <span> ●</span>, content: <p>a</p> },
          { id: 'b', label: 'Beta', count: 0, content: <p>b</p> },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: /^Alpha/ })).toHaveTextContent('Alpha ● 3');
    expect(screen.getByRole('button', { name: 'Beta' })).toHaveTextContent(/^Beta$/);
  });

  it('marks a tab holding a change not saved yet, in words too', () => {
    renderWithProviders(
      <TabbedPanels
        tabs={[
          { id: 'a', label: 'Alpha', changed: true, content: <p>a</p> },
          { id: 'b', label: 'Beta', changed: false, content: <p>b</p> },
        ]}
      />,
    );
    const alpha = screen.getByRole('button', { name: 'Alpha changed' });
    expect(within(alpha).getByRole('img', { name: 'changed' })).toHaveClass('bg-primary');
    expect(within(screen.getByRole('button', { name: 'Beta' })).queryByRole('img')).toBeNull();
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
            tabs={all ? twoTabs : [twoTabs[0]]}
            active={active}
            onSelect={(id) => {
              onSelect(id);
              setActive(id);
            }}
          />
          <button type="button" onClick={() => setAll(false)}>
            shrink
          </button>
        </>
      );
    }
    renderWithProviders(<Harness />);
    expect(onSelect).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'shrink' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('wires each entry to its panel, the panel named after its entry', () => {
    renderWithProviders(<TabbedPanels tabs={twoTabs} />);
    const alpha = screen.getByRole('button', { name: 'Alpha' });
    const panel = screen.getByRole('group', { name: 'Alpha' });
    expect(alpha).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toContainElement(screen.getByText('alpha content'));
  });

  it('walks up from a nested TabbedPanels: both levels reveal the invalid control', () => {
    renderWithProviders(
      <form>
        <TabbedPanels
          tabs={[
            twoTabs[0],
            {
              id: 'outer',
              label: 'Outer',
              content: (
                <TabbedPanels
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
  });

  it('reveals the panel of the first invalid field, whatever the later ones', () => {
    renderWithProviders(
      <form>
        <TabbedPanels
          tabs={['a', 'b'].map((id) => ({
            id,
            label: id,
            content: <input aria-label={`${id}-input`} required />,
          }))}
        />
      </form>,
    );
    fireEvent.invalid(screen.getByLabelText('a-input'));
    fireEvent.invalid(screen.getByLabelText('b-input'));
    expect(screen.getByLabelText('a-input')).toBeVisible();
    expect(screen.getByLabelText('b-input')).not.toBeVisible();
  });
});

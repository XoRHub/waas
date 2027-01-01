// @vitest-environment jsdom
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { ConnectionState } from '@/components/viewers/types';
import { SplitViewPage } from './SplitViewPage';

const workspaces = (phases: Record<string, string> = {}) =>
  ['w1', 'w2', 'w3', 'w4'].map((id) => ({
    id,
    name: id,
    templateRef: 'xfce',
    phase: phases[id] ?? 'Running',
    paused: phases[id] === 'Paused',
  }));
const apiMock = createApiMock({ '/api/v1/workspaces': workspaces() });
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// Each mount of a pane is a new desktop session.
const mounts = vi.hoisted(() => [] as string[]);
const reports = vi.hoisted(() => new Map<string, (state: ConnectionState) => void>());
const reconnects = vi.hoisted(() => [] as string[]);
vi.mock('@/components/DesktopPane', () => ({
  DesktopPane: ({
    workspaceId,
    onStateChange,
    ref,
  }: {
    workspaceId: string;
    onStateChange: (state: ConnectionState) => void;
    ref: Ref<unknown>;
  }) => {
    const desktop = useRef<HTMLDivElement>(null);
    useEffect(() => {
      mounts.push(workspaceId);
    }, [workspaceId]);
    useEffect(() => {
      reports.set(workspaceId, onStateChange);
    }, [workspaceId, onStateChange]);
    useImperativeHandle(ref, () => ({
      reconnect: () => reconnects.push(workspaceId),
      focusDesktop: () => desktop.current?.focus(),
    }));
    return <div ref={desktop} tabIndex={-1} data-testid={workspaceId} />;
  },
}));

beforeEach(() => {
  mounts.length = 0;
  reconnects.length = 0;
  window.history.replaceState(null, '', '/');
  // Wide enough for the ratio bounds to come before the pixel ones.
  window.innerWidth = 4006;
  window.innerHeight = 3006;
});

const paneOf = (ws: string) => screen.getByTestId(ws).parentElement as HTMLElement;
const toolbarOf = (ws: string) =>
  document.querySelector<HTMLElement>(`[data-toolbar="${paneOf(ws).dataset.pane}"]`)!;

// A moved node shows up as removed then added: recording removals catches
// both remounts and DOM reordering (either one reloads an iframe).
function watchRemovals() {
  const removed: Node[] = [];
  const collect = (records: MutationRecord[]) => {
    for (const r of records) removed.push(...r.removedNodes);
  };
  const observer = new MutationObserver(collect);
  observer.observe(document.body, { childList: true, subtree: true });
  return (survivors: Element[]) => {
    collect(observer.takeRecords());
    return survivors.filter((el) => removed.some((node) => node.contains(el)));
  };
}

async function split(from: string | null, dir: 'Split right' | 'Split down', into: string) {
  const user = userEvent.setup();
  const scope = from ? within(toolbarOf(from)) : screen;
  await user.click(scope.getByTitle(dir));
  await user.click(await screen.findByRole('button', { name: new RegExp(`^${into}`) }));
}

async function start() {
  renderWithProviders(<SplitViewPage />);
  await userEvent.click(await screen.findByRole('button', { name: /^w1/ }));
}

// Until its bar says so: the page polls the focus.
async function typeIn(ws: string) {
  act(() => screen.getByTestId(ws).focus());
  await waitFor(() => expect(within(toolbarOf(ws)).getByText(ws)).toHaveClass('font-bold'));
}

async function close(ws: string) {
  await userEvent.click(within(toolbarOf(ws)).getByTitle('Close pane'));
}

describe('SplitViewPage keeps surviving panes mounted and in place', () => {
  it('on split', async () => {
    await start();
    const check = watchRemovals();
    const first = screen.getByTestId('w1');
    await split(null, 'Split right', 'w2');
    const second = screen.getByTestId('w2');
    await split('w1', 'Split down', 'w3');

    expect(check([first, second])).toEqual([]);
    expect(mounts).toEqual(['w1', 'w2', 'w3']);
  });

  // [pane split a second time, pane closed]: both nestings, every leaf.
  it.each(['w1', 'w2'].flatMap((nested) => ['w1', 'w2', 'w3'].map((closed) => [nested, closed])))(
    'on close (%s split twice, %s closed)',
    async (nested, closed) => {
      await start();
      await split(null, 'Split right', 'w2');
      await split(nested, 'Split down', 'w3');
      const survivors = ['w1', 'w2', 'w3']
        .filter((ws) => ws !== closed)
        .map((ws) => screen.getByTestId(ws));
      const check = watchRemovals();

      await close(closed);
      expect(check(survivors)).toEqual([]);
      // Then down to a single pane.
      const [gone, last] = survivors;
      await close(gone!.dataset.testid!);
      expect(check([last!])).toEqual([]);
      expect(mounts).toEqual(['w1', 'w2', 'w3']);
    },
  );

  it('on divider resize, relative to the split being dragged', async () => {
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.hasPointerCapture = () => true;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 4006, 3006),
    );
    await start();
    await split(null, 'Split right', 'w2');
    await split('w2', 'Split right', 'w3');
    const check = watchRemovals();
    const survivors = ['w1', 'w2', 'w3'].map((ws) => screen.getByTestId(ws));
    const [outer, inner] = document.querySelectorAll('.cursor-col-resize');
    const drag = (divider: Element, clientX: number) => {
      fireEvent(divider, new MouseEvent('pointerdown', { bubbles: true }));
      fireEvent(divider, new MouseEvent('pointermove', { bubbles: true, clientX }));
      fireEvent(divider, new MouseEvent('pointerup', { bubbles: true }));
    };

    drag(outer!, 0); // clamped to 0.15
    expect(paneOf('w1').style.width).toBe('calc(15% + 0px)');
    // The inner split now spans 0.15 * 4006 + 6 = 606.9px to 4006px.
    drag(inner!, 4006); // clamped to 0.85
    expect(paneOf('w2').style.width).toBe('calc(72.25% - 5.1px)');
    drag(inner!, 606.9 + (4006 - 606.9) / 4);
    expect(paneOf('w2').style.width).toBe('calc(21.25% - 1.5px)');

    expect(check(survivors)).toEqual([]);
    expect(mounts).toEqual(['w1', 'w2', 'w3']);
  });

  it('resizes from the keyboard along the divider axis, within bounds', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    const check = watchRemovals();
    const survivors = ['w1', 'w2'].map((ws) => screen.getByTestId(ws));
    const divider = screen.getByRole('separator', { name: 'Resize panes' });
    const press = (key: string, times = 1) => {
      for (let i = 0; i < times; i++) fireEvent.keyDown(divider, { key });
    };

    expect(divider.getAttribute('aria-orientation')).toBe('vertical');
    press('ArrowDown');
    expect(divider.getAttribute('aria-valuenow')).toBe('50');
    press('ArrowRight');
    expect(paneOf('w1').style.width).toBe('calc(55% + 0px)');
    press('ArrowRight', 20);
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemax'));
    expect(paneOf('w1').style.width).toBe('calc(85% + 0px)');
    press('ArrowLeft', 20);
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemin'));
    expect(paneOf('w1').style.width).toBe('calc(15% + 0px)');
    expect(check(survivors)).toEqual([]);
  });

  it('keeps every pane wide enough for its bar, whatever the window and the split', async () => {
    window.innerWidth = 1006;
    await start();
    await split(null, 'Split right', 'w2');
    const outer = screen.getByRole('separator');
    const left = (n = 20) => {
      for (let i = 0; i < n; i++) fireEvent.keyDown(outer, { key: 'ArrowLeft' });
    };
    // The panes and the dividers in pixels, left to right.
    const widths = () =>
      ['w1', 'w2', 'w3'].flatMap((ws) => {
        const pane = screen.queryByTestId(ws)?.parentElement;
        const [, f, sign, px] = /calc\((.*)% ([+-]) (.*)px\)/.exec(pane?.style.width ?? '') ?? [];
        return pane
          ? [Math.round((Number(f) / 100) * window.innerWidth + Number(`${sign}${px}`))]
          : [];
      });
    left();
    expect(widths()).toEqual([224, 776]);
    expect(outer).toHaveAttribute('aria-valuenow', outer.getAttribute('aria-valuemin')!);

    // The pane on the left makes room for its two halves, then for its one.
    await split('w1', 'Split right', 'w3');
    expect(widths()).toEqual([224, 546, 224]);
    await close('w3');
    expect(widths()).toEqual([224, 776]);

    window.innerWidth = 700;
    fireEvent(window, new Event('resize'));
    await split('w2', 'Split right', 'w3');
    expect(Math.min(...widths())).toBeGreaterThanOrEqual(224);

    // No room for three: equal shares.
    window.innerWidth = 642;
    fireEvent(window, new Event('resize'));
    expect(Math.max(...widths()) - Math.min(...widths())).toBeLessThanOrEqual(4);
  });

  it('puts every control before the first desktop in tab order', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await userEvent.click(within(toolbarOf('w2')).getByTitle('Split down'));
    act(() => reports.get('w2')!('disconnected'));
    const desktop = screen.getByTestId('w1');
    for (const control of [
      toolbarOf('w1'),
      toolbarOf('w2'),
      screen.getAllByRole('separator')[0]!,
      screen.getByRole('button', { name: 'Retry' }),
      await screen.findByRole('button', { name: /^w3/ }),
    ]) {
      expect(control.compareDocumentPosition(desktop)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it.each(['Split right', 'Change workspace'])(
    'moves focus into the picker on %s',
    async (name) => {
      await start();
      await userEvent.click(screen.getByRole('button', { name }));
      expect(
        screen.getByRole('group', { name: 'Which workspace should be shown here?' }),
      ).toHaveFocus();
    },
  );
});

describe('SplitViewPage moves its panes', () => {
  // jsdom has no view transition: this one lasts until `end` or a skip.
  const transitions: { end: () => void; skip: ReturnType<typeof vi.fn> }[] = [];
  // Holds the updates back, as a browser does until it has its pictures.
  let held: (() => void)[] | undefined;
  const allowMotion = (allowed: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion') && !allowed,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  const end = (i: number) => act(async () => transitions[i]!.end());
  const moving = () => document.querySelector('[data-moving]') !== null;
  const slide = () =>
    ['x', 'y'].map((pos) =>
      parseFloat(document.documentElement.style.getPropertyValue(`--pane-${pos}`)),
    );

  beforeEach(() => {
    transitions.length = 0;
    held = undefined;
    allowMotion(true);
    document.startViewTransition = ((update: () => void) => {
      let finish = () => {};
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const skip = vi.fn(finish);
      transitions.push({ end: finish, skip });
      if (held) held.push(update);
      else act(update);
      return { finished, ready: Promise.reject(new Error('skipped')), skipTransition: skip };
    }) as unknown as typeof document.startViewTransition;
  });
  afterEach(() => {
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    vi.unstubAllGlobals();
  });

  // The window is 4006 by 3006: w1 on the left, w2 over w3 on the right.
  it.each([
    ['w1', [-2003, 0]],
    ['w2', [0, -1503]],
    ['w3', [0, 1497]],
  ])('sends %s off to its side of its split', async (closed, offset) => {
    await start();
    await split(null, 'Split right', 'w2');
    expect(slide()).toEqual([2003, 0]);
    await split('w2', 'Split down', 'w3');
    expect(slide()).toEqual([0, 1503]);

    await close(closed);
    expect(slide()).toEqual(offset);
    expect(screen.queryByTestId(closed)).toBeNull();
    expect(transitions).toHaveLength(3);
  });

  it('keeps the movement of the action that cut in', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    held = [];
    await close('w2');
    await end(0);
    expect(moving()).toBe(true);
    act(held[0]!);
    expect(screen.queryByTestId('w2')).toBeNull();
    expect(moving()).toBe(true);
    await end(1);
    expect(moving()).toBe(false);
  });

  // A pane that moves gets no pointer: the press lands on the container.
  const press = async (under: () => Element) => {
    const container = document.querySelector('[data-moving]')!;
    document.elementFromPoint = vi.fn(under);
    await act(async () => {
      fireEvent(
        container,
        new MouseEvent('pointerdown', { bubbles: true, clientX: 30, clientY: 40 }),
      );
    });
    expect(document.elementFromPoint).toHaveBeenCalledExactlyOnceWith(30, 40);
    // Not prevented, the press would put the focus on body.
    expect(fireEvent.mouseDown(container)).toBe(false);
  };

  it.each([
    ['desktop', () => screen.getByTestId('w1')],
    ['bar', () => within(toolbarOf('w1')).getByText('w1')],
  ])('gives the keyboard to the pane whose %s is pressed during a movement', async (_, under) => {
    await start();
    await split(null, 'Split right', 'w2');
    await press(under);
    expect(transitions[0]!.skip).toHaveBeenCalledOnce();
    expect(moving()).toBe(false);
    expect(screen.getByTestId('w1')).toHaveFocus();

    // The last one asked for connects: the keyboard stays.
    act(() => reports.get('w2')!('connected'));
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('leaves a press outside of a movement, or on a divider, alone', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    document.elementFromPoint = vi.fn(() => screen.getByTestId('w1'));
    const divider = screen.getByRole('separator');
    HTMLElement.prototype.setPointerCapture = () => {};
    fireEvent.pointerDown(divider);
    await end(0);
    fireEvent.pointerDown(divider.parentElement!);
    expect(document.elementFromPoint).not.toHaveBeenCalled();
    expect(transitions[0]!.skip).not.toHaveBeenCalled();
  });

  it('ends the movement when a divider is used, which never starts one', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    expect(transitions).toHaveLength(1);
    expect(transitions[0]!.skip).toHaveBeenCalledOnce();
  });

  it('closes the last pane at once', async () => {
    await start();
    await close('w1');
    expect(screen.queryByTestId('w1')).toBeNull();
    expect(transitions).toHaveLength(0);
  });

  it('stays still under reduced motion', async () => {
    allowMotion(false);
    await start();
    await split(null, 'Split right', 'w2');
    await close('w1');
    expect(screen.queryByTestId('w1')).toBeNull();
    expect(transitions).toHaveLength(0);
    expect(moving()).toBe(false);
  });
});

describe('SplitViewPage panes', () => {
  afterEach(() => {
    apiMock.route('/api/v1/workspaces', workspaces());
    apiMock.api.post.mockClear();
    vi.unstubAllGlobals();
  });
  const refresh = (phases: Record<string, string>) => {
    apiMock.route('/api/v1/workspaces', workspaces(phases));
    fireEvent(window, new Event('visibilitychange'));
  };
  const report = (ws: string, state: ConnectionState) => act(() => reports.get(ws)!(state));

  it('does not offer a workspace already shown, nor one that cannot show', async () => {
    apiMock.route('/api/v1/workspaces', workspaces({ w3: 'Failed', w4: 'Stopped' }));
    await start();
    await userEvent.click(screen.getByRole('button', { name: 'Split right' }));

    expect(screen.getByRole('button', { name: /^w1.*Already shown/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^w2/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^w3/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^w4.*It will start/ })).toBeEnabled();
  });

  it('starts a paused workspace once picked, then shows its desktop', async () => {
    apiMock.route('/api/v1/workspaces', workspaces({ w1: 'Paused' }));
    await start();

    expect(await screen.findByText('Waking your workspace…')).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/workspaces/w1/resume');
    expect(screen.queryByTestId('w1')).toBeNull();

    refresh({});
    expect(await screen.findByTestId('w1')).toBeInTheDocument();
  });

  it('stops splitting at three panes', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await split('w1', 'Split down', 'w3');

    const buttons = screen.getAllByRole('button', { name: /^Split/ });
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', '3 panes at most');
    }
  });

  it('puts a divider back in the middle on a double click', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    const divider = screen.getByRole('separator');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider).toHaveAttribute('aria-valuenow', '55');
    fireEvent.doubleClick(divider);
    expect(divider).toHaveAttribute('aria-valuenow', '50');
  });

  it('stacks the panes on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    apiMock.route('/api/v1/workspaces', workspaces());
    await start();
    expect(screen.queryByRole('button', { name: 'Split right' })).toBeNull();
    await split(null, 'Split down', 'w2');

    expect(screen.getByRole('separator')).toHaveAttribute('aria-orientation', 'horizontal');
    expect(paneOf('w2').style.width).toBe('calc(100% + 0px)');
    expect(paneOf('w2').style.top).toBe('calc(50% + 42px)');
  });

  it('gives the keyboard to the pane last asked for, not to the first that connects', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    report('w1', 'connected');
    expect(document.body).toHaveFocus();
    report('w2', 'connected');
    expect(screen.getByTestId('w2')).toHaveFocus();
    // Its bar says so.
    await waitFor(() => expect(within(toolbarOf('w2')).getByText('w2')).toHaveClass('font-bold'));
    expect(within(toolbarOf('w1')).getByText('w1')).not.toHaveClass('font-bold');

    report('w1', 'disconnected');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    report('w1', 'connecting');
    report('w2', 'connected');
    expect(document.body).toHaveFocus();
    report('w1', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('leaves the keyboard where the user put it since', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    act(() => screen.getByTestId('w1').focus());
    report('w2', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  // w1 on the left, w2 over w3 on the right.
  it.each([
    ['w1', 'w2'],
    ['w2', 'w3'],
    ['w3', 'w2'],
  ])('gives the keyboard to the neighbour of %s once closed', async (closed, next) => {
    await start();
    await split(null, 'Split right', 'w2');
    await split('w2', 'Split down', 'w3');
    for (const ws of ['w1', 'w2', 'w3']) report(ws, 'connected');
    await typeIn(closed);
    await close(closed);
    expect(screen.getByTestId(next)).toHaveFocus();
  });

  it('keeps the keyboard where it was when another pane closes', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await split('w2', 'Split down', 'w3');
    for (const ws of ['w1', 'w2', 'w3']) report(ws, 'connected');
    await typeIn('w1');
    await close('w2');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('skips an empty neighbour for a connected pane', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await userEvent.click(within(toolbarOf('w2')).getByTitle('Split down'));
    report('w1', 'connected');
    await close('w2');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('keeps a pending connect when the neighbour cannot connect', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await userEvent.click(within(toolbarOf('w2')).getByTitle('Split down'));
    report('w1', 'disconnected');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    report('w1', 'connecting');
    await close('w2');
    report('w1', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('gives the keyboard to a neighbour still connecting once it connects', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    await close('w2');
    expect(document.body).toHaveFocus();
    report('w1', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('does not reconnect by itself to a workspace resumed elsewhere', async () => {
    await start();
    report('w1', 'connected');
    refresh({ w1: 'Paused' });
    expect(await screen.findByText('“w1” has been suspended.')).toBeInTheDocument();

    refresh({});
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByTestId('w1')).toBeNull();
    expect(mounts).toEqual(['w1']);
    expect(apiMock.api.post).not.toHaveBeenCalled();

    await userEvent.click(retry);
    expect(screen.getByTestId('w1')).toBeInTheDocument();
    report('w1', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('reconnects to a workspace resumed here', async () => {
    await start();
    refresh({ w1: 'Paused' });
    await userEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    refresh({});
    expect(await screen.findByTestId('w1')).toBeInTheDocument();
    expect(mounts).toEqual(['w1', 'w1']);
  });

  it('opens the workspace of ?ws= once: a reload does not', async () => {
    apiMock.route('/api/v1/workspaces', workspaces({ w1: 'Paused' }));
    let search: string | undefined;
    const Spy = () => {
      search = useLocation().search;
      return null;
    };
    renderWithProviders(
      <>
        <SplitViewPage />
        <Spy />
      </>,
      '/view?ws=w1&lang=en',
    );
    expect(await screen.findByText('Waking your workspace…')).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/workspaces/w1/resume');
    expect(search).toBe('?lang=en');

    refresh({});
    expect(await screen.findByTestId('w1')).toBeInTheDocument();
    report('w1', 'connected');
    expect(screen.getByTestId('w1')).toHaveFocus();
  });

  it('lets a slow list request finish while a workspace starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      apiMock.route('/api/v1/workspaces', workspaces({ w1: 'Pending' }));
      renderWithProviders(<SplitViewPage />, '/view?ws=w1');
      await screen.findByText('Starting your desktop…');
      apiMock.api.get.mockClear();
      apiMock.api.get.mockImplementation(() => new Promise(() => undefined));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(apiMock.api.get).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      apiMock.api.get.mockReset();
    }
  });

  it('retries the pane that lost its desktop', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    report('w2', 'disconnected');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reconnects).toEqual(['w2']);
  });

  it('asks before resuming a suspended workspace, without taking the keyboard', async () => {
    await start();
    await split(null, 'Split right', 'w2');
    act(() => screen.getByTestId('w1').focus());
    report('w2', 'disconnected');

    refresh({ w2: 'Paused' });
    expect(await screen.findByText('“w2” has been suspended.')).toBeInTheDocument();
    expect(screen.getByTestId('w1')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(apiMock.api.post).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w2/resume');
  });

  it('leads back to the portal from the first pane, whatever is open', async () => {
    let location: ReturnType<typeof useLocation>;
    const Spy = () => {
      location = useLocation();
      return null;
    };
    renderWithProviders(
      <>
        <SplitViewPage />
        <Spy />
      </>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^w1/ }));
    await split(null, 'Split right', 'w2');
    await close('w1');
    await userEvent.click(within(toolbarOf('w2')).getByRole('button', { name: /^Back/ }));
    await waitFor(() => expect(location.key).not.toBe('default'));
    expect(location!.pathname).toBe('/');
  });
});

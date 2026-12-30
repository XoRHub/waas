// @vitest-environment jsdom
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { SplitViewPage } from './SplitViewPage';

const apiMock = createApiMock({
  '/api/v1/workspaces': ['w1', 'w2', 'w3'].map((id) => ({
    id,
    name: id,
    templateRef: 'xfce',
    phase: 'Running',
  })),
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// Each mount of a pane is a new desktop session.
const mounts = vi.hoisted(() => [] as string[]);
const reports = vi.hoisted(() => new Map<string, (state: 'disconnected') => void>());
vi.mock('@/components/DesktopPane', () => ({
  DesktopPane: ({
    workspaceId,
    onStateChange,
  }: {
    workspaceId: string;
    onStateChange: (state: 'disconnected') => void;
  }) => {
    useEffect(() => {
      mounts.push(workspaceId);
    }, [workspaceId]);
    reports.set(workspaceId, onStateChange);
    return <div data-testid={workspaceId} />;
  },
}));

beforeEach(() => {
  mounts.length = 0;
  window.history.replaceState(null, '', '/');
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
      new DOMRect(0, 0, 1006, 806),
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
    // The inner split now spans 0.15 * 1006 + 6 = 156.9px to 1006px.
    drag(inner!, 1006); // clamped to 0.85
    expect(paneOf('w2').style.width).toBe('calc(72.25% - 5.1px)');
    drag(inner!, 156.9 + (1006 - 156.9) / 4);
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
      expect(screen.getByRole('group', { name: 'Choose a workspace for this pane' })).toHaveFocus();
    },
  );
});

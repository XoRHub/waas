// @vitest-environment jsdom
import { useEffect, useImperativeHandle, type Ref } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { ConnectionState } from '@/components/DesktopPane';
import type { SessionCapabilities, Workspace } from '@/types';
import { ConnectPage } from './ConnectPage';

const workspace: Workspace = {
  id: 'w1',
  name: 'w1',
  templateRef: 'xfce',
  ownerId: 'u1',
  phase: 'Running',
  paused: false,
  createdAt: '2026-07-10T00:00:00Z',
  protocol: 'vnc',
  protocols: [{ name: 'vnc', default: true }],
};

const apiMock = createApiMock({
  '/api/v1/workspaces': [workspace],
  '/api/v1/meta/protocols': [],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// The page reads :id from the route; everything else from react-router
// (MemoryRouter, useNavigate) stays real.
vi.mock('react-router', async (importOriginal) => {
  const mod = await importOriginal<typeof import('react-router')>();
  return { ...mod, useParams: () => ({ id: 'w1' }) };
});

// Stub the Guacamole canvas: report `pane.initial` (connected by default,
// so the leave bar renders); reconnect() reads as connecting, like the
// real pane.
const pane = vi.hoisted(() => ({
  initial: 'connected' as 'connected' | 'failed',
  reconnect: vi.fn(),
  // The protocol /connect answers, independent of the preference.
  protocol: 'vnc',
}));
vi.mock('@/components/DesktopPane', () => ({
  DesktopPane: ({
    onStateChange,
    onCapabilities,
    ref,
  }: {
    onStateChange: (s: ConnectionState) => void;
    onCapabilities: (caps: SessionCapabilities, protocol: string) => void;
    ref: Ref<unknown>;
  }) => {
    useEffect(() => {
      onCapabilities(
        {
          clipboardCopy: true,
          clipboardPaste: true,
          fileUpload: false,
          fileDownload: false,
          audioPlayback: false,
          microphone: false,
        },
        pane.protocol,
      );
      onStateChange(pane.initial);
    }, [onStateChange, onCapabilities]);
    useImperativeHandle(ref, () => ({
      reconnect: () => {
        pane.reconnect();
        onStateChange('connecting');
      },
      // The overlay reads the session id on every (re)connect.
      readSessionId: () => null,
      // Read when the menu opens.
      readRemoteClipboard: () => '',
      readQuality: () => 2,
    }));
    return <div data-testid="desktop-pane" />;
  },
}));

describe('leave bar hit-box', () => {
  // Regression guard: the full-width wrapper used to default to
  // pointer-events auto and swallowed every click on the top band of the
  // remote desktop (e.g. the XFCE Applications menu, top-left), because
  // the label's translateY(-100%) hides it visually without shrinking
  // the wrapper's hit-test box. Clicks must pass through everywhere
  // except the pull-tab and the leave label itself.
  it('lets clicks through the wrapper, keeps the tab and button interactive', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    const button = await screen.findByRole('button', { name: 'Leave session' });

    const label = button.parentElement!;
    const wrapper = label.parentElement!;
    const pullTab = wrapper.firstElementChild!;

    expect(wrapper.className).toContain('pointer-events-none');
    expect(wrapper.className).toContain('inset-x-0');
    expect(pullTab.className).toContain('pointer-events-auto');
    expect(label.className).toContain('pointer-events-auto');
  });
});

describe('closed/failed session', () => {
  it('Retry reconnects and hides the buttons while connecting', async () => {
    pane.initial = 'failed';
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(pane.reconnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to my workspaces' })).toBeNull();
    pane.initial = 'connected';
  });
});

describe('session menu protocol', () => {
  // ADR 0005 (g): the menu follows the protocol the pane connected with,
  // not the preference (here none: the template default, vnc).
  it('renders the menu of the protocol /connect answered', async () => {
    apiMock.route('/api/v1/workspaces', [
      { ...workspace, protocols: [{ name: 'vnc', default: true }, { name: 'kasmvnc' }] },
    ]);
    pane.protocol = 'kasmvnc';
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<ConnectPage />);

      await userEvent.click(await screen.findByTitle(/session menu/i));

      expect(screen.getByText('Image quality')).toBeInTheDocument();
    } finally {
      pane.protocol = 'vnc';
      apiMock.route('/api/v1/workspaces', [workspace]);
    }
  });
});

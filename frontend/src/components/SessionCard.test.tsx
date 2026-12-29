// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import type { SessionTarget } from '@/lib/target';
import { SessionCard } from './SessionCard';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  apiMock.api.post.mockClear();
});

const target = (over: Partial<SessionTarget> = {}): SessionTarget => ({
  id: 'w1',
  kind: 'workspace',
  displayName: 'Marc box',
  subtitle: 'xfce',
  connectUrl: '/workspaces/w1/connect',
  protocols: [],
  defaultProtocol: 'vnc',
  templateDrifted: true,
  capabilities: {
    pause: true,
    wake: false,
    splitView: true,
    connectionSettings: true,
    editEndpoint: false,
    hasPhase: true,
    reload: true,
  },
  ...over,
});

const renderCard = (t: SessionTarget, phase: 'Running' | 'Paused' = 'Running') => {
  signIn({ username: 'marc' });
  renderWithProviders(
    <SessionCard
      target={t}
      phase={phase}
      buttons={<></>}
      onDelete={() => {}}
      deletePending={false}
    />,
  );
};

describe('SessionCard description tooltip', () => {
  it('shows a "?" next to the subtitle carrying the template description', () => {
    // templateDrifted off: the drift badge has its own role=tooltip.
    renderCard(
      target({ description: 'Full XFCE desktop, VNC + RDP + SSH.', templateDrifted: false }),
    );
    expect(screen.getByText('?')).toBeTruthy();
    expect(screen.getByRole('tooltip').textContent).toBe('Full XFCE desktop, VNC + RDP + SSH.');
  });

  it('renders no "?" without a description (remote machines, bare templates)', () => {
    renderCard(target());
    expect(screen.queryByText('?')).toBeNull();
  });
});

describe('SessionCard settings notice', () => {
  it("says so when some of the user's protocol settings are not applied", () => {
    renderCard(target({ templateDrifted: false, protocolSettingsIgnored: true }));
    expect(screen.getByText('settings not applied')).toBeTruthy();
    expect(screen.getByRole('tooltip').textContent).toContain('withdrawn');
  });

  it('stays silent otherwise', () => {
    renderCard(target({ templateDrifted: false }));
    expect(screen.queryByText('settings not applied')).toBeNull();
  });
});

describe('SessionCard experimental pill', () => {
  const card = () =>
    target({
      templateDrifted: false,
      protocols: [{ name: 'vnc' }, { name: 'rdp' }] as SessionTarget['protocols'],
    });
  const serve = (vnc: boolean, rdp: boolean) =>
    apiMock.route('/api/v1/meta/protocols', [
      { ...servedProtocol('vnc'), experimental: vnc },
      { ...servedProtocol('rdp'), experimental: rdp },
    ]);

  it('flags an experimental active protocol, explained on keyboard focus', async () => {
    serve(true, false);
    renderCard(card());

    const pill = await screen.findByRole('button', {
      name: en.admin.templatesPage.experimental,
    });
    expect(pill).toHaveAccessibleDescription(en.portal.experimentalHint);
    // jsdom applies no CSS: assert the variant that reveals the bubble.
    expect(screen.getByRole('tooltip').className).toContain('group-has-[:focus-visible]:block');
  });

  it('ignores the flag of an inactive protocol', async () => {
    serve(false, true);
    renderCard(card());

    await vi.waitFor(() => expect(apiMock.api.get).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText(en.admin.templatesPage.experimental)).toBeNull();
  });
});

describe('SessionCard ref', () => {
  it('exposes the card root element (the open flow tags it for the view transition)', () => {
    signIn({ username: 'marc' });
    let root: HTMLDivElement | null = null;
    renderWithProviders(
      <SessionCard
        ref={(el) => {
          root = el;
        }}
        target={target()}
        phase="Running"
        buttons={<></>}
        onDelete={() => {}}
        deletePending={false}
      />,
    );
    expect(root).toBeInstanceOf(HTMLDivElement);
  });
});

describe('SessionCard drift badge', () => {
  it('reloads a running reload-capable target after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(target());

    await userEvent.click(screen.getByRole('button', { name: /configuration changed/i }));

    expect(window.confirm).toHaveBeenCalled();
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/reload');
  });

  it('warns about the home deletion before reloading', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderCard(target({ homeDeletionPending: true }));

    await userEvent.click(screen.getByRole('button', { name: /configuration changed/i }));

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('PERMANENTLY DELETED'));
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('does nothing when the confirmation is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderCard(target());

    await userEvent.click(screen.getByRole('button', { name: /configuration changed/i }));

    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('stays informative-only while the workspace is not running', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(target(), 'Paused');

    // The badge and its tooltip stay (the pending update is real), but a
    // down workspace converges at its next start — no reload to trigger.
    await userEvent.click(screen.getByRole('button', { name: /configuration changed/i }));

    expect(confirm).not.toHaveBeenCalled();
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('never offers the reload on targets without the capability', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(
      target({ capabilities: { ...target().capabilities, reload: false, hasPhase: false } }),
    );

    await userEvent.click(screen.getByRole('button', { name: /configuration changed/i }));

    expect(confirm).not.toHaveBeenCalled();
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('shows no badge without pending drift', () => {
    renderCard(target({ templateDrifted: false }));
    expect(screen.queryByRole('button', { name: /configuration changed/i })).toBeNull();
  });
});

describe('SessionCard menu', () => {
  it('leaves the focus on its trigger, where a dialog gives it back', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <SessionCard
        target={target()}
        buttons={<></>}
        onDelete={() => {}}
        deletePending={false}
        menuItems={[{ label: 'Events', onClick: () => {} }]}
      />,
    );
    const trigger = screen.getByRole('button', { name: '⋯' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByText('Events'));
    expect(trigger).toHaveFocus();
  });
});

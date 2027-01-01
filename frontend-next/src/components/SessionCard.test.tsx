// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchPath } from 'react-router';
import { act, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import en from '@/i18n/locales/en.json';
import { useAuthStore } from '@/stores/authStore';
import type { SessionTarget } from '@/lib/target';
import { FolderedGrid, SessionCard } from './SessionCard';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const transition = vi.hoisted(() => ({ url: '' }));
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useViewTransitionState: (to: string) => matchPath(to, transition.url) !== null,
}));

afterEach(() => {
  transition.url = '';
  vi.restoreAllMocks();
  apiMock.api.post.mockClear();
  apiMock.api.patch.mockClear();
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
  return renderWithProviders(
    <SessionCard
      target={t}
      phase={phase}
      buttons={<></>}
      onDelete={() => {}}
      deletePending={false}
    />,
  );
};

describe('SessionCard description', () => {
  it('shows the template description, or nothing', () => {
    renderCard(target({ description: 'Full XFCE desktop.' }));
    expect(screen.getByText('Full XFCE desktop.')).toHaveAttribute('title', 'Full XFCE desktop.');
    cleanup();
    renderCard(target());
    expect(screen.queryByText('Full XFCE desktop.')).toBeNull();
    // Nothing takes its place under the title.
    expect(screen.getByRole('heading').parentElement!.nextElementSibling).not.toHaveClass(
      'truncate',
    );
  });
});

describe('SessionCard logo', () => {
  it('draws the protocol of a machine whose OS nobody knows', () => {
    const { container } = renderCard(target());
    expect(container.querySelector('img')).not.toBeNull();
    cleanup();
    const remote = renderCard(
      target({ capabilities: { ...target().capabilities, hasPhase: false } }),
    );
    expect(remote.container.querySelector('img')).toBeNull();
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

describe('SessionCard protocols', () => {
  const card = (...names: string[]) =>
    target({
      templateDrifted: false,
      protocols: names.map((name) => ({ name })),
      defaultProtocol: names[0],
    });
  const serve = (...experimental: string[]) =>
    apiMock.route(
      '/api/v1/meta/protocols',
      ['vnc', 'rdp', 'kasmvnc'].map((name) => ({
        ...servedProtocol(name),
        experimental: experimental.includes(name),
      })),
    );

  it('flags an experimental active protocol, explained on keyboard focus', async () => {
    serve('kasmvnc');
    renderCard(card('kasmvnc'));

    const badge = await screen.findByRole('button', { name: /^KasmVNC\s*Experimental$/ });
    expect(badge).toHaveAccessibleDescription(en.portal.experimentalHint);
    // jsdom applies no CSS: assert the class that shows the bubble.
    const bubble = screen.getByRole('tooltip');
    expect(bubble).toHaveClass('hidden');
    for (let i = 0; i < 5 && document.activeElement !== badge; i++) await userEvent.tab();
    expect(bubble).toHaveClass('block');
    await userEvent.keyboard('{Escape}');
    expect(bubble).toHaveClass('hidden');
    expect(badge).toHaveFocus();
  });

  it('toggles the explanation on tap, and closes it on a tap elsewhere', async () => {
    renderCard(target({ templateDrifted: false, protocolSettingsIgnored: true }));
    const badge = screen.getByRole('button', { name: en.portal.settingsIgnored.badge });
    const bubble = screen.getByRole('tooltip');
    const tap = (on: Element) => userEvent.pointer({ keys: '[TouchA]', target: on });

    await tap(badge);
    expect(bubble).toHaveClass('block');
    await tap(badge);
    expect(bubble).toHaveClass('hidden');
    await tap(badge);
    await tap(screen.getByRole('heading'));
    expect(bubble).toHaveClass('hidden');
  });

  it('ignores the flag of an inactive protocol', async () => {
    serve('rdp');
    renderCard(card('vnc', 'rdp'));

    await vi.waitFor(() => expect(apiMock.api.get).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText(en.admin.templatesPage.experimental)).toBeNull();
  });

  it('offers no switch for a single protocol', () => {
    serve();
    renderCard(card('vnc'));
    expect(screen.getByText('VNC')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'VNC' })).toBeNull();
  });

  it('switches to another protocol the target serves', async () => {
    serve();
    renderCard(card('vnc', 'rdp'));
    expect(screen.getByRole('button', { name: 'VNC' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'RDP' }));
    expect(apiMock.api.patch).toHaveBeenCalledWith(
      '/api/v1/me',
      {
        preferences: { workspaceSettings: { w1: { protocol: 'rdp' } } },
      },
      expect.any(AbortSignal),
    );
  });
});

describe('SessionCard morph', () => {
  // Two elements with the same name would cancel the whole transition.
  // Mounted while the transition runs: what a page comes back to.
  it.each([
    ['cards', 'connect', 'workspace-leave'],
    ['list', 'connect', 'workspace-leave'],
    ['cards', 'settings', 'card-title'],
    ['list', 'events', 'card-title'],
  ])(
    'tags the card a transition opens or leaves, and no other (%s, %s)',
    (portalView, page, name) => {
      transition.url = `/workspaces/w1/${page}`;
      signIn({ username: 'marc', preferences: { portalView } });
      const { container } = renderWithProviders(
        <>
          {['w1', 'w2'].map((id) => (
            <SessionCard
              key={id}
              target={target({ id, displayName: id, connectUrl: `/workspaces/${id}/connect` })}
              phase="Running"
              buttons={<></>}
              onDelete={() => {}}
              deletePending={false}
            />
          ))}
        </>,
      );
      // The drawn screen or the logo, never the card or the row with its text.
      const tagged = [...container.querySelectorAll<HTMLElement>('[style]')].filter(
        (el) => el.style.viewTransitionName,
      );
      expect(tagged).toHaveLength(1);
      expect(container.children[0]).toContainElement(tagged[0]);
      expect(tagged[0].querySelector('h2')).toBeNull();
      expect(tagged[0].style.viewTransitionName).toBe(name);
    },
  );
});

describe('SessionCard drift badge', () => {
  it('reloads a running reload-capable target after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(target());

    await userEvent.click(screen.getByRole('button', { name: en.portal.drift.badge }));

    expect(window.confirm).toHaveBeenCalled();
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/reload');
  });

  it('warns about the home deletion before reloading', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderCard(target({ homeDeletionPending: true }));

    // One notice: the deletion outranks the update that causes it.
    expect(screen.queryByText(en.portal.drift.badge)).toBeNull();
    const notice = screen.getByRole('button', { name: en.portal.drift.filesBadge });
    expect(notice).toHaveAccessibleDescription(/PERMANENTLY DELETES.*next pause.*Copy the files/);
    await userEvent.click(notice);

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('PERMANENTLY DELETED'));
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('does nothing when the confirmation is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderCard(target());

    await userEvent.click(screen.getByRole('button', { name: en.portal.drift.badge }));

    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('stays informative-only while the workspace is not running', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(target(), 'Paused');

    // The badge and its tooltip stay (the pending update is real), but a
    // down workspace converges at its next start — no reload to trigger.
    const notice = screen.getByRole('button', { name: en.portal.drift.badge });
    expect(notice).toHaveAccessibleDescription(/Why\?.*When\?.*it applies by itself/);
    await userEvent.click(notice);

    expect(confirm).not.toHaveBeenCalled();
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('never offers the reload on targets without the capability', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderCard(
      target({ capabilities: { ...target().capabilities, reload: false, hasPhase: false } }),
    );

    await userEvent.click(screen.getByRole('button', { name: en.portal.drift.badge }));

    expect(confirm).not.toHaveBeenCalled();
    expect(apiMock.api.post).not.toHaveBeenCalled();
  });

  it('shows no badge without pending drift', () => {
    renderCard(target({ templateDrifted: false }));
    expect(screen.queryByRole('button', { name: en.portal.drift.badge })).toBeNull();
  });
});

describe('SessionCard in the other view', () => {
  const show = (portalView: string) =>
    act(() => useAuthStore.getState().setPreferences({ portalView }));
  const never = () => new Promise<never>(() => {});

  it('still knows the reload under way', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    apiMock.api.post.mockImplementationOnce(never);
    renderCard(target());
    const notice = () => screen.getByRole('button', { name: en.portal.drift.badge });
    await userEvent.click(notice());
    expect(notice()).toBeDisabled();
    show('list');
    expect(notice()).toBeDisabled();
  });

  it('still knows the protocol switch under way', async () => {
    apiMock.api.patch.mockImplementationOnce(never);
    renderCard(target({ protocols: [{ name: 'vnc' }, { name: 'rdp' }] }));
    const rdp = () => screen.getByRole('button', { name: 'RDP' });
    await userEvent.click(rdp());
    expect(rdp()).toBeDisabled();
    show('list');
    expect(rdp()).toBeDisabled();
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
    const trigger = screen.getByRole('button', { name: 'Actions for Marc box' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByText('Events'));
    expect(trigger).toHaveFocus();
    await userEvent.click(trigger);
    await userEvent.tab();
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
  });

  it('deletes from the menu, after the confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onDelete = vi.fn();
    signIn({ username: 'marc' });
    renderWithProviders(
      <SessionCard
        target={target()}
        buttons={<></>}
        onDelete={onDelete}
        deletePending={false}
        deleteConfirm="Sure?"
      />,
    );
    const remove = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Actions for Marc box' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    };
    await remove();
    expect(confirm).toHaveBeenCalledWith('Sure?');
    expect(onDelete).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await remove();
    expect(onDelete).toHaveBeenCalledOnce();
  });
});

describe('FolderedGrid', () => {
  const items = [{ id: 'a' }, { id: 'b' }];
  const grid = (workspaceFolders?: Record<string, string>) => {
    signIn({ username: 'marc', preferences: { workspaceFolders } });
    renderWithProviders(
      <FolderedGrid name="workspaces" items={items} renderCard={(i) => <p key={i.id}>{i.id}</p>} />,
    );
  };

  it('has no heading without folders', () => {
    grid();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('a')).toBeInTheDocument();
  });

  it('groups by folder, each group collapsing on its own', async () => {
    grid({ a: 'API' });
    const folder = screen.getByRole('button', { name: /API\s*1/ });
    const unfiled = screen.getByRole('button', { name: /Unfiled\s*1/ });
    await userEvent.click(folder);
    expect(folder).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('a')).toBeNull();
    expect(unfiled).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('b')).toBeInTheDocument();
  });

  it('keeps a folder collapsed in the other view', async () => {
    grid({ a: 'API' });
    const folder = () => screen.getByRole('button', { name: /API\s*1/ });
    await userEvent.click(folder());
    act(() =>
      useAuthStore
        .getState()
        .setPreferences({ workspaceFolders: { a: 'API' }, portalView: 'list' }),
    );
    expect(screen.getByText('b').parentElement).toHaveClass('divide-y');
    expect(folder()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('a')).toBeNull();
  });
});

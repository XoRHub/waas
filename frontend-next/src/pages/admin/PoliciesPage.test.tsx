// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { PoliciesPage } from './PoliciesPage';

// Server-generated schema scaffold (every field present): the editor
// seeds from it and deep-merges the edited object over it.
const policyScaffold = [
  'priority: 0',
  'subjects: []',
  'images: []',
  'limits:',
  '  maxWorkspaces: 0',
  'overrides:',
  '  allowedFields: []',
  'remoteWorkspaces: false',
].join('\n');

const apiMock = createApiMock({
  '/api/v1/admin/policies': [
    {
      name: 'devs-policy',
      priority: 10,
      subjects: [{ kind: 'Group', name: 'devs' }],
      images: ['ubuntu'],
      limits: {
        maxWorkspaces: 3,
        defaults: { cpu: '2' },
        perWorkspace: { cpu: '4', sidecars: { cpu: '500m', memory: '256Mi' } },
      },
    },
  ],
  '/api/v1/admin/usage': [
    {
      userId: 'u1',
      username: 'alice',
      groups: ['devs'],
      policy: 'devs-policy',
      workspaces: 2,
      used: { cpu: '2', memory: '4Gi', storage: '10Gi' },
    },
  ],
  '/api/v1/meta/override-fields': [
    { name: 'requests.cpu', description: 'CPU request' },
    { name: 'homeSize', description: 'Home volume size' },
  ],
  '/api/v1/meta/scaffold/workspacepolicy': { scaffold: policyScaffold },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  apiMock.api.post.mockClear();
  apiMock.api.put.mockClear();
  apiMock.api.delete.mockClear();
});

const renderPage = () => {
  signIn({ username: 'root', role: 'admin' });
  renderWithProviders(<PoliciesPage />);
};

describe('PoliciesPage sections', () => {
  it('renders policies, usage and the GitOps note from the API', async () => {
    renderPage();
    // Policy card ('devs-policy' also shows in the usage table: scope
    // to the card heading).
    expect(
      await screen.findByRole('heading', { level: 2, name: 'devs-policy' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Group:devs')).toBeInTheDocument();
    expect(screen.getByText('cpu=2')).toBeInTheDocument();
    // The sidecars cap sits next to the other limits.
    expect(screen.getByText(`${en.governance.sidecarsCap}:`)).toBeInTheDocument();
    expect(screen.getByText('cpu=500m, memory=256Mi')).toBeInTheDocument();
    // Usage row.
    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByText('4Gi')).toBeInTheDocument();
    expect(screen.getByText(en.governance.gitopsNote)).toBeInTheDocument();
  });
});

describe('policy delete', () => {
  it('deletes a policy after confirmation through the right endpoint', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();
    const heading = await screen.findByRole('heading', { level: 2, name: 'devs-policy' });
    const card = heading.closest('div')!.parentElement!;
    await userEvent.click(within(card).getByRole('button', { name: en.app.delete }));
    expect(confirm).toHaveBeenCalledWith(en.governance.deletePolicyConfirm);
    await waitFor(() =>
      expect(apiMock.api.delete).toHaveBeenCalledWith('/api/v1/admin/policies/devs-policy'),
    );
    confirm.mockRestore();
  });
});

describe('policy editor', () => {
  const openEditor = async () => {
    renderPage();
    const heading = await screen.findByRole('heading', { level: 2, name: 'devs-policy' });
    const card = heading.closest('div')!.parentElement!;
    await userEvent.click(within(card).getByRole('button', { name: en.app.edit }));
    // Seeded once the scaffold arrives: scaffold deep-merged with the
    // policy, so the edited object's values win over placeholders.
    const editor = (await screen.findByRole('textbox')) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain('priority: 10'));
    return editor;
  };

  it('seeds the YAML from the scaffold merged with the policy, and submits it', async () => {
    const editor = await openEditor();
    // Scaffold-only fields surface too (the "never read the docs" merge).
    expect(editor.value).toContain('remoteWorkspaces: false');

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [path, body] = apiMock.api.put.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(path).toBe('/api/v1/admin/policies/devs-policy');
    expect(body.priority).toBe(10);
    expect(body.name).toBeUndefined(); // projection field stripped from the payload
  });

  it('refuses an invalid YAML without calling the API', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    // A sequence parses as YAML but violates "must be a mapping".
    await userEvent.type(editor, '- item');
    await userEvent.click(screen.getByRole('button', { name: en.app.save }));

    expect(await screen.findByText(en.governance.invalidYaml)).toBeInTheDocument();
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('flags a semantic issue (non-numeric priority) live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(editor, 'priority: high');
    // The validator's message is rendered by the editor's issue panel.
    expect(await screen.findByText(/priority: must be a number/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('flags a non-boolean fileTransfer or audio direction live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(
      editor,
      'fileTransfer:{enter}  download: yes please{enter}audio:{enter}  microphone: 1',
    );
    expect(
      await screen.findByText(/fileTransfer.download: must be true or false/),
    ).toBeInTheDocument();
    expect(await screen.findByText(/audio.microphone: must be true or false/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('accepts a sidecars cap and submits it nested under limits.perWorkspace', async () => {
    const editor = await openEditor();
    expect(editor.value).toContain('sidecars:');
    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [, body] = apiMock.api.put.mock.calls[0] as unknown as [
      string,
      { limits: { perWorkspace: unknown } },
    ];
    expect(body.limits.perWorkspace).toEqual({
      cpu: '4',
      sidecars: { cpu: '500m', memory: '256Mi' },
    });
  });

  it('flags a malformed sidecars cap live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(
      editor,
      'limits:{enter}  perWorkspace:{enter}    sidecars:{enter}      cpu: 1{enter}      memory: lots{enter}      home: 1Gi',
    );
    expect(
      await screen.findByText(/limits.perWorkspace.sidecars.cpu: must be a quoted quantity/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/limits.perWorkspace.sidecars.memory: must be a quoted quantity/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/limits.perWorkspace.sidecars: unknown key "home"/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('rejects a negative sidecars cap and accepts a zero one', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(
      editor,
      'limits:{enter}  perWorkspace:{enter}    sidecars:{enter}      cpu: "0"{enter}      memory: -64Mi',
    );
    expect(
      await screen.findByText(/limits.perWorkspace.sidecars.memory: must not be negative/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/limits.perWorkspace.sidecars.cpu/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('flags a shell-unsafe watermark live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(editor, 'watermark: $HOME');
    expect(
      await screen.findByText(
        /watermark: single quotes, \$ and control characters are not allowed/,
      ),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('flags a clipboard size limit out of range live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(editor, 'clipboard:\n  maxCopyBytes: 0\n  maxPasteBytes: 2147483648');
    expect(
      await screen.findByText(/clipboard\.maxCopyBytes: must be a whole number/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/clipboard\.maxPasteBytes: must be a whole number/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('flags an upload size limit under 1024 live before submit', async () => {
    const editor = await openEditor();
    await userEvent.clear(editor);
    await userEvent.type(editor, 'fileTransfer:\n  upload: true\n  maxUploadBytes: 1023');
    expect(
      await screen.findByText(/fileTransfer\.maxUploadBytes: must be a whole number/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.save }));
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('keeps the allowedFields chips and the YAML in sync (registry-driven)', async () => {
    const editor = await openEditor();
    // Chips come from GET /meta/override-fields, not a local list.
    const chip = screen.getByRole('button', { name: 'requests.cpu' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(chip);
    expect(editor.value).toMatch(/allowedFields:\n\s+- requests.cpu/);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it('a chip keeps the comments the admin wrote', async () => {
    const editor = await openEditor();
    const text =
      '# who may override what\npriority: 10 # above the default\noverrides:\n  allowedFields: [homeSize]\n';
    fireEvent.change(editor, { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'requests.cpu' }));
    const head = '# who may override what\npriority: 10 # above the default\noverrides:\n';
    expect(editor.value).toBe(`${head}  allowedFields:\n    - homeSize\n    - requests.cpu\n`);
    // And back off.
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value).toBe(`${head}  allowedFields:\n    - requests.cpu\n`);
  });

  it('a chip keeps the comments on and inside the allowedFields list', async () => {
    const editor = await openEditor();
    // yaml moves a comment on the key to the line below it.
    const head = 'overrides:\n  allowedFields:\n    # keep it short\n';
    const list = '    # disks first\n    - requests.cpu # up to 2\n';
    const text = `${head.replace(':\n    #', ': #')}${list}`;
    fireEvent.change(editor, { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value).toBe(`${head}${list}    - homeSize\n`);
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value).toBe(`${head}${list}`);
  });

  // The library folds at 80 columns unless told not to.
  it('a chip does not fold the long lines of the YAML', async () => {
    const editor = await openEditor();
    const long = `watermark: ${'a very long watermark '.repeat(8)}end\n`;
    fireEvent.change(editor, { target: { value: long } });
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value.startsWith(long)).toBe(true);
  });

  // What the editor flags as an error is not rewritten: here the alias
  // would be replaced by a mapping, and the admin's intent lost.
  it('a chip leaves a YAML with an unknown alias alone', async () => {
    const editor = await openEditor();
    const text = 'priority: 10\noverrides: *nowhere\n';
    fireEvent.change(editor, { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value).toBe(text);
  });

  // An emptied editor, or the scaffold's empty `overrides:`, is no error.
  it.each([
    ['an empty YAML', ''],
    ['a comment alone', '# nothing yet\n'],
    ['an empty overrides key', 'priority: 1\noverrides:\n'],
  ])('a chip writes its field into %s', async (_what, text) => {
    const editor = await openEditor();
    fireEvent.change(editor, { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'homeSize' }));
    expect(editor.value).toMatch(/overrides:\n\s+allowedFields:\n\s+- homeSize/);
    expect(editor.value.startsWith(text.split('overrides:')[0])).toBe(true);
  });
});

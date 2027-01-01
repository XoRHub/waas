// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parse as parseYamlText } from 'yaml';
import { leftTo, poll, renderPage, tabName } from '@/test/page';
import { signIn } from '@/test/render';
import { keepsItsSteps } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import { ApiError } from '@/lib/api';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
import { PolicyPage, policyPath } from './PolicyPage';

// The skeleton the api-server generates from UpsertPolicyInput: its numbers
// and booleans are examples, which a policy must not take for its own.
const scaffold = `priority: 0 # higher wins; 0 = default fallback
subjects: [] # [] = every authenticated user
images: [] # catalog entry names; [] = the whole enabled catalog
limits:
    maxWorkspaces: 3 # simultaneous workspaces per user (paused included)
    maxRunningWorkspaces: 0 # running workspaces per user; paused excluded
    perWorkspace:
        cpu: "" # desktop cap; e.g. "2" — empty = no cap
        memory: "" # desktop cap; e.g. 4Gi
        home: "" # home volume cap; e.g. 20Gi
        sidecars: {} # e.g. {cpu: 500m, memory: 256Mi}
    aggregate: {} # sum across the user's workspaces
    defaults: {} # portal pre-selection (display-only)
lifecycle: {} # Go durations
clipboard:
    copyFromWorkspace: true # workspace → local clipboard
    pasteToWorkspace: true # local clipboard → workspace
    maxCopyBytes: null
    maxPasteBytes: null
fileTransfer:
    upload: false
    download: false
    maxUploadBytes: null
audio:
    playback: false
    microphone: false
watermark: ""
overrides:
    allowedFields: [] # [] forbids every override
remoteWorkspaces: false
`;

const POLICIES = '/api/v1/admin/policies';
const LIST = '/admin/policies';
const pp = en.admin.policiesPage;

// Every field of the payload, and each right in a state that is not the one
// its absent key means.
const payload = {
  priority: 200,
  subjects: [
    { kind: 'Group', name: 'dev' },
    { kind: 'User', name: 'alice' },
  ],
  images: ['ubuntu', 'gone'],
  limits: {
    maxWorkspaces: 8,
    maxRunningWorkspaces: 0,
    perWorkspace: {
      cpu: '8',
      memory: '16Gi',
      home: '50Gi',
      sidecars: { cpu: '0', memory: '256Mi' },
    },
    aggregate: { cpu: '16', memory: '32Gi', storage: '100Gi' },
    defaults: { cpu: '2', memory: '4Gi' },
  },
  lifecycle: { idleSuspendAfter: '2h0m0s', idleDisconnectAfter: '15m0s', maxLifetime: '720h0m0s' },
  clipboard: {
    copyFromWorkspace: false,
    pasteToWorkspace: true,
    maxCopyBytes: 1024,
    maxPasteBytes: 2048,
  },
  fileTransfer: { upload: true, download: false, maxUploadBytes: 1048576 },
  audio: { playback: false, microphone: true },
  watermark: '{user} %H:%M',
  // The empty list: every override forbidden, not the block left out.
  overrides: { allowedFields: [] as string[] },
  remoteWorkspaces: true,
};
const rich = { name: 'rich', ...payload };
// As the server lists a policy that says nothing: every right left out.
const sparse = { name: 'sparse', priority: 10, limits: {} };
const everyone = { name: 'standard', priority: 0, limits: { maxWorkspaces: 2 } };

const apiMock = createApiMock({
  '/api/v1/meta/scaffold/workspacepolicy': { scaffold },
  '/api/v1/meta/override-fields': [
    { name: 'resources', description: 'CPU and memory' },
    { name: 'schedule', description: 'Schedule' },
  ],
  '/api/v1/admin/groups': ['dev', 'ops'],
  '/api/v1/admin/images': [
    { name: 'ubuntu', displayName: 'Ubuntu', image: 'r/ubuntu:24.04', enabled: true },
    { name: 'kasm', displayName: 'Kasm', registry: 'r/kasm', enabled: true },
  ],
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

const saveButton = () => screen.getByRole('button', { name: en.app.save });
const continueButton = () => screen.getByRole('button', { name: en.portal.create.continue });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const tab = (name: string) => userEvent.click(screen.getByRole('button', { name: tabName(name) }));
const group = (name: string) => within(screen.getByRole('group', { name }));
const mode = (name: string) =>
  userEvent.click(group(en.admin.editor.mode).getByRole('button', { name }));
const yamlEditor = () => screen.getByLabelText<HTMLTextAreaElement>(pp.yaml.label);
const typeYaml = (text: string) => fireEvent.change(yamlEditor(), { target: { value: text } });
const put = () => apiMock.api.put.mock.calls[0] as unknown as [string, Record<string, unknown>];
const saved = async () => {
  await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
  return put()[1];
};

/** The editor of a stored policy, reached from the list. */
const edit = async (name = 'rich') => {
  renderPage(`${LIST}/:name`, <PolicyPage />, [LIST, `${LIST}/${name}`]);
  await screen.findByRole('button', { name: en.app.save });
};
const create = async () => {
  renderPage(`${LIST}/new`, <PolicyPage />, [LIST, `${LIST}/new`]);
  await screen.findByRole('group', { name: en.admin.editor.mode });
};

beforeEach(() => {
  apiMock.api.put.mockClear();
  apiMock.route(POLICIES, [rich, sparse, everyone]);
  signIn({ username: 'admin', role: 'admin' });
});

describe('a stored policy', () => {
  it('opens by the name in the address, its name fixed, nothing to save', async () => {
    expect(policyPath()).toBe(`${LIST}/new`);
    expect(policyPath('rich')).toBe(`${LIST}/rich`);
    await edit();
    expect(screen.getByRole('heading', { level: 1, name: 'rich' })).toBeInTheDocument();
    expect(field(en.governance.name)).toHaveValue('rich');
    expect(field(en.governance.name)).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });

  it('says an unknown name does not exist', async () => {
    renderPage(`${LIST}/:name`, <PolicyPage />, `${LIST}/nope`);
    expect(await screen.findByText(pp.notFound)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.app.save })).toBeNull();
  });

  it('shows every field of the payload in the form', async () => {
    await edit();
    expect(field(pp.priority)).toHaveValue(200);
    expect(screen.getAllByLabelText(pp.subjectName).map((el) => el.getAttribute('value'))).toEqual([
      'dev',
      'alice',
    ]);
    expect(
      screen.getAllByLabelText<HTMLSelectElement>(pp.subjectKind).map((el) => el.value),
    ).toEqual(['Group', 'User']);

    await tab(pp.steps.limits);
    expect(field(pp.maxWorkspaces)).toHaveValue(8);
    // None at all, which the empty field would not say.
    expect(field(pp.maxRunning)).toHaveValue(0);
    expect(group(pp.perWorkspace).getByLabelText(pp.home)).toHaveValue('50Gi');
    expect(group(pp.aggregate).getByLabelText(en.governance.storage)).toHaveValue('100Gi');
    expect(group(pp.defaults).getByLabelText(en.portal.cpu)).toHaveValue('2');
    expect(group(en.governance.sidecarsCap).getByLabelText(en.portal.cpu)).toHaveValue('0');

    await tab(pp.steps.duration);
    expect(field(pp.idleDisconnectAfter)).toHaveValue('15m0s');
    expect(field(pp.idleSuspendAfter)).toHaveValue('2h0m0s');
    expect(field(pp.maxLifetime)).toHaveValue('720h0m0s');
    expect(screen.getByText(pp.lifetimeWarning)).toBeInTheDocument();

    await tab(pp.steps.exchanges);
    expect(field(pp.copy)).not.toBeChecked();
    expect(field(pp.paste)).toBeChecked();
    expect(field(pp.maxCopyBytes)).toHaveValue(1024);
    expect(field(pp.maxPasteBytes)).toHaveValue(2048);
    expect(field(pp.upload)).toBeChecked();
    expect(field(pp.download)).not.toBeChecked();
    expect(field(pp.maxUploadBytes)).toHaveValue(1048576);
    expect(field(pp.playback)).not.toBeChecked();
    expect(field(pp.microphone)).toBeChecked();
    expect(field(pp.watermark)).toHaveValue('{user} %H:%M');

    await tab(pp.steps.rights);
    expect(field(pp.remoteAllowed)).toBeChecked();
    expect(group(pp.images).getByLabelText('Ubuntu')).toBeChecked();
    expect(group(pp.images).getByLabelText('Kasm')).not.toBeChecked();
    // Stored, no longer in the catalog: shown, so that it can be dropped.
    expect(group(pp.images).getByLabelText('gone')).toBeChecked();
    expect(field(pp.restrictOverrides)).toBeChecked();
    // From the server's registry.
    expect(group(pp.allowedFields).getByLabelText('resources')).not.toBeChecked();
    expect(group(pp.allowedFields).getByLabelText('schedule')).not.toBeChecked();
  });

  it('shows a right the policy leaves out as the server reads it', async () => {
    await edit('sparse');
    await tab(pp.steps.exchanges);
    expect(field(pp.copy)).toBeChecked();
    expect(field(pp.paste)).toBeChecked();
    expect(field(pp.upload)).not.toBeChecked();
    expect(field(pp.download)).not.toBeChecked();
    expect(field(pp.playback)).not.toBeChecked();
    expect(field(pp.microphone)).not.toBeChecked();
    await tab(pp.steps.rights);
    expect(field(pp.remoteAllowed)).not.toBeChecked();
    expect(field(pp.restrictOverrides)).not.toBeChecked();
    expect(screen.queryByRole('group', { name: pp.allowedFields })).toBeNull();
  });

  it('saves every field as it was but the one changed', async () => {
    await edit();
    type(pp.priority, '300');
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({ ...payload, priority: 300 });
    expect(put()[0]).toBe(`${POLICIES}/rich`);
    await leftTo(LIST);
  });

  it('saves over the version it opened on only, and says the policy changed since', async () => {
    const version = { uid: 'u1', generation: 3 };
    apiMock.route(POLICIES, [{ ...rich, ...version }]);
    await edit();
    apiMock.route(POLICIES, [{ ...rich, ...version, generation: 4, priority: 1 }]);
    await poll();
    await screen.findByText(pp.warn.changedMeanwhile);
    await mode('YAML');
    expect(yamlEditor().value).not.toContain('generation');
    typeYaml(yamlEditor().value.replace(/^priority: .*$/m, 'priority: 42'));
    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, detail: 'changed' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.changedMeanwhile)).toBeInTheDocument();
    expect(put()[1]).toEqual({ ...payload, priority: 42, ...version });

    apiMock.api.put.mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'gone' }),
    );
    await userEvent.click(saveButton());
    expect(await screen.findByText(en.admin.editor.deletedMeanwhile)).toBeInTheDocument();
  });

  it('writes no right the policy left out', async () => {
    await edit('sparse');
    type(pp.priority, '20');
    await userEvent.click(saveButton());
    // No clipboard, files, sound nor overrides block: none was there.
    expect(await saved()).toEqual({ priority: 20 });
  });

  it('writes a right once its control is used, each state apart', async () => {
    await edit('sparse');
    await tab(pp.steps.exchanges);
    await userEvent.click(field(pp.copy));
    await userEvent.click(field(pp.upload));
    await userEvent.click(field(pp.microphone));
    await tab(pp.steps.rights);
    await userEvent.click(field(pp.restrictOverrides));
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({
      priority: 10,
      clipboard: { copyFromWorkspace: false },
      fileTransfer: { upload: true, download: false },
      audio: { playback: false, microphone: true },
      // Restricted with nothing ticked: every override forbidden.
      overrides: { allowedFields: [] },
    });
  });

  it('lifts the restriction on overrides only when asked to', async () => {
    await edit();
    await tab(pp.steps.rights);
    await userEvent.click(group(pp.allowedFields).getByLabelText('schedule'));
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({ ...payload, overrides: { allowedFields: ['schedule'] } });
  });

  it('drops the overrides block when the restriction is unticked', async () => {
    await edit();
    await tab(pp.steps.rights);
    await userEvent.click(field(pp.restrictOverrides));
    await userEvent.click(saveButton());
    const { overrides: _overrides, ...rest } = payload;
    void _overrides;
    expect(await saved()).toEqual(rest);
  });

  it('edits whom it is for', async () => {
    await edit();
    await userEvent.click(
      screen.getByRole('button', { name: pp.removeSubject.replace('{{name}}', 'alice') }),
    );
    await userEvent.click(screen.getByRole('button', { name: `+ ${pp.addSubject}` }));
    fireEvent.change(screen.getAllByLabelText(pp.subjectName)[1], { target: { value: 'ops' } });
    await userEvent.click(saveButton());
    expect((await saved()).subjects).toEqual([
      { kind: 'Group', name: 'dev' },
      { kind: 'Group', name: 'ops' },
    ]);
  });
});

describe('the changes of a stored policy not saved yet', () => {
  const tabOf = (name: string) => screen.getByRole('button', { name: tabName(name) });
  const { check: _check, ...tabs } = pp.steps;
  void _check;
  /** The tabs that carry the dot. */
  const dotted = () =>
    Object.values(tabs).filter((name) => within(tabOf(name)).queryByRole('img') !== null);

  it('are marked on the tab that holds them and in the footer, until undone', async () => {
    await edit();
    expect(dotted()).toEqual([]);
    expect(screen.queryByText(en.app.unsaved)).toBeNull();

    type(pp.priority, '50');
    expect(dotted()).toEqual([pp.steps.who]);
    expect(tabOf(pp.steps.who)).toHaveAccessibleName(`${pp.steps.who} ${en.tabs.changed}`);
    expect(screen.getByText(en.app.unsaved)).toBeInTheDocument();

    await tab(pp.steps.exchanges);
    type(pp.watermark, 'x');
    expect(dotted()).toEqual([pp.steps.who, pp.steps.exchanges]);

    type(pp.watermark, payload.watermark);
    type(pp.priority, '200');
    expect(dotted()).toEqual([]);
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
  });

  it('are confirmed once the server saved them', async () => {
    await edit();
    type(pp.priority, '50');
    let answer = () => {};
    apiMock.api.put.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ data: rich }))),
    );
    await userEvent.click(saveButton());
    await saved();
    expect(useToastStore.getState().toast).toBeNull();
    answer();
    await leftTo(LIST);
    expect(useToastStore.getState().toast).toMatchObject({
      message: en.toast.saved,
      tone: 'success',
    });
  });
});

describe('a policy as YAML', () => {
  it('copies its text, and says when the browser refuses', async () => {
    // Its clipboard is the one the page writes to.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await edit();
    await mode('YAML');
    try {
      await user.click(screen.getByRole('button', { name: en.app.copy }));
      expect(writeText).toHaveBeenCalledWith(yamlEditor().value);
      await waitFor(() =>
        expect(useToastStore.getState().toast).toMatchObject({
          message: en.toast.yamlCopied,
          tone: 'success',
        }),
      );

      writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
      await user.click(screen.getByRole('button', { name: en.app.copy }));
      await waitFor(() =>
        expect(useToastStore.getState().toast).toMatchObject({
          message: en.toast.copyBlocked,
          tone: 'error',
        }),
      );
      // A retry that works takes the failure away.
      await user.click(screen.getByRole('button', { name: en.app.copy }));
      await waitFor(() =>
        expect(useToastStore.getState().toast).toMatchObject({ message: en.toast.yamlCopied }),
      );
      // The form is not submitted by the button.
      expect(apiMock.api.put).not.toHaveBeenCalled();
    } finally {
      writeText.mockRestore();
    }
  });

  it('shows every field and saves them back unchanged', async () => {
    await edit();
    await mode('YAML');
    expect(parseYamlText(yamlEditor().value)).toEqual(rich);
    // Back and forth, nothing typed: nothing to save.
    await mode(en.admin.editor.modeForm);
    expect(saveButton()).toBeDisabled();
    await mode('YAML');
    typeYaml(yamlEditor().value.replace('priority: 200', 'priority: 300'));
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({ ...payload, priority: 300 });
  });

  it('shows the keys a policy leaves out empty, and saves none of them', async () => {
    await edit('sparse');
    await mode('YAML');
    const shown = parseYamlText(yamlEditor().value) as Record<string, Record<string, unknown>>;
    // Not the examples of the scaffold: 3 workspaces, none running.
    expect(shown.limits).toMatchObject({ maxWorkspaces: null, maxRunningWorkspaces: null });
    expect(shown.clipboard).toEqual({
      copyFromWorkspace: null,
      pasteToWorkspace: null,
      maxCopyBytes: null,
      maxPasteBytes: null,
    });
    expect(shown.fileTransfer).toMatchObject({ upload: null, download: null });
    // Not its empty list, which would forbid every override.
    expect(shown.overrides).toBeNull();
    typeYaml(yamlEditor().value.replace('priority: 10', 'priority: 20'));
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({ priority: 20 });
  });

  it('brings what was typed there back into the form', async () => {
    await edit('sparse');
    await mode('YAML');
    typeYaml('name: sparse\npriority: 10\nclipboard:\n  pasteToWorkspace: false\n');
    await mode(en.admin.editor.modeForm);
    await tab(pp.steps.exchanges);
    expect(field(pp.copy)).toBeChecked();
    expect(field(pp.paste)).not.toBeChecked();
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({ priority: 10, clipboard: { pasteToWorkspace: false } });
  });

  it.each([
    ['a key the server would drop', 'foo: 1', /foo: unknown key/],
    [
      'a typo in a map of limits',
      'limits:\n  aggregate:\n    storrage: 10Gi',
      /limits\.aggregate\.storrage: unknown key/,
    ],
    ['a typo in a duration', 'lifecycle:\n  maxLifetme: 1h', /lifecycle\.maxLifetme: unknown key/],
    ['a priority that is no number', 'priority: high', /priority: must be a number/],
    [
      'a right that is no boolean',
      'fileTransfer:\n  download: yes please',
      /fileTransfer\.download: must be true or false/,
    ],
    [
      'a quantity that is a number',
      'limits:\n  perWorkspace:\n    cpu: 4',
      /limits\.perWorkspace\.cpu: must be text/,
    ],
    ['an empty list item', 'images:\n  -', /images\[0\]: empty list item/],
    ['a subject without a name', 'subjects:\n  - kind: Group', /subjects\[0\]\.name: required/],
    [
      'a subject of another kind',
      'subjects:\n  - kind: Team\n    name: x',
      /kind must be User or Group \(got "Team"\)/,
    ],
    ['an overrides block without its list', 'overrides: {}', /overrides\.allowedFields: required/],
    [
      'an override field the server does not know',
      'overrides:\n  allowedFields: [bogus]',
      /unknown field "bogus" \(known: resources, schedule\)/,
    ],
    [
      'a clipboard size out of range',
      'clipboard:\n  maxCopyBytes: 0',
      /clipboard\.maxCopyBytes: must be a whole number/,
    ],
    [
      'an upload size under 1024',
      'fileTransfer:\n  maxUploadBytes: 1023',
      /fileTransfer\.maxUploadBytes: must be a whole number/,
    ],
    [
      'a negative sidecars cap',
      'limits:\n  perWorkspace:\n    sidecars:\n      memory: -64Mi',
      /limits\.perWorkspace\.sidecars\.memory: must not be negative/,
    ],
    [
      'a sidecars cap that is no quantity',
      'limits:\n  perWorkspace:\n    sidecars:\n      memory: lots',
      /limits\.perWorkspace\.sidecars\.memory: must be a quoted quantity/,
    ],
    ['a watermark a shell would expand', 'watermark: $HOME', /watermark: single quotes, \$/],
    ['a negative priority', 'priority: -1', /priority: must be a whole number/],
    [
      'a fraction of a workspace',
      'limits:\n  maxWorkspaces: 1.5',
      /limits\.maxWorkspaces: must be a whole number/,
    ],
    [
      'a negative count of running workspaces',
      'limits:\n  maxRunningWorkspaces: -1',
      /limits\.maxRunningWorkspaces: must be a whole number/,
    ],
    [
      'a negative aggregate',
      'limits:\n  aggregate:\n    storage: -1Gi',
      /limits\.aggregate\.storage: must not be negative/,
    ],
    ['another name', 'name: other', /a stored policy keeps its name \(rich\)/],
    ['a text that is no mapping', '- a', /the policy must be a YAML mapping/],
  ])('refuses %s', async (_what, text, message) => {
    await edit();
    await mode('YAML');
    typeYaml(text.startsWith('name:') || text.startsWith('-') ? text : `name: rich\n${text}\n`);
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(apiMock.api.put).not.toHaveBeenCalled();
    // Nor does it reach the form.
    await mode(en.admin.editor.modeForm);
    expect(yamlEditor()).toBeInTheDocument();
  });

  it('accepts a zero sidecars cap: it forbids them, it is not "no cap"', async () => {
    await edit('sparse');
    await mode('YAML');
    typeYaml(
      'name: sparse\npriority: 10\nlimits:\n  perWorkspace:\n    sidecars:\n      cpu: "0"\n',
    );
    await userEvent.click(saveButton());
    expect(await saved()).toEqual({
      priority: 10,
      limits: { perWorkspace: { sidecars: { cpu: '0' } } },
    });
  });
});

describe('a new policy', () => {
  const through = async (name: string) => {
    await create();
    type(en.governance.name, name);
    for (let step = 0; step < 5; step++) await userEvent.click(continueButton());
    return screen.getByRole('button', { name: en.app.create });
  };

  it('is asked for in steps, and created closed to overrides', async () => {
    const createButton = await through('interns');
    await userEvent.click(createButton);
    expect(await saved()).toEqual({ priority: 100, overrides: { allowedFields: [] } });
    expect(put()[0]).toBe(`${POLICIES}/interns`);
    await leftTo(LIST);
  });

  it('shows on its last step what each step holds, with the way back to it', async () => {
    await through('interns');
    const reviewed = (step: string) => within(screen.getByRole('region', { name: step }));
    expect(reviewed(pp.steps.who).getByText('interns')).toBeInTheDocument();
    expect(reviewed(pp.steps.limits).getByText(pp.maxWorkspaces)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', {
        name: en.review.editSection.replace('{{section}}', pp.steps.limits),
      }),
    );
    expect(
      screen.getByRole('heading', { level: 2, name: pp.stepTitle.limits }),
    ).toBeInTheDocument();
    // What was entered is found again, there and on the step before.
    type(pp.maxWorkspaces, '4');
    expect(field(en.governance.name)).toHaveValue('interns');
    for (let step = 0; step < 4; step++) await userEvent.click(continueButton());
    expect(reviewed(pp.steps.limits).getByText('4')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(await saved()).toMatchObject({ limits: { maxWorkspaces: 4 } });
    await leftTo(LIST);
    expect(useToastStore.getState().toast).toMatchObject({
      message: en.toast.policyCreated,
      tone: 'success',
    });
  });

  it('keeps its steps accepted on the way back, each holding what it needs', async () => {
    await through('interns');
    type(pp.maxWorkspaces, '4');
    await keepsItsSteps({
      names: Object.values(pp.steps),
      spoil: () => type(pp.maxWorkspaces, '-1'),
      mend: () => type(pp.maxWorkspaces, '5'),
      kept: () => expect(field(pp.maxWorkspaces)).toHaveValue(4),
    });
  });

  it('does not leave its first step without a name', async () => {
    await create();
    await userEvent.click(continueButton());
    expect(screen.getByRole('heading', { level: 2, name: pp.stepTitle.who })).toBeInTheDocument();
    expect(field(en.governance.name)).toBeInvalid();
  });

  it('refuses the name of a stored policy: the save would write over it', async () => {
    const createButton = await through('rich');
    await userEvent.click(createButton);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      pp.nameTaken.replace('{{name}}', 'rich'),
    );
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('refuses that name typed as YAML too', async () => {
    await create();
    await mode('YAML');
    typeYaml('name: sparse\npriority: 5\n');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      pp.nameTaken.replace('{{name}}', 'sparse'),
    );
    expect(apiMock.api.put).not.toHaveBeenCalled();
  });

  it('starts its YAML from the keys of the scaffold, without its examples', async () => {
    await create();
    await mode('YAML');
    const shown = parseYamlText(yamlEditor().value) as Record<string, Record<string, unknown>>;
    expect(shown.limits.maxWorkspaces).toBeNull();
    expect(shown.overrides).toEqual({ allowedFields: [] });
    typeYaml(yamlEditor().value.replace('name: ""', 'name: interns'));
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));
    expect(await saved()).toEqual({ priority: 100, overrides: { allowedFields: [] } });
    expect(put()[0]).toBe(`${POLICIES}/interns`);
  });

  it('warns on its last step of what the admin may not have meant', async () => {
    await through('everybody');
    const warnings = within(screen.getByRole('status'));
    // For everyone at priority 100: before the two policies under it.
    expect(
      warnings.getByText(pp.warn.hides.replace('{{names}}', 'sparse, standard')),
    ).toBeInTheDocument();
    expect(warnings.getByText(pp.warn.workspacesUnlimited)).toBeInTheDocument();
    expect(warnings.getByText(pp.warn.storageUnlimited)).toBeInTheDocument();
  });

  it('says in words what the policy does, beside its form', async () => {
    await create();
    const words = within(screen.getByRole('heading', { name: pp.inWords }).closest('section')!);
    expect(words.getByText(en.governance.everyone)).toBeInTheDocument();
    expect(words.getByText(pp.workspacesUnlimited)).toBeInTheDocument();
    const lines = words.getAllByRole('listitem').map((item) => item.textContent);
    expect(lines).toContain(`${en.app.granted} ${pp.rights.copy}`);
    expect(lines).toContain(`${en.app.refused} ${pp.rights.upload}`);
  });
});

describe('the warnings of an edit', () => {
  const lifetime = pp.warn.lifetime.replace('{{duration}}', '30 days');

  it('say that older workspaces go, in the tabs and as YAML', async () => {
    await edit();
    expect(screen.getByText(lifetime)).toBeInTheDocument();
    await mode('YAML');
    // Twice: beside the YAML, and in the form kept hidden behind it.
    expect(screen.getAllByText(lifetime)).toHaveLength(2);
    typeYaml('name: rich\nlifecycle:\n  maxLifetime: -1h\n');
    expect(screen.queryByText(lifetime)).toBeNull();
  });

  it('say when it comes to apply to everyone and to the whole catalog', async () => {
    await edit();
    expect(screen.queryByText(pp.warn.nowEveryone)).toBeNull();
    await mode('YAML');
    typeYaml('name: rich\npriority: 200\n');
    expect(screen.getAllByText(pp.warn.nowEveryone)).toHaveLength(2);
    expect(screen.getAllByText(pp.warn.nowWholeCatalog)).toHaveLength(2);
  });

  it('name the policies with a lifetime that people may move to', async () => {
    apiMock.route(POLICIES, [
      sparse,
      { ...everyone, lifecycle: { maxLifetime: '1h0m0s' } },
      { name: 'forever', priority: 0, lifecycle: { maxLifetime: '0s' } },
    ]);
    const moved = pp.warn.moved.replace('{{names}}', 'standard');
    await edit('sparse');
    expect(screen.queryByText(moved)).toBeNull();
    type(pp.priority, '20');
    expect(screen.getByText(moved)).toBeInTheDocument();
  });

  it('say that the policy was saved by someone else meanwhile', async () => {
    const version = { uid: 'u1', generation: 1 };
    apiMock.route(POLICIES, [{ ...sparse, ...version }]);
    renderPage(`${LIST}/:name`, <PolicyPage />, `${LIST}/sparse`);
    await screen.findByRole('button', { name: en.app.save });
    expect(screen.queryByText(pp.warn.changedMeanwhile)).toBeNull();
    // Created again the same: refused by the server all the same.
    apiMock.route(POLICIES, [{ ...sparse, ...version, uid: 'u2' }]);
    await poll();
    expect(await screen.findByText(pp.warn.changedMeanwhile)).toBeInTheDocument();
  });
});

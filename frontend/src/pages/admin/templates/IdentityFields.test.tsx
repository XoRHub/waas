// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { StepButtons } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import type { TemplateInput } from '@/hooks/useApi';
import en from '@/i18n/locales/en.json';
import { TemplateEditor } from './TemplateEditor';

const apiMock = createApiMock({
  '/api/v1/meta/protocols': [],
  '/api/v1/meta/override-fields': [],
  '/api/v1/meta/placeholders': [],
});
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

const labels = en.admin.templatesPage;

// A home volume as only kubectl/GitOps can write it: the form has a
// control for the size, the class and the mount path, nothing else.
const stored = (): NonNullable<TemplateInput['homeVolume']> => ({
  mountPath: '/data',
  volumeClaimTemplate: {
    metadata: { labels: { team: 'blue' }, annotations: { tier: 'gold' } },
    spec: {
      accessModes: ['ReadWriteMany'],
      volumeMode: 'Filesystem',
      volumeName: 'pv-42',
      selector: {},
      storageClassName: 'longhorn',
      resources: { requests: { storage: '20Gi' }, limits: { storage: '50Gi' } },
    },
  },
});

const renderGeneral = (homeVolume?: TemplateInput['homeVolume']) => {
  signIn({ username: 'admin', role: 'admin' });
  // A new template: its home volume is asked for with its size.
  renderWithProviders(
    <>
      <TemplateEditor
        isNew
        initial={{
          name: 'tpl1',
          displayName: 'Tpl 1',
          os: 'linux',
          image: 'img:1',
          protocols: [{ name: 'vnc', port: 5901, default: true }],
          homeVolume,
        }}
        onClose={() => {}}
      />
      <StepButtons names={{ [labels.tabRights]: 'access', 'to check': 'check' }} />
    </>,
    '/?step=size',
  );
  const group = within(screen.getByRole('group', { name: labels.homeVolumeGroup }));
  return {
    size: group.getByLabelText(labels.homeSize),
    storageClass: group.getByLabelText(labels.storageClass),
    mountPath: group.getByLabelText(new RegExp(`^${labels.homeMountPath}`)),
  };
};

/** Creates the template from its last step. */
const create = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'to check' }));
  await userEvent.click(screen.getByRole('button', { name: en.app.create }));
};

/** Saves and returns the homeVolume the dialog posts. */
const savedHomeVolume = async () => {
  await create();
  await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
  const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
  return calls[calls.length - 1][1].homeVolume;
};

describe('the Home volume fieldset of the General tab', () => {
  it('frames the three home fields, with their labels, placeholders and hint; OS stays out', () => {
    const { size, storageClass, mountPath } = renderGeneral(stored());
    expect(size).toHaveValue('20Gi');
    expect(storageClass).toHaveValue('longhorn');
    expect(storageClass).toHaveAttribute('placeholder', labels.storageClassDefault);
    expect(mountPath).toHaveValue('/data');
    expect(mountPath).toHaveAttribute('placeholder', '/home/waas_user');

    const group = screen.getByRole('group', { name: labels.homeVolumeGroup });
    expect(within(group).getByText(labels.homeMountPathHint)).toBeInTheDocument();
    expect(within(group).getAllByRole('textbox')).toHaveLength(3);
    expect(group).not.toContainElement(screen.getByLabelText(labels.os));
  });

  it.each([
    ['size', '30Gi'],
    ['storageClass', 'ceph'],
    ['mountPath', '/home/custom'],
  ] as const)('editing %s writes its nested key and keeps every other', async (name, text) => {
    const inputs = renderGeneral(stored());
    fireEvent.change(inputs[name], { target: { value: text } });

    const want = stored();
    const spec = want.volumeClaimTemplate!.spec!;
    if (name === 'size') spec.resources!.requests!.storage = text;
    if (name === 'storageClass') spec.storageClassName = text;
    if (name === 'mountPath') want.mountPath = text;
    expect(await savedHomeVolume()).toEqual(want);
  });

  it('flags a too-short mount path, and lets an empty one through', () => {
    const { mountPath } = renderGeneral(stored());
    fireEvent.change(mountPath, { target: { value: '/a' } });
    expect(mountPath).toBeInvalid();
    fireEvent.change(mountPath, { target: { value: '' } });
    expect(mountPath).toBeValid();
  });

  it('saves an untouched home volume as received', async () => {
    renderGeneral(stored());
    expect(await savedHomeVolume()).toEqual(stored());
  });

  it('builds the block from nothing, and leaves it undefined once emptied again', async () => {
    const { size, storageClass, mountPath } = renderGeneral(undefined);
    fireEvent.change(size, { target: { value: '20Gi' } });
    fireEvent.change(storageClass, { target: { value: 'longhorn' } });
    fireEvent.change(mountPath, { target: { value: '/data' } });
    for (const input of [size, storageClass, mountPath]) {
      fireEvent.change(input, { target: { value: '' } });
    }
    expect(await savedHomeVolume()).toBeUndefined();
  });

  it('a cleared storage class leaves the key absent, never ""', async () => {
    const { storageClass } = renderGeneral(stored());
    fireEvent.change(storageClass, { target: { value: '' } });

    const saved = await savedHomeVolume();
    expect(saved?.volumeClaimTemplate?.spec).not.toHaveProperty('storageClassName');
    expect(saved?.volumeClaimTemplate?.spec?.accessModes).toEqual(['ReadWriteMany']);
  });
});

describe('the persistent home checkbox', () => {
  const toggle = () => screen.getByRole('checkbox', { name: labels.homePersistent });

  it('on a new template swaps the claim fields for the emptyDir ones, without asking', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    renderGeneral(undefined);
    expect(toggle()).toBeChecked();
    await userEvent.click(toggle());
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(labels.storageClass)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(labels.homeSizeLimit), { target: { value: '2Gi' } });
    fireEvent.change(screen.getByLabelText(labels.homeMedium), { target: { value: 'Memory' } });
    expect(await savedHomeVolume()).toEqual({
      enabled: false,
      emptyDir: { sizeLimit: '2Gi', medium: 'Memory' },
    });
    confirm.mockRestore();
  });

  it('on a stored persistent template asks before dropping it, and stays on refusal', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signIn({ username: 'admin', role: 'admin' });
    renderWithProviders(
      <TemplateEditor
        isNew={false}
        initial={{
          name: 'tpl1',
          displayName: 'Tpl 1',
          os: 'linux',
          image: 'img:1',
          protocols: [{ name: 'vnc', port: 5901, default: true }],
        }}
        onClose={() => {}}
      />,
    );
    await userEvent.click(toggle());
    expect(confirm).toHaveBeenCalledWith(labels.homeDisableConfirm);
    expect(toggle()).toBeChecked();
    confirm.mockRestore();
  });
});

describe('the allowed groups field of the Rights tab', () => {
  const savedGroups = async () => {
    await create();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const calls = apiMock.api.post.mock.calls as unknown as Array<[string, TemplateInput]>;
    return calls[calls.length - 1][1].allowedGroups;
  };

  it('adds a group to the payload, and leaves the key off once emptied', async () => {
    renderGeneral(undefined);
    await userEvent.click(screen.getByRole('button', { name: labels.tabRights }));
    await userEvent.type(
      screen.getByPlaceholderText(en.admin.usersPage.addGroupPlaceholder),
      'team-a',
    );
    await userEvent.click(screen.getByRole('button', { name: en.admin.usersPage.addGroup }));
    expect(await savedGroups()).toEqual(['team-a']);

    await userEvent.click(screen.getByRole('button', { name: labels.tabRights }));
    await userEvent.click(screen.getByRole('button', { name: 'team-a ✕' }));
    apiMock.api.post.mockClear();
    expect(await savedGroups()).toBeUndefined();
  });
});

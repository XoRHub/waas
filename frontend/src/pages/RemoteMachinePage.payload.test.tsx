// @vitest-environment jsdom
// The whole bodies the page sends. They must not change with its layout.
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPage, tabName } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import type { RemoteWorkspace } from '@/types';
import { RemoteMachinePage } from './RemoteMachinePage';

const param = (name: string) => ({ name, kind: 'string', tier: 'ui', category: 'display' });
const apiMock = createApiMock({
  '/api/v1/meta/protocols': [
    { ...servedProtocol('vnc'), params: [param('encodings')] },
    { ...servedProtocol('rdp'), params: [param('domain')] },
    { ...servedProtocol('ssh'), params: [param('host-key')] },
  ],
  '/api/v1/me/quota': { features: { remoteWorkspaces: true } },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} }));

beforeEach(() => {
  vi.clearAllMocks();
  signIn({ username: 'marc' });
});

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const type = (label: Parameters<typeof screen.getByLabelText>[0], value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const section = (name: string) => click(tabName(name));
const next = () => click('Continue');

it('creates a machine with all it can hold', async () => {
  apiMock.route('/api/v1/remote-workspaces', []);
  renderPage('/remote/new', <RemoteMachinePage />, '/remote/new');
  await userEvent.type(await screen.findByLabelText('Name'), 'lab');
  type('Host or IP', 'lab.example');
  type(/^MAC address/, ' aa:bb:cc:dd:ee:ff ');
  await userEvent.click(await screen.findByRole('button', { name: /Add a protocol/ }));
  await click('VNC');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Port' }), { target: { value: '5901' } });
  await userEvent.click(screen.getByRole('radio', { name: 'default' }));
  await next();
  await userEvent.type(screen.getByRole('textbox', { name: 'encodings' }), 'tight');
  await next();
  type('Username', 'root');
  type('Password', 'pw');
  type('SSH private key', 'KEY');
  type('Key passphrase', 'phrase');
  await next();
  await userEvent.click(within(screen.getByRole('group', { name: 'VNC' })).getByRole('checkbox'));
  type('SSH port', '2222');
  type('SSH host key (known-hosts entry)', 'AAAA');
  type('SFTP username', 'ops');
  type('SFTP private key', 'SFTPKEY');
  type('SFTP key passphrase', 'sphrase');
  await next();
  await click('Create');

  await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledOnce());
  expect(apiMock.api.post.mock.calls[0]).toStrictEqual([
    '/api/v1/remote-workspaces',
    {
      name: 'lab',
      hostname: 'lab.example',
      macAddress: 'aa:bb:cc:dd:ee:ff',
      protocols: [
        { name: 'ssh', port: 22, default: false, params: undefined },
        {
          name: 'vnc',
          port: 5901,
          default: true,
          params: { encodings: 'tight' },
          files: true,
          sftp: { port: 2222, hostKey: 'AAAA' },
        },
      ],
      credentials: {
        username: 'root',
        password: 'pw',
        privateKey: 'KEY',
        passphrase: 'phrase',
        sftpUsername: 'ops',
        sftpPrivateKey: 'SFTPKEY',
        sftpPassphrase: 'sphrase',
      },
    },
  ]);
});

const stored = {
  id: 'r1',
  name: 'lab',
  hostname: '10.0.0.5',
  macAddress: 'aa:bb:cc:dd:ee:ff',
  protocol: 'ssh',
  port: 22,
  protocols: [
    { name: 'ssh', port: 22, default: true, files: true, params: { 'host-key': 'AAAA' } },
    { name: 'vnc', port: 5900, files: true, sftp: { port: 2222, hostKey: 'BBBB' } },
    { name: 'rdp', port: 3389, params: { domain: 'corp', unknown: 'kept' } },
  ],
  credentialKeys: ['password', 'sftp-password', 'sftp-username', 'username'],
} as RemoteWorkspace;
const unchanged = {
  name: 'lab',
  hostname: '10.0.0.5',
  macAddress: 'aa:bb:cc:dd:ee:ff',
  protocols: [
    {
      name: 'ssh',
      port: 22,
      default: true,
      files: true,
      sftp: undefined,
      params: { 'host-key': 'AAAA' },
    },
    {
      name: 'vnc',
      port: 5900,
      default: undefined,
      files: true,
      sftp: { port: 2222, hostKey: 'BBBB' },
      params: undefined,
    },
    {
      name: 'rdp',
      port: 3389,
      default: undefined,
      files: undefined,
      sftp: undefined,
      params: { domain: 'corp', unknown: 'kept' },
    },
  ],
  credentials: undefined,
};
const edit = async (change: () => Promise<void>) => {
  apiMock.route('/api/v1/remote-workspaces', [stored]);
  renderPage('/remote/:id/edit', <RemoteMachinePage />, '/remote/r1/edit');
  await screen.findByRole('button', { name: /^RDP/ });
  await change();
  await click('Save');
  await waitFor(() => expect(apiMock.api.put).toHaveBeenCalledOnce());
  expect(apiMock.api.put.mock.calls[0][0]).toBe('/api/v1/remote-workspaces/r1');
  return apiMock.api.put.mock.calls[0][1];
};

it('sends a machine nothing was changed in back as it is', async () => {
  expect(await edit(async () => {})).toStrictEqual(unchanged);
});

it('sends what each section changed, and every other value with it', async () => {
  const body = await edit(async () => {
    type('Name', 'lab2');
    await section('Credentials');
    type('Password', 'new');
    await section('Files');
    type('SFTP password', 'snew');
    await section('Settings');
    await click(/^RDP/);
    await userEvent.clear(screen.getByRole('textbox', { name: 'domain' }));
  });
  expect(body).toStrictEqual({
    ...unchanged,
    name: 'lab2',
    protocols: [
      unchanged.protocols[0],
      unchanged.protocols[1],
      { ...unchanged.protocols[2], params: { unknown: 'kept' } },
    ],
    // A password without a key deletes the stored key.
    credentials: {
      password: 'new',
      sftpPassword: 'snew',
      sftpPrivateKey: '',
      sftpPassphrase: '',
    },
  });
});

it('sends no port of 0 for a protocol out of sight', async () => {
  apiMock.route('/api/v1/remote-workspaces', [stored]);
  renderPage('/remote/:id/edit', <RemoteMachinePage />, '/remote/r1/edit');
  await userEvent.click(await screen.findByRole('button', { name: /^VNC/ }));
  await userEvent.clear(screen.getByRole('spinbutton', { name: 'Port' }));
  await click(/^RDP/);
  await section('Credentials');
  await click('Save');
  // Held back, and shown where it is missing.
  expect(apiMock.api.put).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /^VNC/ })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('spinbutton', { name: 'Port' })).toHaveValue(null);
});

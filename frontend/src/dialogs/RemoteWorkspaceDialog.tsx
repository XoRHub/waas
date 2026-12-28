import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { ProtocolParamsForm, ProtocolTabs } from '@/components/ProtocolTabs';
import { useProtocolMeta, useSaveRemoteWorkspace } from '@/hooks/useApi';
import { targetFromRemote } from '@/lib/target';
import { defaultPort } from '@/lib/viewers/registry';
import type { RemoteProtocol, RemoteWorkspace, RemoteWorkspaceInput } from '@/types';

// RemoteWorkspaceDialog: register/edit one external machine. Credentials
// are write-only (stored in a Kubernetes Secret server-side, never echoed
// back); the per-protocol endpoints use the SAME tabs + registry-driven
// form as every other protocol surface. The protocols a machine may
// serve and their ports come from the registry (/meta/protocols).

export function RemoteWorkspaceDialog({
  remote,
  onClose,
}: {
  remote: RemoteWorkspace | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const meta = useProtocolMeta();
  const metaData = meta.data?.data;
  const portOf = (name: string) => defaultPort(metaData, name, { remote: true });
  const save = useSaveRemoteWorkspace({ inlineError: true });
  const [name, setName] = useState(remote?.name ?? '');
  const [hostname, setHostname] = useState(remote?.hostname ?? '');
  const [macAddress, setMacAddress] = useState(remote?.macAddress ?? '');
  // One endpoint per protocol, same rules as the admin template editor:
  // unique names, one default. Legacy rows are synthesized by the target
  // adapter (single entry). A new machine starts on ssh (editor choice).
  // Until the first edit the list is derived, not stored: a port the
  // registry fills in shows up once it has loaded.
  const [edited, setEdited] = useState<RemoteProtocol[] | null>(null);
  const protocols =
    edited ??
    (remote
      ? targetFromRemote(remote).protocols.map((p) => ({
          name: p.name,
          port: p.port ?? portOf(p.name),
          default: p.default,
          params: p.params,
          files: p.files,
          sftp: p.sftp,
        }))
      : [{ name: 'ssh', port: portOf('ssh'), default: true }]);
  const setProtocols = (update: (prev: RemoteProtocol[]) => RemoteProtocol[]) =>
    setEdited((prev) => update(prev ?? protocols));
  const [tab, setTab] = useState(() => protocols[0]?.name ?? '');
  const [creds, setCreds] = useState({
    username: '',
    password: '',
    privateKey: '',
    passphrase: '',
    sftpUsername: '',
    sftpPassword: '',
    sftpPrivateKey: '',
    sftpPassphrase: '',
  });

  const names = protocols.map((p) => p.name);
  const current = protocols.find((p) => p.name === tab);
  const metaOf = (name?: string) => metaData?.find((p) => p.name === name);
  // The endpoints whose Files (SFTP) need an SSH login of their own (vnc:
  // the screen's password is not an SSH one).
  const sftpLogin = protocols.some((p) => p.files && metaOf(p.name)?.remoteSftpLogin);
  // The server deletes stored secrets once their target moves: every one on
  // another host, the SSH login on another SSH port.
  const sftpPortOf = (list: { name: string; sftp?: { port?: number } }[]) =>
    list.find((p) => metaOf(p.name)?.remoteSftpLogin)?.sftp?.port || 22;
  const hostMoved = !!remote && hostname.trim().toLowerCase() !== remote.hostname.toLowerCase();
  const sftpMoved =
    !!remote &&
    (hostMoved || sftpPortOf(protocols) !== sftpPortOf(targetFromRemote(remote).protocols));
  const keeps = (key: keyof typeof creds) =>
    !!remote && !(key.startsWith('sftp') ? sftpMoved : hostMoved && key !== 'username');
  // Stored or being typed: a username and a password or key, the rule the
  // server applies before it serves any file.
  const hasCred = (key: keyof typeof creds, stored: string) =>
    creds[key] !== '' || (!sftpMoved && !!remote?.credentialKeys?.includes(stored));
  const sftpLoginSet =
    hasCred('sftpUsername', 'sftp-username') &&
    (hasCred('sftpPassword', 'sftp-password') || hasCred('sftpPrivateKey', 'sftp-private-key'));
  // A pre-lot-4 body the browser still caches has no remoteAllowed.
  const unused = (metaData ?? [])
    .filter((p) => (p.remoteAllowed ?? false) && !names.includes(p.name))
    .map((p) => p.name);
  const patchCurrent = (patch: Partial<RemoteProtocol>) =>
    setProtocols((prev) => prev.map((p) => (p.name === tab ? { ...p, ...patch } : p)));
  const addProtocol = (name: string) => {
    setProtocols((prev) => [...prev, { name, port: portOf(name), default: prev.length === 0 }]);
    setTab(name);
  };
  const removeProtocol = (name: string) => {
    setProtocols((prev) => {
      const next = prev.filter((p) => p.name !== name);
      if (next.length > 0 && !next.some((p) => p.default)) next[0] = { ...next[0], default: true };
      setTab(next[0]?.name ?? '');
      return next;
    });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanedProtocols = protocols.map((p) => {
      const cleaned = Object.fromEntries(
        Object.entries(p.params ?? {}).filter(([, v]) => v !== ''),
      );
      return { ...p, params: Object.keys(cleaned).length > 0 ? cleaned : undefined };
    });
    // Empty fields are omitted = "keep the stored value" on edit; the SSH
    // login of the files only goes with its fieldset on screen.
    const credentials = Object.fromEntries(
      Object.entries(creds).filter(([k, v]) => v !== '' && (sftpLogin || !k.startsWith('sftp'))),
    ) as NonNullable<RemoteWorkspaceInput['credentials']>;
    // guacd uses a key over the password: a new password alone replaces
    // the stored key, which the form could not remove otherwise.
    if (credentials.sftpPassword && !credentials.sftpPrivateKey)
      Object.assign(credentials, { sftpPrivateKey: '', sftpPassphrase: '' });
    const input: RemoteWorkspaceInput = {
      name,
      hostname,
      protocols: cleanedProtocols,
      macAddress: macAddress.trim() || undefined,
      credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
    };
    save.mutate({ id: remote?.id, input }, { onSuccess: onClose });
  };

  const keyField = (key: keyof typeof creds, label: string) => (
    <label className="block">
      <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <textarea
        rows={3}
        autoComplete="off"
        spellCheck={false}
        className="mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs dark:border-slate-600 dark:bg-slate-700 dark:text-white"
        placeholder={keeps(key) ? t('remote.keepStored') : '-----BEGIN OPENSSH PRIVATE KEY-----'}
        value={creds[key]}
        onChange={(e) => setCreds((c) => ({ ...c, [key]: e.target.value }))}
      />
    </label>
  );
  const credField = (key: keyof typeof creds, label: string, type = 'text') => (
    <label className="block">
      <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <input
        type={type}
        autoComplete="off"
        className="mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
        placeholder={keeps(key) ? t('remote.keepStored') : ''}
        value={creds[key]}
        onChange={(e) => setCreds((c) => ({ ...c, [key]: e.target.value }))}
      />
    </label>
  );

  return (
    <Dialog
      title={remote ? t('remote.edit') : t('remote.add')}
      onClose={onClose}
      onSubmit={onSubmit}
      footer={
        <>
          {save.isError && <p className="mr-auto text-sm text-red-600">{save.error.message}</p>}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
          >
            {t('app.cancel')}
          </button>
          <button
            type="submit"
            disabled={save.isPending}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {remote ? t('app.save') : t('app.create')}
          </button>
        </>
      }
    >
      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">{t('remote.name')}</span>
        <input
          required
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-slate-600 dark:bg-slate-700 dark:text-white"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">{t('remote.hostname')}</span>
        <input
          required
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
          placeholder="203.0.113.10"
          value={hostname}
          onChange={(e) => setHostname(e.target.value)}
        />
      </label>
      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">{t('remote.mac')}</span>
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
          placeholder="aa:bb:cc:dd:ee:ff"
          value={macAddress}
          onChange={(e) => setMacAddress(e.target.value)}
        />
        <span className="mt-0.5 block text-xs text-slate-400 dark:text-slate-500">
          {t('remote.macHint')}
        </span>
      </label>

      {/* One tab per endpoint the machine serves — the same tabs and
            registry-driven form as connection settings and the admin
            template editor. The owner may tune any non-platform param. */}
      <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 text-sm text-slate-600 dark:text-slate-300">
          {t('portal.connection')}
        </legend>
        <ProtocolTabs
          protocols={names}
          active={tab}
          onSelect={setTab}
          badge={(p) =>
            protocols.find((x) => x.name === p)?.default ? (
              <span className="text-[10px]" title={t('portal.protocolDefault')}>
                ●
              </span>
            ) : null
          }
          addable={unused}
          onAdd={addProtocol}
          onRemove={removeProtocol}
        />
        {current && (
          <>
            <div className="flex items-end gap-3">
              <label className="block w-28">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {t('portal.port')}
                </span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  className="mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
                  value={current.port || ''}
                  onChange={(e) => patchCurrent({ port: Number(e.target.value) })}
                />
              </label>
              <label className="flex items-center gap-1.5 pb-2 text-sm text-slate-600 dark:text-slate-300">
                <input
                  type="radio"
                  name="remote-default-protocol"
                  checked={!!current.default}
                  onChange={() =>
                    setProtocols((prev) => prev.map((p) => ({ ...p, default: p.name === tab })))
                  }
                />
                {t('portal.protocolDefault')}
              </label>
            </div>
            {metaOf(current.name)?.remoteSftp && (
              <div>
                <label className="flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={!!current.files}
                    onChange={(e) => patchCurrent({ files: e.target.checked || undefined })}
                  />
                  {t('remote.files')}
                </label>
                <p className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                  {t(
                    metaOf(current.name)?.remoteSftpLogin
                      ? 'remote.filesHintLogin'
                      : 'remote.filesHint',
                  )}
                </p>
                {current.files && metaOf(current.name)?.remoteSftpLogin && (
                  <div className="mt-2 flex items-end gap-3">
                    <label className="block w-28">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {t('remote.sftpPort')}
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        placeholder="22"
                        className="mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white"
                        value={current.sftp?.port || ''}
                        onChange={(e) =>
                          patchCurrent({
                            sftp: { ...current.sftp, port: Number(e.target.value) || undefined },
                          })
                        }
                      />
                    </label>
                    <label className="block flex-1">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {t('remote.sftpHostKey')}
                      </span>
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="203.0.113.10 ssh-ed25519 AAAA…"
                        className="mt-0.5 w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs dark:border-slate-600 dark:bg-slate-700 dark:text-white"
                        value={current.sftp?.hostKey ?? ''}
                        onChange={(e) =>
                          patchCurrent({
                            sftp: { ...current.sftp, hostKey: e.target.value || undefined },
                          })
                        }
                      />
                    </label>
                  </div>
                )}
                {current.files &&
                  !(metaOf(current.name)?.remoteSftpLogin
                    ? current.sftp?.hostKey
                    : current.params?.['host-key']) && (
                    <p className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                      {t(
                        metaOf(current.name)?.remoteSftpLogin
                          ? 'remote.filesNoSftpHostKey'
                          : 'remote.filesNoHostKey',
                      )}
                    </p>
                  )}
              </div>
            )}
            <ProtocolParamsForm
              meta={metaData}
              protocol={current.name}
              values={current.params ?? {}}
              onChange={(name, value) => {
                const params = { ...current.params };
                if (value === '') delete params[name];
                else params[name] = value;
                patchCurrent({ params });
              }}
            />
          </>
        )}
      </fieldset>

      <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 text-sm text-slate-600 dark:text-slate-300">
          {t('remote.credentials')}
        </legend>
        <p className="text-xs text-slate-400 dark:text-slate-500">{t('remote.credentialsHint')}</p>
        {hostMoved &&
          remote?.credentialKeys?.some((k) =>
            ['password', 'private-key', 'passphrase'].includes(k),
          ) && (
            <p className="text-xs text-amber-600 dark:text-amber-400">{t('remote.hostMoved')}</p>
          )}
        {credField('username', t('remote.username'))}
        {credField('password', t('remote.password'), 'password')}
        {names.includes('ssh') && (
          <>
            {keyField('privateKey', t('remote.privateKey'))}
            {credField('passphrase', t('remote.passphrase'), 'password')}
          </>
        )}
      </fieldset>

      {sftpLogin && (
        <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <legend className="px-1 text-sm text-slate-600 dark:text-slate-300">
            {t('remote.sftpLogin')}
          </legend>
          <p className="text-xs text-slate-400 dark:text-slate-500">{t('remote.sftpLoginHint')}</p>
          {sftpMoved && remote?.credentialKeys?.some((k) => k.startsWith('sftp-')) && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t('remote.sftpLoginMoved')}
            </p>
          )}
          {!sftpLoginSet && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t('remote.sftpLoginMissing')}
            </p>
          )}
          {credField('sftpUsername', t('remote.sftpUsername'))}
          {credField('sftpPassword', t('remote.sftpPassword'), 'password')}
          {keyField('sftpPrivateKey', t('remote.sftpPrivateKey'))}
          {credField('sftpPassphrase', t('remote.sftpPassphrase'), 'password')}
        </fieldset>
      )}
    </Dialog>
  );
}

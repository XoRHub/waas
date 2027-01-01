import { useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DialogActions } from '@/components/DialogActions';
import { FormFooter, FormPage, FormStatus } from '@/components/FormPage';
import { ProtocolParamsForm, ProtocolTabs } from '@/components/ProtocolTabs';
import { OpenedLogo } from '@/components/SessionCard';
import {
  useProtocolMeta,
  useQuota,
  useRemoteWorkspaces,
  useSaveRemoteWorkspace,
} from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { useLatch } from '@/hooks/useLatch';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';
import { sameOverride } from '@/lib/overrides';
import { addProtocolEntry, makeDefaultProtocol, removeProtocolEntry } from '@/lib/protocolList';
import { targetFromRemote } from '@/lib/target';
import { defaultPort } from '@/lib/viewers/registry';
import { toastSuccess } from '@/stores/toastStore';
import type { RemoteProtocol, RemoteWorkspace, RemoteWorkspaceInput } from '@/types';

/** Registers a machine, or edits the one of the address. */
export function RemoteMachinePage() {
  const { id } = useParams();
  return <RemoteMachine key={id ?? 'new'} id={id} />;
}

function RemoteMachine({ id }: { id?: string }) {
  const { t } = useTranslation();
  useEvents(); // the policy moves while the form is open
  const quota = useQuota();
  const enabled = useRemoteEnabled('remote');
  const remotes = useRemoteWorkspaces(!!id);
  // The form keeps the machine it opens on, and a save sends it all back: not
  // one cached before the page opened.
  const ready = useLatch(!id || (remotes.isSuccess && remotes.isFetchedAfterMount));
  const remote = remotes.data?.data.find((r) => r.id === id);

  const blocked = quota.isPending || !enabled || (id && !remote);
  // Meanwhile the cached one is shown, and the form starts over once read.
  const locked = !blocked && !ready && !remotes.isError;
  const waiting = blocked || (!ready && !locked);
  const rightsUnknown = quota.isError && !quota.data;
  const notLoaded = !quota.isPending && enabled && !ready && remotes.isError;
  const [tries, setTries] = useState(0); // see WorkspaceSettingsOf

  return (
    <FormPage
      key={tries}
      locked={locked}
      tab="remote"
      icon={remote && <OpenedLogo target={targetFromRemote(remote)} size={28} />}
      title={id ? t('remote.edit') : t('remote.add')}
    >
      {waiting ? (
        <FormStatus
          pending={quota.isPending || (enabled && !ready)}
          error={rightsUnknown ? t('app.error') : notLoaded && t('remote.loadError')}
          notFound={enabled ? t('remote.notFound') : t('remote.notAllowed')}
          onRetry={() => {
            setTries(tries + 1);
            void (rightsUnknown ? quota : remotes).refetch();
          }}
        />
      ) : (
        <RemoteMachineForm key={String(locked)} opened={remote} />
      )}
    </FormPage>
  );
}

// The endpoints as a save would send them.
const cleaned = (protocols: RemoteProtocol[]) =>
  protocols.map((p) => {
    const params = Object.fromEntries(Object.entries(p.params ?? {}).filter(([, v]) => v !== ''));
    return { ...p, params: Object.keys(params).length > 0 ? params : undefined };
  });
// An absent default means no.
const comparable = (protocols: RemoteProtocol[]) =>
  cleaned(protocols).map((p) => ({ ...p, default: !!p.default }));

// Credentials are write-only (stored in a Kubernetes Secret server-side,
// never echoed back) and never leave this component's state but to be saved;
// the per-protocol endpoints use the SAME tabs + registry-driven form as every
// other protocol surface. The protocols a machine may serve and their ports
// come from the registry (/meta/protocols).
function RemoteMachineForm({ opened }: { opened?: RemoteWorkspace }) {
  // The list is polled: edits compare with the machine as it was opened.
  const [remote] = useState(opened);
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
  const seed: RemoteProtocol[] = remote
    ? targetFromRemote(remote).protocols.map((p) => ({
        name: p.name,
        port: p.port ?? portOf(p.name),
        default: p.default,
        params: p.params,
        files: p.files,
        sftp: p.sftp,
      }))
    : [{ name: 'ssh', port: portOf('ssh'), default: true }];
  const protocols = edited ?? seed;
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
    setProtocols((prev) => addProtocolEntry<RemoteProtocol>(prev, { name, port: portOf(name) }));
    setTab(name);
  };
  const removeProtocol = (name: string) => {
    const next = removeProtocolEntry(protocols, name);
    setEdited(next);
    setTab(next[0]?.name ?? '');
  };

  const changed =
    name !== (remote?.name ?? '') ||
    hostname !== (remote?.hostname ?? '') ||
    macAddress !== (remote?.macAddress ?? '') ||
    !sameOverride(comparable(protocols), comparable(seed)) ||
    Object.values(creds).some((value) => value !== '');
  const toPortal = useToPortal();
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('remote.leaveTitle'),
  });

  // Taken by a save, given back only by its failure: isPending comes a render
  // late, and a saved page is still there for the length of the transition.
  const sent = useRef(false);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (sent.current) return;
    sent.current = true;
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
      protocols: cleaned(protocols),
      macAddress: macAddress.trim() || undefined,
      credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
    };
    save.mutate(
      { id: remote?.id, input },
      {
        onSuccess: () => {
          guard.release();
          // Back must not reopen a form ready to add it again.
          toPortal('remote', { replace: true });
          toastSuccess(t(remote ? 'toast.remoteSaved' : 'toast.remoteAdded'));
        },
        onError: () => (sent.current = false),
      },
    );
  };

  const keyField = (key: keyof typeof creds, label: string) => (
    <label className="block">
      <span className="text-xs text-muted">{label}</span>
      <textarea
        rows={3}
        autoComplete="off"
        spellCheck={false}
        className="field-sm mt-0.5 font-mono text-xs"
        placeholder={keeps(key) ? t('remote.keepStored') : '-----BEGIN OPENSSH PRIVATE KEY-----'}
        value={creds[key]}
        onChange={(e) => setCreds((c) => ({ ...c, [key]: e.target.value }))}
      />
    </label>
  );
  const credField = (key: keyof typeof creds, label: string, type = 'text') => (
    <label className="block">
      <span className="text-xs text-muted">{label}</span>
      <input
        type={type}
        // Never the portal's own password, which browsers fill in on "off".
        autoComplete={type === 'password' ? 'new-password' : 'off'}
        className="field-sm mt-0.5"
        placeholder={keeps(key) ? t('remote.keepStored') : ''}
        value={creds[key]}
        onChange={(e) => setCreds((c) => ({ ...c, [key]: e.target.value }))}
      />
    </label>
  );

  return (
    <>
      <form onSubmit={onSubmit}>
        {/* An edit made during a save would be left behind with the page. */}
        <fieldset disabled={save.isPending} className="contents">
          <div className="max-w-2xl space-y-5 pb-8">
            <label className="block">
              <span className="text-sm text-muted">{t('remote.name')}</span>
              <input
                required
                maxLength={100}
                className="field mt-1"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="text-sm text-muted">{t('remote.hostname')}</span>
              <input
                required
                className="field mt-1 font-mono text-sm"
                placeholder="203.0.113.10"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="text-sm text-muted">{t('remote.mac')}</span>
              <input
                className="field mt-1 font-mono text-sm"
                placeholder="aa:bb:cc:dd:ee:ff"
                value={macAddress}
                onChange={(e) => setMacAddress(e.target.value)}
              />
              <span className="mt-0.5 block text-xs text-muted">{t('remote.macHint')}</span>
            </label>

            {/* One tab per endpoint the machine serves — the same tabs and
            registry-driven form as connection settings and the admin
            template editor. The owner may tune any non-platform param. */}
            <fieldset className="space-y-3 rounded-lg border border-line p-3">
              <legend className="px-1 text-sm text-muted">{t('portal.connection')}</legend>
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
                      <span className="text-xs text-muted">{t('portal.port')}</span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        required
                        className="field-sm mt-0.5"
                        value={current.port || ''}
                        onChange={(e) => patchCurrent({ port: Number(e.target.value) })}
                      />
                    </label>
                    <label className="flex items-center gap-1.5 pb-2 text-sm text-muted">
                      <input
                        type="radio"
                        name="remote-default-protocol"
                        checked={!!current.default}
                        onChange={() => setProtocols((prev) => makeDefaultProtocol(prev, tab))}
                      />
                      {t('portal.protocolDefault')}
                    </label>
                  </div>
                  {metaOf(current.name)?.remoteSftp && (
                    <div>
                      <label className="flex items-center gap-1.5 text-sm text-muted">
                        <input
                          type="checkbox"
                          checked={!!current.files}
                          onChange={(e) => patchCurrent({ files: e.target.checked || undefined })}
                        />
                        {t('remote.files')}
                      </label>
                      <p className="mt-0.5 text-xs text-muted">
                        {t(
                          metaOf(current.name)?.remoteSftpLogin
                            ? 'remote.filesHintLogin'
                            : 'remote.filesHint',
                        )}
                      </p>
                      {current.files && metaOf(current.name)?.remoteSftpLogin && (
                        <div className="mt-2 flex items-end gap-3">
                          <label className="block w-28">
                            <span className="text-xs text-muted">{t('remote.sftpPort')}</span>
                            <input
                              type="number"
                              min={1}
                              max={65535}
                              placeholder="22"
                              className="field-sm mt-0.5"
                              value={current.sftp?.port || ''}
                              onChange={(e) =>
                                patchCurrent({
                                  sftp: {
                                    ...current.sftp,
                                    port: Number(e.target.value) || undefined,
                                  },
                                })
                              }
                            />
                          </label>
                          <label className="block flex-1">
                            <span className="text-xs text-muted">{t('remote.sftpHostKey')}</span>
                            <input
                              autoComplete="off"
                              spellCheck={false}
                              placeholder="203.0.113.10 ssh-ed25519 AAAA…"
                              className="field-sm mt-0.5 font-mono text-xs"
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
                          <p className="mt-0.5 text-xs text-wait-fg">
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
                    key={current.name}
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

            <fieldset className="space-y-2 rounded-lg border border-line p-3">
              <legend className="px-1 text-sm text-muted">{t('remote.credentials')}</legend>
              <p className="text-xs text-muted">{t('remote.credentialsHint')}</p>
              {hostMoved &&
                remote?.credentialKeys?.some((k) =>
                  ['password', 'private-key', 'passphrase'].includes(k),
                ) && <p className="text-xs text-wait-fg">{t('remote.hostMoved')}</p>}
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
              <fieldset className="space-y-2 rounded-lg border border-line p-3">
                <legend className="px-1 text-sm text-muted">{t('remote.sftpLogin')}</legend>
                <p className="text-xs text-muted">{t('remote.sftpLoginHint')}</p>
                {sftpMoved && remote?.credentialKeys?.some((k) => k.startsWith('sftp-')) && (
                  <p className="text-xs text-wait-fg">{t('remote.sftpLoginMoved')}</p>
                )}
                {!sftpLoginSet && (
                  <p className="text-xs text-wait-fg">{t('remote.sftpLoginMissing')}</p>
                )}
                {credField('sftpUsername', t('remote.sftpUsername'))}
                {credField('sftpPassword', t('remote.sftpPassword'), 'password')}
                {keyField('sftpPrivateKey', t('remote.sftpPrivateKey'))}
                {credField('sftpPassphrase', t('remote.sftpPassphrase'), 'password')}
              </fieldset>
            )}
          </div>
        </fieldset>
        <FormFooter className="-mx-4 sm:-mx-9">
          <DialogActions
            error={save.error?.message}
            onCancel={() => toPortal('remote')}
            label={remote ? t('app.save') : t('app.create')}
            disabled={save.isPending}
            changed={changed}
          />
        </FormFooter>
      </form>
      {guard.dialog}
    </>
  );
}

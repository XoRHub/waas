import { useTranslation } from 'react-i18next';
import { Field } from '@/pages/admin/templates/fields';
import { protocolLabel, protocolMetaOf } from '@/lib/viewers/registry';
import type { ProtocolMeta, RemoteProtocol } from '@/types';
import { CredentialField, type CredentialInputs } from './CredentialsSection';

/** The files of the machine, per protocol that carries some. */
export function FilesSection({
  protocols,
  meta,
  onPatch,
  inputs,
  loginSet,
}: {
  protocols: RemoteProtocol[];
  meta: ProtocolMeta[] | undefined;
  onPatch: (protocol: string, change: Partial<RemoteProtocol>) => void;
  inputs: CredentialInputs;
  /** The SSH login of the files is complete, typed or stored. */
  loginSet: boolean;
}) {
  const { t } = useTranslation();
  const served = protocols.filter((p) => protocolMetaOf(meta, p.name)?.remoteSftp);
  if (meta && served.length === 0)
    return <p className="text-sm text-muted">{t('remote.filesNone')}</p>;
  return served.map((protocol) => {
    const { name, files, sftp, params } = protocol;
    // The screen's password is not an SSH one (vnc): a login of its own.
    const ownLogin = protocolMetaOf(meta, name)?.remoteSftpLogin;
    const patchSftp = (change: RemoteProtocol['sftp']) =>
      onPatch(name, { sftp: { ...sftp, ...change } });
    return (
      <fieldset key={name} className="min-w-0 space-y-4">
        <legend className="mb-2 text-[17px] font-bold text-ink">{protocolLabel(name)}</legend>
        <div>
          <label className="flex w-fit items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={!!files}
              onChange={(e) => onPatch(name, { files: e.target.checked || undefined })}
            />
            {t('remote.files')}
          </label>
          <p className="mt-0.5 text-xs text-muted">
            {t(ownLogin ? 'remote.filesHintLogin' : 'remote.filesHint')}
          </p>
          {files && !(ownLogin ? sftp?.hostKey : params?.['host-key']) && (
            <p className="mt-0.5 text-xs text-wait-fg">
              {t(ownLogin ? 'remote.filesNoSftpHostKey' : 'remote.filesNoHostKey')}
            </p>
          )}
        </div>
        {files && ownLogin && (
          <>
            <Field label={t('remote.sftpPort')}>
              <input
                type="number"
                min={1}
                max={65535}
                placeholder="22"
                className="field-sm max-w-28"
                value={sftp?.port || ''}
                onChange={(e) => patchSftp({ port: Number(e.target.value) || undefined })}
              />
            </Field>
            <Field label={t('remote.sftpHostKey')}>
              <input
                autoComplete="off"
                spellCheck={false}
                placeholder="203.0.113.10 ssh-ed25519 AAAA…"
                className="field-sm font-mono text-xs"
                value={sftp?.hostKey ?? ''}
                onChange={(e) => patchSftp({ hostKey: e.target.value || undefined })}
              />
            </Field>
            <div>
              <h3 className="text-sm font-bold text-ink">{t('remote.sftpLogin')}</h3>
              <p className="text-xs text-muted">{t('remote.sftpLoginHint')}</p>
              {!loginSet && <p className="text-xs text-wait-fg">{t('remote.sftpLoginMissing')}</p>}
            </div>
            <CredentialField name="sftpUsername" inputs={inputs} />
            <CredentialField name="sftpPassword" inputs={inputs} />
            <CredentialField name="sftpPrivateKey" inputs={inputs} />
            <CredentialField name="sftpPassphrase" inputs={inputs} />
          </>
        )}
      </fieldset>
    );
  });
}

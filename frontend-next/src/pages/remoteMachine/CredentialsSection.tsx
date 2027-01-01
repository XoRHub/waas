import { useTranslation } from 'react-i18next';
import { Field } from '@/pages/admin/templates/fields';
import type { RemoteProtocol } from '@/types';
import { needsLogin, type CredentialKey, type Credentials } from './credentials';

export interface CredentialInputs {
  values: Credentials;
  onChange: (change: Partial<Credentials>) => void;
  /** One is stored, and left empty it stays. */
  keeps: (key: CredentialKey) => boolean;
}

/** Write-only: what is stored is never shown. */
export function CredentialField({
  name,
  inputs: { values, onChange, keeps },
  nla,
}: {
  name: CredentialKey;
  inputs: CredentialInputs;
  /** See needsLogin. */
  nla?: boolean;
}) {
  const { t } = useTranslation();
  const kept = keeps(name) ? t('remote.keepStored') : '';
  const secret = !/username$/i.test(name);
  return (
    <Field label={t(`remote.${name}`)} hint={nla && t('remote.nlaHint')}>
      {/privateKey$/i.test(name) ? (
        <textarea
          rows={3}
          autoComplete="off"
          spellCheck={false}
          className="field-sm font-mono text-xs"
          placeholder={kept || '-----BEGIN OPENSSH PRIVATE KEY-----'}
          value={values[name]}
          onChange={(e) => onChange({ [name]: e.target.value })}
        />
      ) : (
        <input
          type={secret ? 'password' : 'text'}
          required={nla && !kept}
          // Never the portal's own password, which browsers fill in on "off".
          autoComplete={secret ? 'new-password' : 'off'}
          className="field-sm max-w-sm"
          placeholder={kept}
          value={values[name]}
          onChange={(e) => onChange({ [name]: e.target.value })}
        />
      )}
    </Field>
  );
}

/** How to sign in to the machine. */
export function CredentialsSection({
  inputs,
  protocols,
}: {
  inputs: CredentialInputs;
  protocols: RemoteProtocol[];
}) {
  const { t } = useTranslation();
  const nla = needsLogin(protocols);
  return (
    <>
      <p className="text-xs text-muted">{t('remote.credentialsHint')}</p>
      <CredentialField name="username" inputs={inputs} nla={nla} />
      <CredentialField name="password" inputs={inputs} nla={nla} />
      {protocols.some((p) => p.name === 'ssh') && (
        <>
          <CredentialField name="privateKey" inputs={inputs} />
          <CredentialField name="passphrase" inputs={inputs} />
        </>
      )}
    </>
  );
}

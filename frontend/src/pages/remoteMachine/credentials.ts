import type { RemoteProtocol, RemoteWorkspaceInput } from '@/types';

export const NO_CREDENTIALS = {
  username: '',
  password: '',
  privateKey: '',
  passphrase: '',
  sftpUsername: '',
  sftpPassword: '',
  sftpPrivateKey: '',
  sftpPassphrase: '',
};
export type Credentials = typeof NO_CREDENTIALS;
export type CredentialKey = keyof Credentials;

/** The login of the files, apart from the one of the screen. */
export const isSftp = (key: string) => key.startsWith('sftp');

/** RDP with NLA signs in before the session opens: guacd asks for what is
 * missing with an instruction nobody answers here. Left unset, the security is
 * negotiated ("any"), and may be NLA. */
export const needsLogin = (protocols: RemoteProtocol[]) =>
  protocols.some((p) => p.name === 'rdp' && !['tls', 'rdp'].includes(p.params?.security ?? 'any'));

/** What a save sends: an empty field is left out, which keeps the stored
 * value, and the login of the files only goes while it is on screen. */
export function sentCredentials(typed: Credentials, sftpLogin: boolean) {
  const sent = Object.fromEntries(
    Object.entries(typed).filter(([k, v]) => v !== '' && (sftpLogin || !isSftp(k))),
  ) as NonNullable<RemoteWorkspaceInput['credentials']>;
  // guacd uses a key over the password: a new password alone replaces the
  // stored key, which the form could not remove otherwise.
  if (sent.sftpPassword && !sent.sftpPrivateKey)
    Object.assign(sent, { sftpPrivateKey: '', sftpPassphrase: '' });
  return sent;
}

/** The credentials there are once saved: those sent, and those it keeps. */
export const heldCredentials = (
  sent: ReturnType<typeof sentCredentials>,
  keeps: (key: CredentialKey) => boolean,
) =>
  (Object.keys(NO_CREDENTIALS) as CredentialKey[]).filter((key) =>
    sent[key] === undefined ? keeps(key) : sent[key] !== '',
  );

/** The name the server lists a credential under. */
export const storedName = (key: CredentialKey) =>
  key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

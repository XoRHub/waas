import type { SessionTarget } from '@/lib/target';
import type { RemoteWorkspace, RemoteWorkspaceInput, WorkspaceConnectionPrefs } from '@/types';

/**
 * The save of a remote machine whose `protocol` endpoint takes `params`.
 * Remote params live server-side on the entry itself; omitting the
 * credentials keeps the stored Secret untouched. The other protocols keep
 * their own params.
 */
export function remoteParamsInput(
  remote: RemoteWorkspace,
  protocols: SessionTarget['protocols'],
  protocol: string,
  params: Record<string, string>,
): RemoteWorkspaceInput {
  return {
    name: remote.name,
    hostname: remote.hostname,
    protocols: protocols.map((p) => ({
      name: p.name,
      port: p.port ?? 0,
      default: p.default,
      files: p.files,
      sftp: p.sftp,
      params:
        p.name === protocol ? (Object.keys(params).length > 0 ? params : undefined) : p.params,
    })),
    macAddress: remote.macAddress,
  };
}

/**
 * A workspace's profile entry as a form files it: undefined when it says
 * nothing, the default protocol being no choice.
 */
export function profileEntry(
  chosen: string,
  defaultProtocol: string,
  paramsByProtocol: Record<string, Record<string, string>>,
): WorkspaceConnectionPrefs | undefined {
  const tuned = Object.keys(paramsByProtocol).length > 0;
  if (chosen === defaultProtocol && !tuned) return undefined;
  return {
    protocol: chosen !== defaultProtocol ? chosen : undefined,
    params: paramsByProtocol[chosen],
    paramsByProtocol: tuned ? paramsByProtocol : undefined,
  };
}

/**
 * A workspace's profile entry once `params` are saved for `protocol`, the
 * one the session runs; `preferred` is the one the preference resolves to.
 */
export function profileWithParams(
  saved: WorkspaceConnectionPrefs | undefined,
  protocol: string,
  preferred: string,
  params: Record<string, string>,
): WorkspaceConnectionPrefs {
  return {
    ...saved,
    // Params tuned for another protocol than the preferred one must name
    // it, or they would read as the preferred protocol's.
    ...(protocol !== preferred && { protocol }),
    params,
    paramsByProtocol: {
      ...saved?.paramsByProtocol,
      ...(saved?.params && { [preferred]: saved.params }),
      [protocol]: params,
    },
  };
}

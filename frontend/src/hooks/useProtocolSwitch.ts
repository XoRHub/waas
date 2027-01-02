import { useTranslation } from 'react-i18next';
import { useUpdateProfile } from '@/hooks/useApi';
import { allowedParams } from '@/lib/userParams';
import { useAuthStore } from '@/stores/authStore';
import type { SessionTarget } from '@/lib/target';
import { protocolLabel } from '@/lib/viewers/registry';

/**
 * THE protocol-switch logic, shared by the card chips and the in-session
 * overlay for BOTH kinds: the chosen protocol is a profile preference
 * (workspaceSettings[target.id].protocol) that the connect flow sends and
 * the server validates against what the target actually declares — the
 * client never widens anything.
 *
 * Switching keeps per-protocol params (paramsByProtocol) so flipping back
 * restores earlier tuning. With `confirm`, an open session asks before
 * reconnecting (changing the preference re-runs DesktopPane's connection
 * effect — that IS the reconnect).
 *
 * `live` is the protocol the open session actually runs (what /connect
 * answered): it is the baseline when given, since the preference may name
 * another. Without a session (cards) the preference stands in.
 * `preferred` is the protocol the preference names (else the default), live
 * session or not: saved.params are filed under it. A name the target no longer
 * offers runs as the default, as the server falls back.
 */
export function useProtocolSwitch(
  target: SessionTarget,
  opts?: { confirm?: boolean; live?: string },
) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();

  const saved = user?.preferences?.workspaceSettings?.[target.id];
  const savedProtocol = saved?.protocol ?? target.defaultProtocol;
  const offered =
    target.protocols.length === 0 || target.protocols.some((p) => p.name === savedProtocol);
  const active = opts?.live ?? (offered ? savedProtocol : target.defaultProtocol);

  const allowList = (protocol: string) =>
    user?.role === 'admin' || target.kind === 'remote'
      ? undefined
      : target.protocols.find((p) => p.name === protocol)?.resolvedUserParams;

  const switchTo = (next: string) => {
    if (next === active || updateProfile.isPending) return;
    if (
      opts?.confirm &&
      !window.confirm(t('overlay.switchConfirm', { protocol: protocolLabel(next) }))
    ) {
      return;
    }
    // saved.params belong to the saved protocol, whatever the session runs.
    const byProto = { ...saved?.paramsByProtocol };
    if (saved?.params && savedProtocol) byProto[savedProtocol] = saved.params;
    const settings = { ...user?.preferences?.workspaceSettings };
    settings[target.id] = {
      // The default is stored as "no choice" — unless it is what the
      // preference already resolves to (the session runs another one):
      // only a CHANGED preference reconnects, so pin it by name.
      protocol: next !== target.defaultProtocol || next === savedProtocol ? next : undefined,
      params: byProto[next] && allowedParams(byProto[next], allowList(next)),
      paramsByProtocol: Object.keys(byProto).length > 0 ? byProto : undefined,
    };
    updateProfile.mutate({ preferences: { ...user?.preferences, workspaceSettings: settings } });
  };

  return { active, preferred: savedProtocol, switchTo, pending: updateProfile.isPending };
}

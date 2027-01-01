import { useLocation, type NavigateOptions } from 'react-router';
import type { PortalTab } from '@/components/PortalHeader';
import { useQuota } from '@/hooks/useApi';
import { useSlideTo } from '@/hooks/useSlideTo';

/** Goes back to the portal, on one of its tabs. */
export function useToPortal() {
  const slideTo = useSlideTo();
  return (tab?: PortalTab, options?: NavigateOptions) =>
    slideTo('/', { state: tab && { tab }, ...options });
}

/**
 * Remote machines are policy-gated: their tab only exists when the resolved
 * policy (or the admin role) opts the user in. Someone already on it sees it
 * before the quota answers: the way back from a machine morphs into its card.
 */
export function useRemoteEnabled(tab?: PortalTab) {
  const quota = useQuota();
  return quota.data?.data.features?.remoteWorkspaces ?? (tab === 'remote' && quota.isPending);
}

/** The tab of the page shown, none for a page of the account. The portal's is
 * in its history entry: coming back from another page finds it again. */
export function usePortalTab() {
  const { pathname, state } = useLocation();
  const home = pathname === '/';
  const asked: PortalTab | undefined = home
    ? (state?.tab ?? 'workspaces')
    : (['workspaces', 'remote'] as const).find((tab) => pathname.startsWith(`/${tab}/`));
  const remoteEnabled = useRemoteEnabled(asked);
  const tab = home && asked === 'remote' && !remoteEnabled ? 'workspaces' : asked;
  return { tab, remoteEnabled };
}

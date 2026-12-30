import { useNavigate, type NavigateOptions } from 'react-router';
import type { PortalTab } from '@/components/PortalHeader';
import { useQuota } from '@/hooks/useApi';
import { canMorph } from '@/lib/openWorkspace';

/** Goes back to the portal, on one of its tabs. */
export function useToPortal() {
  const navigate = useNavigate();
  return (tab?: PortalTab, options?: NavigateOptions) =>
    void navigate('/', { viewTransition: canMorph(), state: tab && { tab }, ...options });
}

/**
 * Remote machines are policy-gated: their tab only exists when the resolved
 * policy (or the admin role) opts the user in. Someone already on it sees it
 * before the quota answers.
 */
export function useRemoteEnabled(tab?: PortalTab) {
  const quota = useQuota();
  return quota.data?.data.features?.remoteWorkspaces ?? (tab === 'remote' && quota.isPending);
}

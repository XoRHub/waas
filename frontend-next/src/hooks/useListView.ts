import { useAuthStore } from '@/stores/authStore';

/** The pages with a cards/list choice; the portal's covers workspaces and remote machines. */
export type ViewPreference = 'portalView' | 'adminTemplatesView';

/** Whether the user picked the list over the cards. */
export const useListView = (preference: ViewPreference = 'portalView') =>
  useAuthStore((s) => s.user?.preferences?.[preference] === 'list');

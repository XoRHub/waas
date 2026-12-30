import { useAuthStore } from '@/stores/authStore';

/** Whether the user picked the list over the cards, for workspaces and remote machines alike. */
export const useListView = () => useAuthStore((s) => s.user?.preferences?.portalView === 'list');

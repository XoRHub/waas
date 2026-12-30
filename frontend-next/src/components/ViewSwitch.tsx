import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { useUpdateProfile } from '@/hooks/useApi';
import { useListView } from '@/hooks/useListView';
import { useAuthStore } from '@/stores/authStore';

/** Cards or list, remembered in the user's preferences. */
export function ViewSwitch() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const current = useListView() ? 'list' : 'cards';

  return (
    <div role="group" aria-label={t('portal.view.label')} className="flex">
      {(['cards', 'list'] as const).map((view) => (
        <button
          key={view}
          type="button"
          aria-pressed={view === current}
          onClick={() => {
            if (view === current) return;
            updateProfile.mutate({ preferences: { ...user?.preferences, portalView: view } });
          }}
          className={`flex items-center gap-2 py-2 font-semibold first:rounded-r-none last:rounded-l-none ${
            view === current ? 'btn border-ink bg-ink text-surface' : 'btn-outline'
          }`}
        >
          <Icon name={view} className="size-4" strokeWidth={2.2} />
          {t(`portal.view.${view}`)}
        </button>
      ))}
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { useUpdateProfile } from '@/hooks/useApi';
import { useListView, type ViewPreference } from '@/hooks/useListView';
import { useAuthStore } from '@/stores/authStore';

/** Cards or list, remembered in the user's preferences. */
export function ViewSwitch({ preference = 'portalView' }: { preference?: ViewPreference }) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const list = useListView(preference);

  return (
    <ButtonSwitch
      label={t('portal.view.label')}
      options={(['cards', 'list'] as const).map((view) => ({
        value: view,
        label: t(`portal.view.${view}`),
        icon: view,
      }))}
      value={list ? 'list' : 'cards'}
      onChange={(view) =>
        updateProfile.mutate({ preferences: { ...user?.preferences, [preference]: view } })
      }
    />
  );
}

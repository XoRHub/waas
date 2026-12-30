import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/Avatar';
import { Menu, MenuItem, MenuLink } from '@/components/Menu';
import { useQuota, useUpdateProfile } from '@/hooks/useApi';
import { applyTheme } from '@/lib/theme';
import { useAuthStore } from '@/stores/authStore';

const DOCS_URL = 'https://xorhub.github.io/website/';
const ISSUES_URL = 'https://github.com/XoRHub/waas/issues';

// Header avatar dropdown: who you are and your policy, profile, admin console (if admin), help, logout.
export function UserMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const updateProfile = useUpdateProfile();
  const policy = useQuota().data?.data.policy;
  const [open, setOpen] = useState(false);

  if (!user) return null;

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  // Quick light/dark flip; the three-state choice (incl. system) lives in
  // the profile page.
  const isDark = document.documentElement.classList.contains('dark');
  const toggleTheme = () => {
    const next = isDark ? 'light' : 'dark';
    applyTheme(next);
    updateProfile.mutate({ preferences: { ...user.preferences, theme: next } });
    setOpen(false);
  };

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-full outline-offset-2"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Avatar user={user} size="sm" />
        <span className="hidden text-sm text-ink sm:inline">
          {user.displayName || user.username}
        </span>
      </button>
      {open && (
        <Menu onClose={() => setOpen(false)} className="mt-2 w-56">
          <div className="border-b border-line px-4 py-2 text-sm break-words text-ink">
            {/* The only place with the name on narrow screens. */}
            <p className="font-semibold">{user.displayName || user.username}</p>
            {policy && (
              <p>
                {t('portal.quotaPolicy')} <span className="font-semibold">{policy}</span>
              </p>
            )}
          </div>
          <MenuItem onClick={() => go('/profile')}>{t('profile.title')}</MenuItem>
          <MenuItem onClick={toggleTheme}>
            {isDark ? t('profile.themeLight') : t('profile.themeDark')}
          </MenuItem>
          {user.role === 'admin' && (
            <MenuItem onClick={() => go('/admin')}>{t('admin.title')}</MenuItem>
          )}
          <hr className="my-1 border-line" />
          <MenuLink href={DOCS_URL} onClick={() => setOpen(false)}>
            {t('app.documentation')}
          </MenuLink>
          <MenuLink href={ISSUES_URL} onClick={() => setOpen(false)}>
            {t('app.reportIssue')}
          </MenuLink>
          <hr className="my-1 border-line" />
          <MenuItem
            onClick={() => {
              logout();
              navigate('/login');
            }}
          >
            {t('app.logout')}
          </MenuItem>
        </Menu>
      )}
    </div>
  );
}

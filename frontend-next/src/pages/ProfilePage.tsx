import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/Avatar';
import { InfoTip } from '@/components/InfoTip';
import { KeyRemapEditor } from '@/components/KeyRemapEditor';
import { useAuthProviders, useUpdateProfile } from '@/hooks/useApi';
import { applyTheme } from '@/lib/theme';
import { useAuthStore } from '@/stores/authStore';
import type { Theme } from '@/types';

// Self-service profile: identity (until OIDC owns it), UI preferences and
// password. Each card saves independently.
export function ProfilePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);

  if (!user) return null;

  return (
    <div className="app-background min-h-screen">
      <header className="flex items-center gap-4 bg-surface px-6 py-4 shadow-sm">
        <button onClick={() => navigate('/')} className="text-sm text-primary hover:underline">
          ← {t('profile.backToPortal')}
        </button>
        <h1 className="text-lg font-semibold text-ink">{t('profile.title')}</h1>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 p-6">
        <IdentityCard />
        <PreferencesCard />
        <PasswordCard />
      </main>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl bg-surface p-6 shadow-sm">
      <h2 className="font-medium text-ink">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  );
}

const inputClass =
  'mt-1 w-full rounded-md border border-line-strong px-3 py-2 disabled:cursor-not-allowed disabled:opacity-50 bg-surface text-ink';

function SaveButton({ pending, disabled }: { pending: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-on-primary hover:bg-primary/90 disabled:opacity-50"
    >
      {t('app.save')}
    </button>
  );
}

function Feedback({ error, saved }: { error?: string; saved: boolean }) {
  const { t } = useTranslation();
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (saved) return <p className="text-sm text-ok-fg">{t('profile.saved')}</p>;
  return null;
}

function IdentityCard() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user)!;
  const sso = user.sso;
  const update = useUpdateProfile({ inlineError: true });
  const [displayName, setDisplayName] = useState(user.displayName ?? '');
  const [email, setEmail] = useState(user.email ?? '');
  const [saved, setSaved] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (sso) return;
    setSaved(false);
    update.mutate({ displayName, email }, { onSuccess: () => setSaved(true) });
  };

  return (
    <Card title={t('profile.identity')}>
      <div className="flex items-center gap-4">
        <Avatar user={{ username: user.username, displayName }} size="lg" />
        <div>
          <p className="font-medium text-ink">{displayName || user.username}</p>
          <p className="text-sm text-muted">
            {user.username}
            <span className="ml-2 rounded bg-soft px-1.5 py-0.5 text-xs text-muted">
              {t('profile.loginId')}
            </span>
          </p>
        </div>
      </div>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label={t('profile.displayName')}>
          <input
            className={inputClass}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={user.username}
            disabled={sso}
            title={sso ? t('profile.ssoManaged') : undefined}
          />
        </Field>
        <Field label={t('profile.email')}>
          <input
            type="email"
            className={inputClass}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={sso}
            title={sso ? t('profile.ssoManaged') : undefined}
          />
        </Field>
        <p className="text-xs text-muted">
          {sso ? t('profile.ssoManaged') : t('profile.oidcNote')}
        </p>
        <Feedback error={update.isError ? update.error.message : undefined} saved={saved} />
        <SaveButton pending={update.isPending} disabled={sso} />
      </form>
    </Card>
  );
}

function PreferencesCard() {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user)!;
  const update = useUpdateProfile({ inlineError: true });
  const [saved, setSaved] = useState(false);

  const save = (prefs: Partial<NonNullable<typeof user.preferences>>) => {
    setSaved(false);
    update.mutate(
      { preferences: { ...user.preferences, ...prefs } },
      { onSuccess: () => setSaved(true) },
    );
  };

  const openInNewTab = user.preferences?.openWorkspaceInNewTab;

  return (
    <Card title={t('profile.preferences')}>
      <fieldset>
        <legend className="text-sm text-muted">{t('profile.openTarget')}</legend>
        <div className="mt-2 space-y-2">
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="radio"
              name="openTarget"
              checked={openInNewTab === false}
              onChange={() => save({ openWorkspaceInNewTab: false })}
            />
            {t('portal.openSameTab')}
          </label>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="radio"
              name="openTarget"
              checked={openInNewTab === true}
              onChange={() => save({ openWorkspaceInNewTab: true })}
            />
            {t('portal.openNewTab')}
          </label>
          {openInNewTab == null && (
            <p className="text-xs text-muted">{t('profile.openTargetUnset')}</p>
          )}
        </div>
      </fieldset>
      <Field label={t('profile.theme')}>
        <select
          className={inputClass}
          value={user.preferences?.theme || 'system'}
          onChange={(e) => {
            const value = e.target.value as Theme;
            applyTheme(value);
            save({ theme: value === 'system' ? '' : value });
          }}
        >
          <option value="system">{t('profile.themeSystem')}</option>
          <option value="light">{t('profile.themeLight')}</option>
          <option value="dark">{t('profile.themeDark')}</option>
        </select>
      </Field>
      <Field label={t('profile.language')}>
        <select
          className={inputClass}
          value={user.preferences?.language || i18n.language.split('-')[0]}
          onChange={(e) => {
            void i18n.changeLanguage(e.target.value);
            save({ language: e.target.value });
          }}
        >
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
      </Field>
      {/* min-w-0: a fieldset is as wide as its lists' longest entry otherwise, past a phone's screen. */}
      <fieldset className="relative min-w-0">
        <legend className="text-sm text-muted">
          {t('keyRemap.title')}{' '}
          <InfoTip label={t('keyRemap.helpLabel')}>{t('keyRemap.help')}</InfoTip>
        </legend>
        <p className="text-xs text-muted">{t('keyRemap.hint')}</p>
        <div className="mt-2">
          <KeyRemapEditor
            value={user.preferences?.keyRemap ?? {}}
            onChange={(keyRemap) => save({ keyRemap })}
          />
        </div>
      </fieldset>
      <Feedback error={update.isError ? update.error.message : undefined} saved={saved} />
    </Card>
  );
}

function PasswordCard() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user)!;
  // A password is offered only where it signs in: an account provisioned
  // by SSO has none, and with local login off nobody uses one. A local
  // account linked to SSO kept its own. The API refuses the same cases.
  const localLogin = useAuthProviders().data?.data.local ?? true;
  const noPassword = !user.hasPassword || !localLogin;
  const update = useUpdateProfile({ inlineError: true });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saved, setSaved] = useState(false);
  const mismatch = confirm !== '' && next !== confirm;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (noPassword || mismatch || !next) return;
    setSaved(false);
    update.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          setSaved(true);
          setCurrent('');
          setNext('');
          setConfirm('');
        },
      },
    );
  };

  return (
    <Card title={t('profile.security')}>
      {noPassword && <p className="text-sm text-muted">{t('profile.ssoPassword')}</p>}
      <form onSubmit={onSubmit} className="space-y-4">
        <fieldset
          disabled={noPassword}
          className={noPassword ? 'space-y-4 opacity-50' : 'space-y-4'}
          title={noPassword ? t('profile.ssoPassword') : undefined}
        >
          <Field label={t('profile.currentPassword')}>
            <input
              type="password"
              className={inputClass}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Field>
          <Field label={t('profile.newPassword')}>
            <input
              type="password"
              className={inputClass}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              autoComplete="new-password"
              required
              minLength={8}
            />
          </Field>
          <Field label={t('profile.confirmPassword')}>
            <input
              type="password"
              className={inputClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              required
            />
          </Field>
          {mismatch && <p className="text-sm text-danger">{t('profile.passwordMismatch')}</p>}
          <Feedback error={update.isError ? update.error.message : undefined} saved={saved} />
          <SaveButton pending={update.isPending} />
        </fieldset>
      </form>
    </Card>
  );
}

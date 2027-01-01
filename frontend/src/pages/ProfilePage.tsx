import {
  useId,
  useState,
  type ChangeEvent,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/Avatar';
import { FormPage } from '@/components/FormPage';
import { InfoTip } from '@/components/InfoTip';
import { KeyRemapEditor } from '@/components/KeyRemapEditor';
import { NEW_KEY_RULE } from '@/lib/keyboard';
import { useAuthProviders, useBranding, useUpdateProfile } from '@/hooks/useApi';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { applyTheme } from '@/lib/theme';
import { useAuthStore } from '@/stores/authStore';
import type { Theme, User, UserPreferences } from '@/types';

const NO_PASSWORD = { current: '', next: '', confirm: '' };

/** What is typed and not saved: held by the page, which asks before losing it. */
type Draft<T> = [T, Dispatch<SetStateAction<T>>];

export function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  return user && <Profile key={user.id} user={user} />;
}

// Self-service profile: identity (until OIDC owns it), UI preferences and
// password. Identity and password have their own Save; a preference is saved
// as soon as it is chosen.
function Profile({ user }: { user: User }) {
  const { t } = useTranslation();
  const identity = useState({ displayName: user.displayName ?? '', email: user.email ?? '' });
  const password = useState(NO_PASSWORD);
  const keyRule = useState(NEW_KEY_RULE);
  const changed =
    // SSO has no field to edit: a rename by the server is not a change to lose.
    (!user.sso &&
      (identity[0].displayName !== (user.displayName ?? '') ||
        identity[0].email !== (user.email ?? ''))) ||
    // Not `current`: a password manager fills it on its own.
    Boolean(password[0].next || password[0].confirm) ||
    // A rule only exists once added.
    keyRule[0].source !== '';
  const guard = useLeaveGuard({
    changed,
    lostOnReload: changed,
    title: t('profile.leaveTitle'),
  });

  return (
    <>
      <FormPage title={t('profile.title')}>
        <div className="pb-3">
          <Identity user={user} draft={identity} />
          <SessionMenu user={user} />
          <OpenTarget user={user} />
          <Display user={user} />
          <Keyboard user={user} draft={keyRule} />
          <Password user={user} draft={password} />
        </div>
      </FormPage>
      {guard.dialog}
    </>
  );
}

/** A line of the page: what it is about on the left, the choices on the right. */
function Section({
  title,
  help,
  hint,
  role = 'group',
  children,
}: {
  title: string;
  /** Next to the title. */
  help?: ReactNode;
  hint?: string;
  role?: 'group' | 'radiogroup';
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      role={role}
      aria-labelledby={id}
      aria-describedby={hint && `${id}-hint`}
      className="grid gap-x-9 gap-y-4 border-t border-line py-6 md:grid-cols-[minmax(0,20rem)_minmax(0,38.75rem)]"
    >
      <div className="relative">
        <h2 id={id} className="inline text-[17px] font-bold text-ink">
          {title}
        </h2>{' '}
        {help}
        {hint && (
          <p id={`${id}-hint`} className="mt-1 text-sm text-muted">
            {hint}
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-semibold text-ink">{label}</span>
      {children}
    </label>
  );
}

function SaveButton({ pending }: { pending: boolean }) {
  const { t } = useTranslation();
  return (
    <button type="submit" disabled={pending} className="btn-primary px-4 py-2">
      {t('app.save')}
    </button>
  );
}

function Feedback({ update }: { update: ReturnType<typeof useUpdateProfile> }) {
  const { t } = useTranslation();
  if (update.isError)
    return (
      <p role="alert" className="text-sm text-danger">
        {update.error.message}
      </p>
    );
  if (update.isSuccess)
    return (
      <p role="status" className="text-sm text-ok-fg">
        {t('profile.saved')}
      </p>
    );
  return null;
}

/** Saves a preference as soon as it is chosen, and answers next to it. */
function usePreferenceSave(user: User) {
  const update = useUpdateProfile({ inlineError: true });
  return {
    save: (prefs: Partial<UserPreferences>, options?: Parameters<typeof update.mutate>[1]) =>
      update.mutate({ preferences: { ...user.preferences, ...prefs } }, options),
    feedback: <Feedback update={update} />,
  };
}

function Identity({
  user,
  draft: [draft, setDraft],
}: {
  user: User;
  draft: Draft<{ displayName: string; email: string }>;
}) {
  const { t } = useTranslation();
  const update = useUpdateProfile({ inlineError: true });
  const { displayName, email } = user.sso ? user : draft;
  const groups = user.groups ?? [];

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate(draft, {
      // The server trims the name: take its answer, unless typing went on.
      onSuccess: ({ data }) =>
        setDraft((d) =>
          d === draft ? { displayName: data.displayName ?? '', email: data.email ?? '' } : d,
        ),
    });
  };

  return (
    <Section
      title={t('profile.identity')}
      hint={user.sso ? t('profile.ssoManaged') : t('profile.oidcNote')}
    >
      <div className="flex items-center gap-4">
        <Avatar user={{ username: user.username, displayName }} size="lg" />
        <div className="min-w-0 text-sm break-words text-muted">
          <p className="text-base font-bold text-ink">{displayName || user.username}</p>
          <p>
            {user.username}
            <span className="chip ml-2 bg-soft text-muted">{t('profile.loginId')}</span>
          </p>
          {user.sso && email && <p>{email}</p>}
          <p>
            {t(user.role === 'admin' ? 'profile.roleAdmin' : 'profile.roleUser')}
            {groups.length > 0 &&
              `, ${t('profile.groups', { count: groups.length, list: groups.join(', ') })}`}
          </p>
        </div>
      </div>
      {!user.sso && (
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('profile.displayName')}>
              <input
                className="field mt-1"
                value={displayName}
                onChange={(e) => setDraft((d) => ({ ...d, displayName: e.target.value }))}
                placeholder={user.username}
                maxLength={100}
              />
            </Field>
            <Field label={t('profile.email')}>
              <input
                type="email"
                className="field mt-1"
                value={email}
                onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))}
              />
            </Field>
          </div>
          <Feedback update={update} />
          <SaveButton pending={update.isPending} />
        </form>
      )}
    </Section>
  );
}

/** What the session menu covers on each side, drawn. */
const MENU_SIDES = [
  {
    side: 'right',
    label: 'profile.sessionMenuRight',
    hint: 'profile.sessionMenuRightHint',
    panel: { x: 156, y: 8, width: 76, height: 120 },
    lines: 'M166 22h34M166 42h56M166 54h56M166 74h56M166 86h40',
    button: { x: 166, y: 106, width: 56, height: 13 },
  },
  {
    side: 'top',
    label: 'profile.sessionMenuTop',
    hint: 'profile.sessionMenuTopHint',
    panel: { x: 24, y: 8, width: 192, height: 60 },
    lines: 'M34 20h40M34 38h46M34 50h34M98 38h46M98 50h34M162 38h44M162 50h30',
    button: { x: 172, y: 14, width: 34, height: 12 },
  },
] as const;

function SessionMenu({ user }: { user: User }) {
  const { t } = useTranslation();
  const { save, feedback } = usePreferenceSave(user);
  return (
    <Section role="radiogroup" title={t('profile.sessionMenu')} hint={t('profile.sessionMenuHint')}>
      <div className="grid gap-4 sm:grid-cols-2">
        {MENU_SIDES.map(({ side, label, hint, panel, lines, button }) => (
          <label
            key={side}
            className="cursor-pointer space-y-3 rounded-card border border-line-strong p-3 has-checked:border-ink has-checked:ring-1 has-checked:ring-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
          >
            <svg viewBox="0 0 240 136" aria-hidden="true" className="w-full">
              <rect
                x="1"
                y="1"
                width="238"
                height="134"
                rx="7"
                className="fill-tint stroke-line-strong"
              />
              <rect {...panel} rx="5" className="fill-surface stroke-ink stroke-[1.5]" />
              <path d={lines} className="stroke-muted stroke-3" />
              <rect {...button} rx="3" className="fill-primary" />
            </svg>
            <span className="flex items-start gap-3">
              <input
                type="radio"
                name="sessionMenuSide"
                className="mt-1"
                aria-describedby={`session-menu-${side}`}
                aria-label={t(label)}
                checked={(user.preferences?.sessionMenuSide || 'right') === side}
                onChange={() => save({ sessionMenuSide: side })}
              />
              <span className="text-sm text-ink">
                <strong>{t(label)}</strong>
                <span id={`session-menu-${side}`} className="block text-muted">
                  {t(hint)}
                </span>
              </span>
            </span>
          </label>
        ))}
      </div>
      {feedback}
    </Section>
  );
}

function OpenTarget({ user }: { user: User }) {
  const { t } = useTranslation();
  const { save, feedback } = usePreferenceSave(user);
  const openInNewTab = user.preferences?.openWorkspaceInNewTab;
  return (
    <Section role="radiogroup" title={t('profile.openTarget')} hint={t('profile.openTargetHint')}>
      {[false, true].map((newTab) => (
        <label key={String(newTab)} className="flex w-fit items-center gap-3 text-sm text-ink">
          <input
            type="radio"
            name="openTarget"
            className="focus-ring"
            checked={openInNewTab === newTab}
            onChange={() => save({ openWorkspaceInNewTab: newTab })}
          />
          {newTab ? t('portal.openNewTab') : t('portal.openSameTab')}
        </label>
      ))}
      {openInNewTab == null && <p className="text-sm text-muted">{t('profile.openTargetUnset')}</p>}
      {feedback}
    </Section>
  );
}

function Display({ user }: { user: User }) {
  const { t, i18n } = useTranslation();
  const { save, feedback } = usePreferenceSave(user);
  return (
    <Section title={t('profile.display')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('profile.theme')}>
          <select
            className="field mt-1"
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
            className="field mt-1"
            value={user.preferences?.language || i18n.language.split('-')[0]}
            onChange={(e) => {
              const previous = i18n.language;
              void i18n.changeLanguage(e.target.value);
              save(
                { language: e.target.value },
                {
                  // The store has already taken the refused choice back.
                  onError: () =>
                    void i18n.changeLanguage(
                      useAuthStore.getState().user?.preferences?.language || previous,
                    ),
                },
              );
            }}
          >
            <option value="en">English</option>
            <option value="fr">Français</option>
          </select>
        </Field>
      </div>
      {feedback}
    </Section>
  );
}

function Keyboard({ user, draft }: { user: User; draft: Draft<typeof NEW_KEY_RULE> }) {
  const { t } = useTranslation();
  const { save, feedback } = usePreferenceSave(user);
  return (
    <Section
      title={t('profile.keyboard')}
      help={<InfoTip label={t('keyRemap.helpLabel')}>{t('keyRemap.help')}</InfoTip>}
      hint={`${t('profile.keyboardHint')} ${t('keyRemap.hint')}`}
    >
      <KeyRemapEditor
        value={user.preferences?.keyRemap ?? {}}
        onChange={(keyRemap) => save({ keyRemap })}
        draft={draft}
      />
      {feedback}
    </Section>
  );
}

function Password({
  user,
  draft: [draft, setDraft],
}: {
  user: User;
  draft: Draft<typeof NO_PASSWORD>;
}) {
  const { t } = useTranslation();
  const product = useBranding().productName;
  const mismatchId = useId();
  // A password is offered only where it signs in: an account provisioned
  // by SSO has none, and with local login off nobody uses one. A local
  // account linked to SSO kept its own. The API refuses the same cases.
  const localLogin = useAuthProviders().data?.data.local ?? true;
  const update = useUpdateProfile({ inlineError: true });
  const mismatch = draft.confirm !== '' && draft.next !== draft.confirm;

  if (!user.hasPassword || !localLogin)
    return (
      <Section title={t('profile.password')}>
        <p className="text-sm text-muted">{t('profile.ssoPassword', { product })}</p>
      </Section>
    );

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mismatch || !draft.next) return;
    update.mutate(
      { currentPassword: draft.current, newPassword: draft.next },
      { onSuccess: () => setDraft(NO_PASSWORD) },
    );
  };
  const field = (name: keyof typeof NO_PASSWORD) => ({
    type: 'password',
    className: 'field mt-1',
    required: true,
    value: draft[name],
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      setDraft((d) => ({ ...d, [name]: e.target.value })),
  });

  return (
    <Section title={t('profile.password')} hint={t('profile.passwordHint')}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label={t('profile.currentPassword')}>
          <input {...field('current')} autoComplete="current-password" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('profile.newPassword')}>
            <input {...field('next')} autoComplete="new-password" minLength={8} />
          </Field>
          <Field label={t('profile.confirmPassword')}>
            <input
              {...field('confirm')}
              autoComplete="new-password"
              aria-invalid={mismatch}
              aria-describedby={mismatch ? mismatchId : undefined}
            />
          </Field>
        </div>
        {mismatch && (
          <p id={mismatchId} className="text-sm text-danger">
            {t('profile.passwordMismatch')}
          </p>
        )}
        <Feedback update={update} />
        <SaveButton pending={update.isPending} />
      </form>
    </Section>
  );
}

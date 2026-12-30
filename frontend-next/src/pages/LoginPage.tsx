import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { useAuthProviders, useLogin } from '@/hooks/useApi';
import { useAuthStore } from '@/stores/authStore';

// Brand header shared by the three card variants (error, SSO-only,
// local form): centered theme-matched logo, welcome title and tagline.
function LoginHeading() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <BrandLogo className="h-12" />
      <div>
        <h1 className="text-xl font-semibold text-ink">{t('login.title')}</h1>
        <p className="text-sm text-muted">{t('login.description')}</p>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const setUser = useAuthStore((s) => s.setUser);
  const mutation = useLogin();
  const providers = useAuthProviders();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const ssoError = (location.state as { ssoError?: string } | null)?.ssoError;
  const signedOutReason = useAuthStore((s) => s.signedOutReason);
  const oidc = providers.data?.data.oidc;
  const localEnabled = providers.data?.data.local ?? true;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate(
      { username, password },
      {
        onSuccess: ({ data }) => {
          // The credential is already in the httpOnly cookie the response
          // set; only the profile is ours to keep. The body still carries
          // an accessToken for non-browser clients — deliberately ignored
          // here, storing it is exactly what finding #13 was about.
          setUser(data.user);
          navigate(data.user.role === 'admin' ? '/admin' : '/', { replace: true });
        },
      },
    );
  };

  // Landing here after the server refused a session we held: say so. It
  // covers the ordinary expiry, and it is also the only visible trace of a
  // cookie the browser never stored — that case would otherwise bounce the
  // user back here silently, forever, on every sign-in attempt.
  // A password change lands here too, but it is the expected outcome of a
  // deliberate action: naming it avoids reading as a failure.
  const NOTICE_BY_REASON: Partial<Record<NonNullable<typeof signedOutReason>, string>> = {
    rejected: 'login.sessionEnded',
    'password-changed': 'login.passwordChanged',
    'rights-changed': 'login.rightsChanged',
  };
  const noticeKey = signedOutReason ? NOTICE_BY_REASON[signedOutReason] : undefined;
  const notice = !ssoError && noticeKey && <p className="text-sm text-wait-fg">{t(noticeKey)}</p>;

  // Don't flash the local form while the providers request is in flight:
  // if the answer is local: false it would pop in and vanish.
  if (providers.isPending) {
    return <div className="flex min-h-screen items-center justify-center app-background" />;
  }

  // No fallback form here: providers and login are served by the same
  // api-server, so a form rendered blind would fail anyway — and on an
  // OIDC-only deployment it would blame the user's credentials for it.
  if (providers.isError) {
    return (
      <div className="flex min-h-screen items-center justify-center app-background">
        <div className="w-full max-w-sm space-y-4 rounded-xl bg-surface p-8 shadow">
          <LoginHeading />
          <p className="text-sm text-danger">{t('app.error')}</p>
          <button
            type="button"
            onClick={() => providers.refetch()}
            className="w-full rounded-md border border-line-strong px-4 py-2 font-medium text-ink hover:bg-soft"
          >
            {t('app.retry')}
          </button>
        </div>
      </div>
    );
  }

  const ssoButton = oidc?.enabled && oidc.startUrl && (
    <button
      type="button"
      onClick={() => {
        window.location.href = oidc.startUrl!;
      }}
      className="w-full rounded-md border border-line-strong px-4 py-2 font-medium text-ink hover:bg-soft"
    >
      {t('login.sso', { provider: oidc.name ?? 'SSO' })}
    </button>
  );

  if (!localEnabled) {
    return (
      <div className="flex min-h-screen items-center justify-center app-background">
        <div className="w-full max-w-sm space-y-4 rounded-xl bg-surface p-8 shadow">
          <LoginHeading />
          {notice}
          {ssoError && (
            <p className="text-sm text-danger">
              {t('login.ssoFailed')}: {ssoError}
            </p>
          )}
          {ssoButton}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center app-background">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-4 rounded-xl bg-surface p-8 shadow"
      >
        <LoginHeading />
        <label className="block">
          <span className="text-sm text-muted">{t('login.username')}</span>
          <input
            className="mt-1 w-full rounded-md border border-line-strong px-3 py-2 bg-surface text-ink"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label className="block">
          <span className="text-sm text-muted">{t('login.password')}</span>
          <input
            type="password"
            className="mt-1 w-full rounded-md border border-line-strong px-3 py-2 bg-surface text-ink"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {notice}
        {mutation.isError && <p className="text-sm text-danger">{t('login.failed')}</p>}
        {ssoError && (
          <p className="text-sm text-danger">
            {t('login.ssoFailed')}: {ssoError}
          </p>
        )}
        <button
          type="submit"
          disabled={mutation.isPending}
          className="w-full rounded-md bg-primary px-4 py-2 font-medium text-on-primary hover:bg-primary/90 disabled:opacity-50"
        >
          {t('login.submit')}
        </button>
        {ssoButton && (
          <>
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-line" />
              <span className="text-xs uppercase text-muted">{t('login.or')}</span>
              <span className="h-px flex-1 bg-line" />
            </div>
            {ssoButton}
          </>
        )}
      </form>
    </div>
  );
}

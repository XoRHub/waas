import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { useAuthProviders, useBranding, useLogin } from '@/hooks/useApi';
import { brandingImage } from '@/lib/branding';
import { useAuthStore } from '@/stores/authStore';
import { isUnauthorized } from '@/stores/toastStore';
import type { Branding } from '@/types';

// Where the drawn desktop sits for each layout: past the panel, running off
// the edge of the screen, or behind a panel in the middle.
const DESKTOP_PLACE: Record<string, string> = {
  left: 'right-[572px] w-[72%]',
  centered: 'left-1/2 w-[min(1180px,86%)] -translate-x-1/2',
};

/** What goes with the sign-in panel, the same on the page and in the
 * preview of the appearance screen: the admin's image or the secondary
 * color over the whole page, or the drawn desktop, which is also what shows
 * while no image is uploaded. `desktopClass`: when the desktop shows. */
export function LoginVisual({
  login,
  image,
  desktopClass = '',
}: {
  login: Branding['login'];
  image?: string;
  desktopClass?: string;
}) {
  if (login.visual === 'plain') return <div aria-hidden className="absolute inset-0 bg-tint" />;
  if (login.visual === 'image' && image) {
    return <img src={image} alt="" className="absolute inset-0 size-full object-cover" />;
  }
  return (
    <div
      aria-hidden
      className={`absolute top-1/2 aspect-[8/5] -translate-y-1/2 overflow-hidden rounded-card bg-[url('/images/wallpaper-dark.svg')] bg-cover shadow-card ${
        DESKTOP_PLACE[login.layout] ?? 'left-[572px] w-[72%]'
      } ${desktopClass}`}
    >
      <img src="/images/desktop.svg" alt="" />
    </div>
  );
}

// The one panel every state of the page shows. On wide screens it stands
// on the side the admin chose, or in the middle, with the drawn desktop
// next to it or behind it. Their texts replace ours.
function LoginPanel({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const branding = useBranding();
  const { layout, title, subtitle } = branding.login;
  return (
    <div
      className={`relative flex flex-1 items-center justify-center overflow-hidden px-4 py-8 ${
        layout === 'centered'
          ? ''
          : `lg:px-14 ${layout === 'left' ? 'lg:justify-end' : 'lg:justify-start'}`
      }`}
    >
      <LoginVisual
        login={branding.login}
        image={brandingImage(branding, 'login-visual')}
        desktopClass="hidden lg:block"
      />
      <div className="panel relative w-full max-w-[430px] space-y-6 p-6 sm:p-9">
        <BrandLogo className="h-9" />
        <div className="space-y-2">
          <h1 className="text-3xl font-bold break-words text-ink">{title || t('login.title')}</h1>
          <p className="break-words text-muted">{subtitle || t('login.description')}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

function LoginError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="break-words text-sm text-danger">
      {children}
    </p>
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
  const [passwordVisible, setPasswordVisible] = useState(false);
  // Unset until the user switches, so the default can follow why they are here.
  const [localChosen, setLocalChosen] = useState<boolean>();
  const [ssoErrorCleared, setSsoErrorCleared] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  const ssoError = (location.state as { ssoError?: string } | null)?.ssoError;
  const signedOutReason = useAuthStore((s) => s.signedOutReason);
  const oidc = providers.data?.data.oidc;
  const localEnabled = providers.data?.data.local ?? true;

  const clearErrors = () => {
    setSsoErrorCleared(true);
    if (mutation.isError) mutation.reset();
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setPasswordVisible(false);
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

  // Don't flash the local form while the providers request is in flight:
  // if the answer is local: false it would pop in and vanish.
  if (providers.isPending) {
    return <div className="flex-1" />;
  }

  // No fallback form here: providers and login are served by the same
  // api-server, so a form rendered blind would fail anyway — and on an
  // OIDC-only deployment it would blame the user's credentials for it.
  if (providers.isError) {
    return (
      <LoginPanel>
        <LoginError>{t('app.error')}</LoginError>
        <button
          type="button"
          onClick={() => providers.refetch()}
          className="btn-primary w-full px-4 py-2.5 text-base"
        >
          {t('app.retry')}
        </button>
      </LoginPanel>
    );
  }

  const ssoUrl = oidc?.enabled ? oidc.startUrl : undefined;
  const provider = oidc?.name ?? 'SSO';
  // After a password change, the new password is what they came to type.
  const localFirst = !ssoError && signedOutReason === 'password-changed';
  const showLocal = localEnabled && (!ssoUrl || (localChosen ?? localFirst));

  const switchMethod = () => {
    clearErrors();
    setPassword('');
    setPasswordVisible(false);
    // The focus follows, to the first control of the other method.
    flushSync(() => setLocalChosen(!showLocal));
    controls.current?.querySelector<HTMLElement>('input, button')?.focus();
  };

  return (
    <LoginPanel>
      <div ref={controls} className="space-y-4">
        {!ssoError && noticeKey && <p className="text-sm text-wait-fg">{t(noticeKey)}</p>}
        {ssoError && !ssoErrorCleared && (
          <LoginError>
            {t('login.ssoFailed')}: {ssoError}
          </LoginError>
        )}
        {showLocal && (
          <form onSubmit={onSubmit} className="space-y-4">
            <label className="block">
              <span className="text-label font-semibold text-ink">{t('login.username')}</span>
              <input
                className="field mt-1"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  clearErrors();
                }}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </label>
            <div>
              <label htmlFor="login-password" className="text-label font-semibold text-ink">
                {t('login.password')}
              </label>
              <div className="relative mt-1">
                {/* Shown, the password is plain text: no spell checker, some
                    send what they read to a server. */}
                <input
                  id="login-password"
                  type={passwordVisible ? 'text' : 'password'}
                  // Edge draws its own reveal button next to ours.
                  className="field pr-11 [&::-ms-reveal]:hidden"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    clearErrors();
                  }}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
                <button
                  type="button"
                  onClick={() => setPasswordVisible(!passwordVisible)}
                  aria-label={t(passwordVisible ? 'login.hidePassword' : 'login.showPassword')}
                  className="focus-ring absolute inset-y-1 right-1 flex w-9 items-center justify-center rounded-control text-muted hover:text-ink"
                >
                  <svg
                    aria-hidden
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    className="h-5 w-5"
                  >
                    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
                    <circle cx="12" cy="12" r="3" />
                    {passwordVisible && <path d="M4 20 20 4" />}
                  </svg>
                </button>
              </div>
            </div>
            {/* Only a 401 is about the credentials: a rate limit or an
                outage must not blame them. */}
            {mutation.isError && (
              <LoginError>
                {t(isUnauthorized(mutation.error) ? 'login.failed' : 'login.unavailable')}
              </LoginError>
            )}
            <button
              type="submit"
              disabled={mutation.isPending}
              className="btn-primary w-full px-4 py-2.5 text-base"
            >
              {t('login.submit')}
            </button>
          </form>
        )}
        {!showLocal && ssoUrl && (
          <button
            type="button"
            onClick={() => {
              window.location.href = ssoUrl;
            }}
            className="btn-primary w-full px-4 py-2.5 text-base"
          >
            {t('login.sso', { provider })}
          </button>
        )}
        {localEnabled && ssoUrl && (
          <button
            type="button"
            onClick={switchMethod}
            disabled={mutation.isPending}
            className="focus-ring mx-auto block rounded-control py-1 text-ink underline underline-offset-4 disabled:opacity-50"
          >
            {showLocal ? t('login.backToSso', { provider }) : t('login.useLocal')}
          </button>
        )}
      </div>
    </LoginPanel>
  );
}

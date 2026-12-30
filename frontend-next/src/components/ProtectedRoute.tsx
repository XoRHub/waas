import { Navigate, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Footer } from '@/components/PageFrame';
import { useAuthStore } from '@/stores/authStore';

// The boot probe could not reach a verdict, so we do not know whether the
// cookie is valid. Say so and offer a retry instead of sending the user to
// the login page: a database failover or a rolling restart would otherwise
// look exactly like being signed out, and re-authenticating is not what
// fixes it.
function SessionUnavailable() {
  const { t } = useTranslation();
  return (
    <div className="app-background flex min-h-screen flex-col">
      <div className="flex flex-1 items-center justify-center">
        <div className="panel w-full max-w-sm space-y-4 p-8 text-center">
          <p className="text-sm text-muted">{t('app.unreachable')}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-outline w-full px-4 py-2 text-base"
          >
            {t('app.retry')}
          </button>
        </div>
      </div>
      <Footer />
    </div>
  );
}

export function ProtectedRoute({ adminOnly = false }: { adminOnly?: boolean }) {
  const user = useAuthStore((s) => s.user);
  const ready = useAuthStore((s) => s.ready);
  const signedOutReason = useAuthStore((s) => s.signedOutReason);

  // The session is an httpOnly cookie this code cannot read, so "signed
  // in?" is only answerable once the boot /auth/me probe has come back.
  // Redirecting before that would bounce a perfectly valid session to the
  // login page on every page load.
  if (!ready) {
    return <div className="flex min-h-screen items-center justify-center app-background" />;
  }
  if (!user) {
    if (signedOutReason === 'unavailable') {
      return <SessionUnavailable />;
    }
    return <Navigate to="/login" replace />;
  }
  if (adminOnly && user.role !== 'admin') {
    return <Navigate to="/" replace />;
  }
  return <Outlet />;
}

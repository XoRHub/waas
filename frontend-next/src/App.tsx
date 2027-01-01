import { useEffect, useRef } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Route,
  RouterProvider,
} from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toast } from '@/components/Toast';
import { PageFrame } from '@/components/PageFrame';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { applyBranding } from '@/lib/branding';
import { applyTheme, storedTheme, watchSystemTheme } from '@/lib/theme';
import { useBranding } from '@/hooks/useApi';
import { useSessionBoot } from '@/hooks/useSessionBoot';
import { usePreferencesSync } from '@/hooks/usePreferencesSync';
import { useAuthStore } from '@/stores/authStore';
import { toastMutationCache } from '@/stores/toastStore';
import type { Theme } from '@/types';
import { LoginPage } from '@/pages/LoginPage';
import { AuthCallbackPage } from '@/pages/AuthCallbackPage';
import { PortalLayout } from '@/pages/PortalLayout';
import { PortalPage } from '@/pages/PortalPage';
import { ConnectPage } from '@/pages/ConnectPage';
import { SplitViewPage } from '@/pages/SplitViewPage';
import { NewWorkspacePage } from '@/pages/NewWorkspacePage';
import { ProfilePage } from '@/pages/ProfilePage';
import { RemoteMachinePage } from '@/pages/RemoteMachinePage';
import { WorkspaceEventsPage } from '@/pages/WorkspaceEventsPage';
import { WorkspaceSettingsPage } from '@/pages/WorkspaceSettingsPage';
import { AdminLayout } from '@/pages/admin/AdminLayout';
import { FleetPage } from '@/pages/admin/FleetPage';
import { TemplatesPage } from '@/pages/admin/TemplatesPage';
import { TemplatePage } from '@/pages/admin/TemplatePage';
import { UsersPage } from '@/pages/admin/UsersPage';
import { UserPage } from '@/pages/admin/UserPage';
import { UserDetailPage } from '@/pages/admin/UserDetailPage';
import { ImagesPage } from '@/pages/admin/ImagesPage';
import { ImagePage } from '@/pages/admin/ImagePage';
import { PoliciesPage } from '@/pages/admin/PoliciesPage';
import { PolicyPage } from '@/pages/admin/PolicyPage';
import { AuditPage } from '@/pages/admin/AuditPage';
import { AppearancePage } from '@/pages/admin/AppearancePage';

const queryClient = new QueryClient({
  mutationCache: toastMutationCache(),
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

// The profile preference wins once signed in; localStorage covers the
// login page and the first paint.
function useTheme() {
  const prefTheme = useAuthStore((s) => s.user?.preferences?.theme);
  const theme: Theme =
    prefTheme === 'light' || prefTheme === 'dark'
      ? prefTheme
      : prefTheme === ''
        ? 'system'
        : storedTheme();
  useEffect(() => {
    applyTheme(theme);
    return watchSystemTheme(() => theme);
  }, [theme]);
}

// What was read for one account is not shown to the next one in this tab.
// In an effect: by then the pages of the account that left are unmounted,
// their queries inactive; the appearance, still in use, stays.
function useAccountCache() {
  const id = useAuthStore((s) => s.user?.id);
  const shown = useRef(id);
  useEffect(() => {
    const previous = shown.current;
    shown.current = id;
    if (!previous || previous === id) return;
    queryClient.removeQueries({ type: 'inactive' });
    // Another account without leaving the pages: they read again.
    if (id) void queryClient.resetQueries({ type: 'active' });
  }, [id]);
}

// Keeps the document in the appearance the admin set: again on each read
// of it, and on each change of theme, which has its own colors and
// wallpaper. Under the query client, hence a component.
function BrandingStyle() {
  const branding = useBranding();
  useEffect(() => {
    applyBranding(branding);
    const observer = new MutationObserver(() => applyBranding(branding));
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [branding]);
  return null;
}

// Data router (not declarative <BrowserRouter>): the viewTransition
// navigate option only works through RouterProvider, which is what
// animates opening a workspace. Module scope — created once, never
// per App render.
const router = createBrowserRouter(
  createRoutesFromElements(
    <>
      <Route element={<PageFrame />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
      </Route>
      <Route element={<ProtectedRoute />}>
        <Route element={<PageFrame />}>
          <Route element={<PortalLayout />}>
            <Route path="/" element={<PortalPage />} />
            <Route path="/workspaces/new" element={<NewWorkspacePage />} />
            <Route path="/workspaces/:id/settings" element={<WorkspaceSettingsPage />} />
            <Route path="/workspaces/:id/events" element={<WorkspaceEventsPage />} />
            <Route path="/remote/new" element={<RemoteMachinePage />} />
            <Route path="/remote/:id/edit" element={<RemoteMachinePage />} />
            <Route path="/profile" element={<ProfilePage />} />
          </Route>
        </Route>
        <Route path="/workspaces/:id/connect" element={<ConnectPage />} />
        <Route path="/remote/:id/connect" element={<ConnectPage kind="remote" />} />
        <Route path="/view" element={<SplitViewPage />} />
      </Route>
      <Route element={<ProtectedRoute adminOnly />}>
        <Route element={<PageFrame />}>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<FleetPage />} />
            <Route path="templates" element={<TemplatesPage />} />
            <Route path="templates/new" element={<TemplatePage />} />
            <Route path="templates/:name" element={<TemplatePage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="users/new" element={<UserPage />} />
            <Route path="users/:name" element={<UserDetailPage />} />
            <Route path="users/:name/edit" element={<UserPage />} />
            <Route path="images" element={<ImagesPage />} />
            <Route path="images/new" element={<ImagePage />} />
            <Route path="images/:name" element={<ImagePage />} />
            <Route path="policies" element={<PoliciesPage />} />
            <Route path="policies/new" element={<PolicyPage />} />
            <Route path="policies/:name" element={<PolicyPage />} />
            <Route path="governance" element={<Navigate to="/admin/images" replace />} />
            <Route path="audit" element={<AuditPage />} />
            <Route path="appearance" element={<AppearancePage />} />
          </Route>
        </Route>
      </Route>
    </>,
  ),
);

export function App() {
  useTheme();
  useSessionBoot();
  usePreferencesSync();
  useAccountCache();
  return (
    <QueryClientProvider client={queryClient}>
      <BrandingStyle />
      <RouterProvider router={router} />
      <Toast />
    </QueryClientProvider>
  );
}

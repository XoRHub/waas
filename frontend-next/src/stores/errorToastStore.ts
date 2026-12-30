import { MutationCache } from '@tanstack/react-query';
import { create } from 'zustand';
import { useAuthStore } from '@/stores/authStore';

interface ErrorToastState {
  /** `id` tells one failure from the next, even with the same message. */
  toast: { id: number; message: string } | null;
  show: (message: string) => void;
  dismiss: () => void;
}

let lastId = 0;

/**
 * The one error the page shows above everything else (ErrorToast): a
 * failure that has no place of its own next to what caused it. A store,
 * not component state, so a failure still surfaces after the component
 * that triggered it is gone (a menu that closed, a dialog that saved).
 */
export const useErrorToastStore = create<ErrorToastState>()((set) => ({
  toast: null,
  show: (message) => set({ toast: { id: ++lastId, message } }),
  dismiss: () => set({ toast: null }),
}));

/** Read by shape, not `instanceof ApiError`: most tests mock @/lib/api
 * without it. */
export const isUnauthorized = (error: unknown) =>
  (error as { problem?: { status?: number } } | null)?.problem?.status === 401;

/** `onError` of a mutation whose callers render no error themselves. */
export const toastError = (error: Error) => {
  // A 401 signs the user out, and the login page says why.
  if (isUnauthorized(error)) return;
  useErrorToastStore.getState().show(error.message);
};

/** For the app's QueryClient: the failure of an earlier action leaves the
 * screen when the user starts another one. */
export const errorToastMutationCache = () =>
  new MutationCache({ onMutate: () => useErrorToastStore.getState().dismiss() });

// Nor does it follow the user out of their session.
useAuthStore.subscribe((s) => {
  if (!s.user) useErrorToastStore.getState().dismiss();
});

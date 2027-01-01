import { MutationCache } from '@tanstack/react-query';
import { create } from 'zustand';
import { useAuthStore } from '@/stores/authStore';

interface ToastState {
  /** `id` tells one message from the next, even with the same text. */
  toast: { id: number; message: string; tone: 'error' | 'success' } | null;
  show: (message: string, tone?: 'error' | 'success') => void;
  dismiss: () => void;
}

let lastId = 0;

/**
 * The one message the page shows above everything else (Toast): a failure
 * that has no place of its own next to what caused it, or the word that an
 * action went through. A store, not component state, so it still surfaces
 * after the component that triggered it is gone (a menu that closed, a
 * dialog that saved).
 */
export const useToastStore = create<ToastState>()((set) => ({
  toast: null,
  show: (message, tone = 'error') =>
    set((state) =>
      // A failure stays until dismissed: no success takes its place.
      tone === 'success' && state.toast?.tone === 'error'
        ? state
        : { toast: { id: ++lastId, message, tone } },
    ),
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
  useToastStore.getState().show(error.message);
};

/** Once the server said yes: the short word that the action went through. */
export const toastSuccess = (message: string) => useToastStore.getState().show(message, 'success');

/** For the app's QueryClient: the failure of an earlier action leaves the
 * screen when the user starts another one. A success leaves on its own: the
 * save that follows another must not take its word away. */
export const toastMutationCache = () =>
  new MutationCache({
    onMutate: () => {
      const { toast, dismiss } = useToastStore.getState();
      if (toast?.tone === 'error') dismiss();
    },
  });

// Nor does it follow the user out of their session.
useAuthStore.subscribe((s) => {
  if (!s.user) useToastStore.getState().dismiss();
});

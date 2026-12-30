import { useEffect } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { User, UserPreferences } from '@/types';

const CHANNEL = 'waas-preferences';

// One shared instance: a second one in the same tab would receive the
// first one's posts. BroadcastChannel can be missing or throw (private
// windows, jsdom): then sync degrades to the visibility refresh.
let channel: BroadcastChannel | undefined;
function getChannel(): BroadcastChannel | undefined {
  try {
    if (!channel && typeof BroadcastChannel !== 'undefined')
      channel = new BroadcastChannel(CHANNEL);
  } catch {
    channel = undefined;
  }
  return channel;
}

/** Tells the other tabs of this browser that the user's preferences changed. */
export function broadcastPreferences(user: User) {
  try {
    getChannel()?.postMessage({ userId: user.id, preferences: user.preferences ?? {} });
  } catch {
    // No channel: other tabs catch up when they become visible.
  }
}

/** Applies preferences of `userId` only if that is still the signed-in user. */
function apply(userId: unknown, preferences: unknown) {
  const { user, setPreferences } = useAuthStore.getState();
  if (!user || user.id !== userId) return;
  if (typeof preferences !== 'object' || preferences === null || Array.isArray(preferences)) return;
  setPreferences(preferences as UserPreferences);
}

// Keeps preferences live across tabs: a remap edited in one tab reaches a
// session open in another without a reload. Inert while signed out.
export function usePreferencesSync() {
  const signedIn = useAuthStore((s) => !!s.user);
  useEffect(() => {
    if (!signedIn) return;
    const ch = getChannel();
    const onMessage = (e: MessageEvent) => {
      const d: unknown = e.data;
      if (typeof d === 'object' && d !== null) {
        apply((d as { userId?: unknown }).userId, (d as { preferences?: unknown }).preferences);
      }
    };
    ch?.addEventListener('message', onMessage);

    // Covers other browsers/devices: refetch when the tab comes back.
    let inFlight = false;
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || inFlight) return;
      inFlight = true;
      // A fetch served before a newer store change (own save, broadcast)
      // would roll it back: apply only if the user is unchanged since.
      const before = useAuthStore.getState().user;
      api
        .get<User>('/api/v1/auth/me')
        .then(({ data }) => {
          if (useAuthStore.getState().user === before) apply(data.id, data.preferences ?? {});
        })
        .catch(() => {
          // 401 is handled by the api layer; anything else retries next time.
        })
        .finally(() => {
          inFlight = false;
        });
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      ch?.removeEventListener('message', onMessage);
      ch?.close();
      channel = undefined;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [signedIn]);
}

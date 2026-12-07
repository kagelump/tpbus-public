// Live Presence: page visibility and the browser's online flag. Without a `document` (a worker, Node) the app counts as visible, as the
// pollers' `isHidden` guard did; without `navigator.onLine` it counts as online.
import type { Cancel, Presence, PresenceEvent } from '../ports';

const doc = () => (typeof document !== 'undefined' ? document : null);
const win = () => (typeof window !== 'undefined' ? window : null);

export const livePresence: Presence = {
  hidden: () => !!doc()?.hidden,
  online: () => (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true),
  subscribe(fn: (e: PresenceEvent) => void): Cancel {
    const d = doc(),
      w = win();
    const vis = () => fn(d?.hidden ? 'hidden' : 'visible'),
      on = () => fn('online'),
      off = () => fn('offline');
    d?.addEventListener('visibilitychange', vis);
    w?.addEventListener('online', on);
    w?.addEventListener('offline', off);
    return () => {
      d?.removeEventListener('visibilitychange', vis);
      w?.removeEventListener('online', on);
      w?.removeEventListener('offline', off);
    };
  },
};

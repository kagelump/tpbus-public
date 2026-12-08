// A recorded session's device track (sim/session.ts `device`, step 5.4) played on a Clock and Scheduler: each fix is handed on at its own
// time (the session's start + t), as the platform location client would hand it to the reminder runtime. The kernel plays it on its
// VirtualClock; `?replay=` on the page's replay clock (src/app/replay-clock.ts), whose timers run on the session's time.
import type { Cancel, Clock, Scheduler } from '../ports';
import { sessionStart, type SessionFix, type TpSession } from './session';

/** One fix as it is handed on: its coordinates and the time it was taken (ms). */
export type DeviceTrackFix = SessionFix['fix'] & { timestampMs: number };

/**
 * Hand each of the session's fixes still ahead of the clock to `onFix` at its time, in order; the ones already past are skipped (a page
 * that took a while to load joins the track where it is). Returns a cancel that drops the rest.
 */
export function playDeviceTrack(
  session: Pick<TpSession, 'recordedAt' | 'device'>,
  ports: { clock: Clock; scheduler: Scheduler },
  onFix: (fix: DeviceTrackFix) => void,
): Cancel {
  const start = sessionStart(session);
  const ahead = (session.device ?? []).filter(d => start + d.t >= ports.clock.now());
  let next = 0,
    cancel: Cancel | undefined;
  const arm = () => {
    const d = ahead[next];
    if (!d) return;
    cancel = ports.scheduler.after(Math.max(0, start + d.t - ports.clock.now()), () => {
      next++;
      onFix({ ...d.fix, timestampMs: start + d.t });
      arm();
    });
  };
  arm();
  return () => {
    cancel?.();
    next = ahead.length;
  };
}

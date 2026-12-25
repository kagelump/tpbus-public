// features/trip/leave-notice: "Leave now for the 02:51 bus 1819" from a phone that is locked or in another app. The phone's own notification
// (native LeaveNotice), set while the trip is on screen and says "Leave by": hidden, the page may be stopped at any moment. It goes by the
// rider's last position, so it is set again as that and the bus's time change, and taken back once the rider is at the stop. Nothing is
// asked for it: without the permission for notifications the trip goes on saying that nobody will tell them. No DOM.
import { tr, type Lang } from '../../core/i18n';
import type { LeaveNotice, RideReminderBridge } from '../../core/ride-reminder';
import { taipeiClock } from '../../core/intercity-schedule';
import { DEPARTURE, type Departure } from '../../core/trip/departure';

export type LeaveBridge = Pick<RideReminderBridge, 'setLeaveNotice' | 'clearLeaveNotice'>;

export interface Leaving {
  departure: Departure;
  route: string;
  stop: string;
  /** The walk to the stop from here. */
  walkMs: number;
}

/** What the phone is to say, or null when there is nothing to wait for. */
export function leaveNotice({ departure: d, route, stop, walkMs }: Leaving, lang: Lang): LeaveNotice | null {
  if (d.kind !== 'leaveBy') return null;
  const bus = taipeiClock(d.bus),
    by = taipeiClock(d.at!);
  const min = Math.max(1, Math.round(walkMs / 60_000));
  const sp = /^[\x20-\x7e]/.test(route) ? ' ' : '';
  return {
    // As the trip itself turns from "Leave by" to "Head there now".
    at: d.at! - DEPARTURE.spareMs,
    until: d.at! + DEPARTURE.shortMs,
    gone: d.bus,
    by: d.at!,
    title: tr(lang, `現在出發，搭 ${bus} 的${sp}${route}`, `Leave now for the ${bus} bus ${route}`),
    early: tr(lang, `最晚 ${by} 出發，搭 ${bus} 的${sp}${route}`, `Leave by ${by} for the ${bus} bus ${route}`),
    body:
      // They may have set out with the phone locked.
      tr(lang, `還沒出發的話，走到「${stop}」約 ${min} 分。`, `If you haven’t left yet: about ${min} min walk to ${stop}.`) +
      (d.last ? tr(lang, '這是末班車。', ' It’s the last bus.') : ''),
  };
}

export class LeaveNotifier {
  /** Whether the phone will say so; undefined until it has answered. */
  on: boolean | undefined;
  private key: string | null | undefined;

  constructor(
    private readonly bridge: () => LeaveBridge | undefined,
    /** `on` changed. */
    private readonly changed: () => void,
  ) {}

  /** `leaving`: the walk to the trip's own bus, else null; `shown`: the app is on screen. */
  follow(leaving: Leaving | null, walking: boolean, shown: boolean, lang: Lang): void {
    // Off the screen nothing new is read: what was set stands, unless the rider has got there.
    if (!shown && walking) return;
    const notice = shown && leaving ? leaveNotice(leaving, lang) : null;
    const key = notice && JSON.stringify(notice);
    if (key === this.key) return;
    this.key = key;
    const bridge = this.bridge();
    if (!notice) {
      void bridge?.clearLeaveNotice?.().catch(() => {});
      return;
    }
    const answer = bridge?.setLeaveNotice?.(notice) ?? Promise.resolve({ set: false });
    void answer
      .catch(() => ({ set: false })) // an older binary
      .then(({ set }) => {
        if (this.key !== key || this.on === set) return;
        this.on = set;
        this.changed();
      });
  }

  /** The app is on screen again: one that is shown goes, and the one to come is set anew. */
  resumed(): void {
    this.key = undefined;
  }
}

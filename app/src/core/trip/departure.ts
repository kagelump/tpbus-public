// Before boarding (the active trip): when to set out for the trip's own bus, that it may be out of reach, and, by a timetable alone, that
// its time has passed. A timetable cannot show that a bus has left: "may be late", then "should have left", never "has left". A live time
// says for itself how it stands (core/trip/hold). Pure: rows and position in, one line out.
import { distM } from '../geo';
import type { RideLeg } from '../planner/router';
import { busAt, busKey, type BusRow } from './buses';
import { street, type TripState } from './trip';

export const DEPARTURE = {
  /** With this much to spare, a time to leave by; with less, now. */
  spareMs: 2 * 60_000,
  /** The walk takes this much longer than there is: it may be missed. */
  shortMs: 60_000,
  /** ...by a position this good and this new. */
  goodM: 30,
  /** ...or, for a warning already there to stay, this good. */
  fairM: 60,
  freshMs: 60_000,
  /** To take back what was said, this much more: positions and live times jump. */
  backMs: 60_000,
  /** Where another bus of the ride comes this near to it, no rush is worth a line. */
  soonMs: 15 * 60_000,
  /** At the stop, or about to be; and still, once told that the bus may be late. */
  hereM: 80,
  stillHereM: 120,
  /** A listed bus is not late before this. */
  dueMs: 60_000,
  /** Away from the stop, it should have left this long after its time; at the stop, a rider sees none for longer. */
  awayMs: 3 * 60_000,
  lateMs: 10 * 60_000,
  /** A live time, or the site's own listed one, this near is the same bus's. */
  sameMs: 10 * 60_000,
  /** "Should have left" stays this long, and is no news of a bus this long gone. */
  staysMs: 5 * 60_000,
  oldMs: 30 * 60_000,
} as const;

/** What to say of the trip's own bus, due at `bus` (epoch ms). */
export interface Departure {
  /** Set out by `at`, or now; it may be out of reach, or have been missed; at the stop past its time; it should have left. */
  kind: 'leaveBy' | 'leaveNow' | 'mightMiss' | 'missed' | 'late' | 'gone';
  bus: number;
  at?: number;
  /** The day's last. */
  last?: true;
  next?: Next;
}
interface Next {
  at: number;
  last?: true;
}

/** The bus the trip is after, as last listed or read. */
interface Tracked {
  key: string;
  at: number;
  live: boolean;
  /** Listed by its own live site. */
  site?: true;
  last: boolean;
  next?: Next;
  /** Since when the rider has been told that it should have left. */
  goneAt?: number;
}

export class DepartureWatch {
  private bus: Tracked | null = null;
  /** Another bus of the ride comes near it: kept while that one's time is being read. */
  private near = false;
  /** What was last said, for it not to flicker. */
  private said: Departure | null = null;

  /** Another trip, or a bus that was seen to come and go. */
  clear(): void {
    this.bus = this.said = null;
  }

  /**
   * `s`: the trip with its walk from here (core/trip/walk-now); `rows`: every bus of the ride at the stop. `shown`: the app is on screen.
   */
  of(s: TripState, leg: RideLeg | null, rows: readonly BusRow[], now: number, shown = true): Departure | null {
    if (leg?.kind !== 'bus' || !(s.stage === 'walk' || s.stage === 'wait')) {
      this.clear();
      return null;
    }
    const own = rows.find(r => busKey(r) === busKey(leg));
    this.said = this.say(s, leg, own, rows, now, shown);
    return this.said;
  }

  private say(s: TripState, leg: RideLeg, own: BusRow | undefined, rows: readonly BusRow[], now: number, shown: boolean): Departure | null {
    const key = `${busKey(leg)}@${leg.from.locationId}`;
    if (!own && rows.length) this.clear(); // not running here now
    this.follow(key, own, now);
    const w = s.itinerary.legs[s.bus - 1];
    const walkMs = s.stage === 'walk' && w?.kind === 'walk' ? w.arriveAt - w.departAt : null;
    // Time to set out for the next one says more than that this one should have left.
    const { next } = this.bus ?? {};
    if (this.bus?.goneAt !== undefined && next && walkMs !== null && next.at - now - walkMs < 2 * DEPARTURE.spareMs) {
      this.bus = { key, at: next.at, live: false, last: !!next.last };
      this.follow(key, own, now);
    }
    const b = this.bus;
    if (!b || (b.next && b.next.at <= b.at + DEPARTURE.soonMs)) return null;
    const others = rows.filter(r => r !== own);
    this.near = others.some(r => comesNear(r, now, b.at)) || (this.near && others.some(r => r.time.kind === 'updating'));
    if (this.near) return null;
    // A live time wanders by some seconds as it comes nearer: the clock it says stays.
    const was = this.said?.kind !== 'gone' && this.said && Math.abs(this.said.bus - b.at) < DEPARTURE.spareMs ? this.said : null;
    const base = { bus: b.live && was ? was.bus : b.at, ...(b.last ? { last: true as const } : {}), ...(b.next ? { next: b.next } : {}) };
    const goodM = this.said?.kind === 'mightMiss' || this.said?.kind === 'missed' ? DEPARTURE.fairM : DEPARTURE.goodM;
    const sure = !!s.last && (s.last.accuracy ?? 0) <= goodM && now - s.last.at <= DEPARTURE.freshMs;
    if (now >= b.at) {
      const kind = this.after(s, leg, b, own, now, sure, shown);
      return kind && { ...base, kind };
    }
    if (walkMs === null || !s.last) return null;
    const spare = b.at - now - walkMs;
    if (spare >= DEPARTURE.spareMs + (was && was.kind !== 'leaveBy' ? DEPARTURE.backMs : 0)) {
      // By the whole minute, and never one too late.
      const at = b.at - walkMs;
      const kept = was?.at !== undefined && at >= was.at && at < was.at + 3 * MINUTE;
      return { ...base, kind: 'leaveBy', at: kept ? was.at : Math.floor(at / MINUTE) * MINUTE };
    }
    if (spare >= -DEPARTURE.shortMs + (was?.kind === 'mightMiss' ? DEPARTURE.backMs : 0)) return { ...base, kind: 'leaveNow' };
    // Too far by a poor position: nobody knows, and the row says that it may be missed.
    return sure ? { ...base, kind: 'mightMiss' } : null;
  }

  /** Its time has passed: only of a listed one, and not of the day's last, which has words of its own. */
  private after(
    s: TripState,
    leg: RideLeg,
    b: Tracked,
    own: BusRow | undefined,
    now: number,
    sure: boolean,
    shown: boolean,
  ): Departure['kind'] | null {
    if (b.live || b.last) return null;
    const past = now - b.at;
    const stop = street(leg.from);
    const hereM = this.said?.kind === 'late' ? DEPARTURE.stillHereM : DEPARTURE.hereM;
    const here = s.stage === 'wait' || (!!s.last && distM(s.last.lat, s.last.lon, stop.lat, stop.lon) <= hereM);
    if (past < DEPARTURE.lateMs) {
      if (here) {
        delete b.goneAt;
        return past >= DEPARTURE.dueMs ? 'late' : null;
      }
      // Its own site still says that it has not set out. Or a phone just unlocked: the rider may be at the stop by now.
      if (own?.bySite && own.time.kind === 'listed' && own.time.at <= now) return null;
      if (b.goneAt === undefined && !sure) return null;
      if (past < DEPARTURE.awayMs) return 'missed';
    }
    // A phone just unlocked has the whole time to read it.
    if (shown) b.goneAt ??= now;
    return 'gone';
  }

  private follow(key: string, own: BusRow | undefined, now: number): void {
    const b = this.bus;
    const over = b && (b.goneAt !== undefined ? now - b.goneAt >= DEPARTURE.staysMs : now - b.at >= DEPARTURE.oldMs);
    if (b?.key !== key) this.near = false;
    if (b?.key !== key || over) this.clear();
    const was = this.bus;
    const t = own?.time;
    // A frequency, the last bus by the published hours, or a time no longer read: no time to go by, but the one there was.
    const at = own && t && !own.byHours && !(t.kind === 'listed' && t.was) ? busAt(t, now) : null;
    if (at === null) {
      if (was?.last) this.clear();
      return;
    }
    const live = t!.kind !== 'listed';
    const last = own!.last ? { last: true as const } : {};
    // Live minutes are rounded: up to half of one too late.
    const row: Tracked = {
      key,
      at: t!.kind === 'live' ? at - MINUTE / 2 : at,
      live,
      ...(own!.bySite ? { site: true as const } : {}),
      last: !!own!.last,
      ...(own!.next ? { next: own!.next } : {}),
    };
    if (!was || was.last) this.bus = row;
    else if (live) {
      if (was.live || at <= was.at + DEPARTURE.sameMs || now < was.at) this.bus = row;
      else was.next = { at, ...last };
    } else if (was.live) {
      // Its live time stopped coming: that still says more than the timetable, which has the same bus, or the next.
      if (at <= was.at + MINUTE) return;
      if (now >= was.at + DEPARTURE.awayMs) this.bus = row;
      else if (at > was.at + DEPARTURE.sameMs) was.next = { at, ...last };
    }
    // Nor does the timetable know better than the bus's own site.
    else if (
      was.site &&
      !row.site &&
      (at <= was.at + MINUTE || (at <= was.at + DEPARTURE.sameMs && (!was.next || at < was.next.at - MINUTE)))
    )
      return;
    // The timetable's own next one, or the same as its site has it, some minutes off.
    else if (at <= was.at + MINUTE || (at <= was.at + DEPARTURE.sameMs && (!was.next || at < was.next.at - MINUTE))) {
      this.bus = { ...row, ...(at <= was.at + MINUTE && was.goneAt !== undefined ? { goneAt: was.goneAt } : {}) };
    }
    // The next one's time has passed as well.
    else if (was.next && was.next.at <= now && at > was.next.at + MINUTE)
      this.bus = { key, at: was.next.at, live: false, last: !!was.next.last, next: { at, ...last } };
    else was.next = { at, ...last };
  }
}

const MINUTE = 60_000;

/** A bus of this row comes within DEPARTURE.soonMs of `at`, or of now once that has passed; or often enough for that. */
function comesNear(r: BusRow, now: number, at: number): boolean {
  if (r.time.kind === 'every') return r.time.min * MINUTE <= DEPARTURE.soonMs;
  const by = Math.max(now, at);
  const t = r.time.kind === 'old' ? now + (r.time.min - r.time.ageMin) * MINUTE : busAt(r.time, now);
  return t !== null && !r.overdue && t >= Math.max(now, by - DEPARTURE.soonMs) && t <= by + DEPARTURE.soonMs;
}

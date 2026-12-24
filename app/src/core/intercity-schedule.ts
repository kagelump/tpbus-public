// The intercity timetable at one stop (core/intercity.ts IntercityTimetable): the next published time, or the headway window running
// now. Times are Taipei wall-clock (UTC+8, no daylight saving) whatever the device's zone. A service day's trips can run past midnight
// (minutes of 1440 and over), so the day before still counts early in the morning. Pure.
import { isPublicHoliday } from './holidays';
import type { Departure } from './last-bus';
import type { IntercityTimetable, IntercityTrip } from './intercity';

const TAIPEI_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 86_400_000;

/** The Taipei service date of a moment: its midnight (ms epoch), weekday (Sunday = 0), `YYYY-MM-DD` and whether it is a public holiday. */
export function taipeiDay(ms: number): { midnight: number; weekday: number; date: string; holiday: boolean } {
  const local = ms + TAIPEI_OFFSET_MS,
    midnightLocal = Math.floor(local / DAY_MS) * DAY_MS;
  const d = new Date(midnightLocal);
  return {
    midnight: midnightLocal - TAIPEI_OFFSET_MS,
    weekday: d.getUTCDay(),
    date: d.toISOString().slice(0, 10),
    holiday: isPublicHoliday(midnightLocal / DAY_MS),
  };
}

/** `HH:MM`, Taipei time. */
export function taipeiClock(ms: number): string {
  // A planned time can be a fraction of a millisecond short of its minute: 21:45, not 21:44.
  const d = new Date(Math.round(ms) + TAIPEI_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** A Keelung eBus scheduled time (`14:50`) as the nearest such moment to `now` (ms epoch), or null when it is not a clock time. */
export function clockTimeNear(text: string, now: number): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!m) return null;
  const h = Number(m[1]),
    min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  const t = taipeiDay(now).midnight + (h * 60 + min) * 60_000;
  // Late at night "00:10" is tomorrow's; early in the morning "23:50" was yesterday's.
  if (t < now - 12 * 3600_000) return t + DAY_MS;
  if (t > now + 12 * 3600_000) return t - DAY_MS;
  return t;
}

/** Whether a trip or window runs on a service day: on a public holiday as its source says, where it says. */
const runs = (t: { days: number; hol?: 0 | 1 }, day: { weekday: number; holiday: boolean }) =>
  day.holiday && t.hol !== undefined ? t.hol === 1 : (t.days & (1 << day.weekday)) !== 0;

/** What the timetable says at sequence index `i` from `now`. */
export type ScheduledAt =
  /** `trip`: the published trip; absent for the start of a headway window. */
  | { kind: 'trip'; at: number; trip?: IntercityTrip }
  | { kind: 'headway'; min: number; max: number; until: number }
  /** No published time left at this stop on today's service day (it ran today). */
  | { kind: 'done' }
  /** Nothing runs today (a weekday without trips, or a no-service date). */
  | { kind: 'none' }
  /** The timetable gives this stop no time at all. */
  | { kind: 'unknown' };

/** Minutes from the first stop to index `i`, the median over the trips that have both: shifts a headway window to the stop. */
function offsetAt(tt: IntercityTimetable, i: number): number | null {
  const offs = tt.trips
    .map(t => {
      const first = t.at.find(x => x !== null);
      const here = t.at[i];
      return first === undefined || first === null || here === null || here === undefined ? null : here - first;
    })
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  return offs.length ? offs[Math.floor(offs.length / 2)]! : null;
}

/**
 * The next time the timetable puts a bus at sequence index `i`, at or after `now - graceMs`, on the current service day (and the
 * previous day's trips that run past midnight); a headway window running now at this stop wins over a later fixed trip.
 */
export function scheduledAt(tt: IntercityTimetable | undefined, i: number, now: number, graceMs = 60_000): ScheduledAt {
  if (!tt || !tt.trips.some(t => t.at[i] !== null && t.at[i] !== undefined)) {
    if (!tt?.headways.length) return { kind: 'unknown' };
  }
  const today = taipeiDay(now),
    yesterday = taipeiDay(now - DAY_MS);
  const serviceDays = [yesterday, today].filter(d => !tt!.noService.includes(d.date));
  const from = now - graceMs;
  let next: number | null = null,
    nextTrip: IntercityTrip | undefined,
    ranToday = false;
  for (const d of serviceDays)
    for (const trip of tt!.trips) {
      if (!runs(trip, d)) continue;
      const m = trip.at[i];
      if (m === null || m === undefined) continue;
      const t = d.midnight + m * 60_000;
      if (d === today) ranToday = true;
      if (t >= from && (next === null || t < next)) {
        next = t;
        nextTrip = trip;
      }
    }
  const off = offsetAt(tt!, i) ?? 0;
  for (const d of serviceDays)
    for (const h of tt!.headways) {
      if (!runs(h, d)) continue;
      if (d === today) ranToday = true;
      const start = d.midnight + (h.start + off) * 60_000,
        end = d.midnight + (h.end + off) * 60_000;
      if (now >= start && now < end) return { kind: 'headway', min: h.min, max: h.max, until: end };
      if (start >= from && (next === null || start < next)) {
        next = start;
        nextTrip = undefined;
      }
    }
  if (next !== null) return { kind: 'trip', at: next, ...(nextTrip ? { trip: nextTrip } : {}) };
  return ranToday && !tt!.noService.includes(today.date) ? { kind: 'done' } : { kind: 'none' };
}

/**
 * Every published time at sequence index `i` on yesterday's, today's and tomorrow's service day, and the end of each headway window there
 * (buses may still come until then): what core/last-bus `dayOver` tells the day's last bus by. Many trips are timed only at their first
 * stops: such a trip counts here too, by its last time before this stop and how long other trips take from the first one. None at all where
 * no trip is timed at this stop: when they pass it is not known.
 */
export function departuresAt(tt: IntercityTimetable, i: number, now: number): Departure[] {
  const out: Departure[] = [];
  const offsets = new Map<number, number>();
  const offset = (j: number) => {
    let o = offsets.get(j);
    if (o === undefined) offsets.set(j, (o = offsetAt(tt, j) ?? 0));
    return o;
  };
  if (tt.trips.length && tt.trips.every(t => t.at[i] == null)) return [];
  const off = offset(i);
  for (const ms of [now - DAY_MS, now, now + DAY_MS]) {
    const d = taipeiDay(ms),
      day = Math.floor((ms + TAIPEI_OFFSET_MS) / DAY_MS);
    if (tt.noService.includes(d.date)) continue;
    const add = (min: number) => out.push({ at: d.midnight + min * 60_000, day });
    for (const t of tt.trips) {
      if (!runs(t, d)) continue;
      let j = i;
      while (j >= 0 && t.at[j] == null) j--;
      if (j >= 0) add(t.at[j]! + (j < i ? Math.max(0, off - offset(j)) : 0));
    }
    for (const h of tt.headways) if (runs(h, d)) [h.start, h.end].forEach(m => add(m + off));
  }
  return out;
}

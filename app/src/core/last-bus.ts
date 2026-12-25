// Whether a bus is the last one of its route direction's service day (the 「末班」 / "Last bus" tag). A wrong tag sends a rider to a taxi, or
// makes them run, for nothing, so each test says yes only when what is known settles it, and anything else is no tag:
// - a timetable time (`dayOver` over the published trips): no later trip is listed;
// - a live time (`lastOnTheWay`): the published last departure is LEFT_MS gone, and the feed's own answer at every stop behind the bus
//   shows no other one: going back along the route from the rider's stop, the times fall to where the bus is, and every stop behind it says
//   no more buses are coming. The cities work those times out from the buses' positions and publish them for every stop of every route, so
//   this needs no other download, and no GPS that a screen may not have.
// Some routes keep running after the last departure their city publishes. core/late-routes lists the directions seen doing it, and a live time
// of theirs gets no tag. scripts/build-late-routes.ts measures both and rebuilds the list from recorded nights: over eight nights
// (December 2026, 20:30 to 02:00, every city route), with the list made from the other seven, 1 tagged bus in 200 was followed by another
// one; without the list 1 in 40, and with 5 minutes in place of LEFT_MS as well 1 in 28.
// Pure.
import { isPublicHoliday } from './holidays';
import type { RouteService } from './types';

const DAY_MS = 86_400_000;
const TAIPEI_OFFSET_MS = 8 * 3600_000;

/** How long after its published time the last departure counts as gone: buses often leave some minutes late. */
export const LEFT_MS = 15 * 60_000;
/**
 * A last bus that nothing has shown to pass may still come for this long after its time at a stop. With no other to come, a rider told that
 * it has gone gives up on it. Of the last buses around Taipei on two nights in December 2026, four in ten passed more than ten minutes
 * after the planner's time for them, and about three in ten more than thirty.
 */
export const LAST_LATE_MS = 30 * 60_000;
/** With the next day's first bus this soon after it, a bus is no last one: the route runs all night. */
export const NIGHT_GAP_MS = 3 * 3600_000;

/** One published departure, or an end of the published hours: its moment (epoch ms) and its service day (days since 1970, Taipei). */
export interface Departure {
  at: number;
  day: number;
}

/** The Taipei calendar day of a moment, in days since 1970-01-01. */
export const taipeiDayNumber = (ms: number): number => Math.floor((ms + TAIPEI_OFFSET_MS) / DAY_MS);
/** The moment `min` minutes into a Taipei day. */
export const onDay = (day: number, min: number): number => day * DAY_MS - TAIPEI_OFFSET_MS + min * 60_000;

/**
 * Whether the latest of `departures` at or before `at` was the last of its service day: a later one that day (however far off), or one of
 * the next day within NIGHT_GAP_MS, and it was not. False with none at or before `at`, or with another one by `until`.
 */
export function dayOver(departures: Iterable<Departure>, at: number, until = at): boolean {
  let latest: Departure | null = null;
  let next: Departure | null = null;
  for (const d of departures) {
    if (d.at <= at) {
      if (!latest || d.at > latest.at) latest = d;
    } else if (!next || d.at < next.at) next = d;
  }
  if (!latest || (next && next.at <= until)) return false;
  return !next || (next.day > latest.day && next.at - latest.at >= NIGHT_GAP_MS);
}

const minuteOf = (clock: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(clock ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * The ends of a city route's published hours around `now`, at its first stop. At weekends the holiday hours apply where the route publishes
 * them; a weekday holiday runs those too (core/holidays), but not on every route, so then both are given. Null where the hours are missing or its branches
 * disagree on them.
 */
export function hoursAt(s: RouteService | undefined, now: number): Departure[] | null {
  if (!s) return null;
  const today = taipeiDayNumber(now);
  const hours: Departure[] = [];
  for (const day of [today - 1, today, today + 1]) {
    const weekday = (day + 4) % 7; // 1970-01-01 was a Thursday
    const weekend = weekday === 0 || weekday === 6;
    const windows = [
      ...(weekend && (s.holidayFirst || s.holidayLast) ? [] : [[s.first, s.last]]),
      ...(weekend || isPublicHoliday(day) ? [[s.holidayFirst, s.holidayLast]] : []),
    ];
    for (const [f, l] of windows) {
      const first = minuteOf(f);
      const last = minuteOf(l);
      if (first === null && last === null) continue; // no such hours: the other window, or none
      if (first === null || last === null) return null;
      hours.push({ at: onDay(day, first), day }, { at: onDay(day, last < first ? last + 24 * 60 : last), day });
    }
  }
  return hours;
}

/** Whether the last departure by a city route's published hours is at least LEFT_MS gone at `now`: on a weekday holiday, by both hours. */
export const lastHasLeft = (s: RouteService | undefined, now: number): boolean => dayOver(hoursAt(s, now) ?? [], now - LEFT_MS, now);

/**
 * How long a city bus takes from one stop to the next, for a last bus whose time is published at its first stop only: the last ones of
 * Taichung's 33 and 5 on 2026-12-24 took 75 to 85 s.
 */
export const STOP_RIDE_MS = 90_000;
/**
 * Whether the day's last bus by `departures` is past its time and may still come: for LAST_LATE_MS, and where the times are those of
 * another stop, for the `rideMs` from there as well. After midnight too, when the next one listed is the morning's.
 */
export const lastMayCome = (departures: readonly Departure[], now: number, rideMs = 0): boolean =>
  dayOver(departures, now) && now - latestBy(departures, now) <= rideMs + LAST_LATE_MS;
/** The latest of `departures` at or before `now` (-Infinity: none). */
export const latestBy = (departures: readonly Departure[], now: number): number =>
  departures.reduce((m, d) => (d.at <= now ? Math.max(m, d.at) : m), -Infinity);

/** Whether a bus timed `at` at a stop is the last of the day by the `departures` published there: none after it before the next morning. */
export const lastListedAt = (departures: Iterable<Departure>, at: number): boolean => dayOver(departures, at, at + NIGHT_GAP_MS);

/**
 * What a feed says at one stop: seconds to the next bus; `none`: no more buses today; `coming`: a bus that has still to leave; `unknown`:
 * nothing that can be used (no row, an old one, a stop the bus skips or that is not served today).
 */
export type StopSays = number | 'none' | 'coming' | 'unknown';

/** Times along the route may fall out of order by this much without another bus between them (they are rounded, some to the minute). */
const SLACK_S = 60;

/**
 * Whether the bus coming to stop `i` is the only one left behind it, by what the feed says at each stop up to it (`says(j)`, 0 is the
 * first stop). A time that goes up on the way back is another bus's, and a bus at the first stop itself says nothing of the next one.
 */
export function lastOnTheWay(says: (j: number) => StopSays, i: number): boolean {
  let ahead = says(i);
  if (typeof ahead !== 'number') return false;
  let behind = false;
  for (let j = i - 1; j >= 0; j--) {
    const s = says(j);
    if (s === 'unknown') continue;
    if (s === 'coming') return false;
    if (s === 'none') behind = true;
    else {
      if (behind || s > (ahead as number) + SLACK_S) return false;
      ahead = s;
    }
  }
  return behind;
}

/**
 * What the feed says of one route direction's last bus, for the stops along it: `isLast(i)`, the bus coming to stop `i` is the last one;
 * `isGone(i)`, no bus is on its way to it any more. Both false until `over` (the last departure is gone). A stop the feed says nothing of is
 * gone when no stop before it has a bus coming and the next one that answers has none either: a bus timed there may still be before this one.
 */
export function lastBusOf(over: boolean, stops: number, says: (i: number) => StopSays) {
  const all = over ? Array.from({ length: stops }, (_, i) => says(i)) : [];
  return {
    isLast: (i: number): boolean => over && lastOnTheWay(j => all[j]!, i),
    isGone: (i: number): boolean =>
      all.slice(0, i + 1).every(s => typeof s !== 'number' && s !== 'coming') && all.slice(i).find(s => s !== 'unknown') === 'none',
  };
}

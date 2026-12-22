// How long the planner expects a rider to wait for a bus, and whether the bus runs then. The default estimates from what
// every route publishes: its service window (first and last departure, by direction) and its peak and off-peak headways. A live
// timing source (the citywide ETA feeds the app already downloads) plugs in through `WaitProvider` and wins where it has a row;
// every wait says where it came from, so a headway guess is never shown as a live time.
import { scheduledAt } from '../intercity-schedule';
import type { Pattern } from './network';
import { railWait } from './rail';

/**
 * Where a wait came from: a live ETA, a published headway, a published departure time (`timetable`: a scheduled coach's next trip at
 * the stop), or nothing (the planner assumed UNKNOWN_HEADWAY_MIN).
 */
export type WaitSource = 'live' | 'headway' | 'timetable' | 'unknown';

export interface WaitEstimate {
  /** Expected seconds from reaching the stop to the bus leaving it. */
  waitS: number;
  /** The longest the wait could be, when known (a headway's upper bound). */
  maxS?: number;
  /** The published mean headway in seconds (a headway wait's frequency), when known. */
  headwayS?: number;
  /** A live bus the rider reaches with under CATCH_MARGIN_S to spare: they may miss it. */
  tight?: boolean;
  /** A train: when the last one the rider can take leaves this station today (epoch ms, the start of its timetable minute). */
  lastAt?: number;
  /** A scheduled coach: the minutes of the published trip waited for, at each index of its timetable (`Pattern.timetable.seq`). */
  tripAt?: readonly (number | null)[];
  source: WaitSource;
}

/**
 * Answers "if I reach position `pos` of `pattern` at `readyAt` (epoch ms), when does a bus leave?" Null: no bus that can be caught
 * (out of service, or the next one is too far off to plan with).
 */
export type WaitProvider = (pattern: Pattern, pos: number, readyAt: number) => WaitEstimate | null;

/** Taiwan keeps UTC+8 all year. */
const TAIPEI_OFFSET_S = 8 * 3600;
/**
 * Assumed headway when a route publishes none. Its waits are marked `unknown`. Hourly: such routes are mostly sparse (observed GPS,
 * weekday 10:00–16:00, December 2026: median gap 52 min, under 15 min for 19 of 668 measured route directions, and too few buses to
 * measure for as many again), so a shorter guess sends riders to stops where no bus comes.
 */
export const UNKNOWN_HEADWAY_MIN = 60;
/** A measured headway longer than this (a route seen once or twice in a band) is planned as this. */
const MAX_GUESSED_HEADWAY_MIN = 90;
/** The planner does not plan around a first bus further off than this. */
export const MAX_FIRST_BUS_WAIT_S = 45 * 60;

/** Peak hours on weekdays (local time), when routes run their peak headway. */
const PEAKS: readonly [number, number][] = [
  [7 * 60, 9 * 60],
  [17 * 60, 19 * 60 + 30],
];

/** Local Taipei clock for an epoch-ms time: minutes since midnight and the weekday (0 = Sunday). */
export function taipeiLocal(ms: number): { minute: number; weekday: number } {
  const local = Math.floor(ms / 1000) + TAIPEI_OFFSET_S;
  const days = Math.floor(local / 86400);
  return { minute: Math.floor((local - days * 86400) / 60), weekday: (days + 4) % 7 }; // 1970-01-01 was a Thursday
}

/** "0715" → [7, 15] minutes. Null when unparseable or implausible (the formats core/route-detail.ts formatHeadway accepts). */
export function parseHeadway(raw: string | null | undefined): [number, number] | null {
  const m = /^(\d{2})(\d{2})$/.exec((raw ?? '').trim());
  if (!m) return null;
  const a = Number(m[1]),
    b = Number(m[2]);
  return a > 0 && b >= a && b <= 120 ? [a, b] : null;
}

/**
 * Routes that publish no window but say in their note that they do not run on weekdays (平常日停駛, the Taipei weekend routes) or at
 * weekends (假日停駛). Public holidays are not known here, so a holiday plans as a weekday.
 */
function notRunning(note: string | null | undefined, weekday: number): boolean {
  if (!note) return false;
  const weekend = weekday === 0 || weekday === 6;
  return weekend ? /(假日|週末|周末)停駛/.test(note) : /(平常日|平日|週一至週五)停駛/.test(note);
}

/** "05:30" → 330. */
function clockMinute(hhmm: string | null | undefined): number | null {
  const m = /^(\d{1,2}):?(\d{2})$/.exec((hhmm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]),
    mm = Number(m[2]);
  return h <= 47 && mm < 60 ? h * 60 + mm : null;
}

/**
 * The default wait: from the published service window and headways. A rider who turns up at a random moment on a route running every
 * H minutes waits H / 2 on average; a range "a–b" uses its middle.
 */
export const headwayWait: WaitProvider = (pattern, pos, readyAt) => {
  // A train: its own timetable (core/planner/rail.ts), never a bus's service window.
  if (pattern.rail) return railWait(pattern.rail, pos, readyAt);
  // A scheduled coach: its published timetable at this stop, where it gives one.
  if (pattern.timetable) {
    const w = timetableWait(pattern.timetable, pos, readyAt);
    if (w !== undefined) return w;
  }
  const { minute, weekday } = taipeiLocal(readyAt);
  const isWeekend = (d: number) => d === 0 || d === 6;
  // When the bus now at `pos` left its first stop.
  const fromStartMin = pattern.at[pos]! / 60;
  let terminal = minute - fromStartMin;
  // After midnight, a bus still on yesterday's late service runs by yesterday's timetable (Saturday 00:15: Friday's weekday window).
  const yesterday = busTimetable(pattern, isWeekend((weekday + 6) % 7));
  const late =
    !yesterday.off && yesterday.first !== null && yesterday.last !== null && yesterday.last < yesterday.first && terminal <= yesterday.last;
  const t = late ? yesterday : busTimetable(pattern, isWeekend(weekday));
  if (t.off) return null;
  const first = t.first;
  let last = t.last;
  let firstWaitS = 0;
  if (first !== null && last !== null) {
    if (last < first) last += 24 * 60; // runs past midnight
    if (late) terminal += 24 * 60; // after midnight, still yesterday's service
    if (terminal > last) {
      // Today's last bus has gone; tomorrow's first may still be close (early morning).
      if (first + 24 * 60 - terminal > MAX_FIRST_BUS_WAIT_S / 60) return null;
      firstWaitS = (first + 24 * 60 - terminal) * 60;
    } else if (terminal < first) {
      if (first - terminal > MAX_FIRST_BUS_WAIT_S / 60) return null;
      firstWaitS = (first - terminal) * 60;
    }
  }
  const weekdayPeak = weekday >= 1 && weekday <= 5 && PEAKS.some(([a, b]) => minute >= a && minute < b);
  const h = weekdayPeak ? t.peak : t.offPeak;
  // Waiting for a first bus already includes its arrival; a random arrival only applies once the route runs.
  if (firstWaitS > 0) return { waitS: firstWaitS, source: h ? 'headway' : 'unknown' };
  if (!h) {
    // No published headway: how often its buses were seen at this time of day, else the hourly guess. Either way a guess (`unknown`).
    const guess = Math.min(pattern.measuredHeadwayMin ?? UNKNOWN_HEADWAY_MIN, MAX_GUESSED_HEADWAY_MIN);
    return { waitS: (guess * 60) / 2, maxS: guess * 60, source: 'unknown' };
  }
  return { waitS: ((h[0] + h[1]) / 2) * 30, maxS: h[1] * 60, headwayS: ((h[0] + h[1]) / 2) * 60, source: 'headway' };
};

/**
 * The wait by a published timetable (core/intercity-schedule.ts scheduledAt, as the route page reads it): the next trip at this stop,
 * or the headway window running now. Null: nothing more runs today here, or the next trip is further off than MAX_FIRST_BUS_WAIT_S.
 * Undefined: the timetable gives this stop no time (the service window answers instead).
 */
function timetableWait(t: NonNullable<Pattern['timetable']>, pos: number, readyAt: number): WaitEstimate | null | undefined {
  const s = scheduledAt(t.tt, t.seq[pos]!, readyAt, 0);
  switch (s.kind) {
    case 'trip': {
      const waitS = Math.max(0, (s.at - readyAt) / 1000);
      return waitS > MAX_FIRST_BUS_WAIT_S ? null : { waitS, maxS: waitS, source: 'timetable', ...(s.trip ? { tripAt: s.trip.at } : {}) };
    }
    case 'headway': {
      const headwayS = ((s.min + s.max) / 2) * 60;
      return { waitS: headwayS / 2, maxS: s.max * 60, headwayS, source: 'headway' };
    }
    case 'done':
    case 'none':
      return null;
    case 'unknown':
      return undefined;
  }
}

/** A bus pattern's service window and headways for one kind of day, parsed once (the router asks for waits many times a plan). */
interface BusTimetable {
  first: number | null;
  last: number | null;
  peak: [number, number] | null;
  offPeak: [number, number] | null;
  /** The route does not run on this kind of day. */
  off: boolean;
}
const timetables = new WeakMap<Pattern, [weekday: BusTimetable, weekend: BusTimetable]>();
function busTimetable(pattern: Pattern, weekend: boolean): BusTimetable {
  let t = timetables.get(pattern);
  if (!t) timetables.set(pattern, (t = [dayTimetable(pattern, false), dayTimetable(pattern, true)]));
  return t[weekend ? 1 : 0];
}

/**
 * Weekdays use the published window and headways; weekends (假日) the holiday ones, where the route publishes them. A route with a
 * weekday window and no holiday one is a weekday-only route, and the reverse a weekend-only one (a window field the branches disagreed
 * on says nothing). Indexes cached before the holiday fields were read keep the weekday window every day.
 */
function dayTimetable(pattern: Pattern, weekend: boolean): BusTimetable {
  const svc = pattern.service;
  const pick = (a: string | null | undefined, b: string | null | undefined, c: string | null | undefined) => parseHeadway(a || b || c);
  const weekdayWindow = clockMinute(svc?.first) !== null || clockMinute(svc?.last) !== null;
  const holidayWindow = clockMinute(svc?.holidayFirst) !== null || clockMinute(svc?.holidayLast) !== null;
  const read =
    svc?.holidayFirst !== undefined && !svc.varies?.some(f => f === 'first' || f === 'last' || f === 'holidayFirst' || f === 'holidayLast');
  if (svc && weekend && read && holidayWindow) {
    // Holiday headways where published, else the weekday off-peak (weekends have no peak). A window end published only for weekdays
    // bounds the weekend too.
    const h = pick(svc.holidayOffPeakHeadway, svc.holidayPeakHeadway, null) ?? pick(svc.offPeakHeadway, svc.peakHeadway, null);
    return {
      first: clockMinute(svc.holidayFirst) ?? clockMinute(svc.first),
      last: clockMinute(svc.holidayLast) ?? clockMinute(svc.last),
      peak: pick(svc.holidayPeakHeadway, svc.holidayOffPeakHeadway, null) ?? h,
      offPeak: h,
      off: notRunning(svc.note, 0),
    };
  }
  return {
    first: clockMinute(svc?.first),
    last: clockMinute(svc?.last),
    peak: svc ? pick(svc.peakHeadway, svc.offPeakHeadway, svc.peakHeadway) : parseHeadway(pattern.legacyHeadway),
    offPeak: svc ? pick(svc.offPeakHeadway, svc.offPeakHeadway, svc.peakHeadway) : parseHeadway(pattern.legacyHeadway),
    off: notRunning(svc?.note, weekend ? 0 : 1) || (read && (weekend ? weekdayWindow && !holidayWindow : holidayWindow && !weekdayWindow)),
  };
}

// How long the planner expects a rider to wait for a bus, and whether the bus runs then. The default estimates from what
// every route publishes: its service window (first and last departure, by direction) and its peak and off-peak headways. A live
// timing source (the citywide ETA feeds the app already downloads) plugs in through `WaitProvider` and wins where it has a row;
// every wait says where it came from, so a headway guess is never shown as a live time.
import { departuresAt, scheduledAt } from '../intercity-schedule';
import { restDay } from '../holidays';
import { LAST_LATE_MS, lastListedAt, NIGHT_GAP_MS, taipeiDayNumber } from '../last-bus';
import { runsLate } from '../late-routes';
import { NIGHT_END_MIN, type Departures } from './departures';
import type { Pattern } from './network';
import { railWait } from './rail';

/**
 * Where a wait came from: a live ETA, a published headway, a published departure time (`timetable`: a scheduled coach's next trip at
 * the stop), or nothing (the planner assumed UNKNOWN_HEADWAY_MIN).
 */
export type WaitSource = 'live' | 'headway' | 'timetable' | 'unknown';

/** A route's last bus by its published hours alone: when it leaves its first stop (epoch ms). `gone`: by then it has, so it may have passed. */
export interface Closing {
  at: number;
  gone: boolean;
}

export interface WaitEstimate {
  /** Expected seconds from reaching the stop to the bus leaving it. */
  waitS: number;
  /** The longest the wait could be, when known (a headway's upper bound). */
  maxS?: number;
  /** The published mean headway in seconds (a headway wait's frequency), when known. */
  headwayS?: number;
  /** By the published hours, the seconds until the day's last bus passes here, when that is within a headway. */
  lastInS?: number;
  /** A live bus the rider reaches with under CATCH_MARGIN_S to spare, or a listed one about to leave: they may miss it. */
  tight?: boolean;
  /**
   * A train: when the last one the rider can take leaves this station today (epoch ms, the start of its timetable minute). A bus: when the
   * day's last is due at this stop by the published hours, near the end of them.
   */
  lastAt?: number;
  /** A live bus that may be the last by the published hours (`lastBeside`); `last` when that is sure. */
  maybeLast?: true;
  /** A scheduled coach: the minutes of the published trip waited for, at each index of its timetable (`Pattern.timetable.seq`). */
  tripAt?: readonly (number | null)[];
  /** By the departures the city lists for the day (core/planner/departures.ts): the bus missed is already left out. */
  listed?: boolean;
  /** Nothing is published about when it comes: UNKNOWN_HEADWAY_MIN, or how often its buses were seen. */
  guess?: true;
  /** The bus waited for is the day's last one here (core/last-bus). Only when that is sure. */
  last?: true;
  /**
   * With no timetable to go by: by its published hours the route's last bus is due here within CLOSING_S.
   */
  closing?: Closing;
  source: WaitSource;
}

/** What the caller knows about the rider besides where and when: how many rides came before, and a live bus here that they miss. */
export interface WaitContext {
  rides?: number;
  /** When the live bus they miss leaves this stop (epoch ms). */
  goneAt?: number;
  /** On the first ride, the next listed bus even if they may just miss it (`tight`). */
  lastChance?: boolean;
  /** Whether any bus is left at all: by its published hours, the last one counts until its time, however soon that is. */
  anyLeft?: boolean;
}

/**
 * Answers "if I reach position `pos` of `pattern` at `readyAt` (epoch ms), when does a bus leave?" Null: no bus that can be caught
 * (out of service, at night with no published hours, or the next one is too far off to plan with).
 */
export type WaitProvider = (pattern: Pattern, pos: number, readyAt: number, ctx?: WaitContext) => WaitEstimate | null;

/** Taiwan keeps UTC+8 all year. */
const TAIPEI_OFFSET_S = 8 * 3600;
/**
 * Assumed headway when a route publishes none. Its waits are marked `unknown`. Hourly: such routes are mostly sparse (observed GPS,
 * weekday 10:00–16:00, December 2026: median gap 52 min, under 15 min for 19 of 668 measured route directions, and too few buses to
 * measure for as many again), so a shorter guess sends riders to stops where no bus comes.
 */
export const UNKNOWN_HEADWAY_MIN = 60;
/**
 * A guessed wait is planned as this much of the gap between buses, not half: on the replay, with half, 36% of the trips that rely on a
 * guess arrive over ten minutes later than shown; with this, about 20%, and as many of them reach the end.
 */
const GUESS_SHARE = 0.75;
/**
 * A bus can reach a stop ahead of the planner's time for it (its ride times are on the slow side), by this share of the ride there from
 * its first stop and EARLY_MIN minutes: the rider is not planned onto one due sooner than that. Observed, December 2026: a quarter of
 * the buses are earlier than a fifth of the ride.
 */
const EARLY_SHARE = 0.15;
const EARLY_MIN = 3;
/** Buses further apart than this are planned, and shown, one by one: missing one costs the trip. */
const RARE_GAP_MIN = 60;
/** The time in hand such a bus needs after another ride. */
const RARE_MARGIN_MIN = 10;
/** A live bus is taken for the listed one nearest to it, up to this far off its time. */
const SAME_BUS_MIN = 30;
/** A bus listed further off than this is no way to make the trip. */
export const MAX_LISTED_WAIT_S = 3 * 3600;
/** A bus seen at the stop is the listed one due up to this much later: it came early. */
export const EARLY_AT_STOP_MS = 3 * 60_000;
/**
 * By the published hours alone, a last bus due at the stop this soon after the rider gets there may have passed already, once it has left
 * its first stop: when it comes is an estimate along the route, and buses run early as well as late.
 */
export const CLOSING_S = 15 * 60;
/** A listed bus overdue by no more than this may still be coming. */
const LATE_MAX_MIN = 10;
/** By the published hours, the day's last bus is named from this long before it passes a stop, or from one headway before. */
const LAST_BUS_NEAR_S = 30 * 60;
/** The planner does not plan around a first bus further off than this. */
export const MAX_FIRST_BUS_WAIT_S = 45 * 60;

/**
 * When a bus of a route that publishes no hours is not planned on: it would leave its first stop between these. Of the 2,318 route
 * directions around Taipei that publish theirs (city routes and coaches, December 2026), a third run in the hours from 05:00 and from
 * 22:00, but only 13% in the one from 23:00, and 2% in the one from 04:00: an hourly guess then is nearly always a bus that does not exist.
 */
const NIGHT_FROM_MIN = 23 * 60;
const NIGHT_UNTIL_MIN = 5 * 60;
/** A bus is taken to have left its first stop at most this long ago, so a long coach route is not cut off at its far end by day. */
const NIGHT_RIDE_MAX_MIN = 120;
const atNight = (min: number) => {
  const m = (min + 24 * 60) % (24 * 60);
  return m >= NIGHT_FROM_MIN || m < NIGHT_UNTIL_MIN;
};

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

/** The service day of a bus leaving at `at`, in whole Taipei days since 1970: before 04:00 it is still the day before's. */
export const serviceDay = (at: number): number => taipeiDayNumber(at - NIGHT_END_MIN * 60_000);

/** "0715" → [7, 15] minutes. Null when unparseable or implausible (formatHeadway in core/route-detail.ts also reads a plain "20"). */
export function parseHeadway(raw: string | null | undefined): [number, number] | null {
  const m = /^(\d{2})(\d{2})$/.exec((raw ?? '').trim());
  if (!m) return null;
  const a = Number(m[1]),
    b = Number(m[2]);
  return a > 0 && b >= a && b <= 120 ? [a, b] : null;
}

/**
 * Routes that publish no window but say in their note that they do not run on weekdays (平常日停駛, the Taipei weekend routes) or at
 * weekends (假日停駛).
 */
function notRunning(note: string | null | undefined, weekend: boolean): boolean {
  if (!note) return false;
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
export const headwayWait: WaitProvider = (pattern, pos, readyAt, ctx = {}) => {
  // A train: its own timetable (core/planner/rail.ts), never a bus's service window.
  if (pattern.rail) return railWait(pattern.rail, pos, readyAt);
  if (pattern.offDay !== undefined && pattern.offDay === serviceDay(readyAt)) return null;
  // A scheduled coach: its published timetable at this stop, where it gives one.
  if (pattern.timetable) {
    const w = timetableWait(pattern.timetable, pos, readyAt);
    if (w !== undefined) return w;
  }
  const { minute } = taipeiLocal(readyAt);
  const today = taipeiDayNumber(readyAt);
  // When the bus now at `pos` left its first stop.
  const fromStartMin = pattern.at[pos]! / 60;
  let terminal = minute - fromStartMin;
  // After midnight, a bus still on yesterday's late service runs by yesterday's timetable (Saturday 00:15: Friday's weekday window).
  const yesterday = busTimetable(pattern, restDay(today - 1));
  // So does one that left its first stop before midnight and gets here after it.
  const late =
    !yesterday.off &&
    yesterday.first !== null &&
    yesterday.last !== null &&
    (yesterday.last < yesterday.first ? terminal <= yesterday.last : terminal < 0 && terminal + 24 * 60 <= yesterday.last);
  const t = late ? yesterday : busTimetable(pattern, restDay(today));
  if (t.off) return null;
  const noHeadway = !t.peak && !t.offPeak;
  // No published headway for the day, but its departures: the next one.
  if (t.byList && pattern.departures) {
    const w = departuresWait(pattern.departures, pattern.at[pos]!, readyAt, ctx);
    // Its listed last bus is not the last where buses are known to run on after it.
    if (w?.last && runsLate(`${pattern.routeId}:${pattern.direction}`)) delete w.last;
    if (w !== undefined) return w;
  }
  const first = t.first;
  let last = t.last;
  // `minute` is a whole one. The wait for a first bus is to a clock time, so the seconds since count too: without them the same bus came
  // up to a minute sooner or later at one stop than at the next, and riders were sent on to the wrong one to board it.
  const intoMinuteS = (readyAt / 1000) % 60;
  let firstWaitS = 0;
  if (first !== null && last !== null) {
    if (last < first) last += 24 * 60; // runs past midnight
    if (late) terminal += 24 * 60; // after midnight, still yesterday's service
    if (terminal > last) {
      // Today's last bus has gone; tomorrow's first may still be close (early morning).
      if (first + 24 * 60 - terminal > MAX_FIRST_BUS_WAIT_S / 60) return null;
      firstWaitS = Math.max(1, (first + 24 * 60 - terminal) * 60 - intoMinuteS);
      // Where the wait is a guess, a first bus that may already have passed is not one to wait minutes for: the route counts as running.
    } else if (terminal + (noHeadway ? fromStartMin * EARLY_SHARE : 0) < first) {
      if (first - terminal > MAX_FIRST_BUS_WAIT_S / 60) return null;
      firstWaitS = Math.max(1, (first - terminal) * 60 - intoMinuteS);
    }
  }
  const weekdayPeak = !restDay(today) && PEAKS.some(([a, b]) => minute >= a && minute < b);
  const h = weekdayPeak ? t.peak : t.offPeak;
  // By the published hours, the last bus passes here in this long: no wait runs past it, and the rider is not planned onto one that may
  // have passed already.
  const leftS = first !== null && last !== null && !firstWaitS ? (last - terminal) * 60 : Infinity;
  // Named near the end of service, like a last train: not on a route that runs all night by its hours (00:01 to 23:59), nor where buses are
  // known to run on after the published last one.
  const lastAt =
    leftS <= Math.max(LAST_BUS_NEAR_S, h ? ((h[0] + h[1]) / 2) * 60 : 0) &&
    first! + 24 * 60 - last! >= NIGHT_GAP_MS / 60_000 &&
    !runsLate(`${pattern.routeId}:${pattern.direction}`)
      ? { lastAt: Math.floor(readyAt / 60_000) * 60_000 + Math.round(leftS / 60) * 60_000 }
      : {};
  // Not on a route that runs all night by its hours (00:01 to 23:59), nor where buses are known to run on after the published last one.
  const closingAt = Math.floor(readyAt / 60_000) * 60_000 + Math.round(leftS / 60 - fromStartMin) * 60_000;
  const closing =
    leftS <= CLOSING_S && first! + 24 * 60 - last! >= NIGHT_GAP_MS / 60_000 && !runsLate(`${pattern.routeId}:${pattern.direction}`)
      ? { closing: { at: closingAt, gone: readyAt >= closingAt } }
      : {};
  if (leftS < (fromStartMin * EARLY_SHARE + EARLY_MIN) * 60 && !ctx.anyLeft) {
    if (!ctx.lastChance || ctx.rides) return null;
    return {
      waitS: leftS,
      maxS: leftS,
      tight: true,
      source: h ? 'headway' : 'unknown',
      ...(h ? { headwayS: ((h[0] + h[1]) / 2) * 60, lastInS: leftS } : { guess: true }),
      ...closing,
      ...lastAt,
    };
  }
  // Waiting for a first bus already includes its arrival; a random arrival only applies once the route runs.
  if (firstWaitS > 0) return { waitS: firstWaitS, source: h ? 'headway' : 'unknown' };
  if (!h) {
    // No published headway: how often its buses were seen at this time of day, else the hourly guess. Either way a guess (`unknown`).
    const guess = pattern.measuredHeadwayMin ?? UNKNOWN_HEADWAY_MIN;
    const startMin = minute - Math.min(fromStartMin, NIGHT_RIDE_MAX_MIN);
    if (
      (first === null || last === null) &&
      (atNight(startMin) || atNight(startMin + guess * GUESS_SHARE)) &&
      !timedUpstream(pattern, pos, readyAt)
    )
      return null;
    return {
      waitS: Math.min(guess * 60 * GUESS_SHARE, leftS),
      maxS: Math.min(guess * 60, leftS),
      guess: true,
      source: 'unknown',
      ...closing,
      ...lastAt,
    };
  }
  const headwayS = ((h[0] + h[1]) / 2) * 60;
  return {
    waitS: Math.min(headwayS / 2, leftS),
    maxS: Math.min(h[1] * 60, leftS),
    headwayS,
    source: 'headway',
    ...(leftS < headwayS ? { lastInS: leftS } : {}),
    ...closing,
    ...lastAt,
  };
};

/**
 * The wait by a city route's published departures (core/planner/departures.ts) at a stop `fromStartS` along: until the next bus listed
 * that the rider can count on catching. The rider and the bus both reach the stop by an estimate, so:
 * - Buses up to RARE_GAP_MIN apart: at least half the gap to the bus after, as a frequency. On the replay (weekdays and a Saturday,
 *   December 2026) planning to catch every bus listed did worse than guessing; this does better.
 * - Rarer ones, and the day's last: always the bus itself, for "every 180 min" would hide the one about to leave. After another ride
 *   (whose arrival is a guess too) one with under RARE_MARGIN_MIN in hand is left out.
 *
 * `goneAt`: a live bus the rider misses; the listed one nearest to it is that bus. `lastChance`: the next one still to come by its
 * estimate, however soon. Null: none left today. Undefined: the departures are for another day.
 */
function departuresWait(d: Departures, fromStartS: number, readyAt: number, ctx: WaitContext): WaitEstimate | null | undefined {
  const left = leftFirstStop(d, fromStartS, readyAt);
  if (left === undefined) return undefined;
  let from = 0;
  if (ctx.goneAt !== undefined) {
    const gone = (ctx.goneAt - d.dayAt) / 60_000 - fromStartS / 60;
    const off = Array.from(d.leave, t => Math.abs(t - gone));
    const nearest = off.indexOf(Math.min(...off));
    if (off[nearest]! <= SAME_BUS_MIN) from = nearest + 1;
  }
  let best: WaitEstimate | null = null;
  for (let i = from; i < d.leave.length; i++) {
    const inHand = d.leave[i]! - left;
    if (inHand < (fromStartS / 60 + d.outMin[i]!) * EARLY_SHARE + EARLY_MIN) {
      if (ctx.lastChance && !ctx.rides && inHand >= 0)
        return { waitS: inHand * 60, maxS: inHand * 60, listed: true, tight: true, source: 'timetable', ...lastListed(d, i) };
      continue;
    }
    const gap = i + 1 < d.leave.length ? d.leave[i + 1]! - d.leave[i]! : Infinity;
    if (gap > RARE_GAP_MIN && ctx.rides && inHand < RARE_MARGIN_MIN) continue;
    best =
      gap > RARE_GAP_MIN || inHand >= gap / 2
        ? { waitS: inHand * 60, maxS: inHand * 60, listed: true, source: 'timetable', ...lastListed(d, i) }
        : { waitS: gap * 30, maxS: gap * 60, headwayS: gap * 60, listed: true, source: 'headway' };
    break;
  }
  for (const w of d.windows) {
    if (w.end < left) continue;
    const headwayS = ((w.min + w.max) / 2) * 60;
    const untilS = Math.max(0, w.start - left) * 60;
    const waitS = untilS || headwayS / 2;
    if (best && best.waitS <= waitS) continue;
    best = untilS ? { waitS, maxS: waitS, listed: true, source: 'timetable' } : { waitS, maxS: w.max * 60, headwayS, source: 'headway' };
  }
  return best && best.waitS <= MAX_LISTED_WAIT_S ? best : null;
}

/** Whether the `i`th departure is the day's last: none after it, no frequency either, and the next day's first not soon after. */
const lastListed = (d: Departures, i: number): { last?: true } =>
  i === d.leave.length - 1 &&
  d.windows.every(w => w.end < d.leave[i]!) &&
  Math.min(d.leave[0]!, ...d.windows.map(w => w.start)) + 24 * 60 - d.leave[i]! >= NIGHT_GAP_MS / 60_000
    ? { last: true }
    : {};

/** When a bus now at a stop `fromStartS` along left its first stop, in minutes of the departures' day; undefined on another day. */
function leftFirstStop(d: Departures, fromStartS: number, at: number): number | undefined {
  const now = (at - d.dayAt) / 60_000;
  return now < NIGHT_END_MIN || now >= 24 * 60 + NIGHT_END_MIN ? undefined : now - fromStartS / 60;
}

/**
 * What the published departures say to a rider already at the stop: when the next bus listed is due (epoch ms, estimated along the
 * route) or how often buses run now. One a little overdue may still be coming: it stays for a tenth of the gap after it, up to ten
 * minutes. A coach or another city's bus goes by its published timetable the same way. Null: none left within MAX_LISTED_WAIT_S.
 * Undefined: nothing listed to go by (or the route publishes its headway). `cameAt`: when a bus was last seen to come: the one listed for
 * then is not still to come, nor any before it.
 */
export function listedNext(
  pattern: Pattern,
  pos: number,
  at: number,
  cameAt = -Infinity,
): { at: number; last?: true } | { everyS: number } | null | undefined {
  const d = pattern.departures;
  const timetabled = pattern.timetable && timetabledNext(pattern.timetable, pos, at, cameAt);
  if (timetabled !== undefined) return timetabled;
  const t = busTimetable(pattern, restDay(taipeiDayNumber(at)));
  if (!d || !t.byList) return undefined;
  const left = leftFirstStop(d, pattern.at[pos]!, at);
  if (left === undefined) return undefined;
  const gone = left - (at - cameAt - EARLY_AT_STOP_MS) / 60_000;
  const i = d.leave.findIndex((x, k) => x > gone && x >= left - Math.min(LATE_MAX_MIN, ((d.leave[k + 1] ?? Infinity) - x) / 10));
  let due = i < 0 ? Infinity : d.leave[i]!;
  for (const w of d.windows) {
    if (w.end < left) continue;
    if (w.start <= left && (w.min + w.max) / 4 < due - left) return { everyS: ((w.min + w.max) / 2) * 60 };
    if (w.start > left) due = Math.min(due, w.start);
  }
  const inS = (due - left) * 60;
  if (inS > MAX_LISTED_WAIT_S) return null;
  const last = i >= 0 && due === d.leave[i] && !runsLate(`${pattern.routeId}:${pattern.direction}`) && lastListed(d, i);
  return { at: at + inS * 1000, ...(last || {}) };
}

/**
 * The bus listed after the one at the stop at `busAt` (its live time, or a listed one). Live buses run minutes early and late, so that one is
 * first found on the list: the nearest, by far. Null where that is not clear, where buses run by frequency, or with none left.
 */
export function listedAfter(pattern: Pattern, pos: number, busAt: number, now: number): { at: number; last?: true } | null {
  const { timetable: t, departures: d } = pattern;
  if (t ? t.tt.headways.length : !d || d.windows.length) return null;
  const all = t
    ? departuresAt(t.tt, t.seq[pos]!, busAt).map(x => x.at)
    : Array.from(d!.leave, m => d!.dayAt + m * 60_000 + pattern.at[pos]! * 1000);
  let own = Infinity,
    off = Infinity,
    other = Infinity;
  for (const x of new Set(all)) {
    const m = Math.abs(x - busAt);
    if (m < off) [own, off, other] = [x, m, off];
    else other = Math.min(other, m);
  }
  if (off > SAME_BUS_MIN * 60_000 || off * 2 >= other) return null;
  // Past the found one: nothing else is early for it (half a minute allows for rounding).
  const next = listedNext(pattern, pos, now, own - EARLY_AT_STOP_MS + 30_000);
  if (!next || !('at' in next) || next.at <= Math.max(own, busAt) + 30_000) return null;
  // Nor with one between them that is timed only at its first stops: when it comes here is not published.
  return all.some(x => x > own + 30_000 && x < next.at - 30_000) ? null : next;
}

/** `listedNext` by a published timetable. */
function timetabledNext(t: NonNullable<Pattern['timetable']>, pos: number, at: number, cameAt: number): ReturnType<typeof listedNext> {
  const seq = t.seq[pos]!;
  const gone = cameAt + EARLY_AT_STOP_MS;
  let next = scheduledAt(t.tt, seq, at, 0);
  if (next.kind === 'trip' && next.at <= gone) next = scheduledAt(t.tt, seq, gone + 1, 0);
  if (next.kind === 'unknown') return undefined;
  if (next.kind === 'headway') return { everyS: ((next.min + next.max) / 2) * 60 };
  // The latest one already due.
  let late = -Infinity;
  for (let ms = LATE_MAX_MIN * 60_000; ms > 0; ms = at - late - 1) {
    const s = scheduledAt(t.tt, seq, at, ms);
    if (s.kind !== 'trip' || s.at >= at) break;
    late = s.at;
  }
  const nextAt = next.kind === 'trip' ? next.at : Infinity;
  const due = late > gone && at - late <= Math.min(LATE_MAX_MIN * 60_000, (nextAt - late) / 10) ? late : nextAt;
  if (due - at > MAX_LISTED_WAIT_S * 1000) return null;
  return { at: due, ...(lastListedAt(departuresAt(t.tt, seq, at), due) ? { last: true as const } : {}) };
}

/**
 * When the latest day's last bus before `at` was due here (epoch ms): by the published timetable or departures, else by the published hours
 * and the ride to this stop. For a route with none left to come at `at`; null where nothing says when its last one was. `last`: no bus is
 * known to run after it (core/late-routes).
 */
export function lastDue(pattern: Pattern, pos: number, at: number): { at: number; last?: true } | null {
  const { rail, timetable, departures: d } = pattern;
  if (rail) return null;
  const listed = timetable ? departuresAt(timetable.tt, timetable.seq[pos]!, at) : [];
  if (listed.length) {
    const due = Math.max(...listed.filter(x => x.at <= at).map(x => x.at));
    return Number.isFinite(due) && lastListedAt(listed, due) ? { at: due, last: true } : null;
  }
  const rideMs = pattern.at[pos]! * 1000;
  const last = runsLate(`${pattern.routeId}:${pattern.direction}`) ? {} : { last: true as const };
  const { minute } = taipeiLocal(at);
  const midnight = Math.floor(at / 60_000) * 60_000 - minute * 60_000;
  const hours = [0, 1].map(ago => ({
    t: busTimetable(pattern, restDay(taipeiDayNumber(at) - ago)),
    from: midnight - ago * 86_400_000,
  }));
  if (d && hours[0]!.t.byList && leftFirstStop(d, 0, at) !== undefined) {
    const k = d.leave.length - 1;
    const due = k < 0 ? Infinity : d.dayAt + d.leave[k]! * 60_000 + rideMs;
    return due <= at && lastListed(d, k).last ? { at: due, ...last } : null;
  }
  for (const { t, from } of hours) {
    if (t.off || t.first === null || t.last === null) continue;
    const due = from + (t.last < t.first ? t.last + 24 * 60 : t.last) * 60_000 + rideMs;
    if (due <= at) return { at: due, ...last };
  }
  return null;
}

/**
 * What a live bus due at `busAt` is to the day's last by a route's published hours, near the end of them and up to LAST_LATE_MS after:
 * `lastAt`, when that one is due at the stop (epoch ms), and `maybeLast` when the live one may be it: due within a headway before it, or
 * later. Nothing further off, where departures are listed (their waits say which is the last), and where buses are known to run on.
 */
export function lastBeside(pattern: Pattern, pos: number, at: number, busAt: number): Pick<WaitEstimate, 'lastAt' | 'maybeLast'> {
  if (pattern.rail) return {};
  const w = headwayWait(pattern, pos, at, { anyLeft: true });
  const due = w ? null : lastDue(pattern, pos, at);
  const lastAt = w ? w.lastAt : due?.last && at - due.at <= LAST_LATE_MS ? due.at : undefined;
  if (lastAt === undefined) return {};
  return { lastAt, ...(busAt >= lastAt - (w?.headwayS ?? LAST_BUS_NEAR_S) * 1000 ? { maybeLast: true as const } : {}) };
}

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
      if (waitS > MAX_FIRST_BUS_WAIT_S) return null;
      const last = lastListedAt(departuresAt(t.tt, t.seq[pos]!, readyAt), s.at);
      return { waitS, maxS: waitS, source: 'timetable', ...(s.trip ? { tripAt: s.trip.at } : {}), ...(last ? { last } : {}) };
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

/**
 * Whether a coach whose timetable gives `pos` no time has a published one within the hourly guess at the last stop before it that has
 * times (about half the published trips time only their first stops): a real night coach, still offered at the stops after those.
 */
function timedUpstream(pattern: Pattern, pos: number, readyAt: number): boolean {
  const t = pattern.timetable;
  if (!t) return false;
  for (let i = pos - 1; i >= 0; i--) {
    const at = readyAt - (pattern.at[pos]! - pattern.at[i]!) * 1000;
    const s = scheduledAt(t.tt, t.seq[i]!, at, 0);
    if (s.kind !== 'unknown') return s.kind === 'headway' || (s.kind === 'trip' && s.at - at <= UNKNOWN_HEADWAY_MIN * 60_000);
  }
  return false;
}

/** Whether anything published says when this pattern runs: a train, a timetable with trips, or its hours or headways. */
export const publishesHours = (p: Pattern): boolean =>
  !!p.rail ||
  !!p.departures ||
  !!p.timetable?.tt.trips.length ||
  !!p.timetable?.tt.headways.length ||
  [busTimetable(p, false), busTimetable(p, true)].some(t => t.off || t.first !== null || t.last !== null || !!t.peak || !!t.offPeak);

/** Whether a bus pattern publishes its first and last bus for the day of `at`. */
export function publishesWindow(p: Pattern, at: number): boolean {
  const { weekday } = taipeiLocal(at);
  const t = busTimetable(p, weekday === 0 || weekday === 6);
  return !p.rail && !t.off && t.first !== null && t.last !== null;
}

/** A bus pattern's service window and headways for one kind of day, parsed once (the router asks for waits many times a plan). */
interface BusTimetable {
  first: number | null;
  last: number | null;
  peak: [number, number] | null;
  offPeak: [number, number] | null;
  /** The route does not run on this kind of day. */
  off: boolean;
  /** The day's listed departures say more than the headway: none is published, or only the weekdays' for a weekend. */
  byList: boolean;
}
const timetables = new WeakMap<Pattern, [weekday: BusTimetable, weekend: BusTimetable]>();
function busTimetable(pattern: Pattern, weekend: boolean): BusTimetable {
  let t = timetables.get(pattern);
  if (!t) timetables.set(pattern, (t = [dayTimetable(pattern, false), dayTimetable(pattern, true)]));
  return t[weekend ? 1 : 0];
}

/**
 * Weekdays use the published window and headways; weekends and public holidays (假日; `restDay`) the holiday ones, where the route publishes them. A route with a
 * weekday window and no holiday one is a weekday-only route, and the reverse a weekend-only one (a window field the branches disagreed
 * on says nothing). Indexes cached before the holiday fields were read keep the weekday window every day.
 */
function dayTimetable(pattern: Pattern, weekend: boolean): BusTimetable {
  const svc = pattern.service;
  const pick = (a: string | null | undefined, b: string | null | undefined, c: string | null | undefined) => parseHeadway(a || b || c);
  const weekdayWindow = clockMinute(svc?.first) !== null || clockMinute(svc?.last) !== null;
  const holidayWindow = clockMinute(svc?.holidayFirst) !== null || clockMinute(svc?.holidayLast) !== null;
  // A holiday headway without a window still says that it runs then, in any format (綠2左 back publishes a plain "20").
  const own = pick(svc?.holidayOffPeakHeadway, svc?.holidayPeakHeadway, null);
  const holidayRuns = holidayWindow || !!(svc?.holidayOffPeakHeadway || svc?.holidayPeakHeadway);
  const read =
    svc?.holidayFirst !== undefined && !svc.varies?.some(f => f === 'first' || f === 'last' || f === 'holidayFirst' || f === 'holidayLast');
  if (svc && weekend && read && holidayRuns) {
    // Holiday headways where published, else the weekday off-peak (weekends have no peak). A window end published only for weekdays
    // bounds the weekend too.
    // Those are often too short: 208 runs every 20 to 30 minutes by them, and every 40 by its Saturday departures.
    const h = own ?? pick(svc.offPeakHeadway, svc.peakHeadway, null);
    return {
      first: clockMinute(svc.holidayFirst) ?? clockMinute(svc.first),
      last: clockMinute(svc.holidayLast) ?? clockMinute(svc.last),
      peak: pick(svc.holidayPeakHeadway, svc.holidayOffPeakHeadway, null) ?? h,
      offPeak: h,
      off: notRunning(svc.note, true),
      byList: !own,
    };
  }
  const peak = svc ? pick(svc.peakHeadway, svc.offPeakHeadway, svc.peakHeadway) : parseHeadway(pattern.legacyHeadway);
  const offPeak = svc ? pick(svc.offPeakHeadway, svc.offPeakHeadway, svc.peakHeadway) : parseHeadway(pattern.legacyHeadway);
  return {
    first: clockMinute(svc?.first),
    last: clockMinute(svc?.last),
    peak,
    offPeak,
    byList: !peak && !offPeak,
    off: notRunning(svc?.note, weekend) || (read && (weekend ? weekdayWindow && !holidayRuns : holidayWindow && !weekdayWindow)),
  };
}

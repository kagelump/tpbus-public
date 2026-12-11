// How long the planner expects a rider to wait for a bus, and whether the bus runs then (#364, #366). The default estimates from what
// every route publishes: its service window (first and last departure, by direction) and its peak and off-peak headways. A live
// timing source (the citywide ETA feeds the app already downloads) plugs in through `WaitProvider` and wins where it has a row;
// every wait says where it came from, so a headway guess is never shown as a live time.
import type { Pattern } from './network';

/** Where a wait came from: a live ETA, a published headway, or nothing (the planner assumed UNKNOWN_HEADWAY_MIN). */
export type WaitSource = 'live' | 'headway' | 'unknown';

export interface WaitEstimate {
  /** Expected seconds from reaching the stop to the bus leaving it. */
  waitS: number;
  /** The longest the wait could be, when known (a headway's upper bound). */
  maxS?: number;
  /** The published mean headway in seconds (a headway wait's frequency), when known. */
  headwayS?: number;
  /** A live bus the rider reaches with under CATCH_MARGIN_S to spare: they may miss it. */
  tight?: boolean;
  source: WaitSource;
}

/**
 * Answers "if I reach position `pos` of `pattern` at `readyAt` (epoch ms), when does a bus leave?" Null: no bus that can be caught
 * (out of service, or the next one is too far off to plan with).
 */
export type WaitProvider = (pattern: Pattern, pos: number, readyAt: number) => WaitEstimate | null;

/** Taiwan keeps UTC+8 all year. */
const TAIPEI_OFFSET_S = 8 * 3600;
/** Assumed headway when a route publishes none. Its waits are marked `unknown`. */
export const UNKNOWN_HEADWAY_MIN = 15;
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
  const svc = pattern.service;
  const { minute, weekday } = taipeiLocal(readyAt);
  if (notRunning(svc?.note, weekday)) return null;
  // When the bus now at `pos` left its first stop.
  const fromStartMin = pattern.at[pos]! / 60;
  let terminal = minute - fromStartMin;
  const first = clockMinute(svc?.first);
  let last = clockMinute(svc?.last);
  let firstWaitS = 0;
  if (first !== null && last !== null) {
    if (last < first) last += 24 * 60; // runs past midnight
    if (terminal < first && terminal + 24 * 60 <= last) terminal += 24 * 60; // after midnight, still yesterday's service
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
  const raw = svc ? (weekdayPeak ? svc.peakHeadway : svc.offPeakHeadway) || svc.offPeakHeadway || svc.peakHeadway : pattern.legacyHeadway;
  const h = parseHeadway(raw);
  // Waiting for a first bus already includes its arrival; a random arrival only applies once the route runs.
  if (firstWaitS > 0) return { waitS: firstWaitS, source: h ? 'headway' : 'unknown' };
  if (!h) return { waitS: (UNKNOWN_HEADWAY_MIN * 60) / 2, maxS: UNKNOWN_HEADWAY_MIN * 60, source: 'unknown' };
  return { waitS: ((h[0] + h[1]) / 2) * 30, maxS: h[1] * 60, headwayS: ((h[0] + h[1]) / 2) * 60, source: 'headway' };
};

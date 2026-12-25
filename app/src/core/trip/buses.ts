// The buses a waiting rider can take (the active trip's waiting sheet, Ryan's v2 design of 2026-12-11): every route direction that
// stops at the boarding stop and later at the same get-off stop, soonest first, each as a route badge and one time. Any of them works,
// so the rider takes whichever comes first and the app follows (core/trip/boarding). Pure.
//
// Honesty (AGENTS.md): a time is a live number only when the city feed's row is fresh and confirmed; a bus at the stop reads 進站;
// without a live row the time is the next listed departure (from the city's list, or the published timetable of a coach or another city's
// bus, with its clock mark) or the published frequency (每 N 分, never "~"), both muted; a route that publishes neither reads 無資料, and late
// at night, with no live row either, has no row (timing.ts).
import { LAST_LATE_MS } from '../last-bus';
import { FRESHNESS } from '../freshness';
import { PAST_CLOCK_MS } from '../intercity-arrivals';
import { etaUnconfirmed } from '../status';
import { siteDeparture, type LiveArrival } from '../planner/live';
import type { TransitNetwork } from '../planner/network';
import type { RideLeg } from '../planner/router';
import { EARLY_AT_STOP_MS, headwayWait, lastBeside, lastDue, listedAfter, listedNext, MAX_LISTED_WAIT_S } from '../planner/timing';
import type { Direction, Id } from '../types';

/** A route direction from the boarding stop to the get-off stop, by its displayed occurrences. */
export interface TripCandidate {
  routeId: Id;
  direction: Direction;
  boarding: number;
  alighting: number;
  /** Pattern index in the network. */
  pattern: number;
}

/** Every route direction from location `from` to location `to` (first boardable visit of `from`, next visit of `to` after it). */
export function tripCandidates(net: TransitNetwork, from: Id, to: Id): TripCandidate[] {
  const a = net.indexOf.get(from),
    b = net.indexOf.get(to);
  if (a === undefined || b === undefined) return [];
  const out: TripCandidate[] = [];
  const seen = new Set<string>();
  for (let e = net.patternsAt[a]!; e < net.patternsAt[a + 1]!; e++) {
    const p = net.patternOf[e]!,
      pos = net.positionOf[e]!;
    const pat = net.patterns[p]!;
    const key = `${pat.routeId}:${pat.direction}`;
    if (seen.has(key) || !pat.boardable[pos]) continue;
    for (let q = pos + 1; q < pat.stops.length; q++) {
      if (pat.stops[q] !== b) continue;
      seen.add(key);
      out.push({ routeId: pat.routeId, direction: pat.direction, boarding: pos, alighting: q, pattern: p });
      break;
    }
  }
  return out;
}

/**
 * A row's time: at the stop, a live number of minutes, the last live number less its age (no newer answer yet), one on its way (`updating`), the next departure
 * the city lists (due here about `at`; `was`: a time that has passed, or a live one no longer read), a frequency, or nothing.
 */
export type BusTime =
  | { kind: 'arriving' }
  | { kind: 'live'; min: number }
  | { kind: 'old'; min: number; ageMin: number }
  | { kind: 'updating' }
  | { kind: 'listed'; at: number; was?: true }
  | { kind: 'every'; min: number }
  | { kind: 'none' };

/** How the stop's times stand: an answer is on its way (the trip or the app just came up), the last try failed, or read. */
export type Asked = 'waiting' | 'failed' | 'read';

export interface BusRow {
  routeId: Id;
  direction: Direction;
  boarding: number;
  alighting: number;
  time: BusTime;
  /** The time is the day's last bus's (core/last-bus). */
  last?: true;
  /** The day's last bus is this far past its time, and nothing says whether it has gone. */
  overdue?: true;
  /** When the day's last bus is due here (epoch ms), near the end of service, where the time is not known to be that one's. */
  lastAt?: number;
  /** The live bus may be that one. */
  maybeLast?: true;
  /** Listed by the bus's own live site, which says that it has not set out yet. */
  bySite?: true;
  /** The day's last bus by the route's published hours, not by a listed departure. */
  byHours?: true;
  /** The one listed after it (epoch ms), where departures are published: for a rider who may miss this one. `last`: the day's last. */
  next?: { at: number; last?: true };
}

export const busKey = (r: { routeId: Id; direction: Direction }): string => `${r.routeId}:${r.direction}`;

/** When a row's bus is at the stop, by its live or listed time; null without one. */
export const busAt = (t: BusTime, now: number): number | null =>
  t.kind === 'arriving' ? now : t.kind === 'live' ? now + t.min * 60_000 : t.kind === 'listed' ? t.at : null;

/** A live ETA at or under this reads 進站 (the bus is pulling in). */
export const ARRIVING_S = 60;
/** A live time this long past its bus is no time any more. */
const GONE_S = 30;
/** An overdue listed bus sorts as one this far off. */
const OVERDUE_SORT_S = 10 * 60;
/** The day's last bus is called overdue from this long past its time. */
const OVERDUE_MS = 2 * 60_000;
/** A live number is shown with its age up to this old. */
const OLD_MAX_MS = 10 * 60_000;

const NOT_HERE: ReadonlySet<LiveArrival['status']> = new Set(['last_bus_gone', 'not_in_service', 'skipped']);

/** The row is still a reading whose time ran out (or its place taken by the timetable since): no word on where its bus is now. */
export const ranOut = (a: LiveArrival, now: number): boolean =>
  a.tier === 'scheduled'
    ? a.fallback === 'stale'
    : a.status === 'eta' && a.etaSeconds != null && a.sourceUpdatedAt != null && now > a.sourceUpdatedAt + (a.etaSeconds + GONE_S) * 1000;

/** The feed says, now, that the route does not run here. Not from an old row: last night's 末班已過 says nothing this morning. */
const notHere = (a: LiveArrival | undefined, now: number): boolean =>
  !!a &&
  !a.inferred &&
  a.tier !== 'scheduled' &&
  a.sourceUpdatedAt != null &&
  Math.abs(now - a.sourceUpdatedAt) <= FRESHNESS.planEtaMs &&
  NOT_HERE.has(a.status);

const waits = (a: LiveArrival | undefined, now: number): boolean =>
  a?.status === 'not_departed' &&
  a.tier !== 'scheduled' &&
  a.sourceUpdatedAt != null &&
  Math.abs(now - a.sourceUpdatedAt) <= FRESHNESS.planEtaMs;

/** The day's last bus, due at `at`. `live`: by a time that is no longer read. */
function lastRow(at: number, last: boolean, now: number, live = false): Pick<BusRow, 'time' | 'last' | 'overdue'> {
  const overdue = now - at >= OVERDUE_MS;
  return {
    time: { kind: 'listed', at, ...(overdue || live ? { was: true as const } : {}) },
    ...(last ? { last: true as const } : {}),
    ...(overdue ? { overdue: true as const } : {}),
  };
}

/** The feed's last word on a route with no live time: that no more buses come, or that the next has still to set out. */
export interface FeedWord {
  gone: boolean;
  at: number;
}
/** It is about the last bus due at `due`: one odd "gone" earlier in the evening is not. */
const saidGone = (w: FeedWord | undefined, due: number): boolean => !!w?.gone && w.at >= due - LAST_LATE_MS;
/** Said since a bus was seen: that was the one before it. */
const stillToLeave = (w: FeedWord | undefined, cameAt: number): boolean => !!w && !w.gone && w.at > cameAt;

/** Keeps the feed's last word on each route (`busKey`) in `words`: it holds when the feed then falls silent, until it tells of a live bus. */
export function noteWords(
  words: Map<string, FeedWord>,
  net: TransitNetwork,
  cands: readonly TripCandidate[],
  arrivals: readonly LiveArrival[],
  now: number,
): void {
  for (const c of cands) {
    const key = busKey(c);
    const stopId = net.patterns[c.pattern]!.stopIds[c.boarding];
    const a = arrivals.find(a => a.routeId === c.routeId && a.stopId === stopId);
    if (!a || a.tier === 'scheduled') continue;
    if (notHere(a, now) && a.status !== 'skipped') words.set(key, { gone: true, at: now });
    else if (waits(a, now)) words.set(key, { gone: false, at: now });
    else if (a.status === 'eta' && (a.sourceUpdatedAt ?? 0) > (words.get(key)?.at ?? 0)) words.delete(key);
  }
}

/**
 * With no bus left to come: whether something showed that the last one of every route has gone, not only its time. `since`: when the rider
 * began to wait for them. A route that had ended by then was none of theirs.
 */
export function lastSeen(
  net: TransitNetwork,
  cands: readonly TripCandidate[],
  now: number,
  came: ReadonlyMap<string, number>,
  words: ReadonlyMap<string, FeedWord>,
  since: number,
): boolean {
  let seen = false;
  for (const c of cands) {
    const due = lastDue(net.patterns[c.pattern]!, c.boarding, now + EARLY_AT_STOP_MS);
    const word = words.get(busKey(c));
    const cameAt = came.get(busKey(c)) ?? -Infinity;
    if (due ? saidGone(word, due.at) || (cameAt >= due.at && !stillToLeave(word, cameAt)) : word?.gone) seen = true;
    else if (due && due.at >= since - LAST_LATE_MS) return false;
  }
  return seen;
}

/** When the feed said so of every bus that would do (its oldest such row); 0 when it does not. */
export function noneServed(net: TransitNetwork, cands: readonly TripCandidate[], arrivals: readonly LiveArrival[], now: number): number {
  let at = Infinity;
  for (const c of cands) {
    const stopId = net.patterns[c.pattern]!.stopIds[c.boarding];
    const a = arrivals.find(a => a.routeId === c.routeId && a.stopId === stopId);
    if (!notHere(a, now)) return 0;
    at = Math.min(at, a!.sourceUpdatedAt!);
  }
  return cands.length ? at : 0;
}

/**
 * The rows for a stop: candidates with their times, soonest first (at the stop, then by live minutes, listed times and
 * expected waits from frequency, then unknown). A route the feed says does not run here now, or whose service has ended, is left out.
 * A live number that has grown old says so, while its bus can still be on its way. `asked`: whether a better answer is to come.
 * `came`: when a bus of a route (`busKey`) was last seen pulling in: the timetable does not list that one again.
 * The day's last bus stays for LAST_LATE_MS past its time (`overdue`), unless it was seen or the feed has said that it is gone (`words`).
 * `reachAt`: the soonest the rider can be at the stop: a bus listed before it is passed over, where a later one is listed.
 */
export function busRows(
  net: TransitNetwork,
  cands: readonly TripCandidate[],
  arrivals: readonly LiveArrival[],
  now: number,
  asked: Asked = 'read',
  came?: ReadonlyMap<string, number>,
  reachAt = now,
  words?: ReadonlyMap<string, FeedWord>,
): BusRow[] {
  const byKey = new Map<string, LiveArrival>();
  for (const a of arrivals) byKey.set(`${a.routeId}|${a.stopId}`, a);
  const rows: { row: BusRow; sort: number }[] = [];
  for (const c of cands) {
    const pat = net.patterns[c.pattern]!;
    /** The bus listed after the one that comes at `ms`. */
    const after = (ms: number): Pick<BusRow, 'next'> => {
      const next = listedAfter(pat, c.boarding, ms, now);
      return next ? { next } : {};
    };
    const base = { routeId: c.routeId, direction: c.direction, boarding: c.boarding, alighting: c.alighting };
    const a = byKey.get(`${c.routeId}|${pat.stopIds[c.boarding]}`);
    const clock = a?.sourceUpdatedAt;
    if (notHere(a, now)) continue;
    const live = a && a.tier !== 'scheduled' && a.status === 'eta' && a.etaSeconds != null && clock != null && !etaUnconfirmed(a, now);
    if (live) {
      const age = now - clock;
      const s = a.etaSeconds! - age / 1000;
      if (Math.abs(age) > FRESHNESS.planEtaMs) {
        if (age > 0 && age <= OLD_MAX_MS && s >= -GONE_S) {
          // Counted down: the number is what people read, and by the old one they would think there is time.
          const time: BusTime = { kind: 'old', min: Math.max(1, Math.round(s / 60)), ageMin: Math.round(age / 60_000) };
          rows.push({ row: { ...base, time }, sort: s });
          continue;
        }
      }
      // A bus whose time ran out with no newer row may have left: fall back to the frequency rather than show 0.
      else if (s >= -GONE_S) {
        const time: BusTime = s <= ARRIVING_S ? { kind: 'arriving' } : { kind: 'live', min: Math.round(s / 60) };
        const row: BusRow = {
          ...base,
          time,
          ...(a.last ? { last: true as const } : { ...after(now + s * 1000), ...lastBeside(pat, c.boarding, now, now + s * 1000) }),
        };
        rows.push({ row, sort: s });
        continue;
      }
    }
    // Not on its way yet, but its live site lists when it comes; often some minutes late, and then not above a bus on its way.
    const cameAt = came?.get(busKey(c)) ?? -Infinity;
    const later = reachAt > now ? listedNext(pat, c.boarding, now, Math.max(cameAt, reachAt - EARLY_AT_STOP_MS)) : null;
    const inReach = later && 'at' in later && later.at >= reachAt ? later : null;
    const site = a ? siteDeparture(a) : null;
    // The site's own word goes for a later bus on the timetable, not for the same one a few minutes off.
    const passed = site !== null && site < reachAt && inReach ? listedAfter(pat, c.boarding, site, now) : null;
    const listed = passed && 'at' in inReach! && inReach.at >= passed.at ? null : site;
    if (a && listed && listed > cameAt + EARLY_AT_STOP_MS && listed >= now - PAST_CLOCK_MS && listed - now <= MAX_LISTED_WAIT_S * 1000) {
      const row: BusRow = {
        ...base,
        bySite: true,
        ...(a.last ? lastRow(listed, true, now) : { time: { kind: 'listed', at: listed }, ...after(listed) }),
      };
      rows.push({ row, sort: listed >= now ? (listed - now) / 1000 : OVERDUE_SORT_S });
      continue;
    }
    if (live && now > clock && asked === 'waiting') {
      rows.push({ row: { ...base, time: { kind: 'updating' } }, sort: Math.max(0, a.etaSeconds! - (now - clock) / 1000) });
      continue;
    }
    // None left to come; but the day's last may be late, or be the live one whose times stopped coming.
    // `byHours`: before that is due by the published hours, a bus seen can still be the one before it, running late.
    const pushLast = (due = lastDue(pat, c.boarding, now + EARLY_AT_STOP_MS), byHours = false) => {
      const word = words?.get(busKey(c));
      if (!due || saidGone(word, due.at)) return;
      const at = Math.max(due.at, live ? clock + a.etaSeconds! * 1000 : 0);
      const seen = at <= cameAt + (byHours ? 0 : EARLY_AT_STOP_MS) && !stillToLeave(word, cameAt);
      if (seen || now - at > LAST_LATE_MS) return;
      const row: BusRow = { ...base, ...lastRow(at, !!due.last, now, at > due.at), ...(byHours ? { byHours: true as const } : {}) };
      rows.push({ row, sort: at >= now ? (at - now) / 1000 : OVERDUE_SORT_S });
    };
    const every = (s: number): BusTime => ({ kind: 'every', min: Math.max(1, Math.round(s / 60)) });
    const next = inReach ?? listedNext(pat, c.boarding, now, cameAt);
    if (next === null) {
      pushLast(); // none left today
      continue;
    }
    if (next) {
      // One overdue may have left: not above a bus on its way.
      const inS = 'at' in next ? (next.at - now) / 1000 : next.everyS / 2;
      const row: BusRow = !('at' in next)
        ? { ...base, time: every(next.everyS) }
        : { ...base, ...(next.last ? lastRow(next.at, true, now) : { time: { kind: 'listed', at: next.at }, ...after(next.at) }) };
      rows.push({ row, sort: inS >= 0 ? inS : OVERDUE_SORT_S });
      continue;
    }
    const w = headwayWait(pat, c.boarding, now, { anyLeft: true });
    if (!w) {
      pushLast(); // not running now
      continue;
    }
    // No sooner one is sure within the usual gap, or nobody knows of one: the last one's time says more than how often they ran.
    if (w.lastAt !== undefined && (w.lastInS !== undefined || w.guess)) {
      pushLast({ at: w.lastAt, last: true }, true);
      continue;
    }
    if (w.source === 'headway' && w.headwayS) {
      rows.push({
        row: { ...base, time: every(w.headwayS), ...(w.lastAt !== undefined ? { lastAt: w.lastAt } : {}) },
        sort: w.waitS,
      });
    } else rows.push({ row: { ...base, time: { kind: asked === 'read' ? 'none' : 'updating' } }, sort: 1e9 + w.waitS });
  }
  rows.sort((x, y) => x.sort - y.sort);
  return rows.map(r => r.row);
}

/**
 * The rows before the stop's first answer: the trip's own bus as its plan has it, for the timetable alone may say "every 35 min" of the
 * last one, in 14. A live time from then is a little old, and on its way again: `updating`.
 */
export function rowsAsPlanned(rows: readonly BusRow[], leg: RideLeg, now: number): readonly BusRow[] {
  if (leg.kind !== 'bus' || (leg.wait !== 'live' && leg.wait !== 'timetable') || leg.departAt < now) return rows;
  const own = rows.find(r => r.routeId === leg.routeId && r.direction === leg.direction);
  if (own && own.time.kind !== 'every' && own.time.kind !== 'none') return rows;
  const { routeId, direction, boarding, alighting } = leg;
  const time: BusTime = leg.wait === 'live' ? { kind: 'updating' } : { kind: 'listed', at: leg.departAt };
  return [{ routeId, direction, boarding, alighting, time, ...(leg.last ? { last: true as const } : {}) }, ...rows.filter(r => r !== own)];
}

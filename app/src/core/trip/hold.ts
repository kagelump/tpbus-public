// Getting on (the active trip): the feed drops a bus the moment it leaves the stop and gives the next one, minutes before the phone can tell
// that the rider is on the first. So once the awaited bus reads "arriving" at the rider's stop, its times are held until a position says
// which it is: on board (moved along its route), or left behind (still at the stop HOLD.ms later). Pure.
import { distM } from '../geo';
import type { TransitNetwork } from '../planner/network';
import type { RideLeg } from '../planner/router';
import type { Asked, BusRow } from './buses';
import { toSegment } from './segment';
import { patternOf, street, TRIP, type TripFix, type TripState } from './trip';

export const HOLD = {
  /** Held this long after it last read "arriving". */
  ms: 3 * 60_000,
  /** At the stop, or as far as a poorer fix may put it. */
  stopM: 60,
  /** On board: this far along the route, faster than a walk since the stop. */
  movedM: 80,
  /** ...and a second fix at least this much later is this much farther along: one stray fix is not the bus. */
  confirmMs: 5_000,
  confirmM: 20,
  /** Along the route when the time is up, but not seen to ride (the phone woke at a red light): held on for this long. */
  graceMs: 90_000,
  /** A live time this short may still be the same bus, held up on its last metres: shown as it is. */
  sameMin: 4,
  /** Not read for this long (the phone slept): another bus may have come and gone. */
  unseenMs: 60_000,
} as const;

export interface Hold {
  routeId: string;
  direction: number;
  /** When its row last read "arriving". */
  at: number;
  /** The last fix at the stop. */
  seen: TripFix | null;
  /** The first fix away along the route since, and how far along it was. */
  away: { fix: TripFix; m: number } | null;
  /** The feed has gone on to a later bus. */
  passed: boolean;
  /** No other bus that would do pulled in meanwhile: this is the one the rider got on. */
  alone: boolean;
}

/** The rider is at the ride's stop by this fix. */
export const atStop = (leg: RideLeg, f: TripFix): boolean => {
  const at = street(leg.from);
  return distM(f.lat, f.lon, at.lat, at.lon) <= Math.max(HOLD.stopM, Math.min(TRIP.maxAccuracyM, f.accuracy ?? 0));
};

const isOf = (leg: RideLeg) => (r: BusRow) => r.routeId === leg.routeId && r.direction === leg.direction;

/** A time that may still be the held bus's own: short, or not read again yet. */
const maybeIts = (t: BusRow['time'] | undefined): boolean =>
  t?.kind === 'arriving' || t?.kind === 'old' || t?.kind === 'updating' || (t?.kind === 'live' && t.min <= HOLD.sameMin);

/** The hold after the stop's rows were read again: begun, renewed or going on. Only for a rider at the stop. */
export function holdRows(h: Hold | null, s: TripState, leg: RideLeg, rows: readonly BusRow[], now: number, asked: Asked): Hold | null {
  const time = rows.find(isOf(leg))?.time;
  const here = s.last && atStop(leg, s.last) ? s.last : null;
  const same = h && h.routeId === leg.routeId && h.direction === leg.direction ? h : null;
  const alone = (same?.alone ?? true) && !rows.some(r => !isOf(leg)(r) && r.time.kind === 'arriving');
  if (time?.kind === 'arriving' && (same || here || s.stage === 'wait')) {
    const { routeId, direction } = leg;
    return { routeId, direction, at: now, seen: here ?? same?.seen ?? null, away: same?.away ?? null, passed: false, alone };
  }
  if (!same) return null;
  return { ...same, seen: here ?? same.seen, passed: same.passed || (asked === 'read' && !maybeIts(time)), alone };
}

/** The rows while a bus is held: it stays "arriving" for HOLD.ms, unless the feed's time may still be its own. */
export function heldRows(h: Hold, leg: RideLeg, rows: readonly BusRow[], now: number): readonly BusRow[] {
  if (now - h.at >= HOLD.ms || maybeIts(rows.find(isOf(leg))?.time)) return rows;
  const base = { routeId: leg.routeId, direction: leg.direction, boarding: leg.boarding, alighting: leg.alighting };
  return [{ ...base, time: { kind: 'arriving' } }, ...rows.filter(r => !isOf(leg)(r))];
}

/**
 * What a fix says of a held bus: `aboard`, `missed` (still at the stop, and the feed has gone on), `over` (HOLD.ms passed, and neither),
 * or the hold as it goes on: too soon to tell.
 */
export function holdFix(h: Hold, leg: RideLeg, net: TransitNetwork, f: TripFix, now: number): 'aboard' | 'missed' | 'over' | Hold {
  const late = now - h.at >= HOLD.ms;
  if (atStop(leg, f)) return late ? (h.passed ? 'missed' : 'over') : { ...h, away: null };
  // As far as it is for sure: a poor fix can lie this far from a rider at the stop.
  const m = alongM(net, leg, f) - (f.accuracy ?? 0);
  if (m < HOLD.movedM) return late ? 'over' : { ...h, away: null };
  const { away, seen } = h;
  if (!away) return { ...h, away: { fix: f, m } };
  const since = f.at - away.fix.at;
  if (since >= HOLD.confirmMs && m >= away.m + HOLD.confirmM) {
    // Since the stop, or since the first fix away less what the two may be off by: a walker's fixes jump too.
    const quick = (a: TripFix, off = 0) => f.at > a.at && (distM(a.lat, a.lon, f.lat, f.lon) - off) / ((f.at - a.at) / 1000) > TRIP.walkMps;
    if ((seen && quick(seen)) || quick(away.fix, (away.fix.accuracy ?? 0) + (f.accuracy ?? 0))) return 'aboard';
  }
  return late && since >= HOLD.graceMs ? 'over' : h;
}

/** Metres from the boarding stop to a fix along the ride's way (straight lines between its stops); 0 off it, or behind the stop. */
function alongM(net: TransitNetwork, leg: RideLeg, f: TripFix): number {
  const p = net.patterns[patternOf(net, leg.routeId, leg.direction) ?? -1];
  if (!p) return 0;
  let along = 0,
    best = { m: TRIP.passedM + (f.accuracy ?? 0), along: 0 },
    last = p.stops[leg.boarding]!;
  for (let pos = leg.boarding + 1; pos <= leg.alighting; pos++) {
    const s = p.stops[pos]!;
    if (s < 0) continue;
    const { m, t } = toSegment(f, [net.lon[last]!, net.lat[last]!], [net.lon[s]!, net.lat[s]!]);
    const len = distM(net.lat[last]!, net.lon[last]!, net.lat[s]!, net.lon[s]!);
    if (m < best.m) best = { m, along: along + t * len };
    along += len;
    last = s;
  }
  return best.along;
}

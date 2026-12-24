// What comes after the bus a trip takes, for a coach or another city's bus with a published timetable: the next departures at the boarding
// stop, and the day's last one. A rider who may miss the bus, or stays a little longer, sees what they still have. A line of times beside
// a live one must not repeat the same bus, and must not name a last one that is not sure (core/last-bus), so each says nothing when in
// doubt. The cities' own buses have none: their listed times are estimates past the first stop, and their live times say more. Pure.
import { departuresAt } from '../intercity-schedule';
import { lastListedAt, taipeiDayNumber, type Departure } from '../last-bus';
import { runsLate } from '../late-routes';
import type { Pattern, TransitNetwork } from './network';
import type { RideLeg } from './router';

export interface Later {
  /** The next departures after the bus shown (epoch ms, at most MAX_TIMES), without the last one. */
  times: number[];
  /** The day's last departure, when there is one after the bus shown and that is sure. */
  last: number | null;
}

export const MAX_TIMES = 2;
/** The bus shown is the listed one nearest to it, up to this far off its time: a live time is early or late. */
const SAME_BUS_MS = 30 * 60_000;
/** A live bus may be the next listed one, running this early, unless it is within ON_TIME_MS after a listed one that is then its own. */
const EARLY_MS = 15 * 60_000;
const ON_TIME_MS = 2 * 60_000;
const MINUTE = 60_000;

/** A route a rider may take, and the positions they board and get off at. */
export interface Boarding {
  pattern: Pattern;
  pos: number;
  off: number;
}

/**
 * The departures of `rides` (each a way to make the same ride) after the bus shown, which comes at `shown` (epoch ms) and is of the first
 * of them. `live`: that time is the bus's own, which may be early or late, not a listed one. Null when nothing comes after it that day,
 * or when one of the routes does not list its times.
 */
export function laterDepartures(rides: readonly Boarding[], shown: number, live: boolean): Later | null {
  const all: Departure[] = [];
  const own: Departure[] = [];
  /** The listed times of buses that are timed at the get-off stop, of the routes where some are. */
  const through = new Set<number>();
  let sure = true;
  for (const { pattern, pos, off } of rides) {
    const t = pattern.timetable;
    if (!t?.tt.trips.length || t.tt.headways.length) return null;
    const listed = departuresAt(t.tt, t.seq[pos]!, shown);
    if (!listed.length) return null;
    all.push(...listed);
    if (!own.length) own.push(...listed);
    // Some directions list late buses with no time from some stop on: whether those go as far as the rider does is not known.
    const far = t.tt.trips.filter(trip => trip.at[t.seq[off]!] != null);
    for (const d of far.length ? departuresAt({ ...t.tt, trips: far }, t.seq[pos]!, shown) : listed) through.add(d.at);
    if (runsLate(`${pattern.routeId}:${pattern.direction}`)) sure = false;
  }
  all.sort((a, b) => a.at - b.at);
  own.sort((a, b) => a.at - b.at);
  const near = all.reduce<Departure | null>((n, d) => (n && Math.abs(n.at - shown) <= Math.abs(d.at - shown) ? n : d), null);
  if (!near || Math.abs(near.at - shown) > SAME_BUS_MS) return null;
  // A bus of just after midnight that comes just before it: what follows its own day is not among the listed.
  if (near.day > taipeiDayNumber(shown)) sure = false;
  // One time a minute: two coaches that leave together are one line's worth. Never one before the time shown.
  const after = Math.max(near.at, shown);
  // A live site lists times of its own, minutes off the timetable's: as unsure as a live one.
  const exact = !live && own.some(d => Math.abs(d.at - shown) < MINUTE);
  const same = exact ? [] : maybeSame(own, shown);
  const today = all.filter(d => d.day === near.day && d.at > after && !same.includes(d)).map(d => d.at);
  const times = [...new Set(today.map(at => Math.floor(at / MINUTE) * MINUTE))].filter(at => at > after);
  const end = times.at(-1);
  if (end === undefined) return null;
  const last = sure && through.has(today.at(-1)!) && lastListedAt(all, today.at(-1)!) ? end : null;
  return { times: (last === null ? times : times.slice(0, -1)).slice(0, MAX_TIMES), last };
}

/**
 * The listed departures after a live bus of the same route that may be that very bus running early: a rider told it comes later could let
 * it go. The next one; not when the bus is just after a listed time, for then it is that one, on time. But the day's last one is never
 * offered on such a guess, nor any before it.
 */
function maybeSame(own: readonly Departure[], shown: number): readonly Departure[] {
  const near = own.filter(d => d.at > shown && d.at - shown <= EARLY_MS);
  if (!near.length || lastListedAt(own, near.at(-1)!.at)) return near;
  return own.some(d => d.at <= shown && shown - d.at <= ON_TIME_MS) ? [] : near.slice(0, 1);
}

/** Every way to make a bus ride of a trip: its own route, and the others the rider may take (`alsoRoutes`). Null when one is not found. */
export function boardingsOf(net: TransitNetwork, leg: RideLeg): Boarding[] | null {
  if (leg.kind === 'rail') return null;
  const own = net.patterns.find(p => p.routeId === leg.routeId && p.direction === leg.direction);
  if (!own) return null;
  const out: Boarding[] = [{ pattern: own, pos: leg.boarding, off: leg.alighting }];
  const from = net.indexOf.get(leg.from.locationId);
  const to = net.indexOf.get(leg.to.locationId);
  for (const id of leg.alsoRoutes ?? []) {
    let found: Boarding | undefined;
    for (const pattern of net.patterns) {
      if (pattern.routeId !== id || from === undefined || to === undefined) continue;
      const pos = pattern.stops.indexOf(from);
      const off = pattern.stops.indexOf(to, pos + 1);
      if (pos >= 0 && off > 0) found = { pattern, pos, off };
      if (found) break;
    }
    if (!found) return null;
    out.push(found);
  }
  return out;
}

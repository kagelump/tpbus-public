// What comes after the bus a trip takes, for a coach or another city's bus with a published timetable: the next departures at the boarding
// stop, and the day's last one. A rider who may miss the bus, or stays a little longer, sees what they still have. A line of times beside
// a live one must not repeat the same bus, and must not name a last one that is not sure (core/last-bus), so each says nothing when in
// doubt. The cities' own buses have none: their listed times are estimates past the first stop, and their live times say more. Pure.
import { departuresAt } from '../intercity-schedule';
import { lastListedAt, type Departure } from '../last-bus';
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
const MINUTE = 60_000;

/** A route a rider may take, and the position they board at. */
export interface Boarding {
  pattern: Pattern;
  pos: number;
}

/**
 * The departures of `rides` (each a way to make the same ride) after the bus shown, which comes at `shown` (epoch ms). Null when nothing
 * comes after it that day, or when one of the routes does not list its times.
 */
export function laterDepartures(rides: readonly Boarding[], shown: number): Later | null {
  const all: Departure[] = [];
  let sure = true;
  for (const { pattern, pos } of rides) {
    const t = pattern.timetable;
    if (!t?.tt.trips.length || t.tt.headways.length) return null;
    const listed = departuresAt(t.tt, t.seq[pos]!, shown);
    if (!listed.length) return null;
    all.push(...listed);
    if (runsLate(`${pattern.routeId}:${pattern.direction}`)) sure = false;
  }
  all.sort((a, b) => a.at - b.at);
  const near = all.reduce<Departure | null>((n, d) => (n && Math.abs(n.at - shown) <= Math.abs(d.at - shown) ? n : d), null);
  if (!near || Math.abs(near.at - shown) > SAME_BUS_MS) return null;
  // One time a minute: two coaches that leave together are one line's worth. Never one before the time shown.
  const after = Math.max(near.at, shown);
  const today = all.filter(d => d.day === near.day && d.at > after).map(d => d.at);
  const times = [...new Set(today.map(at => Math.floor(at / MINUTE) * MINUTE))].filter(at => at > after);
  const end = times.at(-1);
  if (end === undefined) return null;
  const last = sure && lastListedAt(all, today.at(-1)!) ? end : null;
  return { times: (last === null ? times : times.slice(0, -1)).slice(0, MAX_TIMES), last };
}

/** Every way to make a bus ride of a trip: its own route, and the others the rider may take (`alsoRoutes`). Null when one is not found. */
export function boardingsOf(net: TransitNetwork, leg: RideLeg): Boarding[] | null {
  if (leg.kind === 'rail') return null;
  const own = net.patterns.find(p => p.routeId === leg.routeId && p.direction === leg.direction);
  if (!own) return null;
  const out: Boarding[] = [{ pattern: own, pos: leg.boarding }];
  const from = net.indexOf.get(leg.from.locationId);
  const to = net.indexOf.get(leg.to.locationId);
  for (const id of leg.alsoRoutes ?? []) {
    let found: Boarding | undefined;
    for (const pattern of net.patterns) {
      if (pattern.routeId !== id || from === undefined || to === undefined) continue;
      const pos = pattern.stops.indexOf(from);
      if (pos >= 0 && pattern.stops.indexOf(to, pos + 1) > 0) found = { pattern, pos };
      if (found) break;
    }
    if (!found) return null;
    out.push(found);
  }
  return out;
}

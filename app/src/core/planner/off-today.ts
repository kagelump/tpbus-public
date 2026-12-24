// The city bus directions that the live feed says do not run today (今日未營運). The feed says it of nearly every resting route all day, also
// on a public holiday, for which the timetables say nothing: so a plan for later today, or a change later in a trip, leaves those buses out
// too. Rarely the mark is wrong: 246 bore it until its first bus left on 2026-12-25, 111 for two hours with a bus out on 2026-12-21. So it
// is asked for again with each plan after a while (the plan controller), and a bus with a live time is planned whatever it says. Pure.
import { FRESHNESS } from '../freshness';
import { taipeiDayNumber } from '../last-bus';
import type { Arrival, ArrivalsResult, Direction } from '../types';
import { patternKey } from '../intercity';
import type { TransitNetwork } from './network';
import type { Itinerary } from './router';
import { serviceDay, taipeiLocal } from './timing';

export interface OffToday {
  /** The service day they do not run on (whole Taipei days since 1970). */
  day: number;
  /** Route directions (core/intercity patternKey). */
  keys: ReadonlySet<string>;
}

/**
 * Both cities' feeds turn to the new day a little after 03:00: until then they speak of the day before (03:00 to 03:05 on Monday 2026-12-21
 * and Friday 2026-12-25). In between, a row may be of either.
 */
const TURNS_MIN = 3 * 60;
const TURNED_MIN = TURNS_MIN + 15;
/** The service day the feed speaks of at `now`; null while it turns. */
function feedDay(now: number): number | null {
  const { minute } = taipeiLocal(now);
  if (minute >= TURNS_MIN && minute < TURNED_MIN) return null;
  return taipeiDayNumber(now) - (minute < TURNS_MIN ? 1 : 0);
}
/** A Taipei or New Taipei city bus. */
export const cityBus = (routeId: string): boolean => /^(?:tpe|ntpc):/.test(routeId);
const RUNS: ReadonlySet<Arrival['status']> = new Set(['eta', 'not_departed', 'last_bus_gone']);

/** `was`, with what fresh answers of the cities' feeds read at `now` say. The same object when that is nothing new. */
export function learnOff(was: OffToday | null, res: Pick<ArrivalsResult, 'arrivals' | 'sourceUpdatedAt'>, now: number): OffToday | null {
  const day = feedDay(now);
  if (day === null) return was;
  const keys = new Set(was?.day === day ? was.keys : []);
  const before = was?.day === day ? [...keys].join() : '';
  for (const a of res.arrivals) {
    const clock = a.sourceUpdatedAt ?? res.sourceUpdatedAt;
    if (!cityBus(a.routeId) || a.tier === 'scheduled' || clock == null || Math.abs(now - clock) > FRESHNESS.planEtaMs) continue;
    const key = patternKey(a.routeId, a.direction);
    // `routeServedToday`: only this stop has no bus today.
    if (a.status === 'not_in_service' && !a.routeServedToday) keys.add(key);
    else if (a.status === 'not_in_service' || (RUNS.has(a.status) && !a.inferred)) keys.delete(key);
  }
  return [...keys].join() === before ? was : { day, keys };
}

/** The network with those directions marked as not running that day. Shares everything else. */
export function markOff(net: TransitNetwork, off: OffToday | null): TransitNetwork {
  if (!off?.keys.size) return net;
  return { ...net, patterns: net.patterns.map(p => (off.keys.has(patternKey(p.routeId, p.direction)) ? { ...p, offDay: off.day } : p)) };
}

/** The stops where the trips board a city bus today, to ask the feed about: `route direction` to stop. */
export function boardsToday(its: readonly Pick<Itinerary, 'legs'>[], now: number): Map<string, string> {
  const out = new Map<string, string>();
  const day = feedDay(now);
  for (const it of its)
    for (const l of it.legs)
      if (l.kind === 'bus' && l.wait !== 'live' && cityBus(l.routeId) && serviceDay(l.readyAt) === day)
        out.set(patternKey(l.routeId, l.direction), l.from.locationId);
  return out;
}

/** Whether one of the trips rides, or offers as doing the same, a bus that does not run today. */
export function ridesOff(its: readonly Pick<Itinerary, 'legs'>[], off: OffToday | null): boolean {
  const out = (routeId: string, dirs: readonly Direction[]) => dirs.some(d => off?.keys.has(patternKey(routeId, d)));
  return its.some(it =>
    it.legs.some(
      l =>
        l.kind === 'bus' &&
        l.wait !== 'live' &&
        serviceDay(l.readyAt) === off?.day &&
        (out(l.routeId, [l.direction]) || !!l.alsoRoutes?.some(id => out(id, [0, 1]))),
    ),
  );
}

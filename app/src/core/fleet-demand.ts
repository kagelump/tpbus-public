// What the map needs of live buses (Phase 2 step 2.2b, docs/architecture/migration-plan.md): today's rules from main.ts's startBuses,
// as one pure function that services/fleet's `setDemand` applies. Pure: no DOM, no map, no clock.
//
// The rules: an open route frame always shows its own buses. Otherwise, with live buses switched on, the map shows every bus in view
// (the default) or, with `?stopbuses`, only those approaching the open stop. A city is polled only when it has a feed and serves what
// is shown; a city whose index has no branch-id map yet (`routeIdByPath`) waits for the data refresh (`pending`).

import { missingPathSources, sourcesServing } from './routepaths';
import type { City, StaticIndex } from './types';

/** Which buses one View holds: a route's, those approaching a stop, or those in the visible map (its bounds are the map's to say). */
export type FleetScope = { kind: 'route'; routeId: string } | { kind: 'stop'; locationIds: string[] } | { kind: 'bbox' };

export interface FleetDemand {
  /** The View's identity: `route:<id>`, `stop:<place id>` or `fleet`; a new key makes a new View. */
  key: string;
  scope: FleetScope;
  /** The cities with a feed that serve what is shown (their models and road shapes load). */
  cities: City[];
  /** Of those, the ones whose buses can be placed now (polled). */
  ready: City[];
  /** Some city waits for a route data update before its buses can show. */
  pending: boolean;
  /** The open stop's boarding sides when the map shows every bus: the bus simulator runs only for the ones approaching it. */
  simulateFor: string[] | null;
}

export interface FleetDemandInput {
  index: Pick<StaticIndex, 'sources' | 'routeIdByPath' | 'visitsByLocation' | 'routes'>;
  /** The mounted route frame, or null on any other screen. */
  route: { routeId: string } | null;
  /** The open stop, or null. */
  place: { id: string; locationIds: string[] } | null;
  /** The ⋯ menu's live-buses switch. */
  showBuses: boolean;
  /** Every bus in view (the default), not just those approaching the open stop (`?stopbuses`). */
  allBuses: boolean;
  /** The cities that have a bus feed. */
  feeds: readonly string[];
}

/** What live buses should show now, or null when none should (the buses stop). */
export function fleetDemand(i: FleetDemandInput): FleetDemand | null {
  const { index } = i;
  const route = i.route && index.routes[i.route.routeId] ? i.route : null;
  const stop = i.place && !i.allBuses ? i.place : null;
  const wholeMap = i.showBuses && i.allBuses;
  if (!route && !wholeMap && !(i.showBuses && stop)) return null;

  const sources = index.sources ?? ['tpe'];
  const serving = wholeMap ? sources : route ? [route.routeId.split(':', 1)[0]] : stop ? sourcesServing(index, stop.locationIds) : [];
  const cities = sources.filter((s): s is City => i.feeds.includes(s) && serving.includes(s));
  const missing = new Set(missingPathSources(index));
  return {
    key: route ? `route:${route.routeId}` : stop ? `stop:${stop.id}` : 'fleet',
    scope: route ? { kind: 'route', routeId: route.routeId } : stop ? { kind: 'stop', locationIds: stop.locationIds } : { kind: 'bbox' },
    cities,
    ready: cities.filter(s => !missing.has(s)),
    pending: cities.some(s => missing.has(s)),
    simulateFor: stop === null && i.place && !route ? i.place.locationIds : null,
  };
}

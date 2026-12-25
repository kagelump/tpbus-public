// The demand reducer (step 4.6, docs/architecture/data-services.md#the-demand-reducer): what live data the page wants now, from app
// state, as pure functions the services apply. Pure: no DOM, no map, no clock.
//
// One function per need, and `liveDemand` for all of them at once (the table test reads it):
// - `fleetDemand`: which live buses the map shows (today's rules from startBuses, step 2.2b), with the GPS poll cadence of its purpose;
// - `stopEtaNeed`, `routeEtaNeed`: whether the open stop's and the open route's ETA watches poll or pause;
// - `journeyGps`: the city whose GPS the journey bar wants while riding with no bus named yet;
// - `stopEventNeed`: the A2 stop-event feed, wanted on the route view while a bus is near the selected stop.
// The screens still create and close their watches (a watch exists only while its screen is open), each trigger site asks for the need
// it triggers, and data/poller still pauses a hidden page itself; the services apply what these say.
//
// The fleet rules: an open route frame always shows its own buses. Otherwise, with live buses switched on, the map shows every bus in
// view (the default) or, with `?stopbuses`, only those approaching the open stop. A city is polled only when it has a feed and serves
// what is shown; a city whose index has no branch-id map yet (`routeIdByPath`) waits for the data refresh (`pending`).

import { isScheduledId } from './intercity';
import type { NextBusResult } from './prediction/contract';
import { missingPathSources, sourcesServing } from './routepaths';
import { wantsStopEvents } from './stop-events';
import type { City, StaticIndex } from './types';

/** Why a city's GPS is polled: the open route's buses, those approaching the open stop, every bus in view, or the journey bar's plate. */
export type GpsPurpose = 'route' | 'stop' | 'map' | 'journey';

/**
 * How often a city's GPS feed is polled, by purpose, until its snapshots show how often its buses report (core/feed-cadence
 * `GpsCadence`, which then polls at that rate, 15-30 s). 20 s is the report period measured in both cities (#293; data/busfeeds/poller
 * DEFAULT_PERIOD_MS, the load model's BUS_POLL_MS). Every purpose polls the same today; a purpose that needs less (a low-data mode)
 * changes its row here.
 */
export const GPS_POLL_MS: Readonly<Record<GpsPurpose, number>> = { route: 20_000, stop: 20_000, map: 20_000, journey: 20_000 };

/** The sheet progress above which a peeked stop sheet stops polling its arrivals (the drawer's peek detent starts here). */
export const STOP_PEEK_PAUSE = 0.72;

/** Which buses one View holds: a route's, those approaching a stop, or those in the visible map (its bounds are the map's to say). */
export type FleetScope = { kind: 'route'; routeId: string } | { kind: 'stop'; locationIds: string[] } | { kind: 'bbox' };

export interface FleetDemand {
  /** Why the buses are shown (a `bbox` scope is the whole `map`). */
  purpose: Exclude<GpsPurpose, 'journey'>;
  /** The GPS poll period of `purpose` (GPS_POLL_MS). */
  periodMs: number;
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
  const purpose = route ? 'route' : stop ? 'stop' : 'map';
  return {
    purpose,
    periodMs: GPS_POLL_MS[purpose],
    key: route ? `route:${route.routeId}` : stop ? `stop:${stop.id}` : 'fleet',
    scope: route ? { kind: 'route', routeId: route.routeId } : stop ? { kind: 'stop', locationIds: stop.locationIds } : { kind: 'bbox' },
    cities,
    ready: cities.filter(s => !missing.has(s)),
    pending: cities.some(s => missing.has(s)),
    simulateFor: stop === null && i.place && !route ? i.place.locationIds : null,
  };
}

/** Whether a watch polls (`live`), keeps its data without polling (`paused`), or is not wanted (`off`: its screen is not open). */
export type EtaNeed = 'off' | 'live' | 'paused';

/**
 * The open stop's arrivals: paused while its sheet is peeked behind the map. Not in the stop view, which has no peek: its open starts at
 * the bottom, and a pause there and resume mid-rise fetched the arrivals twice per open.
 */
export function stopEtaNeed(s: { stopOpen: boolean; mounted: string; sheetProgress: number }): EtaNeed {
  if (!s.stopOpen) return 'off';
  return s.sheetProgress > STOP_PEEK_PAUSE && s.mounted !== 'stop' ? 'paused' : 'live';
}

/**
 * The open route's arrivals: paused while offline (the connection's return polls at once), except where the timetable is on the phone
 * (outside Taipei and New Taipei): its times need no network.
 */
export function routeEtaNeed(s: { routeId: string | null; online: boolean }): EtaNeed {
  if (s.routeId === null) return 'off';
  return s.online || isScheduledId(s.routeId) ? 'live' : 'paused';
}

/** A city's GPS, polled for one purpose. */
export interface GpsNeed {
  city: City;
  purpose: GpsPurpose;
  periodMs: number;
}

/**
 * The journey bar's plate (core/journey-vehicle): the city the ride reminder names (`journeyCity`: riding with no bus named yet, never
 * while waiting at the stop), if it has a feed and its branch-id map; none before the index exists. services/fleet shares the map's poller when the map polls that city.
 */
export function journeyGps(s: {
  journeyCity: string | null;
  feeds: readonly string[];
  /** Null or undefined until the stop data has loaded: nothing is wanted before then (loading starts the journey's poll). */
  index: Pick<StaticIndex, 'sources' | 'routeIdByPath'> | null | undefined;
}): GpsNeed | null {
  const city = s.journeyCity;
  if (!city || !s.index || !s.feeds.includes(city) || missingPathSources(s.index).includes(city)) return null;
  return { city: city as City, purpose: 'journey', periodMs: GPS_POLL_MS.journey };
}

/**
 * The A2 stop-event feed (it can only take a departed bus out of the next-bus pick): on the route view, with the fleet on the current
 * index, the route's city's feed is wanted while a bus is near the selected stop (core/stop-events `wantsStopEvents`: within
 * `A2_NEAR_STOPS` stops), never while riding (the ride follows its own bus). `city` null stops it at once; `on` false lets it hold a minute.
 */
export function stopEventNeed(s: {
  /** The route view's frame, when it is mounted and the fleet is ready; else null. */
  route: { routeId: string } | null;
  riding: boolean;
  /** The next-bus pick to the selected stop. */
  next: Pick<NextBusResult, 'candidates' | 'held'> | null | undefined;
}): { city: City | null; on: boolean } {
  if (!s.route) return { city: null, on: false };
  return { city: s.route.routeId.split(':', 1)[0] as City, on: !s.riding && wantsStopEvents(s.next) };
}

/** What the page's live data depends on, for `liveDemand`. `route` is the mounted route frame (null on any other screen). */
export interface LiveState extends FleetDemandInput {
  /** The mounted screen (shell/router's ScreenKind). */
  mounted: string;
  /** The drawer's progress (1 peeked, 0 half, -1 full). */
  sheetProgress: number;
  online: boolean;
  /** The city the ride reminder wants GPS for, or null. */
  journeyCity: string | null;
  riding: boolean;
  /** The fleet has a predictor on the current index. */
  fleetReady: boolean;
  /** The next-bus pick to the route view's selected stop. */
  next: Pick<NextBusResult, 'candidates' | 'held'> | null;
}

export interface LiveDemand {
  eta: { stop: EtaNeed; route: EtaNeed };
  fleet: FleetDemand | null;
  journey: GpsNeed | null;
  stopEvents: { city: City | null; on: boolean };
}

/** Every live need at once: what the page polls in this state. */
export function liveDemand(s: LiveState): LiveDemand {
  return {
    eta: {
      stop: stopEtaNeed({ stopOpen: !!s.place, mounted: s.mounted, sheetProgress: s.sheetProgress }),
      route: routeEtaNeed({ routeId: s.route?.routeId ?? null, online: s.online }),
    },
    fleet: fleetDemand(s),
    journey: journeyGps(s),
    stopEvents: stopEventNeed({ route: s.fleetReady ? s.route : null, riding: s.riding, next: s.next }),
  };
}

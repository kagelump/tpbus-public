// Service alerts (the cities' GetBusAlertList feeds, data/alert-feed.ts): which notices apply to a boarding place or a route right now.
//
// An alert names route-specific stops (GetStop ids: one route's visit at one kerb) and/or whole routes. So a stop alert says both where
// and which routes; a route alert covers every visit of that route (in one direction when the source says which). Ids are namespaced, so
// a Taipei stop never matches a New Taipei one by number. Only alerts inside their validity window are shown: the feed lists upcoming
// and some lapsed notices too. Pure: no DOM, no network.
import type { Direction, Id, RouteVisit } from './types';

export interface ServiceAlert {
  /** The merge key: the source AlertID and title (both cities publish a cross-boundary alert under one id, each with its own stops). */
  key: string;
  sourceId: string;
  /** The source's short text, Chinese. */
  title: string;
  /** English title, only when the source gives one. */
  titleEn?: string;
  /** A longer source text, only when it differs from the title. */
  description?: string;
  descriptionEn?: string;
  /** Validity window, epoch ms; null is open-ended. */
  start: number | null;
  end: number | null;
  /** Route-specific stop ids (`ns:S…`). */
  stopIds: Id[];
  /** Whole routes (`ns:R…`); `direction` null is both directions. */
  routes: { routeId: Id; direction: Direction | null }[];
}

/** The source writes end times to the minute (`23:59`): the alert holds through that minute. */
const END_GRACE_MS = 60_000;

export const isActive = (a: Pick<ServiceAlert, 'start' | 'end'>, now: number): boolean =>
  (a.start === null || a.start <= now) && (a.end === null || now < a.end + END_GRACE_MS);

/** Both cities' alerts as one list: one alert per key, its stops and routes the union of every city's copy. */
export function mergeAlerts(lists: readonly (readonly ServiceAlert[])[]): ServiceAlert[] {
  const byKey = new Map<string, ServiceAlert>();
  for (const list of lists)
    for (const a of list) {
      const had = byKey.get(a.key);
      if (!had) {
        byKey.set(a.key, { ...a, stopIds: [...a.stopIds], routes: [...a.routes] });
        continue;
      }
      const stops = new Set(had.stopIds);
      for (const s of a.stopIds) if (!stops.has(s)) had.stopIds.push(s);
      const routes = new Set(had.routes.map(r => `${r.routeId}|${r.direction}`));
      for (const r of a.routes) if (!routes.has(`${r.routeId}|${r.direction}`)) had.routes.push(r);
      // Copies should agree on the window; if not, the widest one, so neither city's notice is hidden early.
      had.start = had.start === null || a.start === null ? null : Math.min(had.start, a.start);
      had.end = had.end === null || a.end === null ? null : Math.max(had.end, a.end);
      had.titleEn ??= a.titleEn;
      had.description ??= a.description;
      had.descriptionEn ??= a.descriptionEn;
    }
  return [...byKey.values()];
}

/** Alerts indexed by the stop and route ids they name. */
export interface AlertBook {
  readonly alerts: readonly ServiceAlert[];
  readonly byStop: ReadonlyMap<Id, readonly ServiceAlert[]>;
  readonly byRoute: ReadonlyMap<Id, readonly ServiceAlert[]>;
}
export const EMPTY_ALERT_BOOK: AlertBook = { alerts: [], byStop: new Map(), byRoute: new Map() };

export function alertBook(alerts: readonly ServiceAlert[]): AlertBook {
  const byStop = new Map<Id, ServiceAlert[]>(),
    byRoute = new Map<Id, ServiceAlert[]>();
  const add = (m: Map<Id, ServiceAlert[]>, id: Id, a: ServiceAlert) => {
    const l = m.get(id);
    if (!l) m.set(id, [a]);
    else if (l[l.length - 1] !== a) l.push(a);
  };
  for (const a of alerts) {
    for (const s of a.stopIds) add(byStop, s, a);
    for (const r of a.routes) add(byRoute, r.routeId, a);
  }
  return { alerts, byStop, byRoute };
}

/** Whether an alert covers one visit (a route's stop in one direction). */
export const coversVisit = (a: ServiceAlert, v: Pick<RouteVisit, 'routeId' | 'stopId' | 'direction'>): boolean =>
  a.stopIds.includes(v.stopId) || a.routes.some(r => r.routeId === v.routeId && (r.direction === null || r.direction === v.direction));

/** Newest first (by start), then by source id, so the order is stable between refreshes. */
const order = (a: ServiceAlert, b: ServiceAlert) => (b.start ?? 0) - (a.start ?? 0) || a.sourceId.localeCompare(b.sourceId);
/** Two alerts with the same text read as one notice: grouped under the first (newest), the rest's reach added to it by the caller. */
const byText = (list: ServiceAlert[]): ServiceAlert[][] => {
  const groups = new Map<string, ServiceAlert[]>();
  for (const a of list) {
    const g = groups.get(a.title);
    if (g) g.push(a);
    else groups.set(a.title, [a]);
  }
  return [...groups.values()];
};

/** One alert at a boarding place, with the routes there it touches. */
export interface PlacedAlert {
  alert: ServiceAlert;
  routeIds: Id[];
}
export interface LocationAlerts {
  alerts: PlacedAlert[];
  /** The visits an active alert covers, as `routeId|stopId` (an arrival card's route and stop). */
  visits: ReadonlySet<string>;
}
export const NO_LOCATION_ALERTS: LocationAlerts = { alerts: [], visits: new Set() };

/** The active alerts at a boarding place, given the route visits there (`index.visitsByLocation[id]`). */
export function alertsAtLocation(book: AlertBook, visits: readonly RouteVisit[] | undefined, now: number): LocationAlerts {
  if (!visits?.length || !book.alerts.length) return NO_LOCATION_ALERTS;
  const routesOf = new Map<ServiceAlert, Id[]>(),
    covered = new Set<string>();
  for (const v of visits) {
    const candidates = [...(book.byStop.get(v.stopId) ?? []), ...(book.byRoute.get(v.routeId) ?? [])];
    for (const a of candidates) {
      if (!isActive(a, now) || !coversVisit(a, v)) continue;
      covered.add(`${v.routeId}|${v.stopId}`);
      const routes = routesOf.get(a) ?? [];
      if (!routes.includes(v.routeId)) routes.push(v.routeId);
      routesOf.set(a, routes);
    }
  }
  if (!routesOf.size) return NO_LOCATION_ALERTS;
  const alerts = byText([...routesOf.keys()].sort(order)).map(group => ({
    alert: group[0]!,
    routeIds: [...new Set(group.flatMap(a => routesOf.get(a)!))],
  }));
  return { alerts, visits: covered };
}

/** One alert on a route's direction: the whole route, or some of its stops. */
export interface RouteAlert {
  alert: ServiceAlert;
  wholeRoute: boolean;
  /** How many of this direction's stops it names (0 for a whole-route notice). */
  stopCount: number;
}
export interface RouteAlerts {
  alerts: RouteAlert[];
  /** Stop ids of this direction a stop alert names. */
  stops: ReadonlySet<Id>;
}
export const NO_ROUTE_ALERTS: RouteAlerts = { alerts: [], stops: new Set() };

/** The active alerts on one direction of a route, given that direction's stop ids in order. */
export function alertsOnRoute(book: AlertBook, routeId: Id, direction: Direction, stopIds: readonly Id[], now: number): RouteAlerts {
  if (!book.alerts.length) return NO_ROUTE_ALERTS;
  const found = new Map<ServiceAlert, boolean>(),
    stops = new Set<Id>(),
    named = new Map<ServiceAlert, Set<Id>>();
  for (const a of book.byRoute.get(routeId) ?? [])
    if (isActive(a, now) && a.routes.some(r => r.routeId === routeId && (r.direction === null || r.direction === direction)))
      found.set(a, true);
  for (const s of stopIds)
    for (const a of book.byStop.get(s) ?? []) {
      if (!isActive(a, now)) continue;
      stops.add(s);
      if (!found.has(a)) found.set(a, false);
      const n = named.get(a) ?? new Set<Id>();
      named.set(a, n.add(s));
    }
  if (!found.size) return NO_ROUTE_ALERTS;
  // A whole-route notice first: it says more about this ride than a closed stop somewhere along it.
  const groups = byText([...found.keys()].sort((a, b) => Number(found.get(b)) - Number(found.get(a)) || order(a, b)));
  const alerts = groups.map(group => {
    const wholeRoute = group.some(a => found.get(a));
    const stopCount = wholeRoute ? 0 : new Set(group.flatMap(a => [...(named.get(a) ?? [])])).size;
    return { alert: group[0]!, wholeRoute, stopCount };
  });
  return { alerts, stops };
}

// The web map's drawing of the route channels (step 3.4h): pure conversions from presentation/scene-channels.ts' route channel and
// callouts to what MapAdapter writes to its GL JS route sources, its stop layer's route context and its DOM pills. The policy (which
// stretches are drawn and how certain they are, which stops are the context, selected, terminals or loop markers, which stop gets a
// pill) is the channels' (presentation/context-channels.ts `routeChannels`, `callouts`), as the native host draws it; this file only
// turns them into the feature properties the `rt-*` layers and the tap handler read (core/route-map.ts names them).
import type { Direction } from '../core/types';
import type { RouteChannel } from '../presentation/scene-channels';
import { routeStopKey, routeStopTap, type RouteStopTap } from '../presentation/tap-policy';
import type { MapCallout, RouteGeometry, StopPresentation } from '../renderer-api';

type Point = [number, number];
type Lines = GeoJSON.FeatureCollection<GeoJSON.LineString>;

/** A route pill: the stop it names (and the occurrence a tap on it opens), its role, where it stands, and whether its stop is square. */
export interface RoutePill {
  occurrence: number;
  locationId: string;
  name: string;
  role: 'context' | 'selected';
  /** The stop's direction (the pill's colour). */
  direction: Direction;
  lngLat: Point;
  /** The stop is a circular route's shared end (its dot is square). */
  sharedEnd: boolean;
}

/** What the web map draws for the route. */
export interface RouteDraw {
  /** Solid stretches (`route`), dashed ones (`route-approx`) and every stretch's casing in route order (`route-casing`; the layer leaves out branches). */
  line: Lines;
  approx: Lines;
  casing: Lines;
  /** One marker per stop (`route-stops`). */
  stops: GeoJSON.FeatureCollection<GeoJSON.Point>;
  /** The context pill (when it is not the selected stop) and the selected stop's pill, in that order. */
  pills: RoutePill[];
  /** The stop layer's route context: the route's locations, its terminals' and the pills' (their own dots and names give way). */
  stopContext: { route: Set<string>; routeTerminals: Set<string>; pillLids: Set<string> };
  /** Whether any stretch is drawn. */
  drawable: boolean;
  /** Whether any stretch is approximate. */
  approximate: boolean;
}

const keyOf = (s: StopPresentation) =>
  s.routeOccurrence ? routeStopKey(s.routeOccurrence.direction, s.routeOccurrence.occurrence, s.locationId) : '';

function lineFeature(route: RouteChannel, r: RouteGeometry): GeoJSON.Feature<GeoJSON.LineString> {
  const op = r.opacity ?? 1;
  return {
    type: 'Feature',
    properties: {
      dir: r.direction,
      op,
      approx: r.approximate ? 1 : 0,
      before: op < 1 ? 1 : 0, // passed stretches before your stop are the only ones drawn fainter
      branch: route.branches.has(r.id) ? 1 : 0,
      ...(r.shape ? { shapeKey: r.shape.key, shapeToken: r.shape.token, shapeFrom: r.shape.fromVertex, shapeTo: r.shape.toVertex } : {}),
    },
    geometry: { type: 'LineString', coordinates: r.points.map(p => [p[0], p[1]]) },
  };
}

/** The route's lines as the `route`, `route-approx` and `route-casing` sources. */
export function routeLineFeatures(route: RouteChannel): { line: Lines; approx: Lines; casing: Lines } {
  const line: Lines = { type: 'FeatureCollection', features: [] },
    approx: Lines = { type: 'FeatureCollection', features: [] },
    casing: Lines = { type: 'FeatureCollection', features: [] };
  const byId = new Map<string, GeoJSON.Feature<GeoJSON.LineString>>();
  for (const r of route.routes) {
    const f = lineFeature(route, r);
    byId.set(r.id, f);
    (r.approximate ? approx : line).features.push(f);
  }
  for (const id of route.routeOrder) {
    const f = byId.get(id);
    if (f) casing.features.push(f);
  }
  return { line, approx, casing };
}

/** The route's stops as the `route-stops` source: a loop marker carries its direction as `ldir`. */
export function routeStopFeatures(route: RouteChannel): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features = route.stops.flatMap((s): GeoJSON.Feature<GeoJSON.Point>[] => {
    const occ = s.routeOccurrence;
    if (!occ) return [];
    const key = keyOf(s),
      geometry: GeoJSON.Point = { type: 'Point', coordinates: [s.coordinate[0], s.coordinate[1]] };
    const head = { dir: occ.direction as Direction };
    const properties = route.loops.has(key)
      ? { ...head, ldir: occ.direction, loc: s.locationId, occ: occ.occurrence, name: s.label, terminal: 0, loop: 0, ctx: 0, sel: 0 }
      : {
          ...head,
          loc: s.locationId,
          occ: occ.occurrence,
          name: s.label,
          terminal: route.terminals.has(key) ? 1 : 0,
          loop: route.sharedEnds.has(key) ? 1 : 0,
          ctx: occ.isContext ? 1 : 0,
          sel: occ.isSelected ? 1 : 0,
          ...(occ.isRideDestination ? { rideDestination: 1 } : {}),
        };
    return [{ type: 'Feature', properties, geometry }];
  });
  return { type: 'FeatureCollection', features };
}

/**
 * The route's pills: the context stop's (GL only: the native map names it with a label), unless it is also the selected stop, and the
 * selected stop's, from its `selectedStop` callout (the ride destination's callout is the native map's). Each opens the occurrence its
 * pill stands for (`pillOccurrences`).
 */
export function routePills(route: RouteChannel, callouts: readonly MapCallout[]): RoutePill[] {
  const pills: RoutePill[] = [];
  const pill = (s: StopPresentation, role: RoutePill['role'], name: string, at: number | null): RoutePill => ({
    occurrence: at ?? s.routeOccurrence!.occurrence,
    locationId: s.locationId,
    name,
    role,
    direction: s.routeOccurrence!.direction,
    lngLat: [s.coordinate[0], s.coordinate[1]],
    sharedEnd: route.sharedEnds.has(keyOf(s)),
  });
  const context = route.stops.find(s => s.routeOccurrence?.isContext && !s.routeOccurrence.isSelected);
  if (context) pills.push(pill(context, 'context', context.label, route.pillOccurrences.context));
  for (const c of callouts) {
    const t = c.target;
    if (c.kind !== 'selectedStop' || t?.kind !== 'routeStop') continue;
    const s = route.stops.find(st => keyOf(st) === routeStopKey(t.direction, t.occurrence, t.locationId));
    if (s?.routeOccurrence?.isSelected) pills.push(pill(s, 'selected', c.text, route.pillOccurrences.selected));
  }
  return pills;
}

/**
 * What a tap on a `route-stops` feature opens. The feature's own `ldir` decides first: GL updates a source after the write, so a tap
 * just after a direction switch can hit a feature of the route drawn before, which the current channel's loop set does not describe.
 * A feature without it falls back to the loop set (presentation/tap-policy.ts).
 */
export function routeStopHitTap(
  p: { dir?: unknown; ldir?: unknown; occ?: unknown; loc?: unknown },
  loops: ReadonlySet<string>,
): RouteStopTap {
  const occurrence = Number(p.occ),
    locationId = String(p.loc);
  if (p.ldir === 0 || p.ldir === 1) return { kind: 'loop', direction: p.ldir, occurrence };
  return routeStopTap(loops, { direction: Number(p.dir) === 1 ? 1 : 0, occurrence, locationId });
}

/** Everything the web map draws for the route, from the route channel and the callouts. */
export function routeDraw(route: RouteChannel, callouts: readonly MapCallout[]): RouteDraw {
  const pills = routePills(route, callouts);
  return {
    ...routeLineFeatures(route),
    stops: routeStopFeatures(route),
    pills,
    stopContext: {
      route: new Set(route.stops.map(s => s.locationId)),
      routeTerminals: new Set(route.stops.filter(s => route.terminals.has(keyOf(s))).map(s => s.locationId)),
      pillLids: new Set(pills.map(p => p.locationId)),
    },
    drawable: route.routes.length > 0,
    approximate: route.approximate,
  };
}

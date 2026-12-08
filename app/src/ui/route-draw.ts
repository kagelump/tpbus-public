// The web map's drawing of the route channels (step 3.4h): pure conversions from presentation/scene-channels.ts' route channel and
// callouts to what MapAdapter writes to its GL JS route sources, its stop layer's route context and its DOM pills and dots. The policy
// (which stretches are drawn and how certain they are, which stops are the context, selected, terminals or loop markers, which stops get
// a pill and which occurrence it opens, which hidden focus stops absorb a tap) is the channels' (presentation/context-channels.ts
// `routeChannels`, `callouts`, `hiddenFocusStops`), as the native host draws it (step 3.4i); this file only turns them into the feature
// properties the `rt-*` layers and the tap handler read (core/route-map.ts names them).
import type { Direction } from '../core/types';
import type { RouteChannel } from '../presentation/scene-channels';
import { routeStopKey, routeStopTap, type RouteStopTap } from '../presentation/tap-policy';
import type { MapCallout, RouteGeometry, StopPresentation } from '../renderer-api';

type Point = [number, number];
type Lines = GeoJSON.FeatureCollection<GeoJSON.LineString>;

/**
 * A route pill: a `selectedStop` callout (the selected stop's or the ride destination's), the occurrence a tap on it opens, where it
 * stands, and whether its stop is square.
 */
export interface RoutePill {
  occurrence: number;
  locationId: string;
  name: string;
  role: 'selected' | 'destination';
  lngLat: Point;
  /** The stop is a circular route's shared end (its dot is square). */
  sharedEnd: boolean;
}

/** The context or selected stop's dot, drawn over the bus canvas (the selected look when the stop is both). */
export interface RouteDot {
  locationId: string;
  role: 'context' | 'selected';
  /** The stop's direction (the context dot's colour). */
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
  /** The context and selected stops' dots. */
  dots: RouteDot[];
  /** The stop layer's route context: the route's locations and its terminals'. */
  stopContext: { route: Set<string>; routeTerminals: Set<string> };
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
 * The route's pills: one per `selectedStop` callout, the selected stop's and the ride destination's, as the native map draws them (step
 * 3.4i: the context stop has a dot and no pill). Each opens the occurrence its callout names (`callouts`: the selected or ride-destination
 * visit, which for a stop visited twice need not be its marker's). With the focus hidden the callouts keep only the ride destination's.
 * `routeStops`: the route stops channel.
 */
export function routePills(
  route: RouteChannel,
  callouts: readonly MapCallout[],
  routeStops: readonly StopPresentation[] = route.stops,
): RoutePill[] {
  const pills: RoutePill[] = [];
  for (const c of callouts) {
    const t = c.target;
    if (c.kind !== 'selectedStop' || t?.kind !== 'routeStop') continue;
    // Its marker among the route stops as drawn (`routeStops`; with the focus hidden, a selected destination is a destination only): the
    // pilled marker of that location in that direction (one per location; a loop marker is never pilled).
    const s = routeStops.find(
      st =>
        st.locationId === t.locationId &&
        st.routeOccurrence?.direction === t.direction &&
        (st.routeOccurrence.isSelected || st.routeOccurrence.isRideDestination),
    );
    if (!s) continue;
    const key = keyOf(s);
    pills.push({
      occurrence: t.occurrence,
      locationId: t.locationId,
      name: c.text,
      role: s.routeOccurrence?.isSelected ? 'selected' : 'destination',
      lngLat: [c.anchor[0], c.anchor[1]],
      sharedEnd: route.sharedEnds.has(key),
    });
  }
  return pills;
}

/** The context and selected stops' dots over the bus canvas: one per marker, in route order. */
export function routeDots(route: RouteChannel): RouteDot[] {
  return route.stops.flatMap((s): RouteDot[] => {
    const occ = s.routeOccurrence;
    if (!occ || !(occ.isContext || occ.isSelected)) return [];
    return [
      {
        locationId: s.locationId,
        role: occ.isSelected ? 'selected' : 'context',
        direction: occ.direction,
        lngLat: [s.coordinate[0], s.coordinate[1]],
        sharedEnd: route.sharedEnds.has(keyOf(s)),
      },
    ];
  });
}

/**
 * The stops whose names the stop layer leaves to the route: the pills' (they name them), and the hidden focus stops' (shown again with
 * the focus). The context stop is named by the stop layer, as on the native map.
 */
export function routeNamedLids(pills: readonly RoutePill[], hiddenFocus: readonly StopPresentation[]): Set<string> {
  return new Set([...pills.map(p => p.locationId), ...hiddenFocus.map(s => s.locationId)]);
}

/** The keys (`routeStopKey`) of the hidden focus stops, whose hit areas absorb a tap (presentation/tap-policy.ts). */
export function hiddenFocusKeys(hiddenFocus: readonly StopPresentation[]): Set<string> {
  return new Set(hiddenFocus.map(keyOf));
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

/** Everything the web map draws for the route itself, from the route channel (its pills come from the callouts: `routePills`). */
export function routeDraw(route: RouteChannel): RouteDraw {
  return {
    ...routeLineFeatures(route),
    stops: routeStopFeatures(route),
    dots: routeDots(route),
    stopContext: {
      route: new Set(route.stops.map(s => s.locationId)),
      routeTerminals: new Set(route.stops.filter(s => route.terminals.has(keyOf(s))).map(s => s.locationId)),
    },
    drawable: route.routes.length > 0,
    approximate: route.approximate,
  };
}

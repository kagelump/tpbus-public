// Pure route-map model.
// Route lines use a matching road shape when available and otherwise join the located stops.
// Everything here is renderer-agnostic so the segment split, dashed-approximation choice, marker identity
// and camera framing can be unit-tested without MapLibre or the DOM.
import { isPassBy } from './pass-by';
import { CAMERA_MS } from './spring';
import type { Direction, Id, RouteVisit, StopLocation } from './types';
import { fitStopCamera } from './fit';
import { distM } from './geo';
import { occurrenceAfterContext } from './route-sync';
import { decodePattern, hashIds, routeShapeToken, type EncodedPattern } from './geometry/roadshapes';

export const ROUTE_DIRECTION_COLOURS: readonly [string, string] = ['#146d50', '#2f5f9e'];
export const ROUTE_SELECTION_COLOUR = '#c7703a';
/** The selection colour darkened to carry white text at >= 4.5:1 (WCAG AA): the selected stop's name pill on the map. */
export const ROUTE_SELECTION_INK = '#ad5f2c';
export const ROUTE_PASSED_OPACITY = 0.45;
/** A consecutive stop pair longer than this is much more likely to be a bad straight line than a short one. */
export const ROUTE_APPROX_GAP_M = 1200;
export const ROUTE_LONG_EXTENT_M = 25_000;
export const ROUTE_LONG_PREFIX_STOPS = 12;
export const ROUTE_FIT_MAX_ZOOM = 16.5;
/**
 * The lowest zoom a route frame may take. A frame's zoom comes from its own stops' extent (`fitRouteCamera`), whatever kind of route it
 * is, so this is only a hard floor on the base map: at it a phone's map band shows well over the island's length (Taipei to Kenting is
 * about 380 km), so a route in the data always fits above it.
 */
export const ROUTE_FIT_MIN_ZOOM = 5;
/** Room around framed stops that include a terminus, for its marker and name (px): the name sits above or beside its marker. */
const ROUTE_FIT_MARGIN_TOP_PX = 28,
  ROUTE_FIT_MARGIN_PX = 16;
export const ROUTE_FIT_DURATION_MS: number = CAMERA_MS.standard;
export const ROUTE_SELECTED_ZOOM_FLOOR = 15.5;
export const ROUTE_SELECTED_VISIBLE_MARGIN_PX = 48;
/** Visual space the selected/context map pill occupies above its anchor point (26 px pill + 16 px offset + gap). */
export const ROUTE_FOCUS_PILL_SPACE_PX = 46;
/** Visual space the selected/context marker circle occupies below its anchor point (halo radius + gap). */
export const ROUTE_FOCUS_MARKER_SPACE_PX = 20;
/** Minimum horizontal room for a legible focus pill (max-width 180 with breathing room). */
export const ROUTE_FOCUS_MIN_WIDTH_PX = 120;
export const ROUTE_MIN_USABLE_BAND_PX = 96;
export const ROUTE_MIN_SINGLE_FIT_BAND_PX = 24;
export const ROUTE_CONTEXT_BEFORE = 3;
export const ROUTE_CONTEXT_AFTER = 5;
export const ROUTE_CONTEXT_BEFORE_COMPACT = 2;
export const ROUTE_CONTEXT_AFTER_COMPACT = 4;

const M_PER_DEG = 111195;
const RAD = Math.PI / 180;

/** A located stop occurrence on the active direction. The occurrence is the source sequence index, not the location id. */
export interface RouteMapStop {
  occurrence: number;
  stopId: string;
  locationId: Id;
  location: StopLocation;
  name: string;
  /** First/last located stop buses serve on the direction: the only ordinary markers kept below zoom 13. */
  terminal: boolean;
  synthetic: boolean;
  duplicateSequence: boolean;
  /** A point the bus only drives past (core/pass-by), by its source name: the line runs through it, with no marker. */
  passBy: boolean;
}

export interface RouteMapStopPair {
  from: RouteMapStop;
  to: RouteMapStop;
  distanceM: number;
  approximate: boolean;
  branchUncertain: boolean;
  /** Located sequence occurrences skipped between the pair because their coordinates were unavailable. */
  skippedOccurrences: number;
  beforeContext: boolean;
  opacity: number;
}

export interface RouteMapLabel {
  occurrence: number;
  locationId: Id;
  name: string;
  role: 'context' | 'selected';
}

type RouteMapVisit = Pick<RouteVisit, 'stopId' | 'name'> & { locationId: Id | null; duplicateSequence?: boolean };

export interface RouteMapInput {
  sequence: readonly RouteMapVisit[] | null | undefined;
  locations: Record<Id, StopLocation>;
  direction: Direction;
  /** Exact displayed occurrence for the user's stop, or null. */
  contextOccurrence?: number | null;
  /** Exact source stop id when the entry supplied one; used to reject a stale occurrence. */
  contextStopId?: string | null;
  selectedOccurrence?: number | null;
  rideDestinationOccurrence?: number;
  /** Variant names are available but their stop sequences are not. */
  sequenceMayMixBranches?: boolean;
  roadPattern?: EncodedPattern;
  /** The bundle key of `roadPattern` ("routeId:direction"): road stretches then carry a shape reference a renderer can resolve itself. */
  roadPatternKey?: string;
  /** The loop after the last stop (RouteDirectionDetail.loop): `sequence` is the loop direction's whole sequence (its road shape is
   *  checked against it), whose first `count` stops are the loop and whose stop `count` is where it rejoins. */
  loop?: {
    direction: Direction;
    sequence: readonly RouteMapVisit[];
    count: number;
    roadPattern?: EncodedPattern;
    roadPatternKey?: string;
  } | null;
}

export interface RouteMapFeatures {
  casing: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  line: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  approx: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  stops: GeoJSON.FeatureCollection<GeoJSON.Point>;
  labels: RouteMapLabel[];
  pairs: RouteMapStopPair[];
  hasApproximateGeometry: boolean;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const emptyLines = (): GeoJSON.FeatureCollection<GeoJSON.LineString> => ({ type: 'FeatureCollection', features: [] });

/** Located visits only. Missing/invalid coordinates are omitted from markers, segments and camera bounds. */
export function routeMapStops(sequence: readonly RouteMapVisit[] | null | undefined, locations: Record<Id, StopLocation>): RouteMapStop[] {
  const out: RouteMapStop[] = [];
  (sequence ?? []).forEach((visit, occurrence) => {
    const locationId = typeof visit?.locationId === 'string' ? visit.locationId : '';
    const location = locationId ? locations[locationId] : undefined;
    if (!location || !finite(location.lat) || !finite(location.lon)) return;
    out.push({
      occurrence,
      stopId: typeof visit.stopId === 'string' ? visit.stopId : '',
      locationId: location.id ?? locationId,
      location,
      name: (typeof visit.name === 'string' && visit.name.trim()) || location.name,
      terminal: false,
      synthetic: location.synthetic === true,
      duplicateSequence: visit.duplicateSequence === true,
      passBy: isPassBy(location),
    });
  });
  const served = out.filter(s => !s.passBy);
  if (served.length) {
    served[0]!.terminal = true;
    served[served.length - 1]!.terminal = true;
  }
  return out;
}

/** Exact context occurrence only. A stale/mismatched source stop id never gets the passed look or a context pill. */
export function verifiedContextOccurrence(
  stops: readonly RouteMapStop[],
  occurrence: number | null | undefined,
  stopId?: string | null,
): number | null {
  if (!Number.isInteger(occurrence) || occurrence === null || occurrence === undefined) return null;
  const hit = stops.find(s => s.occurrence === occurrence);
  if (!hit) return null;
  if (stopId !== undefined && stopId !== null && stopId !== '' && hit.stopId !== stopId) return null;
  return hit.occurrence;
}

function metres(a: RouteMapStop, b: RouteMapStop): number {
  const lat = ((a.location.lat + b.location.lat) / 2) * RAD;
  const east = (b.location.lon - a.location.lon) * M_PER_DEG * Math.cos(lat);
  const north = (b.location.lat - a.location.lat) * M_PER_DEG;
  return Math.hypot(east, north);
}

/**
 * Adjacent located-stop pairs. A pair is approximate when it is longer than 1.2 km or either end came from a
 * synthetic location. Only a verified context occurrence makes the preceding pairs 45% opaque.
 */
export function routeMapPairs(
  stops: readonly RouteMapStop[],
  contextOccurrence: number | null | undefined = null,
  stopId?: string | null,
  sequenceMayMixBranches = false,
): RouteMapStopPair[] {
  const context = verifiedContextOccurrence(stops, contextOccurrence, stopId);
  const contextIndex = context === null ? -1 : stops.findIndex(s => s.occurrence === context);
  const pairs: RouteMapStopPair[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const from = stops[i]!,
      to = stops[i + 1]!;
    const distanceM = metres(from, to);
    const skippedOccurrences = Math.max(0, to.occurrence - from.occurrence - 1);
    const beforeContext = contextIndex >= 0 && i < contextIndex;
    const branchUncertain = sequenceMayMixBranches || from.duplicateSequence || to.duplicateSequence;
    pairs.push({
      from,
      to,
      distanceM,
      skippedOccurrences,
      branchUncertain,
      // Missing coordinates or uncertain branch order must not look like a continuous sequence.
      approximate: branchUncertain || distanceM > ROUTE_APPROX_GAP_M || from.synthetic || to.synthetic || skippedOccurrences > 0,
      beforeContext,
      opacity: beforeContext ? ROUTE_PASSED_OPACITY : 1,
    });
  }
  return pairs;
}

function routeRoadGeometry(pattern: EncodedPattern | undefined, sequence: RouteMapInput['sequence'], key?: string) {
  if (!pattern || !sequence || pattern.s.length !== sequence.length || pattern.p.length < 4 || pattern.p.length % 2 !== 0) return null;
  if (pattern.h !== hashIds(sequence.map(visit => visit.locationId ?? ''))) return null;
  const { pts, stopIdx } = decodePattern(pattern);
  if (
    !pts.every(({ lat, lon }) => finite(lat) && finite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) ||
    !stopIdx.every((vertex, i) => Number.isInteger(vertex) && vertex >= (stopIdx[i - 1] ?? 0) && vertex < pts.length)
  )
    return null;
  return {
    coordinates: pts.map(({ lon, lat }): [number, number] => [lon, lat]),
    stopIdx,
    shape: key ? { key, token: routeShapeToken(pattern) } : null,
  };
}

/** A road stretch's shape reference, as flat line properties (a GeoJSON source keeps scalars only): `RouteShapeRef` (contract §17). */
const shapeProps = (shape: { key: string; token: string } | null | undefined, from: number, to: number): Record<string, string | number> =>
  shape ? { shapeKey: shape.key, shapeToken: shape.token, shapeFrom: from, shapeTo: to } : {};

const lineFeature = (
  pair: RouteMapStopPair,
  direction: Direction,
  road: [number, number][] | null,
  shape: Record<string, string | number> = {},
): GeoJSON.Feature<GeoJSON.LineString> => ({
  type: 'Feature',
  properties: {
    dir: direction,
    op: pair.opacity,
    approx: pair.approximate ? 1 : 0,
    before: pair.beforeContext ? 1 : 0,
    branch: pair.branchUncertain ? 1 : 0,
    ...shape,
  },
  geometry: {
    type: 'LineString',
    coordinates: road ?? [
      [pair.from.location.lon, pair.from.location.lat],
      [pair.to.location.lon, pair.to.location.lat],
    ],
  },
});

/** One marker per location. Styling and hit identity refer to separate occurrences when needed. */
function stopFeature(
  visits: RouteMapStop[],
  direction: Direction,
  context: number | null,
  selected: number | null,
  loopLocation: Id | null,
  rideDestination: number | undefined,
): GeoJSON.Feature<GeoJSON.Point> {
  const hit = occurrenceAfterContext(visits, context)!;
  const ctx = visits.find(s => s.occurrence === context);
  const sel = visits.find(s => s.occurrence === selected);
  const display = sel ?? ctx ?? hit;
  return {
    type: 'Feature',
    properties: {
      dir: direction,
      loc: hit.locationId,
      occ: hit.occurrence,
      stop: hit.stopId,
      name: display.name,
      terminal: visits.some(s => s.terminal) ? 1 : 0,
      loop: hit.locationId === loopLocation ? 1 : 0,
      ctx: ctx ? 1 : 0,
      sel: sel ? 1 : 0,
      ...(visits.some(s => s.occurrence === rideDestination) ? { rideDestination: 1 } : {}),
    },
    geometry: { type: 'Point', coordinates: [hit.location.lon, hit.location.lat] },
  };
}

/**
 * The loop after the last stop, in the loop direction's colour: a dashed join from the last stop to the loop (the source has no
 * road shape across the split), then the loop along the other direction's road shape when it matches, through to the rejoining
 * platform. Loop markers carry `ldir` (their direction) with that direction's occurrence, so a tap can open the right one.
 */
function addLoop(
  loop: NonNullable<RouteMapInput['loop']>,
  locations: Record<Id, StopLocation>,
  last: RouteMapStop | undefined,
  out: Pick<RouteMapFeatures, 'casing' | 'line' | 'approx'>,
  stopFeatures: GeoJSON.Feature<GeoJSON.Point>[],
) {
  if (!(loop.count > 0) || loop.sequence.length <= loop.count) return;
  const stops = routeMapStops(loop.sequence.slice(0, loop.count + 1), locations).map(s => ({ ...s, terminal: false }));
  if (!stops.length) return;
  const road = routeRoadGeometry(loop.roadPattern, loop.sequence, loop.roadPatternKey);
  const pairs = routeMapPairs(stops);
  if (last) {
    const distanceM = metres(last, stops[0]!);
    pairs.unshift({
      from: last,
      to: stops[0]!,
      distanceM,
      approximate: true,
      branchUncertain: false,
      skippedOccurrences: 0,
      beforeContext: false,
      opacity: 1,
    });
  }
  for (const pair of pairs) {
    const inLoop = pair.from !== last;
    const from = inLoop ? road?.stopIdx[pair.from.occurrence] : undefined,
      to = inLoop ? road?.stopIdx[pair.to.occurrence] : undefined;
    const coordinates = road && from !== undefined && to !== undefined && to > from ? road.coordinates.slice(from, to + 1) : null;
    if (coordinates) pair.approximate = false;
    const feature = lineFeature(pair, loop.direction, coordinates, coordinates ? shapeProps(road?.shape, from!, to!) : {});
    out.casing.features.push(feature);
    (pair.approximate ? out.approx : out.line).features.push(feature);
  }
  for (const s of stops) {
    if (s.occurrence >= loop.count || s.passBy) continue; // the rejoining platform is the last stop's other side: no second marker
    stopFeatures.push({
      type: 'Feature',
      properties: {
        dir: loop.direction,
        ldir: loop.direction,
        loc: s.locationId,
        occ: s.occurrence,
        stop: s.stopId,
        name: s.name,
        terminal: 0,
        loop: 0,
        ctx: 0,
        sel: 0,
      },
      geometry: { type: 'Point', coordinates: [s.location.lon, s.location.lat] },
    });
  }
}

/** Build every GeoJSON feature and label pill input from occurrence-aware route state. */
export function routeMapFeatures(input: RouteMapInput): RouteMapFeatures {
  const stops = routeMapStops(input.sequence, input.locations);
  const context = verifiedContextOccurrence(stops, input.contextOccurrence, input.contextStopId);
  const selected =
    Number.isInteger(input.selectedOccurrence) &&
    input.selectedOccurrence !== null &&
    input.selectedOccurrence !== undefined &&
    stops.some(s => s.occurrence === input.selectedOccurrence)
      ? input.selectedOccurrence
      : null;
  const pairs = routeMapPairs(stops, context, input.contextStopId, input.sequenceMayMixBranches);
  const casing = emptyLines(),
    line = emptyLines(),
    approx = emptyLines();
  const road = routeRoadGeometry(input.roadPattern, input.sequence, input.roadPatternKey);
  const quality = input.roadPattern?.q;
  let hasApproximateGeometry = !!road && !!quality && quality[0] < quality[1];
  for (const pair of pairs) {
    const from = road?.stopIdx[pair.from.occurrence],
      to = road?.stopIdx[pair.to.occurrence];
    const coordinates = road && from !== undefined && to !== undefined && to > from ? road.coordinates.slice(from, to + 1) : null;
    hasApproximateGeometry ||= !coordinates;
    if (coordinates) pair.approximate = pair.branchUncertain;
    const feature = lineFeature(pair, input.direction, coordinates, coordinates ? shapeProps(road?.shape, from!, to!) : {});
    casing.features.push(feature);
    (pair.approximate ? approx : line).features.push(feature);
  }
  const stopsByLocation = new Map<Id, RouteMapStop[]>();
  for (const stop of stops) {
    if (stop.passBy) continue;
    const visits = stopsByLocation.get(stop.locationId);
    if (visits) visits.push(stop);
    else stopsByLocation.set(stop.locationId, [stop]);
  }
  const first = input.sequence?.[0]?.locationId ?? null;
  const loop = (input.sequence?.length ?? 0) > 1 && first === input.sequence?.at(-1)?.locationId ? first : null;
  const stopFeatures = [...stopsByLocation.values()].map(visits =>
    stopFeature(visits, input.direction, context, selected, loop, input.rideDestinationOccurrence),
  );
  if (input.loop) addLoop(input.loop, input.locations, stops.at(-1), { casing, line, approx }, stopFeatures);
  const labels: RouteMapLabel[] = [];
  const contextStop = context === null ? undefined : stops.find(s => s.occurrence === context);
  const selectedStop = selected === null ? undefined : stops.find(s => s.occurrence === selected);
  if (contextStop && contextStop.locationId !== selectedStop?.locationId)
    labels.push({ occurrence: contextStop.occurrence, locationId: contextStop.locationId, name: contextStop.name, role: 'context' });
  if (selectedStop)
    labels.push({ occurrence: selectedStop.occurrence, locationId: selectedStop.locationId, name: selectedStop.name, role: 'selected' });
  return { casing, line, approx, stops: { type: 'FeatureCollection', features: stopFeatures }, labels, pairs, hasApproximateGeometry };
}

/** `route-stops` marker properties as consumed by the invisible 44 px `rt-hit` tap layer. */
export interface RouteStopHitProperties {
  loc?: unknown;
  occ?: unknown;
  terminal?: unknown;
  ctx?: unknown;
  sel?: unknown;
}

/**
 * Whether an invisible `rt-hit` marker may take a tap. Hidden ordinary stops are gated below z13
 * (only terminals paint there), and while the focus band is suppressed the context/selected markers
 * are not painted at all — their hit targets must disappear with them, or a tap can select a marker
 * the UI intentionally stopped showing. A genuinely visible ordinary stop (or a terminal below z13)
 * keeps its tap target either way.
 */
export function routeStopHitTestable(p: RouteStopHitProperties | null | undefined, zoom: number, routeFocusVisible: boolean): boolean {
  return (
    !!p?.loc &&
    Number.isFinite(Number(p?.occ)) &&
    (zoom >= 13 || p?.terminal === 1 || p?.ctx === 1 || p?.sel === 1) &&
    (routeFocusVisible || (p?.ctx !== 1 && p?.sel !== 1))
  );
}

// ---- camera framing -------------------------------------------------------------------------

export interface RouteCameraPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export interface RouteViewport {
  width: number;
  height: number;
  padding: RouteCameraPadding;
}
export type RouteFrameMode = 'context' | 'whole';
export interface RouteFrameSelection {
  stops: RouteMapStop[];
  /** Whole-route entry over the 25 km extent was reduced to its first 12 located stops. */
  truncated: boolean;
}
export interface RouteCameraOptions {
  contextOccurrence?: number | null;
  stopId?: string | null;
  compact?: boolean;
  maxZoom?: number;
  minZoom?: number;
  /** User explicitly asked to frame every located stop, even past the 25 km default prefix. */
  forceWhole?: boolean;
  /** Limited live band: a single selected/context stop may be fitted instead of a multi-stop frame. */
  allowSingle?: boolean;
  /** Diagnostic seam: force the inner fit to fail without changing the production implementation. */
  fitImpl?: typeof fitStopCamera;
}

/** The accepted camera band: safe top + 44 pt Back chip + 16 pt, live sheet height + 24 pt, 24 pt sides. */
export function routeCameraPadding(safeTop: number, currentSheetHeight: number): RouteCameraPadding {
  return {
    top: Math.max(0, safeTop) + 44 + 16,
    bottom: Math.max(0, currentSheetHeight) + 24,
    left: 24,
    right: 24,
  };
}

export function routeViewport(width: number, height: number, safeTop: number, currentSheetHeight: number): RouteViewport {
  return { width, height, padding: routeCameraPadding(safeTop, currentSheetHeight) };
}

function extentM(stops: readonly RouteMapStop[]): number {
  if (stops.length < 2) return 0;
  const lat0 = stops.reduce((sum, s) => sum + s.location.lat, 0) / stops.length;
  const mLon = M_PER_DEG * Math.cos(lat0 * RAD);
  const es = stops.map(s => s.location.lon * mLon),
    ns = stops.map(s => s.location.lat * M_PER_DEG);
  return Math.hypot(Math.max(...es) - Math.min(...es), Math.max(...ns) - Math.min(...ns));
}

/** Context frame = context occurrence ±3/+5 (±2/+4 on compact screens), clamped to located stops. */
export function contextFrameStops(
  stops: readonly RouteMapStop[],
  contextOccurrence: number | null | undefined,
  compact = false,
): RouteFrameSelection {
  const context = verifiedContextOccurrence(stops, contextOccurrence);
  if (context === null) return { stops: [...stops], truncated: false };
  const i = stops.findIndex(s => s.occurrence === context);
  if (i < 0) return { stops: [...stops], truncated: false };
  const before = compact ? ROUTE_CONTEXT_BEFORE_COMPACT : ROUTE_CONTEXT_BEFORE;
  const after = compact ? ROUTE_CONTEXT_AFTER_COMPACT : ROUTE_CONTEXT_AFTER;
  return { stops: stops.slice(Math.max(0, i - before), Math.min(stops.length, i + after + 1)), truncated: false };
}

/** Search/whole route = every located stop, unless a >25 km extent actually needs a prefix. */
export function wholeRouteFrameStops(stops: readonly RouteMapStop[], forceWhole = false): RouteFrameSelection {
  if (!forceWhole && stops.length > ROUTE_LONG_PREFIX_STOPS && extentM(stops) > ROUTE_LONG_EXTENT_M) {
    return { stops: stops.slice(0, ROUTE_LONG_PREFIX_STOPS), truncated: true };
  }
  return { stops: [...stops], truncated: false };
}

export function routeFrameStops(
  stops: readonly RouteMapStop[],
  mode: RouteFrameMode,
  options: RouteCameraOptions = {},
): RouteFrameSelection {
  return mode === 'context'
    ? contextFrameStops(stops, options.contextOccurrence, options.compact)
    : wholeRouteFrameStops(stops, options.forceWhole === true);
}

/**
 * Top-down fit of the chosen stops in the live padded band. Fewer than two located stops never fit (the caller keeps
 * the current camera and the caller owns the unavailable-coordinate fallback UI).
 */
let fitFailureLogged = false;
export function fitRouteCamera(
  stops: readonly RouteMapStop[],
  viewport: RouteViewport,
  options: RouteCameraOptions = {},
): { center: [number, number]; zoom: number; pitch: 0; bearing: 0; fits: boolean } | null {
  if (!stops.length || (stops.length < 2 && options.allowSingle !== true)) return null;
  const p = viewport.padding;
  // Room for an end name only when a terminus is framed: a stretch inside the route (a context frame) has no end name at its edges,
  // and zooming it out for one only crowds its markers together.
  const end = +stops.some(s => s.terminal);
  try {
    const fit = options.fitImpl ?? fitStopCamera;
    const r = fit(
      stops.map(s => [s.location.lon, s.location.lat] as [number, number]),
      {
        w: viewport.width,
        h: viewport.height,
        top: p.top,
        bottom: p.bottom,
      },
      {
        pitch: 0,
        bearing: 0,
        minZoom: options.minZoom ?? ROUTE_FIT_MIN_ZOOM,
        maxZoom: options.maxZoom ?? ROUTE_FIT_MAX_ZOOM,
        fill: 1,
        // The terminus markers and their names must fit too, not only the stops' points (the line could fit with its end name cut off).
        marginX: p.left + ROUTE_FIT_MARGIN_PX * end,
        marginTop: ROUTE_FIT_MARGIN_TOP_PX * end,
        marginBottom: ROUTE_FIT_MARGIN_PX * end,
        arrowM: 0,
        minExtentM: 0,
      },
    );
    return { center: r.center, zoom: r.zoom, pitch: 0, bearing: 0, fits: r.fits };
  } catch (e) {
    // One bounded warning is enough: a repeated fit failure must not spam while the sheet stays usable.
    if (!fitFailureLogged) {
      fitFailureLogged = true;
      console.warn('[tpbus] route camera fit failed; keeping the current camera:', e);
    }
    return null;
  }
}

/** Height of the actually unobscured map band for this viewport. */
export function routeUsableBandHeight(viewport: RouteViewport): number {
  return viewport.height - viewport.padding.top - viewport.padding.bottom;
}

const ARRIVAL_USER_RADIUS_M = 500;
/** Room a bus marker or the location dot needs from the side of the map. */
const ARRIVAL_MARKER_INSET_PX = 16;

/** Tight top-down view of the boarding stop, every bus to frame and the current location when it is nearby. */
export function fitArrivalRouteCamera(
  stop: { lat: number; lon: number },
  buses: readonly { lat: number; lon: number }[],
  user: { lat: number; lon: number } | null,
  viewport: RouteViewport,
  band: RouteFocusBand,
) {
  const { width, height, padding } = viewport;
  // Only the stop carries a pill, so only it needs room for half a pill at either side.
  const bounds = (inset: number) =>
    [Math.max(padding.left, band.left + inset), Math.min(width - padding.right, band.right - inset)] as const;
  const [stopLeft, stopRight] = bounds(Math.max(ARRIVAL_MARKER_INSET_PX, band.pillHalfWidth ?? 0));
  const [left, right] = bounds(ARRIVAL_MARKER_INSET_PX);
  const top = Math.max(padding.top, band.top + band.above);
  const bottom = Math.min(height - padding.bottom, band.bottom - band.below);
  if (stopRight <= stopLeft || bottom <= top) return null;
  const nearbyUser = user && distM(stop.lat, stop.lon, user.lat, user.lon) <= ARRIVAL_USER_RADIUS_M ? user : null;
  const points = [stop, ...buses, ...(nearbyUser ? [nearbyUser] : [])];
  const xs = points.map(({ lon }) => (((lon - stop.lon + 540) % 360) - 180 + stop.lon) / 360);
  const ys = points.map(({ lat }) => (1 - Math.asinh(Math.tan(Math.max(-85.05, Math.min(85.05, lat)) * RAD)) / Math.PI) / 2);
  const lo = points.map((_, i) => (i ? left : stopLeft)),
    hi = points.map((_, i) => (i ? right : stopRight));
  const y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  // MapLibre uses 512 px tiles and retains the live viewport padding when the camera changes.
  let scale = Math.min((bottom - top) / (y1 - y0), 512 * 2 ** ROUTE_FIT_MAX_ZOOM);
  // Each pair of points must fit between the left limit of the western one and the right limit of the eastern one.
  xs.forEach((west, i) =>
    xs.forEach((east, j) => {
      if (east > west) scale = Math.min(scale, (hi[j]! - lo[i]!) / (east - west));
    }),
  );
  // Centre the points within whatever horizontal slack their limits leave.
  const shift = (Math.max(...xs.map((x, i) => lo[i]! - x * scale)) + Math.min(...xs.map((x, i) => hi[i]! - x * scale))) / 2;
  const x = ((width + padding.left - padding.right) / 2 - shift) / scale;
  const y = (y0 + y1) / 2 - (top + bottom - height - padding.top + padding.bottom) / (2 * scale);
  const center: [number, number] = [x * 360, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD];
  return { center, zoom: Math.log2(scale / 512), pitch: 0, bearing: 0 };
}

/** The stop a too-small live band should preserve: selected, then context, then the first located stop. */
export function limitedBandFocusStop(
  stops: readonly RouteMapStop[],
  selectedOccurrence: number | null | undefined,
  contextOccurrence: number | null | undefined,
): RouteMapStop | null {
  for (const occurrence of [selectedOccurrence, contextOccurrence]) {
    if (occurrence === null || occurrence === undefined) continue;
    const hit = stops.find(s => s.occurrence === occurrence);
    if (hit) return hit;
  }
  return stops[0] ?? null;
}

/** Full camera for an entry/refit frame; null means too few located stops (or a fit failure). */
export function fitRouteFrame(
  stops: readonly RouteMapStop[],
  mode: RouteFrameMode,
  viewport: RouteViewport,
  options: RouteCameraOptions = {},
): { camera: { center: [number, number]; zoom: number; pitch: 0; bearing: 0; fits: boolean } | null; selection: RouteFrameSelection } {
  const selection = routeFrameStops(stops, mode, options);
  return { camera: fitRouteCamera(selection.stops, viewport, options), selection };
}

/** Top-down screen position, honouring the padded band's centre and any manual rotation. */
export function projectRoutePoint(
  point: { lon: number; lat: number },
  camera: { center: [number, number]; zoom: number; bearing?: number },
  viewport: RouteViewport,
): { x: number; y: number } {
  const lat0 = camera.center[1] * RAD,
    scale = 2 ** camera.zoom / (78271.517 * Math.cos(lat0));
  const east = (point.lon - camera.center[0]) * M_PER_DEG * Math.cos(lat0) * scale;
  const south = -(point.lat - camera.center[1]) * M_PER_DEG * scale;
  const turn = (camera.bearing ?? 0) * RAD;
  const x = (viewport.width + viewport.padding.left - viewport.padding.right) / 2 + east * Math.cos(turn) + south * Math.sin(turn);
  const y = (viewport.height + viewport.padding.top - viewport.padding.bottom) / 2 - east * Math.sin(turn) + south * Math.cos(turn);
  return { x, y };
}

export interface SelectedCameraInput {
  point: { lon: number; lat: number } | null;
  current: { center: [number, number]; zoom: number; pitch: number; bearing: number };
  viewport: RouteViewport;
}

/**
 * Selected frame: leave the camera alone when the stop is already visible with ≥48 px inside the live map band;
 * otherwise centre it and zoom no lower than 15.5. Pitch/bearing stay top-down.
 */
export function selectedRouteCamera({ point, current, viewport }: SelectedCameraInput): SelectedCameraInput['current'] {
  const topDown = { ...current, pitch: 0, bearing: 0 };
  if (!point) return topDown;
  if (routePointInSelectedMargin(point, current, viewport)) return current;
  return { ...topDown, center: [point.lon, point.lat], zoom: Math.max(current.zoom, ROUTE_SELECTED_ZOOM_FLOOR) };
}

export function routePointInSelectedMargin(
  point: NonNullable<SelectedCameraInput['point']>,
  current: SelectedCameraInput['current'],
  viewport: RouteViewport,
): boolean {
  const p = viewport.padding;
  const q = projectRoutePoint(point, current, viewport);
  const margin = ROUTE_SELECTED_VISIBLE_MARGIN_PX;
  return (
    q.x >= p.left + margin &&
    q.x <= viewport.width - p.right - margin &&
    q.y >= p.top + margin &&
    q.y <= viewport.height - p.bottom - margin
  );
}

/**
 * Usable band for a selected/context marker *including* its visible pill and halo. `top` is below the persistent
 * top chrome and the floating Back control, `bottom` is the live sheet edge, and `above`/`below` reserve the pill
 * and circle around the anchor point. `null` means there is no honest band: the caller must not move the camera or
 * claim the stop is framed, and must hide the overlay instead.
 */
export interface RouteFocusBand {
  top: number;
  bottom: number;
  left: number;
  right: number;
  above: number;
  below: number;
  /** Half of the widest rendered pill (plus breathing room); keeps the complete pill inside the band. */
  pillHalfWidth?: number;
}

export interface RouteFocusCameraResult {
  /** Top-down camera to install. Unchanged when the point is already visible or no band exists. */
  camera: SelectedCameraInput['current'];
  /** True only when the marker and pill fit inside the supplied live band. */
  visible: boolean;
}

/** True when a point already sits inside the live focus band with the full pill/halo reservation. */
export function routeFocusPointVisible(
  point: { lon: number; lat: number } | null,
  camera: { center: [number, number]; zoom: number; pitch: number; bearing: number },
  viewport: RouteViewport,
  band: RouteFocusBand,
): boolean {
  const half = Math.max(ROUTE_FOCUS_MIN_WIDTH_PX / 2, band.pillHalfWidth ?? 0);
  if (!point || band.right - band.left < half * 2) return false;
  if (band.bottom - band.top < band.above + band.below) return false;
  const q = projectRoutePoint(point, camera, viewport);
  return q.x - half >= band.left && q.x + half <= band.right && q.y - band.above >= band.top && q.y + band.below <= band.bottom;
}

/**
 * Selected/context focus camera. Leaves the camera untouched when the whole marker+pill is already visible; otherwise
 * places the anchor so the pill and halo sit inside the live band. Returns `visible: false` (and the unchanged camera)
 * when no band can hold them, so callers hide the overlay instead of drawing it under Back or the sheet.
 */
export function focusRouteCamera(input: SelectedCameraInput & { band: RouteFocusBand; recenter?: boolean }): RouteFocusCameraResult {
  const topDown = { ...input.current, pitch: 0, bearing: 0 };
  if (!input.point) return { camera: topDown, visible: false };
  if (!input.recenter && routeFocusPointVisible(input.point, topDown, input.viewport, input.band))
    return { camera: topDown, visible: true };
  const { band, viewport } = input;
  const half = Math.max(ROUTE_FOCUS_MIN_WIDTH_PX / 2, band.pillHalfWidth ?? 0);
  if (band.right - band.left < half * 2 || band.bottom - band.top < band.above + band.below) {
    return { camera: topDown, visible: false };
  }
  const zoom = Math.max(input.current.zoom, ROUTE_SELECTED_ZOOM_FLOOR);
  const anchorX = (viewport.width + viewport.padding.left - viewport.padding.right) / 2;
  const anchorY = (viewport.height + viewport.padding.top - viewport.padding.bottom) / 2;
  // Recenter inside the remaining band after reserving the full pill width on both sides.
  const desiredX = Math.min(band.right - half, Math.max(band.left + half, (band.left + band.right) / 2));
  const minY = band.top + band.above,
    maxY = band.bottom - band.below;
  const desiredY = Math.min(maxY, Math.max(minY, (minY + maxY) / 2));
  // projectRoutePoint uses cos(centerLat) on the north/south axis; invert that same projection rather than
  // pretending both axes share a constant scale. A few fixed-point passes settle the cos(centerLat) term.
  const xPerDeg = M_PER_DEG * (2 ** zoom / 78271.517);
  let centerLat = input.point.lat;
  for (let i = 0; i < 4; i++) {
    const yPerDeg = xPerDeg / Math.cos(centerLat * RAD);
    centerLat = input.point.lat + (desiredY - anchorY) / yPerDeg;
  }
  const centerLon = input.point.lon - (desiredX - anchorX) / xPerDeg;
  const center: [number, number] = [centerLon, centerLat];
  return { camera: { ...topDown, center, zoom, pitch: 0, bearing: 0 }, visible: true };
}

export const routeDirectionColour = (direction: Direction): string => ROUTE_DIRECTION_COLOURS[direction];

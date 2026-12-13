// The transit context's channel builders (step 3.1a), moved out of the native map host (renderer-host/renderer-map-host.ts) as they were: the place stops, the lanes
// and boarding bays, the boarding-side and route-stop pills, the islands, the crossings and the route lines and stops. Pure: each takes
// the host's state and returns the channel. presentation/scene-channels.ts memoises them per channel (step 3.4d); the host keeps the
// inputs, the presenter transaction and which channels each write sends.
import { lineHead } from '../core/geo';
import type { PlatformFeature } from '../core/islands';
import { nameFor, type Lang } from '../core/i18n';
import { routeMapFeatures, type RouteMapInput } from '../core/route-map';
import type { Direction, Place, StopLocation } from '../core/types';
import { routeStopKey, routeStopTap, type RouteStopTap } from './tap-policy';
import type { MapCallout, RouteGeometry, RouteShapeRef, SemanticHighlight, StopPresentation } from '../renderer-api';
import { TOKENS } from './tokens';

/** Lanes are drawn this far from the stop, fading out along it (iOS LaneStyle.fadeLenM). */
export const LANE_FADE_M = TOKENS.lane.fadeLenM;
/** The boarding bay's length back along the approach. */
export const BAY_M = TOKENS.lane.bayM;

/** One branch of a boarding side's lanes (core/lane-shards' `LaneBranch`): an approach (`in`) or a departure (`out`), with its road width. */
export interface LaneBranchInput {
  k: 'in' | 'out';
  coords: [number, number][];
  w?: number;
}

/** How often the stops builder walked the whole city (the host's `perfCounters`, read by the perf scenarios and tests). */
export interface PlaceScanCounters {
  placeStopBuilds: number;
  placeIndexBuilds: number;
  placesScanned: number;
}

/** Index the place list by location id: once per place list, so a tap never walks the city. */
export function indexPlaces(places: readonly Place[], counters: PlaceScanCounters): Map<string, number[]> {
  const index = new Map<string, number[]>();
  places.forEach((p, i) => {
    for (const l of p.locations) {
      const at = index.get(l.id);
      if (!at) index.set(l.id, [i]);
      else if (at[at.length - 1] !== i) at.push(i);
    }
  });
  counters.placeIndexBuilds++;
  counters.placesScanned += places.length;
  return index;
}

export interface PlaceStopsInput {
  places: readonly Place[];
  placeIndexByLoc: ReadonlyMap<string, readonly number[]>;
  weightOf: (p: Place) => number;
  lang: Lang;
  /** The renderer draws the city's sides from its own stop catalog (contract §17). */
  rendererStopCatalog: boolean;
  selectedLocs: readonly StopLocation[];
  selectedLocId: string | null;
  routeMode: boolean;
  /** The zero-state sheet's highlighted sides, by palette colour. */
  marks: ReadonlyMap<string, number>;
  activeMark: string | null;
}

export function placeStops(i: PlaceStopsInput, counters: PlaceScanCounters): StopPresentation[] {
  const out: StopPresentation[] = [];
  const marks = i.selectedLocs.length || i.routeMode ? null : i.marks;
  // A renderer with its own stop catalog draws the city's sides (contract §17): send only the open place's sides, whose look depends on
  // what is open, and the highlighted ones. A place newer than the catalog is drawn only while open. Those places come from the index,
  // in the place list's order, so a tap's work scales with the open place, not the city.
  const onlyOpen = i.rendererStopCatalog ? new Set(i.selectedLocs.map(l => l.id)) : null;
  let places: Iterable<Place> = i.places;
  if (onlyOpen) {
    const at = new Set<number>();
    for (const id of [...onlyOpen, ...(marks?.keys() ?? [])]) for (const n of i.placeIndexByLoc.get(id) ?? []) at.add(n);
    places = [...at].sort((a, b) => a - b).map(n => i.places[n]!);
  } else {
    counters.placeStopBuilds++;
    counters.placesScanned += i.places.length;
  }
  for (const p of places) {
    const open = !onlyOpen || p.locations.some(l => onlyOpen.has(l.id));
    if (!open && !p.locations.some(l => marks?.has(l.id))) continue;
    const w = i.weightOf(p);
    const label = nameFor(i.lang, p.name, p.nameEn);
    for (const l of p.locations) {
      const isSel = l.id === i.selectedLocId;
      const side = i.selectedLocs.findIndex(sl => sl.id === l.id);
      const inSelPlace = side >= 0;
      const mark = marks?.get(l.id);
      if (!open && mark === undefined) continue; // a highlighted side's siblings are the catalog's to draw
      out.push({
        placeId: p.id,
        locationId: l.id,
        coordinate: [l.lon, l.lat],
        label,
        role: isSel ? 'focused' : inSelPlace || mark !== undefined ? 'relevant' : 'context',
        weight: w,
        selected: isSel,
        // a boarding side's marker takes its pill's palette colour (the callouts), so marker and destination read as one
        ...(inSelPlace ? { colorIndex: side % 5 } : mark !== undefined ? { colorIndex: mark } : {}),
        ...(marks && l.id === i.activeMark ? { glow: true } : {}),
      });
    }
  }
  return out;
}

/**
 * Each boarding side's lanes, from the stop outwards and cut to the fade length (both maps draw them from this, the web map through
 * backends/gl-js/context-draw.ts): the renderer fades each from the stop, so the cut keeps the fade the same length everywhere. `towardStart` marks an
 * approach ('in': buses drive towards the stop, against the points' order) so chevrons point the way buses travel. The selected side
 * also gets its boarding bay: buses stop with the pole at their front door, so it runs back along the approach and a few metres past.
 * The open place's sides, else the free map's carousel card in view (`laneFocus`, in palette colour `ci`).
 */
export function laneHighlights(i: {
  selectedLocs: readonly StopLocation[];
  selectedLocId: string | null;
  laneFocus: { loc: StopLocation; ci: number } | null;
  laneData: ReadonlyMap<string, readonly LaneBranchInput[]>;
}): SemanticHighlight[] {
  const out: SemanticHighlight[] = [];
  const f = i.selectedLocs.length ? null : i.laneFocus,
    locs = f ? [f.loc] : i.selectedLocs,
    selId = f ? f.loc.id : i.selectedLocId,
    ciOf = (n: number) => (f ? f.ci : n % 5);
  locs.forEach((l, n) => {
    const branches = i.laneData.get(l.id) ?? [],
      sel = l.id === selId;
    branches.forEach((b, j) => {
      if (b.coords.length < 2) return;
      const coords = lineHead(b.coords, LANE_FADE_M);
      if (coords.length < 2) return;
      out.push({
        id: `lane:${l.id}:${j}`,
        kind: 'lane',
        points: coords.map(p => [p[0], p[1]] as const),
        colorIndex: ciOf(n),
        selected: sel,
        ...(b.k === 'in' ? { towardStart: true } : {}),
        ...(b.w ? { widthMetres: b.w } : {}),
      });
    });
    if (!sel) return;
    const inB = branches.find(b => b.k === 'in' && b.coords.length > 1),
      outB = branches.find(b => b.k === 'out' && b.coords.length > 1);
    const back = inB ? lineHead(inB.coords, BAY_M).reverse() : [],
      fwd = outB ? lineHead(outB.coords, inB ? 3 : BAY_M) : [];
    const bay = back.length && fwd.length ? [...back, ...fwd.slice(1)] : back.length ? back : fwd;
    const w = inB?.w ?? outB?.w;
    if (bay.length > 1)
      out.push({
        id: `bay:${l.id}`,
        kind: 'bay',
        points: bay.map(p => [p[0], p[1]] as const),
        colorIndex: ciOf(n),
        selected: true,
        ...(w ? { widthMetres: w } : {}),
      });
  });
  return out;
}

/**
 * Boarding-side destination pills for the selected place (`placeId`: its id, if the place list has it), and the route stops' pills: the
 * selected stop's and the ride destination's (both maps; the context stop has none). A route stop's pill targets its marker's occurrence:
 * the iOS renderer leaves the label of the occurrence a callout targets out (StopLabels.routeStopsNamed), and shipped binaries take new
 * JS over the air. The visit a pill opens, which for a stop visited twice need not be the marker's, is the host's to resolve
 * (`pillVisit`).
 */
export function callouts(i: {
  routeMode: boolean;
  placeId: string | undefined;
  selectedLocs: readonly StopLocation[];
  selectedLocId: string | null;
  locLabels: readonly string[];
  routeStops: readonly StopPresentation[];
}): MapCallout[] {
  const out: MapCallout[] = [];
  const placeId = i.placeId;
  if (!i.routeMode && placeId) {
    i.selectedLocs.forEach((l, n) => {
      const text = i.locLabels[n];
      if (!text) return;
      const selected = l.id === i.selectedLocId;
      out.push({
        id: `board:${l.id}`,
        kind: 'boardingSide',
        anchor: [l.lon, l.lat],
        text,
        colorIndex: n % 5,
        emphasis: selected ? 'selected' : 'normal',
        priority: selected ? 100 : 60,
        leader: true,
        target: { kind: 'stop', placeId, locationId: l.id },
      });
    });
  }
  for (const st of i.routeStops) {
    const occ = st.routeOccurrence;
    if (!occ || !(occ.isSelected || occ.isRideDestination) || !st.label) continue;
    out.push({
      id: `route-stop:${occ.direction}:${occ.occurrence}`,
      kind: 'selectedStop',
      anchor: st.coordinate,
      text: st.label,
      emphasis: 'selected',
      priority: 120,
      leader: false,
      target: {
        kind: 'routeStop',
        routeId: occ.routeId,
        direction: occ.direction,
        occurrence: occ.occurrence,
        locationId: st.locationId,
      },
    });
  }
  return out;
}

/**
 * Mapped bus platforms near the open place, each in the colour of the side it serves (the selected side when it serves several): the
 * selected side's full strength, the others fainter. With no place open, the free map's card in view's (`laneFocus`), in its colour. Both maps draw them from this (the web map through backends/gl-js/context-draw.ts).
 */
export function islandHighlights(
  features: readonly PlatformFeature[],
  selectedLocs: readonly StopLocation[],
  selectedLocId: string | null,
  laneFocus: { loc: StopLocation; ci: number } | null = null,
): SemanticHighlight[] {
  // With no place open, the free map's card in view (as its lanes): its own platforms in its mark colour at full strength.
  const focus = selectedLocs.length ? null : laneFocus,
    sideOf = new Map(focus ? [[focus.loc.id, focus.ci % 5] as const] : selectedLocs.map((l, n) => [l.id, n % 5] as const)),
    selId = focus ? focus.loc.id : selectedLocId;
  return features.map((f, n) => {
    const mine = f.locs.filter(id => sideOf.has(id)),
      pick = mine.find(id => id === selId) ?? mine[0];
    const look = {
      colorIndex: pick === undefined ? 0 : sideOf.get(pick)!,
      selected: pick !== undefined && pick === selId,
    };
    return f.closed
      ? { id: `island:${n}`, kind: 'island', points: [], polygon: f.coords.map(p => [p[0], p[1]] as const), ...look }
      : { id: `island:${n}`, kind: 'island', points: f.coords.map(p => [p[0], p[1]] as const), ...look };
  });
}

export function crossingHighlights(lines: readonly [number, number][][]): SemanticHighlight[] {
  return lines
    .filter(l => l.length >= 2)
    .map((l, n) => ({
      id: `cross:${n}`,
      kind: 'crossing',
      points: l.map(p => [p[0], p[1]] as const),
    }));
}

/** A route line's shape reference from its feature properties (`core/route-map.ts` shapeProps), if it is a road stretch. */
export function routeShapeOf(pr: GeoJSON.GeoJsonProperties): { shape: RouteShapeRef } | Record<string, never> {
  const key = pr?.shapeKey,
    token = pr?.shapeToken,
    from = pr?.shapeFrom,
    to = pr?.shapeTo;
  return typeof key === 'string' && typeof token === 'string' && Number.isInteger(from) && Number.isInteger(to)
    ? { shape: { key, token, fromVertex: from as number, toVertex: to as number } }
    : {};
}

export interface RouteMapRenderInput extends Omit<RouteMapInput, 'direction'> {
  direction: Direction;
}

/**
 * What a route write means for taps and camera commands (renderer contract, "contextEpoch"): which route and direction (`roadPatternKey`,
 * `routeId:direction`, which bootstrap.ts always sets; the direction is also keyed on its own), which visits,
 * and the visits the app singles out (your stop, the selected one, the ride's destination). Two writes with the same key are the same
 * interaction context, so the second must not advance the context epoch: a native renderer ends its camera command on every advance (and
 * drops a tap begun before it), so a redraw that changes nothing a tap or a command means would cut the camera short. What only changes
 * the look leaves the key as it is: the road shape arriving, the locations' table, a branch hint. `null`: no route.
 */
export function routeContextKey(input: RouteMapRenderInput | null): string {
  if (!input) return '';
  const visits = (s: RouteMapInput['sequence']) => (s ?? []).map(v => [v.stopId, v.locationId]);
  const loop = input.loop;
  return JSON.stringify([
    input.roadPatternKey ?? null,
    input.direction,
    visits(input.sequence),
    input.contextOccurrence ?? null,
    input.contextStopId ?? null,
    input.selectedOccurrence ?? null,
    input.rideDestinationOccurrence ?? null,
    loop ? [loop.direction, loop.count, loop.roadPatternKey ?? null, visits(loop.sequence)] : null,
  ]);
}

/**
 * The route's lines (road and approximate) and its stops, from core/route-map's features. Beside what the renderer gets, the facts the
 * web map draws from that the wire does not carry (step 3.4h: backends/gl-js/route-draw.ts): which stops are terminals and a circular route's
 * shared end, and which stretches may mix branches.
 */
export function routeChannels(input: RouteMapRenderInput): {
  routes: RouteGeometry[];
  stops: StopPresentation[];
  approximate: boolean;
  /** The loop markers (`ldir`), keyed by `routeStopKey`: a tap on one opens its own direction (presentation/tap-policy.ts). */
  loops: ReadonlySet<string>;
  /** The direction's first and last located stops, keyed by `routeStopKey` (the only plain stops the web map draws below zoom 13). */
  terminals: ReadonlySet<string>;
  /** A circular route's start and end, which share one marker (the web map draws it square), keyed by `routeStopKey`. */
  sharedEnds: ReadonlySet<string>;
  /** The ids of the lines whose stretch may mix branches (the web map draws no casing under them). */
  branches: ReadonlySet<string>;
  /** The lines' ids in route order (`routes` lists the road stretches before the approximate ones): the web map's casing order. */
  routeOrder: readonly string[];
  /**
   * A pilled stop visited twice: the visits its pill opens (`pillVisit`), by its marker's key (`routeStopKey`), where they are not the
   * marker's own occurrence: the selected visit, and the ride destination's.
   */
  pillVisits: ReadonlyMap<string, PillVisits>;
} {
  const built = routeMapFeatures(input);
  const routes: RouteGeometry[] = [];
  const branches = new Set<string>(),
    idOf = new Map<object, string>();
  let segIdx = 0;
  for (const f of built.line.features) {
    const coords = f.geometry.coordinates;
    if (coords.length < 2) continue;
    const dir = (Number(f.properties?.dir ?? input.direction) === 1 ? 1 : 0) as Direction;
    const id = `route:${dir}:${segIdx++}`,
      branch = Number(f.properties?.branch ?? 0) === 1;
    if (branch) branches.add(id);
    idOf.set(f, id);
    routes.push({
      id,
      routeId: `dir:${dir}`,
      direction: dir,
      points: coords.map(p => [p[0]!, p[1]!] as const),
      ...(branch ? { branch: true } : {}), // the contract's flag: GL draws no casing under it (a branch stretch is also approximate)
      approximate: false,
      opacity: Number(f.properties?.op ?? 1), // route-map.ts names it `op` (passed stretches before your stop)
      ...routeShapeOf(f.properties),
    });
  }
  for (const f of built.approx.features) {
    const coords = f.geometry.coordinates;
    if (coords.length < 2) continue;
    const dir = (Number(f.properties?.dir ?? input.direction) === 1 ? 1 : 0) as Direction;
    const id = `route:approx:${dir}:${segIdx++}`,
      branch = Number(f.properties?.branch ?? 0) === 1;
    if (branch) branches.add(id);
    idOf.set(f, id);
    routes.push({
      id,
      routeId: `dir:${dir}`,
      direction: dir,
      points: coords.map(p => [p[0]!, p[1]!] as const),
      ...(branch ? { branch: true } : {}), // the contract's flag: GL draws no casing under it (a branch stretch is also approximate)
      approximate: true,
      opacity: Number(f.properties?.op ?? 1), // route-map.ts names it `op` (passed stretches before your stop)
      ...routeShapeOf(f.properties),
    });
  }
  const loops = new Set<string>(),
    terminals = new Set<string>(),
    sharedEnds = new Set<string>(),
    pillVisits = new Map<string, PillVisits>();
  const selectedVisit = built.labels.find(l => l.role === 'selected')?.occurrence;
  const stops: StopPresentation[] = built.stops.features.map(f => {
    const pr = f.properties ?? {};
    const dir = (Number(pr.dir ?? input.direction) === 1 ? 1 : 0) as Direction;
    const locId = String(pr.loc ?? '');
    const occ = Number(pr.occ ?? 0);
    const isSelected = Number(pr.sel ?? 0) === 1;
    const isContext = Number(pr.ctx ?? 0) === 1;
    const isRideDest = Number(pr.rideDestination ?? 0) === 1;
    const key = routeStopKey(dir, occ, locId);
    if (pr.ldir === 0 || pr.ldir === 1) loops.add(key);
    if (Number(pr.terminal ?? 0) === 1) terminals.add(key);
    if (Number(pr.loop ?? 0) === 1) sharedEnds.add(key);
    // A marker stands for every visit of its location: its pill opens the visit it is drawn for, which for a stop visited twice need not
    // be the marker's own occurrence.
    const visits: PillVisits = {
      ...(isSelected && selectedVisit !== undefined && selectedVisit !== occ ? { selected: selectedVisit } : {}),
      ...(isRideDest && input.rideDestinationOccurrence !== undefined && input.rideDestinationOccurrence !== occ
        ? { destination: input.rideDestinationOccurrence }
        : {}),
    };
    if ((visits.selected !== undefined || visits.destination !== undefined) && !loops.has(key)) pillVisits.set(key, visits);
    return {
      placeId: locId,
      locationId: locId,
      coordinate: [f.geometry.coordinates[0]!, f.geometry.coordinates[1]!],
      label: String(pr.name ?? ''),
      role: isSelected || isContext || isRideDest ? 'focused' : 'relevant',
      routeOccurrence: {
        routeId: `dir:${dir}`,
        direction: dir,
        occurrence: occ,
        isContext,
        isSelected,
        isRideDestination: isRideDest,
        ...(sharedEnds.has(key) ? { isLoop: true } : {}),
      },
    };
  });
  return {
    routes,
    stops,
    approximate: built.hasApproximateGeometry,
    loops,
    terminals,
    sharedEnds,
    branches,
    pillVisits,
    // core/route-map puts the same feature objects in the casing, in route order
    routeOrder: built.casing.features.flatMap(f => idOf.get(f) ?? []),
  };
}

/** The visits a pilled marker's pill opens where they are not the marker's own occurrence (`routeChannels`' `pillVisits`). */
export interface PillVisits {
  selected?: number;
  destination?: number;
}

/**
 * The occurrence a tap on a route stop's pill opens: the visit it is drawn for. `selected`: the pill is the selected stop's as drawn (with
 * the focus hidden, a selected destination's pill is the destination's). A tap on the marker itself opens the marker's occurrence.
 */
export function pillVisit(
  route: { pillVisits: ReadonlyMap<string, PillVisits> },
  at: { direction: Direction; occurrence: number; locationId: string },
  selected: boolean,
): number {
  const v = route.pillVisits.get(routeStopKey(at.direction, at.occurrence, at.locationId));
  return (selected ? v?.selected : v?.destination) ?? at.occurrence;
}

/**
 * What a renderer's route-stop tap opens, on every renderer (#637 item 6: the wire carries neither the visit a pill opens nor the hidden
 * focus stops, so the host resolves both). `hit`: the marker as the renderer reports it (for a pill, its callout's target); `viaCallout`:
 * the tap was on its pill, which opens the visit it is drawn for (`pillVisit`). A loop marker opens its own direction (`routeStopTap`).
 */
export function resolveRouteStopTap(
  route: { pillVisits: ReadonlyMap<string, PillVisits>; loops: ReadonlySet<string> } | null,
  routeStops: readonly StopPresentation[],
  hit: { direction: Direction; occurrence: number; locationId: string },
  viaCallout = false,
): RouteStopTap {
  let occurrence = hit.occurrence;
  if (viaCallout && route) {
    const selected = routeStops.some(
      s =>
        s.locationId === hit.locationId &&
        s.routeOccurrence?.direction === hit.direction &&
        s.routeOccurrence.occurrence === hit.occurrence &&
        !!s.routeOccurrence.isSelected,
    );
    occurrence = pillVisit(route, hit, selected);
  }
  return routeStopTap(route?.loops ?? new Set(), { ...hit, occurrence });
}

const isFocus = (s: StopPresentation) => !!(s.routeOccurrence?.isContext || s.routeOccurrence?.isSelected);

/** The route stops to draw: all of them, or, when no truthful map band exists for the focus (`setRouteFocusVisible(false)`), all but
 *  the context and selected stops, which both maps hide with their pills. A focus stop that is also the ride's destination stays, as a
 *  destination only, with its pill and its tap (step 3.4i: on the web map too); its destination ring is drawn on both. */
export function visibleRouteStops(stops: readonly StopPresentation[], focusVisible: boolean): StopPresentation[] {
  if (focusVisible) return [...stops];
  return stops.flatMap(s =>
    !isFocus(s)
      ? [s]
      : s.routeOccurrence?.isRideDestination
        ? [{ ...s, routeOccurrence: { ...s.routeOccurrence, isContext: false, isSelected: false } }]
        : [],
  );
}

/** The focus stops `visibleRouteStops` hides: their hit areas absorb a tap on both maps (presentation/tap-policy.ts); the ride
 *  destination is not among them. */
export function hiddenFocusStops(stops: readonly StopPresentation[], focusVisible: boolean): StopPresentation[] {
  return focusVisible ? [] : stops.filter(s => isFocus(s) && !s.routeOccurrence?.isRideDestination);
}

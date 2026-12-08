// The web map's drawing of the scene's context channels (step 3.4g): pure conversions from presentation/scene-channels.ts' channels to
// what MapAdapter writes to its GL JS sources, layers and DOM pills. The policy (which lanes, the bay, which side an island serves, which
// sides get a pill, which stops are highlighted) is the channels'; this file only turns them into GeoJSON features, feature-state
// contexts and pill inputs, so the web map and the native host draw the same context.
import { cumLen } from '../../core/geo';
import { palOf } from '../../core/theme';
import type { StopLocation } from '../../core/types';
import type { LaneBranchInput } from '../../presentation/context-channels';
import type { SceneSides } from '../../presentation/scene-channels';
import type { MapCallout, SemanticHighlight, StopPresentation } from '../../renderer-api';

type Point = [number, number];
const pts = (ps: readonly (readonly [number, number])[]): Point[] => ps.map(p => [p[0], p[1]]);

/** One lane as the web map draws it: its palette colour, whether its side is selected, its road width, the way buses travel along it
 *  (`in`: towards the stop, against the points' order) and its points from the stop outwards, with cumulative metres for the chevrons. */
export interface LaneDraw {
  ci: number;
  sel: boolean;
  w?: number;
  k: 'in' | 'out';
  coords: Point[];
  cum: number[];
}

/** The lanes channel's lanes (not its bay), as the web map's lane pieces. */
export function laneDraws(lanes: readonly SemanticHighlight[]): LaneDraw[] {
  return lanes
    .filter(h => h.kind === 'lane')
    .map(h => {
      const coords = pts(h.points);
      return {
        ci: h.colorIndex ?? 0,
        sel: !!h.selected,
        ...(h.widthMetres ? { w: h.widthMetres } : {}),
        k: h.towardStart ? ('in' as const) : ('out' as const),
        coords,
        cum: cumLen(coords),
      };
    });
}

/** The `lanes` source: one line a lane piece. */
export function laneFeatures(draws: readonly LaneDraw[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: draws.map(d => ({
      type: 'Feature' as const,
      properties: { ci: d.ci, k: d.k, sel: d.sel, ...(d.w ? { w: d.w } : {}) },
      geometry: { type: 'LineString' as const, coordinates: d.coords },
    })),
  };
}

/** The `bays` source: the lanes channel's boarding bay (none or one). */
export function bayFeatures(lanes: readonly SemanticHighlight[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: lanes
      .filter(h => h.kind === 'bay')
      .map(h => ({
        type: 'Feature' as const,
        properties: { ci: h.colorIndex ?? 0, ...(h.widthMetres ? { w: h.widthMetres } : {}) },
        geometry: { type: 'LineString' as const, coordinates: pts(h.points) },
      })),
  };
}

/** The `islands` source: each platform in its side's colour, the selected side's at full strength and the others at `dim`. */
export function islandFeatures(islands: readonly SemanticHighlight[], dim: number): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: islands.map(h => ({
      type: 'Feature' as const,
      properties: { id: h.id, ci: h.colorIndex ?? 0, dim: h.selected ? 1 : dim },
      geometry: h.polygon
        ? { type: 'Polygon' as const, coordinates: [pts(h.polygon)] }
        : { type: 'LineString' as const, coordinates: pts(h.points) },
    })),
  };
}

/** The `zebra` source: one dashed line a marked crossing. */
export function crossingFeatures(crossings: readonly SemanticHighlight[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: crossings.map(h => ({
      type: 'Feature' as const,
      properties: { id: h.id },
      geometry: { type: 'LineString' as const, coordinates: pts(h.points) },
    })),
  };
}

/** A boarding side's destination pill (backends/gl-js/labels.ts): its side, where it stands, its text and palette colour. */
export interface SidePill {
  lid: string;
  lon: number;
  lat: number;
  text: string;
  ci: number;
  selected: boolean;
}

/** The callouts channel's boarding-side pills (the route stops' pills are the route overlay's own). */
export function sidePills(callouts: readonly MapCallout[]): SidePill[] {
  return callouts.flatMap(c =>
    c.kind === 'boardingSide' && c.target?.kind === 'stop'
      ? [
          {
            lid: c.target.locationId,
            lon: c.anchor[0],
            lat: c.anchor[1],
            text: c.text,
            ci: c.colorIndex ?? 0,
            selected: c.emphasis === 'selected',
          },
        ]
      : [],
  );
}

/**
 * The stop layer's dot contexts (backends/gl-js/stop-layer.ts `StopContext`). The open place's sides, exactly as written (`sides`), whatever the
 * place list holds: the selected side 6 (its callout draws it) and the others 5, each in its side's colour, only while one of them is
 * selected. With no place open, the place stops channel's home marks: the starred sides 7 and the card in view's side 8 (it glows), in
 * their palette colours (the channel leaves the marks out while a place is open).
 */
export interface PlaceStopStates {
  /** Location id → dot context and colour. */
  states: ReadonlyMap<string, { ctx: number; col: string }>;
  /** The open place (its label is its callout), if any. */
  openPid: string | null;
  /** The card in view's place, and the starred sides' places: always named. */
  activePid: string | null;
  starredPids: ReadonlySet<string>;
}

export const NO_PLACE_STOP_STATES: PlaceStopStates = Object.freeze({
  states: new Map(),
  openPid: null,
  activePid: null,
  starredPids: new Set<string>(),
});

export function placeStopStates(stops: readonly StopPresentation[], sides: SceneSides): PlaceStopStates {
  const states = new Map<string, { ctx: number; col: string }>();
  if (sides.locs.length) {
    // An open place's sides are highlighted only while one of them is selected.
    if (!sides.locs.some(l => l.id === sides.selectedId)) return NO_PLACE_STOP_STATES;
    sides.locs.forEach((l, i) => states.set(l.id, { ctx: l.id === sides.selectedId ? 6 : 5, col: palOf(i).c }));
    const openPid = stops.find(s => s.locationId === sides.selectedId)?.placeId ?? null;
    return { states, openPid, activePid: null, starredPids: new Set() };
  }
  let activePid: string | null = null;
  const starredPids = new Set<string>();
  for (const s of stops) {
    if (s.colorIndex === undefined) continue;
    states.set(s.locationId, { ctx: s.glow ? 8 : 7, col: palOf(s.colorIndex).c });
    if (s.glow) activePid = s.placeId;
    else starredPids.add(s.placeId);
  }
  return { states, openPid: null, activePid, starredPids };
}

/** Whether two `placeStopStates` draw the same. */
export function samePlaceStopStates(a: PlaceStopStates, b: PlaceStopStates): boolean {
  if (a === b) return true;
  if (a.openPid !== b.openPid || a.activePid !== b.activePid || a.states.size !== b.states.size) return false;
  if (a.starredPids.size !== b.starredPids.size || [...a.starredPids].some(p => !b.starredPids.has(p))) return false;
  for (const [lid, s] of a.states) {
    const o = b.states.get(lid);
    if (!o || o.ctx !== s.ctx || o.col !== s.col) return false;
  }
  return true;
}

/**
 * Each side's direction of travel, for its pill to prefer the kerb side (backends/gl-js/labels.ts): two points along its first departure, else
 * along its first approach reversed. From the lanes as loaded, not as cut for drawing.
 */
export function laneHeadings(
  locs: readonly StopLocation[],
  lanes: ReadonlyMap<string, readonly LaneBranchInput[]>,
): Map<string, [Point, Point]> {
  const hd = new Map<string, [Point, Point]>();
  for (const l of locs) {
    const bs = lanes.get(l.id) ?? [],
      o = bs.find(b => b.k === 'out' && b.coords.length > 1),
      i = bs.find(b => b.k === 'in' && b.coords.length > 1);
    const k = Math.min(3, (o ?? i)?.coords.length ?? 0) - 1;
    if (o) hd.set(l.id, [o.coords[0]!, o.coords[k]!]);
    else if (i) hd.set(l.id, [i.coords[k]!, i.coords[0]!]);
  }
  return hd;
}

// The scene's context channels (step 3.4d): what a backend needs to draw the context part of the scene, as pure data built from the map
// intent's context fields, the static data and the renderer's capabilities. One memoised builder per channel (`SceneChannelBuilder`)
// over the channel builders of context-channels.ts: a channel is rebuilt only when an input it reads is a new object or a new value.
//
// The inputs are replaced, never changed in place. A writer that hands the same array again with new contents (the place list, its
// weight function over a mutable index) must still make a new input object: `applySceneWrite` makes one per write, so a write always
// rebuilds what reads it, as before the memo.
//
// The map host takes the map intent's context fields as a `SceneWrite` (presentation/map-intent.ts `MapHost.updateScene`), turns it into
// its inputs with `applySceneWrite` (step 3.4i, which deleted the map intent sink), and draws the channels its builder makes:
// RendererMapHost sends them to the renderer (step 3.4d) on both backends. Its inputs depend on the renderer (`rendererStopCatalog`).
import type { Lang } from '../core/i18n';
import type { PlatformFeature } from '../core/islands';
import { simplifyLine } from '../core/line-simplify';
import { MARK_ACTIVE_COLOR, MARK_STARRED_COLOR } from '../core/zero-state';
import type { Place, StopLocation } from '../core/types';
import { isPlanHighlight, type MapCallout, type RouteGeometry, type SemanticHighlight, type StopPresentation } from '../renderer-api';
import {
  callouts,
  crossingHighlights,
  hiddenFocusStops,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeChannels,
  visibleRouteStops,
  type LaneBranchInput,
  type PlaceScanCounters,
  type RouteMapRenderInput,
} from './context-channels';
import { placeChanged, sameMarks, sceneCatalog, sceneMarks } from './scene-input-rules';

/**
 * The place list, its index by location id and the weight that orders the labels: one object per write of the places. The place stops
 * are memoised on this object, so the weight is read again only on the next places write. A weight function stands for fixed weights
 * (`SceneWrite.places`): new weights come as a new function (bootstrap.ts writes each catalog's own, `CatalogState.weightOf`).
 */
export interface SceneCatalog {
  places: readonly Place[];
  placeIndexByLoc: ReadonlyMap<string, readonly number[]>;
  weightOf: (p: Place) => number;
}

/** The open place's sides (none: no place open), the selected one and the sides' pill texts, by side. */
export interface SceneSides {
  locs: readonly StopLocation[];
  selectedId: string | null;
  labels: readonly string[];
}

/** The zero-state sheet's highlighted sides (location id → palette index) and the card in view's side (it glows). */
export interface SceneMarks {
  byLoc: ReadonlyMap<string, number>;
  active: string | null;
}

/** What the context channels are built from. */
export interface SceneInputs {
  catalog: SceneCatalog;
  lang: Lang;
  /** The renderer draws the city's sides from its own catalog (RendererCapabilities.stopCatalog, contract §17). */
  rendererStopCatalog: boolean;
  sides: SceneSides;
  /** A route is open (the route view's band is set): no boarding-side pills, no home marks. */
  routeMode: boolean;
  marks: SceneMarks;
  /** The free map's carousel card in view (no place open): its side's lanes, in palette colour `ci`. */
  laneFocus: { loc: StopLocation; ci: number } | null;
  /** Lanes by boarding side. */
  lanes: ReadonlyMap<string, readonly LaneBranchInput[]>;
  islands: readonly PlatformFeature[];
  /** The marked crossings near the open place, as coordinate lists. */
  crossings: readonly [number, number][][];
  route: RouteMapRenderInput | null;
  /** Whether the route's context and selected stops show (false: no truthful map band frames them). */
  routeFocusVisible: boolean;
  /** The ride's road ahead (null: none), and whether it is drawn muted. */
  rideAhead: { points: readonly (readonly [number, number])[]; muted: boolean } | null;
  /** The route view's next-bus line (null: none). */
  nextBus: readonly (readonly [number, number])[] | null;
  /** The journey planner's option lines and the trip's marks (features/plan `optionLines`, `optionMarks`); empty: none. */
  planLegs: readonly SemanticHighlight[];
}

/** The route's lines, all its stops, whether any stretch is approximate, and its loop markers (context-channels' `routeChannels`). */
export type RouteChannel = ReturnType<typeof routeChannels>;

/** What a backend draws for the context part of the scene. */
export interface SceneChannels {
  /** The places' sides: the open place's and the highlighted ones with a renderer stop catalog, every side without. */
  placeStops: readonly StopPresentation[];
  /** The open route (null: none). */
  route: RouteChannel | null;
  /** The route's stops to draw: without the focus stops while the focus is hidden. */
  routeStops: readonly StopPresentation[];
  /** The focus stops `routeStops` hides: their hit areas absorb taps (presentation/tap-policy.ts). */
  hiddenFocus: readonly StopPresentation[];
  /** Each boarding side's lanes and the selected side's bay. */
  lanes: readonly SemanticHighlight[];
  islands: readonly SemanticHighlight[];
  crossings: readonly SemanticHighlight[];
  /** The boarding-side pills and the selected route stop's pill. */
  callouts: readonly MapCallout[];
  /** The ride's road ahead: none or one highlight. */
  rideAhead: readonly SemanticHighlight[];
  /** The route view's next-bus line: none or one highlight. */
  nextBus: readonly SemanticHighlight[];
  /** The journey planner's option lines and marks, as written. */
  planLegs: readonly SemanticHighlight[];
}

/** No place open. Frozen: shared by every host and test. */
export const NO_SIDES: SceneSides = Object.freeze({ locs: Object.freeze([]), selectedId: null, labels: Object.freeze([]) });
/** No marks. Frozen, and a map that refuses writes: shared by every host and test. */
export const NO_MARKS: SceneMarks = Object.freeze({ byLoc: frozenMap<string, number>(), active: null });

/** An empty map whose setters throw (a frozen Map still accepts `set`). */
function frozenMap<K, V>(): ReadonlyMap<K, V> {
  const m = new Map<K, V>();
  const refuse = () => {
    throw new TypeError('a frozen map');
  };
  return Object.freeze(Object.assign(m, { set: refuse, delete: refuse, clear: refuse }));
}

/**
 * A write of the scene's inputs: the map intent's context fields, as `MapIntentStore` hands them to a map host (`MapHost.updateScene`).
 * `applySceneWrite` turns one into the next inputs; each host then draws the channels that changed.
 */
export interface SceneWrite {
  /**
   * The place list, and the weight that orders its labels (kept when not given). A weight function stands for fixed weights: the same list
   * with the same function is the same catalog (the gl host hands it on only when either changes), so new weights need a new function.
   */
  places: { list: readonly Place[]; weight?: (p: Place) => number };
  lang: Lang;
  sides: SceneSides;
  islands: readonly PlatformFeature[];
  /** The marked crossings near the open place, as coordinate lists. */
  crossings: readonly [number, number][][];
  /** The card in view's side and the starred sides, in the home marks' palette colours (`colors`: other colours, for tests). */
  marks: { active: string | null; starred: readonly string[]; colors?: { active: number; starred: number } };
  /** The card in view's side (null: none) and its palette colour. */
  laneFocus: { loc: StopLocation | null; ci: number };
  lanes: ReadonlyMap<string, readonly LaneBranchInput[]>;
  rideAhead: SceneInputs['rideAhead'];
  route: RouteMapRenderInput | null;
  routeFocusVisible: boolean;
  planLegs: SceneInputs['planLegs'];
}

/**
 * The scene's inputs after a write, for both map hosts (step 3.4i). Each field given replaces its inputs with new objects, so the
 * memoised builders rebuild what reads them; an input that draws the same keeps its identity, so nothing is rebuilt or redrawn:
 * - the places: a new catalog and place index on every write, even of the same list (its weight may read data that changed);
 * - the sides: another place (or none) clears the previous place's islands and crossings with new empty lists (contract §19 C5); a side
 *   switch keeps them. The lanes stay: the lanes channel draws only the open place's sides, or the card in view's;
 * - the marks: kept when they draw the same (`sameMarks`);
 * - the lane focus: kept when it is the same side in the same colour, or none again;
 * - the route: none shows the focus again (a hide written with no route open does not carry over).
 */
export function applySceneWrite(i: SceneInputs, w: Partial<SceneWrite>, counters: PlaceScanCounters): SceneInputs {
  let s = i;
  if (w.places !== undefined) s = { ...s, catalog: sceneCatalog(w.places.list, w.places.weight ?? s.catalog.weightOf, counters) };
  if (w.lang !== undefined) s = { ...s, lang: w.lang };
  if (w.sides !== undefined) s = { ...s, ...(placeChanged(s.sides, w.sides) ? { islands: [], crossings: [] } : {}), sides: w.sides };
  if (w.islands !== undefined) s = { ...s, islands: w.islands };
  if (w.crossings !== undefined) s = { ...s, crossings: w.crossings };
  if (w.marks !== undefined) {
    const marks = sceneMarks(w.marks, w.marks.colors ?? { active: MARK_ACTIVE_COLOR, starred: MARK_STARRED_COLOR });
    if (!sameMarks(marks, s.marks)) s = { ...s, marks };
  }
  if (w.laneFocus !== undefined) {
    const { loc, ci } = w.laneFocus,
      was = s.laneFocus;
    if (loc ? loc.id !== was?.loc.id || ci !== was?.ci : was) s = { ...s, laneFocus: loc ? { loc, ci } : null };
  }
  if (w.lanes !== undefined) s = { ...s, lanes: w.lanes };
  if (w.rideAhead !== undefined) s = { ...s, rideAhead: w.rideAhead };
  if (w.planLegs !== undefined) s = { ...s, planLegs: w.planLegs };
  if (w.route !== undefined) s = { ...s, route: w.route, ...(w.route ? {} : { routeFocusVisible: true }) };
  if (w.routeFocusVisible !== undefined && w.routeFocusVisible !== s.routeFocusVisible)
    s = { ...s, routeFocusVisible: w.routeFocusVisible };
  return s;
}

/**
 * One context's highlights as the renderer gets them: one array, in the order the parts were last set. `replace` drops a part's old
 * highlights and appends its new ones, so a part set again moves to the end (the v1 wire compares the whole array).
 */
export function replaceHighlights(
  prev: readonly SemanticHighlight[],
  drop: (h: SemanticHighlight) => boolean,
  add: readonly SemanticHighlight[],
): SemanticHighlight[] {
  return [...prev.filter(h => !drop(h)), ...add];
}

/** Which highlights each highlight channel owns in the merged array. */
export const HIGHLIGHT_PART = {
  lanes: (h: SemanticHighlight) => h.kind === 'lane' || h.kind === 'bay',
  islands: (h: SemanticHighlight) => h.kind === 'island',
  crossings: (h: SemanticHighlight) => h.kind === 'crossing',
  rideAhead: (h: SemanticHighlight) => h.id === 'ride-ahead',
  nextBus: (h: SemanticHighlight) => h.id === 'next-bus',
  planLegs: isPlanHighlight,
} as const;

/** The last result of `fn`, while each argument is the same (`Object.is`) as last time. */
export function memoLast<A extends readonly unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { args: A; out: R } | null = null;
  return (...args: A): R => {
    if (last && last.args.length === args.length && last.args.every((a, n) => Object.is(a, args[n]))) return last.out;
    const out = fn(...args);
    last = { args, out };
    return out;
  };
}

/**
 * The channels' memoised builders. Each reads only the inputs its channel depends on and returns its last result while they are the
 * same objects (or values), so an unchanged channel keeps its identity. `counters` receives the place stops' city walks.
 */
export class SceneChannelBuilder {
  constructor(private readonly counters: PlaceScanCounters) {}

  private readonly placeStopsOf = memoLast(
    (catalog: SceneCatalog, lang: Lang, rendererStopCatalog: boolean, sides: SceneSides, routeMode: boolean, marks: SceneMarks) =>
      placeStops(
        {
          places: catalog.places,
          placeIndexByLoc: catalog.placeIndexByLoc,
          weightOf: catalog.weightOf,
          lang,
          rendererStopCatalog,
          selectedLocs: sides.locs,
          selectedLocId: sides.selectedId,
          routeMode,
          marks: marks.byLoc,
          activeMark: marks.active,
        },
        this.counters,
      ),
  );
  private readonly routeOf = memoLast((input: RouteMapRenderInput | null): RouteChannel | null => (input ? routeChannels(input) : null));
  private readonly routeStopsOf = memoLast((route: RouteChannel | null, visible: boolean) =>
    route ? visibleRouteStops(route.stops, visible) : [],
  );
  private readonly hiddenFocusOf = memoLast((route: RouteChannel | null, visible: boolean) =>
    route ? hiddenFocusStops(route.stops, visible) : [],
  );
  private readonly lanesOf = memoLast((sides: SceneSides, laneFocus: SceneInputs['laneFocus'], lanes: SceneInputs['lanes']) =>
    laneHighlights({ selectedLocs: sides.locs, selectedLocId: sides.selectedId, laneFocus, laneData: lanes }),
  );
  private readonly islandsOf = memoLast((islands: readonly PlatformFeature[], sides: SceneSides, laneFocus: SceneInputs['laneFocus']) =>
    islandHighlights(islands, sides.locs, sides.selectedId, laneFocus),
  );
  private readonly crossingsOf = memoLast((lines: readonly [number, number][][]) => crossingHighlights(lines));
  // Memoised on the open place's id, not the catalog: the memo would otherwise hold a replaced place list (and its index) alive.
  private readonly calloutsOf = memoLast(
    (placeId: string | undefined, sides: SceneSides, routeMode: boolean, routeStops: readonly StopPresentation[]) => {
      return callouts({
        routeMode,
        placeId,
        selectedLocs: sides.locs,
        selectedLocId: sides.selectedId,
        locLabels: sides.labels,
        routeStops,
      });
    },
  );
  private readonly rideAheadOf = memoLast((ahead: SceneInputs['rideAhead']): SemanticHighlight[] =>
    ahead && ahead.points.length >= 2
      ? [
          {
            id: 'ride-ahead',
            kind: 'approach',
            // A smoothed path with a point every 5 m, resent as the ride advances: kept to its bends, at 0.1 m precision (was 60–90 KB).
            points: simplifyLine(ahead.points),
            selected: !ahead.muted,
          },
        ]
      : [],
  );
  private readonly nextBusOf = memoLast((points: SceneInputs['nextBus']): SemanticHighlight[] =>
    points ? [{ id: 'next-bus', kind: 'nextBus', points: points.map(p => [p[0], p[1]] as const) }] : [],
  );

  placeStops(i: SceneInputs): readonly StopPresentation[] {
    return this.placeStopsOf(i.catalog, i.lang, i.rendererStopCatalog, i.sides, i.routeMode, i.marks);
  }
  route(i: SceneInputs): RouteChannel | null {
    return this.routeOf(i.route);
  }
  routeStops(i: SceneInputs): readonly StopPresentation[] {
    return this.routeStopsOf(this.route(i), i.routeFocusVisible);
  }
  hiddenFocus(i: SceneInputs): readonly StopPresentation[] {
    return this.hiddenFocusOf(this.route(i), i.routeFocusVisible);
  }
  /** The route's lines (none without a route). */
  routes(i: SceneInputs): readonly RouteGeometry[] {
    return this.route(i)?.routes ?? [];
  }
  lanes(i: SceneInputs): readonly SemanticHighlight[] {
    return this.lanesOf(i.sides, i.laneFocus, i.lanes);
  }
  islands(i: SceneInputs): readonly SemanticHighlight[] {
    return this.islandsOf(i.islands, i.sides, i.laneFocus);
  }
  crossings(i: SceneInputs): readonly SemanticHighlight[] {
    return this.crossingsOf(i.crossings);
  }
  callouts(i: SceneInputs): readonly MapCallout[] {
    // The open place: the first of its sides the place list has (a side newer than the list must not take every pill with it). A place the
    // list leaves out (drop-off only, core/group mapPlaces) is named by its first side: its pills are then its only marks, and a tap on one
    // finds the place by its side (bootstrap.ts tappedPlace).
    const at = i.sides.locs.map(l => i.catalog.placeIndexByLoc.get(l.id)?.[0]).find(n => n !== undefined);
    return this.calloutsOf(at === undefined ? i.sides.locs[0]?.id : i.catalog.places[at]?.id, i.sides, i.routeMode, this.routeStops(i));
  }
  rideAhead(i: SceneInputs): readonly SemanticHighlight[] {
    return this.rideAheadOf(i.rideAhead);
  }
  nextBus(i: SceneInputs): readonly SemanticHighlight[] {
    return this.nextBusOf(i.nextBus);
  }
  planLegs(i: SceneInputs): readonly SemanticHighlight[] {
    return i.planLegs;
  }

  /** Every channel. */
  build(i: SceneInputs): SceneChannels {
    return {
      placeStops: this.placeStops(i),
      route: this.route(i),
      routeStops: this.routeStops(i),
      hiddenFocus: this.hiddenFocus(i),
      lanes: this.lanes(i),
      islands: this.islands(i),
      crossings: this.crossings(i),
      callouts: this.callouts(i),
      rideAhead: this.rideAhead(i),
      nextBus: this.nextBus(i),
      planLegs: this.planLegs(i),
    };
  }
}

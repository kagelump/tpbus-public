// The scene's context channels (step 3.4d): what a backend needs to draw the context part of the scene, as pure data built from the map
// intent's context fields, the static data and the renderer's capabilities. One memoised builder per channel (`SceneChannelBuilder`)
// over the channel builders of context-channels.ts: a channel is rebuilt only when an input it reads is a new object or a new value.
//
// The inputs are replaced, never changed in place. A writer that hands the same array again with new contents (the place list, its
// weight function over a mutable index) must still make a new input object: `sceneCatalog` and the host's writes make one per write, so
// a write always rebuilds what reads it, as before the memo.
//
// NativeMapHost owns a builder and applies its channels (step 3.4d); MapAdapter owns one too and draws its stop context from the same
// channels (step 3.4g: `MapAdapter.drawContext`), and its route (step 3.4h: `MapAdapter.drawRoute`).
import type { Lang } from '../core/i18n';
import type { PlatformFeature } from '../core/islands';
import { simplifyLine } from '../core/line-simplify';
import type { Place, StopLocation } from '../core/types';
import type { MapCallout, RouteGeometry, SemanticHighlight, StopPresentation } from '../renderer-api';
import {
  callouts,
  crossingHighlights,
  hiddenFocusStops,
  indexPlaces,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeChannels,
  visibleRouteStops,
  type LaneBranchInput,
  type PlaceScanCounters,
  type RouteMapRenderInput,
} from './context-channels';

/**
 * The place list, its index by location id and the weight that orders the labels: one object per write of the places. The place stops
 * are memoised on this object, so a weight that reads changing data (main.ts `placeWeight` reads the static index) is only read again
 * on the next places write: whoever changes that data writes the places again in the same task (main.ts `setIndex` does).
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

/** The catalog for a place list: indexes it (one counted walk of the city), so a tap never walks it (#272). */
export function sceneCatalog(places: readonly Place[], weightOf: (p: Place) => number, counters: PlaceScanCounters): SceneCatalog {
  return { places, placeIndexByLoc: indexPlaces(places, counters), weightOf };
}

/** The marks input: the starred sides in `colors.starred`, the active one in `colors.active` (it wins when starred too). */
export function sceneMarks(
  marks: { active: string | null; starred: readonly string[] },
  colors: { active: number; starred: number },
): SceneMarks {
  const byLoc = new Map<string, number>(marks.starred.map(id => [id, colors.starred] as const));
  if (marks.active) byLoc.set(marks.active, colors.active);
  return { byLoc, active: marks.active };
}

/** Whether two marks inputs draw the same: the same sides in the same colours and the same active side. */
export function sameMarks(a: SceneMarks, b: SceneMarks): boolean {
  return a.byLoc.size === b.byLoc.size && [...a.byLoc].every(([id, c]) => b.byLoc.get(id) === c) && a.active === b.active;
}

/** Whether `next` opens another place than `prev` (another set of sides, or none): its islands and crossings go then (contract §19 C5). */
export function placeChanged(prev: SceneSides, next: SceneSides): boolean {
  const ids = new Set(prev.locs.map(l => l.id));
  return next.locs.length !== prev.locs.length || next.locs.some(l => !ids.has(l.id));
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
  private readonly islandsOf = memoLast((islands: readonly PlatformFeature[], sides: SceneSides) =>
    islandHighlights(islands, sides.locs, sides.selectedId),
  );
  private readonly crossingsOf = memoLast((lines: readonly [number, number][][]) => crossingHighlights(lines));
  private readonly calloutsOf = memoLast(
    (catalog: SceneCatalog, sides: SceneSides, routeMode: boolean, routeStops: readonly StopPresentation[]) => {
      // The open place: the first of its sides the place list has (a side newer than the list must not take every pill with it).
      const at = sides.locs.map(l => catalog.placeIndexByLoc.get(l.id)?.[0]).find(n => n !== undefined);
      const placeId = at === undefined ? undefined : catalog.places[at]?.id;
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
    return this.islandsOf(i.islands, i.sides);
  }
  crossings(i: SceneInputs): readonly SemanticHighlight[] {
    return this.crossingsOf(i.crossings);
  }
  callouts(i: SceneInputs): readonly MapCallout[] {
    return this.calloutsOf(i.catalog, i.sides, i.routeMode, this.routeStops(i));
  }
  rideAhead(i: SceneInputs): readonly SemanticHighlight[] {
    return this.rideAheadOf(i.rideAhead);
  }
  nextBus(i: SceneInputs): readonly SemanticHighlight[] {
    return this.nextBusOf(i.nextBus);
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
    };
  }
}

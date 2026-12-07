// The map intent (step 3.3a): what the app wants the map to show, one slot per concern, written by main.ts's sections instead of calling
// the map adapter. This first cut is a write-through store: every write records the slot and makes the adapter calls the section made
// before, at once and in the same order, through a sink (src/app/map-intent-sink.ts). An equal write is still sent (some adapter calls
// do more than set a value), and a write sends only the fields it names, so no section gains or loses a call.
//
// Transitional: the slots carry today's payloads (side lists, lane, island and crossing geometry). The ids-only intent of
// docs/architecture/map-presentation.md, and channels built from it, come with step 3.4, which deletes the sink. Step 3.3b adds the
// route, the place list and the viewport; camera commands stay direct calls until 3.5.
import type { Lang } from '../core/i18n';
import type { ViewThemes } from '../core/theme';
import type { Place, StopLocation } from '../core/types';
import type { Rect } from '../core/stoplabels';
import type { PlatformFeature } from '../core/islands';
import type { CrossingFeature } from '../core/street';
import type { RideProfile } from '../core/ride-power';
import type { VehicleKey } from '../core/prediction/types';
import type { LaneBranchInput, RouteMapRenderInput } from './context-channels';

/** Lanes by boarding side (data/lanes' shards). */
export type LaneMap = Map<string, LaneBranchInput[]>;

/** The map's look, language and place list. Writers: settings (themes), the language store (lang), the static index (places). */
export interface BaseMapIntent {
  themes: ViewThemes;
  lang: Lang;
  /** Every place the map can draw, and the weight that orders their labels. */
  places: { list: readonly Place[]; weight: (p: Place) => number };
}

/** The open stop's map layers. Writer: the stop screen (open, side switch, close, and the async layers of the place it opened). */
export interface StopLayersIntent {
  sides: { locations: readonly StopLocation[]; selectedId: string | null; labels?: readonly string[] };
  islands: readonly PlatformFeature[];
  crossings: readonly CrossingFeature[];
  lanes: LaneMap;
}

/** The zero-state sheet on the free map. Writer: features/home (the card in view, the starred sides, the card's lanes). */
export interface HomeMapIntent {
  marks: { active: string | null; starred: readonly string[] };
  laneFocus: { location: StopLocation | null; colorIndex: number };
  lanes: LaneMap;
}

/** The device location and heading. Writer: the location section (fix, compass, course). */
export interface LocationMapIntent {
  you: { lonLat: [number, number]; accuracyM: number | null; stale: boolean } | null;
  heading: number | null;
}

/** The ride. Writer: the journey section (the road ahead, the framing watches on the bus, the power profile). */
export interface JourneyMapIntent {
  /** The road ahead (null points: none), and whether the whole route is drawn faint; `muted` is sent only when the writer gave it. */
  ahead: { points: readonly (readonly [number, number])[] | null; muted?: boolean };
  /** Framing watches on the followed bus (margins in pt; none given when the ride ends). */
  watches: { vehicle: VehicleKey | null; marginsPt?: readonly number[] };
  profile: RideProfile | null;
}

/** The open route. Writers: the route screen (overlay, focus visibility) and the route chrome measure (chrome). */
export interface RouteMapIntent {
  /** What the route draws (null: no route on the map). */
  overlay: RouteMapRenderInput | null;
  /** Whether the context and selected stop markers (and their name pills) show: false when no truthful map band frames them. */
  focusVisible: boolean;
  /** The controls drawn over the map and the map area left visible: the route view's pills and chip keep to them. */
  chrome: { band: Rect; rects: Rect[] };
}

/**
 * The map's page frame. Writer: the layout pass and the screens' exits. Whether the map takes gestures is not here: the sheet controller
 * sets it too (ui/controller), so it moves with the camera in step 3.5.
 */
export interface ViewportMapIntent {
  /** Pixels at the top of the map under the page's top bar or sheet. */
  topPadding: number;
}

export interface MapIntent {
  base: Partial<BaseMapIntent>;
  stop: Partial<StopLayersIntent>;
  home: Partial<HomeMapIntent>;
  location: Partial<LocationMapIntent>;
  journey: Partial<JourneyMapIntent>;
  route: Partial<RouteMapIntent>;
  viewport: Partial<ViewportMapIntent>;
}

/** The adapter calls a write makes, one per field (src/app/map-intent-sink.ts binds them to the backend). */
export interface MapIntentSink {
  themes(themes: ViewThemes): void;
  lang(lang: Lang): void;
  places(list: readonly Place[], weight: (p: Place) => number): void;
  sides(locations: readonly StopLocation[], selectedId: string | null, labels?: readonly string[]): void;
  islands(features: readonly PlatformFeature[]): void;
  crossings(features: readonly CrossingFeature[]): void;
  lanes(lanes: LaneMap): void;
  marks(marks: HomeMapIntent['marks']): void;
  laneFocus(location: StopLocation | null, colorIndex: number): void;
  you(you: LocationMapIntent['you']): void;
  heading(deg: number | null): void;
  rideAhead(points: JourneyMapIntent['ahead']['points'], muted?: boolean): void;
  rideWatches(vehicle: VehicleKey | null, marginsPt?: readonly number[]): void;
  rideProfile(profile: RideProfile | null): void;
  route(overlay: RouteMapRenderInput | null): void;
  routeFocusVisible(visible: boolean): void;
  routeChrome(chrome: RouteMapIntent['chrome']): void;
  topPadding(px: number): void;
}

/**
 * The write-through intent store. Each `write*` records the fields it is given and sends them, synchronously, in the slot's fixed field
 * order (the order the sections called the adapter in). Fields not named are neither recorded nor sent.
 */
export class MapIntentStore {
  private state: MapIntent = { base: {}, stop: {}, home: {}, location: {}, journey: {}, route: {}, viewport: {} };

  constructor(private sink: MapIntentSink) {}

  /** The intent as last written (for diagnostics and, from step 3.4, the channel builders). */
  get intent(): Readonly<MapIntent> {
    return this.state;
  }

  writeBase(p: Partial<BaseMapIntent>): void {
    this.state = { ...this.state, base: { ...this.state.base, ...p } };
    if (p.themes !== undefined) this.sink.themes(p.themes);
    if (p.lang !== undefined) this.sink.lang(p.lang);
    if (p.places !== undefined) this.sink.places(p.places.list, p.places.weight);
  }

  /** Order: sides, islands, crossings, lanes (closing a stop clears the first three, in that order). */
  writeStop(p: Partial<StopLayersIntent>): void {
    this.state = { ...this.state, stop: { ...this.state.stop, ...p } };
    if (p.sides !== undefined) this.sink.sides(p.sides.locations, p.sides.selectedId, p.sides.labels);
    if (p.islands !== undefined) this.sink.islands(p.islands);
    if (p.crossings !== undefined) this.sink.crossings(p.crossings);
    if (p.lanes !== undefined) this.sink.lanes(p.lanes);
  }

  /** Order: marks, lane focus, lanes. */
  writeHome(p: Partial<HomeMapIntent>): void {
    this.state = { ...this.state, home: { ...this.state.home, ...p } };
    if (p.marks !== undefined) this.sink.marks(p.marks);
    if (p.laneFocus !== undefined) this.sink.laneFocus(p.laneFocus.location, p.laneFocus.colorIndex);
    if (p.lanes !== undefined) this.sink.lanes(p.lanes);
  }

  /** Order: you, heading. `you: null` hides the dot. */
  writeLocation(p: Partial<LocationMapIntent>): void {
    this.state = { ...this.state, location: { ...this.state.location, ...p } };
    if (p.you !== undefined) this.sink.you(p.you);
    if (p.heading !== undefined) this.sink.heading(p.heading);
  }

  /** Order: ahead, watches, profile. */
  writeJourney(p: Partial<JourneyMapIntent>): void {
    this.state = { ...this.state, journey: { ...this.state.journey, ...p } };
    if (p.ahead !== undefined) this.sink.rideAhead(p.ahead.points, p.ahead.muted);
    if (p.watches !== undefined) this.sink.rideWatches(p.watches.vehicle, p.watches.marginsPt);
    if (p.profile !== undefined) this.sink.rideProfile(p.profile);
  }

  /** Order: overlay, focus visibility, chrome. */
  writeRoute(p: Partial<RouteMapIntent>): void {
    this.state = { ...this.state, route: { ...this.state.route, ...p } };
    if (p.overlay !== undefined) this.sink.route(p.overlay);
    if (p.focusVisible !== undefined) this.sink.routeFocusVisible(p.focusVisible);
    if (p.chrome !== undefined) this.sink.routeChrome(p.chrome);
  }

  /** The top padding. */
  writeViewport(p: Partial<ViewportMapIntent>): void {
    this.state = { ...this.state, viewport: { ...this.state.viewport, ...p } };
    if (p.topPadding !== undefined) this.sink.topPadding(p.topPadding);
  }
}

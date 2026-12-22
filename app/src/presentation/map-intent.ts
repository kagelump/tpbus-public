// The map intent (step 3.3a): what the app wants the map to show, one slot per concern, written by bootstrap.ts's sections instead of calling
// the map host. A write-through store: every write records the slot and hands its fields at once, in the slot's fixed order, to the map
// host (`MapHost`): the context fields as a `SceneWrite` (presentation/scene-channels.ts), from which both hosts build their scene
// channels (step 3.4i, which deleted the map intent sink, src/app/map-intent-sink.ts), the rest as the host's own setters. An equal
// write is still handed on (the host's `applySceneWrite` keeps an input that draws the same, so nothing is redrawn), and a write hands
// on only the fields it names.
//
// Transitional: the slots carry today's payloads (side lists, lane, island and crossing geometry). The ids-only intent of
// docs/architecture/map-presentation.md comes later; camera commands stay direct calls until 3.5.
import type { Lang } from '../core/i18n';
import type { ViewThemes } from '../core/theme';
import type { Place, StopLocation } from '../core/types';
import type { PlatformFeature } from '../core/islands';
import type { CrossingFeature } from '../core/street';
import type { RideProfile } from '../core/ride-power';
import type { VehicleKey } from '../core/prediction/types';
import type { LaneBranchInput, RouteMapRenderInput } from './context-channels';
import type { SceneWrite } from './scene-channels';
import type { SemanticHighlight } from '../renderer-api';

/** Lanes by boarding side (services/geo-bundles' `lanesFor`, from core/lane-shards' shards). */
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

/** The zero-state sheet on the free map. Writer: features/home (the card in view, the starred sides, the card's lanes, platforms and crossings). */
export interface HomeMapIntent {
  marks: { active: string | null; starred: readonly string[] };
  laneFocus: { location: StopLocation | null; colorIndex: number };
  lanes: LaneMap;
  /** The card in view's mapped bus platforms and the marked crossings around it (the same scene inputs as an open stop's). */
  islands: readonly PlatformFeature[];
  crossings: readonly CrossingFeature[];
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

/** The journey planner's options. Writer: features/plan (the options' lines and the trip's marks; empty: none). */
export interface PlanMapIntent {
  legs: readonly SemanticHighlight[];
}

/** The open route. Writer: the route screen (overlay, focus visibility). */
export interface RouteMapIntent {
  /** What the route draws (null: no route on the map). */
  overlay: RouteMapRenderInput | null;
  /** Whether the context and selected stop markers (and their name pills) show: false when no truthful map band frames them. */
  focusVisible: boolean;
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
  plan: Partial<PlanMapIntent>;
  viewport: Partial<ViewportMapIntent>;
}

/**
 * What the store writes to: the map host (RendererMapHost). The context fields go to `updateScene`, one field a call, as a
 * `SceneWrite`; the host turns each into its scene inputs (scene-channels.ts `applySceneWrite`) and draws the channels that changed.
 */
export interface MapHost {
  updateScene(w: Partial<SceneWrite>): void;
  setThemes(themes: ViewThemes): void;
  setYou(lonLat: [number, number] | null, opts?: { accuracyM?: number | null; stale?: boolean }): void;
  setHeading(deg: number | null): void;
  /** Framing watches on the followed bus: native only (the web map's Smart Follow projects the bus itself). */
  setRideWatches?(vehicle: VehicleKey | null, marginsPt?: readonly number[]): void;
  setRideProfile(profile: RideProfile | null): void;
  setTopPadding(px: number): void;
}

/**
 * The write-through intent store. Each `write*` records the fields it is given and hands them to the host, synchronously, in the slot's
 * fixed field order (the order the sections called the map in). Fields not named are neither recorded nor handed on.
 */
export class MapIntentStore {
  private state: MapIntent = { base: {}, stop: {}, home: {}, location: {}, journey: {}, route: {}, plan: {}, viewport: {} };

  constructor(private host: MapHost) {}

  /** The intent as last written (for diagnostics). */
  get intent(): Readonly<MapIntent> {
    return this.state;
  }

  writeBase(p: Partial<BaseMapIntent>): void {
    this.state = { ...this.state, base: { ...this.state.base, ...p } };
    if (p.themes !== undefined) this.host.setThemes(p.themes);
    if (p.lang !== undefined) this.host.updateScene({ lang: p.lang });
    if (p.places !== undefined) this.host.updateScene({ places: { list: p.places.list, weight: p.places.weight } });
  }

  /** Order: sides, islands, crossings, lanes (closing a stop clears the first three, in that order). */
  writeStop(p: Partial<StopLayersIntent>): void {
    this.state = { ...this.state, stop: { ...this.state.stop, ...p } };
    if (p.sides !== undefined)
      this.host.updateScene({ sides: { locs: p.sides.locations, selectedId: p.sides.selectedId, labels: p.sides.labels ?? [] } });
    if (p.islands !== undefined) this.host.updateScene({ islands: p.islands });
    if (p.crossings !== undefined) this.host.updateScene({ crossings: p.crossings.map(f => [...f.coords]) });
    if (p.lanes !== undefined) this.host.updateScene({ lanes: p.lanes });
  }

  /** Order: marks, lane focus, lanes, islands, crossings. */
  writeHome(p: Partial<HomeMapIntent>): void {
    this.state = { ...this.state, home: { ...this.state.home, ...p } };
    if (p.marks !== undefined) this.host.updateScene({ marks: p.marks });
    if (p.laneFocus !== undefined) this.host.updateScene({ laneFocus: { loc: p.laneFocus.location, ci: p.laneFocus.colorIndex } });
    if (p.lanes !== undefined) this.host.updateScene({ lanes: p.lanes });
    if (p.islands !== undefined) this.host.updateScene({ islands: p.islands });
    if (p.crossings !== undefined) this.host.updateScene({ crossings: p.crossings.map(f => [...f.coords]) });
  }

  /** Order: you, heading. `you: null` hides the dot. */
  writeLocation(p: Partial<LocationMapIntent>): void {
    this.state = { ...this.state, location: { ...this.state.location, ...p } };
    if (p.you) this.host.setYou(p.you.lonLat, { accuracyM: p.you.accuracyM, stale: p.you.stale });
    else if (p.you === null) this.host.setYou(null);
    if (p.heading !== undefined) this.host.setHeading(p.heading);
  }

  /** Order: ahead, watches, profile. */
  writeJourney(p: Partial<JourneyMapIntent>): void {
    this.state = { ...this.state, journey: { ...this.state.journey, ...p } };
    if (p.ahead !== undefined)
      this.host.updateScene({ rideAhead: p.ahead.points ? { points: p.ahead.points, muted: p.ahead.muted ?? false } : null });
    if (p.watches !== undefined) {
      if (p.watches.marginsPt === undefined) this.host.setRideWatches?.(p.watches.vehicle);
      else this.host.setRideWatches?.(p.watches.vehicle, p.watches.marginsPt);
    }
    if (p.profile !== undefined) this.host.setRideProfile(p.profile);
  }

  /** Order: overlay, focus visibility. */
  writeRoute(p: Partial<RouteMapIntent>): void {
    this.state = { ...this.state, route: { ...this.state.route, ...p } };
    if (p.overlay !== undefined) this.host.updateScene({ route: p.overlay });
    if (p.focusVisible !== undefined) this.host.updateScene({ routeFocusVisible: p.focusVisible });
  }

  /** The planner's lines. */
  writePlan(p: Partial<PlanMapIntent>): void {
    this.state = { ...this.state, plan: { ...this.state.plan, ...p } };
    if (p.legs !== undefined) this.host.updateScene({ planLegs: p.legs });
  }

  /** The top padding. */
  writeViewport(p: Partial<ViewportMapIntent>): void {
    this.state = { ...this.state, viewport: { ...this.state.viewport, ...p } };
    if (p.topPadding !== undefined) this.host.setTopPadding(p.topPadding);
  }
}

/**
 * The prediction contract: what the app may ask of a predictor, and the shapes of its answers. Every consumer outside the
 * predictor types against these, so the production predictor (kept private) and a public reference one are interchangeable.
 * Types only; no behaviour.
 */
import type { Id, StaticIndex } from '../types';
import type { RouteShape } from '../geometry/route-shape';
import type { PassedEvidence } from '../stop-events';
import type { City, Clock } from '../../ports';
import type { DirBundle } from '../signals/direction';
import type { Batch, PatternKey, Prediction, SourceId, TimedArrivalEvidence, VehicleKey } from './types';

export interface PredictOpts {
  horizonMs?: number;
  clampPast?: boolean;
}
/** A bus where the renderer is drawing it right now; `s` is null while it is not matched to the route. */
export interface DrawnPosition {
  lat: number;
  lon: number;
  s: number | null;
}
/** `previous-leg`: still on the other direction, or in the turnaround between them; `may-short-turn`: on the other direction of a route
 *  with half-route branches, before reaching its end, so it may turn back early; `reported-past`: the bus's own stop events say it left
 *  the stop or reached one after it (core/stop-events). */
export type CandidateReason = 'approaching' | 'previous-leg' | 'may-short-turn' | 'passed' | 'reported-past' | 'off-route' | 'unrelated';
export interface BusCandidate {
  vehicle: VehicleKey;
  lat: number;
  lon: number;
  reason: CandidateReason;
  /** Along the route to the stop; null unless approaching. */ distanceM: number | null;
  stopsAway: number | null;
  /** `reported-past` only: record time (source clock) of the stop event that says so. */
  at?: number;
  /**
   * `approaching` only, when the bus's newest GPS report is itself matched to this direction: that report's time (source clock) and how
   * far along the route it puts the bus before the stop (negative past it). Unlike `distanceM`, never a guess past the report.
   */
  report?: { t: number; toStopM: number };
}
export interface NextBus extends BusCandidate {
  distanceM: number;
  stopsAway: number;
  /** Whether the bus's GPS reports say it is low-floor (`BusFix.lowFloor`). A predictor leaves it out: services/fleet adds it to its pick. */
  lowFloor?: boolean;
  /** The vehicle registry lists the bus with a wheelchair lift or ramp; absent when it does not, or is not known. Added by services/fleet like `lowFloor`. */
  liftRamp?: true;
}
export interface NextBusResult {
  next: NextBus | null;
  /**
   * Why there is a candidate list but no pick. `eta-before-departure`: a bus reported leaving the stop, and the estimate is still due and
   * was published too soon after that to be about a later bus.
   */
  held?: 'no-eta' | 'too-far-for-eta' | 'none-approaching' | 'eta-before-departure';
  candidates: BusCandidate[];
}

/** Options of `nextBusToStop`: where the renderer draws each bus, and the stop events' verdict that a bus already left the stop. */
export interface NextBusOpts extends PredictOpts {
  drawn?: (vehicle: VehicleKey) => DrawnPosition | null;
  reportedPast?: (vehicle: VehicleKey, gps: { t: number; s: number } | undefined) => PassedEvidence | null;
}

/** A bus as a View draws it: the prediction plus its smoothed display position and fade. */
export interface DrawnBus extends Prediction {
  locationId: Id | '';
  displayLat: number;
  displayLon: number;
  displayHeading: number;
  displayS: number | null;
  /** 0..1: fades in when a bus enters the view and out when it leaves. */
  fade: number;
  /** How old the newest report is right now (source clock), seconds. */
  liveAgeS: number;
  /** The bus's hide limit (scope.ts `hideLimitS`), seconds: once `liveAgeS` passes it the bus is hidden, unless the view pins it. */
  hideAfterS: number;
}
/** The predictor as the app sees it: positions come out through a View; these are the direct questions. */
export interface BusPositionSource {
  /** The static index the predictor works on (a new one is handed over with `setIndex`). */
  readonly index: StaticIndex;
  /** Bumps whenever the buses or the models change. */
  readonly revision: number;
  /** The route shape a pattern's `s` values refer to. */
  shapeFor(pattern: PatternKey): RouteShape | null;
  /** Now on a source's clock (the feed's own time), by its estimated offset. */
  sourceNow(source?: SourceId): number;
  /** The estimated offset of a source's clock; null until a batch from it was seen. */
  clockStatus(source?: SourceId): { offsetMs: number | null };
  /** The next bus to stop occurrence `occurrence` of `pattern`, judged at source time `t` with the arrival estimate `eta`. */
  nextBusToStop(pattern: PatternKey, occurrence: number, eta: TimedArrivalEvidence | null, t?: number, o?: NextBusOpts): NextBusResult;
  /** Called after each change with the vehicles it touched. */
  subscribe(fn: (ev: { revision: number; changed: VehicleKey[]; source: SourceId }) => void): () => void;
}

/** The buses one scope shows, as a renderer samples them on its own animation clock. */
export interface FleetView {
  /** Bumps when the data or the membership changed (renderers rebuild trails and labels then). */
  readonly revision: number;
  /** How many buses are in the scope before the cap (the HUD count). */
  readonly inBox: number;
  /** Stop scopes: each approaching bus and the side of the stop it will board at; null otherwise. */
  readonly approachingSides: ReadonlyMap<VehicleKey, Id | ''> | null;
  /** The buses to draw at device time `deviceNow`. */
  frame(deviceNow: number): DrawnBus[];
  /** Where a bus is along its pattern at source time `t`, and its speed (native track sampling). */
  along(vehicle: VehicleKey, t: number): { s: number; v: number; pattern: PatternKey } | null;
  /** The route shape a pattern's `s` values refer to. */
  shapeFor(pattern: PatternKey): RouteShape | null;
  /** A bus's recent reports, for the debug dots. */
  dots(vehicle: VehicleKey, sinceMs?: number): { t: number; lat: number; lon: number; ageS: number; newest: boolean }[];
  /** How far behind the newest reports the view plays: `adaptive`, or fixed milliseconds. */
  setDelay(d: 'adaptive' | number): void;
  /** The bus never hidden for its silence (the ridden one, renderer contract §7), or null. */
  pin(vehicle: VehicleKey | null): void;
  /** Re-judge the scope's membership on the next frame (its bounds moved). */
  invalidateScope(): void;
  /** Where detail matters most (the open stop on the map's view), or null; an implementation may ignore it. */
  focus(spec: ScopeSpec | null): void;
  dispose(): void;
}

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}
/** Which buses a view shows. */
export type ScopeSpec =
  | { kind: 'stop'; locationIds: Id[] }
  | { kind: 'pattern'; pattern: PatternKey }
  | { kind: 'route'; routeId: Id }
  | {
      kind: 'bbox';
      bounds: () => BBox;
      /** At most `max` buses, nearest the centre (read each evaluation: both are live tuning). */ limit?: () => {
        max: number;
        lat: number;
        lon: number;
      };
    };
export interface FleetViewOptions {
  /** 'adaptive' follows the measured report age; a number is a fixed delay in ms (0 = best guess for now). */
  delay: 'adaptive' | number;
  /** How far past a bus's newest report it may be guessed along the route. */
  horizonMs?: number;
  scope: ScopeSpec;
  maxTurnDegPerS?: number;
  /** A correction bigger than this (m) re-places the bus (fade out and in) instead of gliding to the new position. */
  snapM?: number;
  /** Buses of one route direction queue: a follower is never guessed or drawn beyond the bus ahead minus `gapM`, unless a fresh report proves it passed. Off when omitted. */
  convoy?: { gapM: number };
}

/** Route shapes by pattern, built for one static index (stop-to-stop, or road-following). */
export type ShapeSource = { get(pattern: string): RouteShape | null };
export type ShapeFactory = (index: StaticIndex) => ShapeSource;

/** The predictor as the fleet service drives it: fed batches and a static index, asked for views. */
export interface Predictor extends BusPositionSource {
  /** A new static index: every reference to the old one is dropped. */
  setIndex(index: StaticIndex): void;
  /** The route shapes to match buses to. */
  setShapes(factory: ShapeFactory): void;
  /** One city's GPS batch. */
  ingest(batch: Batch): unknown;
  /** A view of the buses in one scope. */
  view(opts: FleetViewOptions): FleetView;
  /** `cities` are being shown: the implementation may load what it needs for them (each once). */
  prepare(cities: readonly City[]): void;
}
export interface PredictorInit {
  /** The device clock; source clocks are estimated from the batches. */
  clock: Clock;
  index: StaticIndex;
}
/** Makes the predictor. Which implementation a build has is chosen at build time (`@tpbus/predictor`, src/app/predictor.ts). */
export interface PredictorFactory {
  readonly id: string;
  create(init: PredictorInit): Predictor;
}
/** What the app hands the predictor module (`createPredictor`). */
export interface PredictorEnv {
  /** Whether the bus simulator may run (`?sim=0` turns it off); an implementation without one ignores it. */
  simEnabled: boolean;
  /** Timing and coverage notes. */
  log(msg: string, fields: Record<string, string | number>): void;
  /** The app's geo bundles (services/geo-bundles), so a predictor that reads one shares its fetch with the map. Tests with no bundles
   *  pass `NO_GEO`. */
  geo: PredictorGeo;
}
/** The geo bundles a predictor may read. */
export interface PredictorGeo {
  /** The per-approach signal directions (the bus simulator's signal states); null when unavailable. */
  signalDirections(): Promise<DirBundle | null>;
}
/** No geo bundles: every one is unavailable (tests). */
export const NO_GEO: PredictorGeo = { signalDirections: async () => null };

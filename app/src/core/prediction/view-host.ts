/**
 * What the public fleet view (`view.ts`, `scope.ts`) asks of a predictor (#543): its predictions, matched reports and scope queries,
 * on its source clock. A predictor that implements this gets the shared view (playback clock, smoothing, fade, convoy order) for free.
 */
import type { RouteShape } from '../geometry/route-shape';
import type { Id } from '../types';
import type { PredictOpts } from './contract';
import type { BBox } from './contract';
import type { Approach, ApproachOpts, BusFix, MatchPt, PatternKey, Prediction, SourceId, VehicleKey } from './types';

export interface ViewHost {
  /** Bumps when any bus's state changes (the view re-judges its scope on a change). */
  readonly revision: number;
  /** Where a bus is at source time `t` (now when omitted); null when unknown. */
  predict(vehicle: VehicleKey, t?: number, o?: PredictOpts): Prediction | null;
  shapeFor(pattern: PatternKey): RouteShape | null;
  /** A point `s` along a pattern plus an east/north offset in the pattern's frame. */
  positionAt(pattern: PatternKey, s: number, offset: { x: number; y: number }): { lat: number; lon: number; heading: number } | null;
  /** The playback timeline: source time at device time `deviceMs`. */
  sourceAtDevice(deviceMs: number, source?: SourceId): number;
  /** The playback delay for an adaptive view. */
  delayMs(): number;
  /** A bus's reports, oldest first; and those matched to its pattern. */
  rawFixes(vehicle: VehicleKey): readonly BusFix[];
  matchPts(vehicle: VehicleKey): readonly MatchPt[];
  /** Scope queries (scope.ts). */
  routeBuses(pattern: PatternKey, t?: number, o?: PredictOpts): Prediction[];
  busesOnPattern(pattern: PatternKey, t?: number, o?: PredictOpts): Prediction[];
  busesApproaching(locationId: Id, t?: number, o?: ApproachOpts & PredictOpts): Approach[];
  busesInBBox(
    b: BBox,
    t?: number,
    o?: PredictOpts & { includeUnmatched?: boolean; limit?: { max: number; lat: number; lon: number } },
  ): Prediction[];
  /** How many buses the last box query found before any cap (diagnostics). */
  readonly lastInBox: number;
  /** Which buses `owner` (a view) wants simulated, null: none; and hand a few newly relevant ones to the simulator. A predictor with no
   * simulator ignores both. */
  simulateFor(owner: object, keys: VehicleKey[] | null): void;
  feedSim(): number;
}

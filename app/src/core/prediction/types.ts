// Shared types for the bus position predictor (see docs/bus-predictor.md). Everything here is plain data.
import type { City, Direction, Id } from '../types';

/** A bus feed's source; for now one per city, so an alias of City (sources and geography may part later). */
export type SourceId = City;
/** `tpe:409-FY`: plate ids are only unique within a source. */
export type VehicleKey = `${SourceId}:${string}`;
/** Same key as `StaticIndex.sequences`: `${routeId}:${direction}`. */
export type PatternKey = `${Id}:${Direction}`;

/** One normalised GPS report. `t` is on the SOURCE clock (UTC ms), never the device's. */
export interface BusFix {
  vehicle: VehicleKey;
  source: SourceId;
  /** Route.Id, mapped from the feed's branch id; null when the branch is unknown to the static index. */
  routeId: Id | null;
  pathId: string | null;
  dir: Direction | null;
  lat: number;
  lon: number;
  /** null = not reported; 0 is a real "stopped". */
  speedMps: number | null;
  /** null when missing. A stopped bus's azimuth is meaningless and is ignored by matching. */
  azDeg: number | null;
  t: number;
  status: 'normal' | 'event' | 'endingDuty';
  /** The feed's vehicle kind: true a low-floor bus, false an ordinary one, absent when the feed does not say. Display only: no predictor reads it. */
  lowFloor?: boolean;
}
/** One poll of one source. */
export interface Batch {
  source: SourceId;
  /** Source clock when the snapshot was published (`UpdateTime`); null if the source gives none. */
  publishedAt: number | null;
  /** DEVICE clock when the body finished downloading. */
  receivedAt: number;
  fixes: BusFix[];
  /** Parse-level drops by reason. */
  dropped: Record<string, number>;
}
export interface Clock {
  now(): number;
}
export interface TimedArrivalEvidence {
  etaSeconds: number;
  sourceUpdatedAt: number;
  predictionExpiresAt?: number;
}

export type Quality =
  | 'interpolated' // between two accepted fixes
  | 'extrapolated' // past the newest fix, inside the horizon, along the route
  | 'held' // past the horizon: frozen, uncertainty still growing
  | 'stale' // newest fix too old to present as live
  | 'offRoute' // not on its pattern (detour / deadhead): raw GPS, no route model
  | 'unresolved'; // could not tell which leg of the pattern it is on yet: raw GPS

export interface Prediction {
  vehicle: VehicleKey;
  routeId: Id | null;
  pathId: string | null;
  dir: Direction | null;
  pattern: PatternKey | null;
  /** Source-clock time this answers. */
  t: number;
  lat: number;
  lon: number;
  headingDeg: number;
  /** Metres along the pattern; null when not route-matched. */
  s: number | null;
  /** Where the bus is relative to the route path at `s`, east/north metres in the pattern's local frame: keeps it on its GPS trail where the stop-to-stop path cuts a corner. */
  offset: { x: number; y: number };
  /** Length of `offset`, metres. */
  lateralM: number;
  /** Index (in the pattern) of the last stop already passed; -1 before the first; null when not matched. */
  stopIndex: number | null;
  speedMps: number;
  /** 1-sigma along-route uncertainty, metres. */
  sigmaM: number;
  quality: Quality;
  newestFixT: number;
  /** (t - newestFixT) in seconds. Negative for queries in the past of the newest fix. */
  ageS: number;
}

export interface Approach {
  prediction: Prediction;
  pattern: PatternKey;
  /** Index of the boarding stop on the pattern. */
  stopIndex: number;
  /** boarding stopIndex - prediction.stopIndex: 0 = between the previous stop and this one, negative = passed. */
  stopsAway: number;
  /** stopS - s; negative once passed. */
  metresAway: number;
  /** Rough time to the stop from position alone. */
  etaFromPositionS: { lo: number; mid: number; hi: number };
}
export interface ApproachOpts {
  maxStops?: number;
  maxMetres?: number;
  includePassedM?: number;
}

export type RejectReason = 'duplicate' | 'future' | 'late' | 'jump' | 'badCoords';
export interface IngestReport {
  accepted: number;
  rejected: Record<RejectReason, number>;
  changed: VehicleKey[];
  offsetMs: number | null;
}

/** A report matched to a pattern: source-clock time and metres along it. */
export interface MatchPt {
  t: number;
  s: number;
  /** where the fix lies relative to the path point at s: east/north metres (a fixed vector, so it cannot swing around when the path turns sharply) */ ex: number;
  ey: number;
  /** reported speed, m/s */ v: number | null;
}

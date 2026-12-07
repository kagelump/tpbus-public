import { angDiff } from './geometry/frame';
import { RouteShape } from './geometry/route-shape';
import { validRideCoordinate, validRideDestination, type RideReason, type RideRouteSnapshot } from './ride-reminder';

export interface RideFix {
  longitude: number;
  latitude: number;
  accuracyM: number;
  timestampMs: number;
  speedMps?: number;
  headingDegrees?: number;
}

type FixReason = Extract<RideReason, 'location-stale' | 'location-inaccurate' | 'off-route' | 'ambiguous' | 'implausible-motion'>;
export type RideMatch =
  | { state: 'acquiring' | 'uncertain'; reason?: FixReason }
  | {
      state: 'tracking' | 'approaching' | 'missed';
      confidence: 'high' | 'medium';
      progressM: number;
      lastPassedOccurrence?: number;
      nextOccurrence?: number;
      remainingStops: number;
      remainingDistanceM: number;
      alert?: 'next-stop' | 'qualified';
    };

interface Hypothesis {
  progressM: number;
  lastPassedOccurrence: number;
  lateralM: number;
  consecutive: number;
  forwardSteps: number;
  forwardFromM: number;
  lastAdvanceAtMs?: number;
  speedMps: number;
  reliable: boolean;
}

const FRESH_MS = 15_000;
const MAX_GAP_MS = 25_000;
const MAX_SPEED_MPS = 32;
const MIN_ADVANCE_M = 5;
const MIN_ALERT_DISTANCE_M = 12;
const MAX_CANDIDATES = 12;

/** Deterministic reference matcher. The native runtime owns its location input and any alert side effects. */
export class RideReminderMatcher {
  private readonly shape: RouteShape;
  private hypotheses: Hypothesis[] = [];
  private lastFixAtMs = -Infinity;
  private boardingOccurrence: number | undefined;
  private destinationOccurrence: number;

  constructor(
    private readonly route: RideRouteSnapshot,
    destinationOccurrence: number,
    boardingOccurrence?: number,
  ) {
    if (!validRideDestination(route, destinationOccurrence, boardingOccurrence)) throw new RangeError('invalid-destination');
    const vertices = route.stops.map(stop => stop.vertex);
    if (route.mode || !vertices.every(vertex => vertex !== undefined)) throw new RangeError('unsupported-snapshot');
    this.destinationOccurrence = destinationOccurrence;
    this.boardingOccurrence = boardingOccurrence;
    this.shape = new RouteShape(
      route.routeId,
      route.coordinates.map(([lon, lat]) => ({ lon, lat })),
      vertices,
      'road',
    );
  }

  /** A destination change needs a fresh, unambiguous match and lies ahead of that match. */
  updateDestination(occurrence: number, nowMs: number): boolean {
    const current = this.uniqueHypothesis();
    if (
      !validRideDestination(this.route, occurrence, this.boardingOccurrence) ||
      !current?.reliable ||
      current.consecutive < 2 ||
      !Number.isFinite(nowMs) ||
      nowMs < this.lastFixAtMs ||
      nowMs - this.lastFixAtMs > FRESH_MS ||
      this.shape.stopS[occurrence]! - current.progressM <= MIN_ALERT_DISTANCE_M
    ) {
      return false;
    }
    this.destinationOccurrence = occurrence;
    return true;
  }

  accept(fix: RideFix, nowMs: number): RideMatch {
    const { timestampMs, accuracyM, latitude, longitude, speedMps, headingDegrees } = fix;
    if (
      !Number.isFinite(nowMs) ||
      !Number.isFinite(timestampMs) ||
      timestampMs <= this.lastFixAtMs ||
      timestampMs > nowMs + 1_000 ||
      nowMs - timestampMs > FRESH_MS
    ) {
      return { state: 'uncertain', reason: 'location-stale' };
    }

    const elapsed = (timestampMs - this.lastFixAtMs) / 1_000;
    const recent = elapsed * 1_000 <= MAX_GAP_MS ? this.hypotheses : [];
    this.lastFixAtMs = timestampMs;
    if (!validRideCoordinate(longitude, latitude) || !Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > 45) {
      this.hypotheses = [];
      return { state: 'uncertain', reason: 'location-inaccurate' };
    }

    const bearing =
      speedMps !== undefined &&
      speedMps >= 3 &&
      speedMps <= MAX_SPEED_MPS &&
      headingDegrees !== undefined &&
      headingDegrees >= 0 &&
      headingDegrees < 360
        ? headingDegrees
        : undefined;
    const boarding = this.boardingOccurrence === undefined ? undefined : this.shape.stopS[this.boardingOccurrence];
    const candidates = this.shape
      .project(latitude, longitude)
      .filter(candidate => candidate.lateralM <= Math.min(32, Math.max(12, accuracyM + 6)))
      .filter(candidate => bearing === undefined || Math.abs(angDiff(bearing, this.shape.chordHeading(candidate.s, 10))) <= 75)
      .filter(candidate => boarding === undefined || (candidate.s >= boarding - 45 && candidate.s <= boarding + 110));

    if (!candidates.length || candidates.length > MAX_CANDIDATES) {
      this.hypotheses = [];
      return { state: 'uncertain', reason: candidates.length ? 'ambiguous' : 'off-route' };
    }

    this.hypotheses = candidates.flatMap(candidate => {
      const previous = recent
        .filter(last => {
          const advance = candidate.s - last.progressM;
          return advance >= -Math.min(12, accuracyM) && advance <= MAX_SPEED_MPS * elapsed + Math.min(20, accuracyM);
        })
        .sort(
          (a, b) => Math.abs(candidate.s - a.progressM - a.speedMps * elapsed) - Math.abs(candidate.s - b.progressM - b.speedMps * elapsed),
        )[0];
      if (recent.length && !previous) return [];
      const advance = previous ? candidate.s - previous.progressM : 0;
      const speed = previous ? Math.max(0, advance / elapsed) : 0;
      const advanced = advance >= MIN_ADVANCE_M && speed >= 1.5 && speed <= MAX_SPEED_MPS;
      const expiredEvidence = previous?.lastAdvanceAtMs === undefined || timestampMs - previous.lastAdvanceAtMs > FRESH_MS;
      const lastAdvanceAtMs = advanced ? timestampMs : previous?.lastAdvanceAtMs;
      const forwardSteps = (expiredEvidence ? 0 : (previous?.forwardSteps ?? 0)) + Number(advanced);
      const nearbyStop = this.shape.stopIndexAt(candidate.s);
      const reachedDeparture = nearbyStop >= 0 && candidate.s >= this.shape.stopS[nearbyStop]! + this.departureMargin(nearbyStop);
      const crossed = reachedDeparture ? nearbyStop : nearbyStop - 1;
      const previousPassed = previous?.lastPassedOccurrence ?? -1;
      const lastPassedOccurrence =
        previousPassed >= 0 && candidate.s >= this.shape.stopS[previousPassed]! ? Math.max(previousPassed, crossed) : Math.max(-1, crossed);
      return [
        {
          progressM: candidate.s,
          lastPassedOccurrence,
          lateralM: candidate.lateralM,
          consecutive: (previous?.consecutive ?? 0) + 1,
          forwardSteps,
          forwardFromM: expiredEvidence ? (previous?.progressM ?? candidate.s) : previous.forwardFromM,
          lastAdvanceAtMs,
          speedMps: speed > MAX_SPEED_MPS ? 0 : speed,
          reliable: accuracyM <= 24 && candidate.lateralM <= Math.min(18, Math.max(10, accuracyM)),
        },
      ];
    });

    if (!this.hypotheses.length) return { state: 'uncertain', reason: 'implausible-motion' };
    const match = this.uniqueHypothesis();
    if (!match) return { state: 'uncertain', reason: 'ambiguous' };
    if (match.consecutive < 2) return { state: 'acquiring' };
    this.boardingOccurrence = undefined;

    const destination = this.shape.stopS[this.destinationOccurrence]!;
    const preceding = this.shape.stopS[this.destinationOccurrence - 1]!;
    const departureMargin = this.departureMargin(this.destinationOccurrence - 1);
    const remainingDistanceM = Math.max(0, destination - match.progressM);
    const lastPassed = match.lastPassedOccurrence;
    const next = lastPassed + 1;
    const moving =
      match.forwardSteps >= 2 && match.lastAdvanceAtMs === timestampMs && match.progressM - match.forwardFromM >= Math.max(14, accuracyM);
    const confidence = match.reliable ? 'high' : 'medium';
    const progress = {
      confidence,
      progressM: match.progressM,
      lastPassedOccurrence: lastPassed < 0 ? undefined : lastPassed,
      nextOccurrence: next < this.route.stops.length ? next : undefined,
      remainingStops: Math.max(0, this.destinationOccurrence - lastPassed),
      remainingDistanceM,
    } as const;
    const arrivalThreshold =
      this.destinationOccurrence === this.route.stops.length - 1
        ? destination - 3
        : destination + this.departureMargin(this.destinationOccurrence);
    if (match.reliable && moving && match.progressM >= arrivalThreshold) return { ...progress, state: 'missed', remainingStops: 0 };

    if (moving && remainingDistanceM >= MIN_ALERT_DISTANCE_M) {
      if (match.reliable && match.progressM >= preceding + departureMargin)
        return { ...progress, state: 'approaching', alert: 'next-stop' };
      const imminent = remainingDistanceM <= Math.min(210, match.speedMps * 20);
      const approachingPrecedingStop = next >= this.destinationOccurrence - 1;
      if (approachingPrecedingStop && imminent && match.lateralM <= 22) return { ...progress, state: 'approaching', alert: 'qualified' };
    }
    return { ...progress, state: remainingDistanceM <= 210 ? 'approaching' : 'tracking' };
  }

  private departureMargin(occurrence: number): number {
    const distance = (this.shape.stopS[occurrence + 1] ?? this.shape.length) - this.shape.stopS[occurrence]!;
    return Math.min(18, Math.max(6, distance * 0.12));
  }

  private uniqueHypothesis(): Hypothesis | undefined {
    // A clearly weaker snap can be discarded for the current result, but stays in the track set.
    const ranked = [...this.hypotheses].sort((a, b) => a.lateralM - b.lateralM);
    const best = ranked[0];
    if (!best) return undefined;
    const competing = ranked.some(other => Math.abs(other.progressM - best.progressM) > 20 && other.lateralM <= best.lateralM + 14);
    return competing ? undefined : best;
  }
}

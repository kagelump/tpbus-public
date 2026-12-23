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
  /** Where and when the current forward count started: the last advance, or the latest fix once ADVANCE_WINDOW_MS passed. */
  markM: number;
  markAtMs: number;
  speedMps: number;
  reliable: boolean;
}

const FRESH_MS = 15_000;
const MAX_GAP_MS = 25_000;
const MAX_SPEED_MPS = 32;
const MIN_ADVANCE_M = 5;
/**
 * Forward movement counts once it adds up to MIN_ADVANCE_M at walking pace or faster within this window, so a bus crawling in traffic at
 * 3–4 m/s still counts at one fix a second. Past the window the count starts again from the latest fix, as dwell jitter must not add up.
 */
const ADVANCE_WINDOW_MS = 4_000;
const MIN_ALERT_DISTANCE_M = 12;
/**
 * On a long last leg (a freeway run can be 27 km) "get off next" as it starts would come up to half an hour early. It waits until the
 * destination is this near, by distance or, at the bus's present speed, by time, whichever comes first. A shorter leg alerts as it starts.
 */
const LONG_LEG_LEAD_M = 2_000;
const LONG_LEG_LEAD_S = 180;
/**
 * While it waits, GPS can be lost until past the destination. Each good fix sets a time by which the alert goes out without another one:
 * when the bus could be that near, at its speed or this one (100 km/h, a freeway's) if that is more, and never sooner than SILENT_MIN_MS.
 * It starts once the bus has driven this far past the last stop: a rider still waiting there is not on the leg.
 */
const SILENT_SPEED_MPS = 100 / 3.6;
const SILENT_MIN_MS = 20_000;
const SILENT_FROM_M = 60;
const MAX_CANDIDATES = 12;

/** Deterministic reference matcher. The native runtime owns its location input and any alert side effects. */
export class RideReminderMatcher {
  private readonly shape: RouteShape;
  private hypotheses: Hypothesis[] = [];
  /** The newest fix taken (fixes must arrive in order). */
  private lastFixAtMs = -Infinity;
  /** The fix the hypotheses come from. */
  private lastMatchAtMs = -Infinity;
  /**
   * One fix that matches nothing (a GPS spike, a bad course, one inaccurate fix) is set aside and the track kept; a second in a row drops
   * it, as before. True while a fix is set aside.
   */
  private setAside = false;
  /** While the alert waits on a long last leg: when it goes out if no good fix comes, and what it would say. */
  private waiting: { alertByMs: number; match: RideMatch } | undefined;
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
      nowMs < this.lastMatchAtMs ||
      nowMs - this.lastMatchAtMs > FRESH_MS ||
      this.shape.stopS[occurrence]! - current.progressM <= MIN_ALERT_DISTANCE_M
    ) {
      return false;
    }
    this.destinationOccurrence = occurrence;
    this.waiting = undefined;
    return true;
  }

  /** The alert that goes out without another good fix, once its time has come (`ride_matcher_silent`). */
  silent(nowMs: number): RideMatch | null {
    return this.waiting && nowMs >= this.waiting.alertByMs ? this.waiting.match : null;
  }

  accept(fix: RideFix, nowMs: number): RideMatch {
    const match = this.take(fix, nowMs);
    if (match.state === 'missed') this.waiting = undefined;
    if (!this.waiting) return match;
    if (match.state === 'approaching' && match.alert) {
      // The runtime may still drop this alert for a poor fix after it. No good one may follow, so the time stands a little later.
      this.waiting = {
        alertByMs: fix.timestampMs + SILENT_MIN_MS,
        match: { ...match, confidence: 'medium', alert: 'qualified' },
      };
      return match;
    }
    const reason = 'reason' in match ? match.reason : undefined;
    if (reason === 'off-route' && fix.accuracyM <= 24) {
      // Off the route, but well placed: the road to the destination is at least the straight line.
      const beyond = this.straightToDestination(fix) - LONG_LEG_LEAD_M;
      if (beyond > 0) this.waiting.alertByMs = Math.max(this.waiting.alertByMs, fix.timestampMs + (beyond / SILENT_SPEED_MPS) * 1000);
    }
    // A good fix has just moved the time on, so this one is not good and none has been for long.
    return (reason !== 'location-stale' && this.silent(fix.timestampMs)) || match;
  }

  private straightToDestination({ longitude, latitude }: RideFix): number {
    const [lon, lat] = this.route.coordinates[this.route.stops[this.destinationOccurrence]!.vertex!]!;
    const lonScale = 111_320 * Math.cos((this.route.coordinates[0]![1] * Math.PI) / 180);
    return Math.hypot((longitude - lon) * lonScale, (latitude - lat) * 111_320);
  }

  private take(fix: RideFix, nowMs: number): RideMatch {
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

    if (timestampMs - this.lastMatchAtMs > MAX_GAP_MS) this.drop();
    this.lastFixAtMs = timestampMs;
    if (!validRideCoordinate(longitude, latitude) || !Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > 45) {
      this.lose();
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

    if (candidates.length > MAX_CANDIDATES) {
      this.drop();
      return { state: 'uncertain', reason: 'ambiguous' };
    }
    if (!candidates.length) {
      this.lose();
      return { state: 'uncertain', reason: 'off-route' };
    }

    let linked = this.link(candidates, timestampMs, accuracyM);
    // The fix before this one was set aside and this one continues nothing either: the track is gone, start again from here.
    if (!linked.length && this.setAside) {
      this.drop();
      linked = this.link(candidates, timestampMs, accuracyM);
    }
    if (!linked.length) {
      this.lose();
      return { state: 'uncertain', reason: 'implausible-motion' };
    }
    this.hypotheses = linked;
    this.setAside = false;
    this.lastMatchAtMs = timestampMs;
    return this.result(timestampMs, accuracyM);
  }

  /** Set a fix that matches nothing aside once and keep the track; a second in a row drops it. */
  private lose(): void {
    if (this.hypotheses.length && !this.setAside) this.setAside = true;
    else this.drop();
  }

  private drop(): void {
    this.hypotheses = [];
    this.setAside = false;
  }

  /** Each candidate linked to the hypothesis it continues (none: a fresh start, only when there are no hypotheses). */
  private link(candidates: readonly { s: number; lateralM: number }[], timestampMs: number, accuracyM: number): Hypothesis[] {
    const recent = this.hypotheses;
    const elapsed = (timestampMs - this.lastMatchAtMs) / 1_000;
    return candidates.flatMap(candidate => {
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
      // Forward movement since the mark: at least MIN_ADVANCE_M, at walking pace or faster.
      const run = previous ? candidate.s - previous.markM : 0;
      const span = previous ? (timestampMs - previous.markAtMs) / 1_000 : 0;
      const advanced = previous !== undefined && run >= MIN_ADVANCE_M && span > 0 && run / span >= 1.5 && run / span <= MAX_SPEED_MPS;
      const restart = !previous || advanced || timestampMs - previous.markAtMs > ADVANCE_WINDOW_MS;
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
          markM: restart ? candidate.s : previous.markM,
          markAtMs: restart ? timestampMs : previous.markAtMs,
          // An advance's speed is the window's: one fix of a crawl can move 0.2 m after the last moved 4.9.
          speedMps: advanced ? run / span : speed > MAX_SPEED_MPS ? 0 : speed,
          reliable: accuracyM <= 24 && candidate.lateralM <= Math.min(18, Math.max(10, accuracyM)),
        },
      ];
    });
  }

  private result(timestampMs: number, accuracyM: number): RideMatch {
    const match = this.uniqueHypothesis();
    if (!match) return { state: 'uncertain', reason: 'ambiguous' };
    if (match.consecutive < 2) return { state: 'acquiring' };
    this.boardingOccurrence = undefined;

    const destination = this.shape.stopS[this.destinationOccurrence]!;
    const before = this.stopBefore(this.destinationOccurrence);
    const preceding = this.shape.stopS[before]!;
    const departureMargin = this.departureMargin(before);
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

    const lead = Math.max(LONG_LEG_LEAD_M, match.speedMps * LONG_LEG_LEAD_S);
    const near = remainingDistanceM <= lead;
    const lastLeg = match.progressM >= preceding + departureMargin;
    // An imprecise fix can move the time on while the destination is far, but near it cannot give the alert, so the time then stands.
    const riding = this.waiting !== undefined || (moving && match.progressM >= preceding + SILENT_FROM_M);
    if (match.reliable && !lastLeg) this.waiting = undefined;
    else if (lastLeg && riding && remainingDistanceM >= MIN_ALERT_DISTANCE_M && (match.reliable || (this.waiting && !near))) {
      if (!near || this.waiting) {
        const travelMs = ((remainingDistanceM - lead) / Math.max(match.speedMps, SILENT_SPEED_MPS)) * 1000;
        this.waiting = {
          alertByMs: timestampMs + Math.max(SILENT_MIN_MS, travelMs),
          match: { ...progress, confidence: 'medium', state: 'approaching', alert: 'qualified' },
        };
      }
    }

    if (moving && remainingDistanceM >= MIN_ALERT_DISTANCE_M) {
      if (match.reliable && near && lastLeg) return { ...progress, state: 'approaching', alert: 'next-stop' };
      const imminent = remainingDistanceM <= Math.min(210, match.speedMps * 20);
      const approachingPrecedingStop = next >= before;
      if (approachingPrecedingStop && imminent && match.lateralM <= 22) return { ...progress, state: 'approaching', alert: 'qualified' };
    }
    return { ...progress, state: remainingDistanceM <= 210 ? 'approaching' : 'tracking' };
  }

  /** The last stop before `occurrence` the bus serves (the snapshot's first row when it serves none). */
  private stopBefore(occurrence: number): number {
    let before = occurrence - 1;
    while (before > 0 && this.route.stops[before]!.passBy) before--;
    return before;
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

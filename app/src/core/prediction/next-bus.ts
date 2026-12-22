/**
 * The next bus to a stop: which bus an arrival estimate most likely means. Public product policy shared by every predictor, so
 * the route highlight, the arrival camera and the resume verdict judge the same way whatever predictor the build has. A predictor
 * answers `NextBusEvidence` from its own matched state; nothing here is tuned on recorded GPS (the thresholds are `NEXT_BUS`).
 */
import { passBysBetween } from '../pass-by';
import { distM } from '../geo';
import { angDiff } from '../geometry/frame';
import type { RouteShape } from '../geometry/route-shape';
import { A2 } from '../stop-events';
import type { StaticIndex } from '../types';
import type { BusCandidate, NextBus, NextBusOpts, NextBusResult, PredictOpts } from './contract';
import { NEXT_BUS } from './policy';
import type { PatternKey, Prediction, SourceId, TimedArrivalEvidence, VehicleKey } from './types';

/** What the pick needs from a predictor: the index and shapes it predicts on, its source clock, and each bus's reports. */
export interface NextBusEvidence {
  readonly index: StaticIndex;
  shapeFor(pattern: PatternKey): RouteShape | null;
  sourceNow(source: SourceId): number;
  /** The recently reported buses on `pattern`, predicted at `t` (clamped to their newest report), on it. */
  routeBuses(pattern: PatternKey, t?: number, o?: PredictOpts): Prediction[];
  /**
   * A bus's newest report, and its newest report matched to the pattern it is on (source clock, metres along); a copy, not the predictor's
   * own record. Undefined for a bus it has no report of (judged off route). When the newest report is the one matched, `lastMatch.t` equals
   * `newest.t` exactly: that is how a candidate's `report` knows its position is not a guess (#290).
   */
  reports(vehicle: VehicleKey):
    | {
        newest: { t: number; lat: number; lon: number; azDeg: number | null; speedMps: number | null };
        pattern: PatternKey | null;
        lastMatch: { t: number; s: number } | undefined;
      }
    | undefined;
}

/**
 * The bus an arrival estimate most likely means. Estimates carry no vehicle id, so this is the nearest bus along the route that has yet to
 * pass the visit, on any branch; the earlier leg of a continuous trip counts only when this direction has none. The estimate only vetoes:
 * with no current one, or a nearest bus too far away to make it, nothing is picked. Every judged bus is returned with its reason.
 * `reportedPast` (live stop events, core/stop-events) can only take a bus of this direction out of the running, given its newest report
 * matched to this direction; while the estimate may still mean that bus, the pick is held rather than moved on to the following one.
 */
export function pickNextBus(
  ev: NextBusEvidence,
  pattern: PatternKey,
  occurrence: number,
  eta: TimedArrivalEvidence | null,
  t?: number,
  o: NextBusOpts = {},
): NextBusResult {
  const { index } = ev;
  const sequence = index.sequences[pattern],
    shape = ev.shapeFor(pattern),
    stopS = shape?.stopS[occurrence];
  const stop = index.locations[sequence?.[occurrence]?.locationId ?? ''];
  if (!sequence || !shape || stopS === undefined || !Number.isFinite(stopS) || !stop)
    return { next: null, held: 'none-approaching', candidates: [] };
  const routeId = pattern.slice(0, -2),
    now = ev.sourceNow(pattern.split(':', 1)[0] as SourceId);
  const age = eta ? (now - eta.sourceUpdatedAt) / 1000 : Infinity;
  const remaining =
    eta && age <= NEXT_BUS.etaMaxAgeS && (eta.predictionExpiresAt === undefined || now < eta.predictionExpiresAt)
      ? Math.max(0, eta.etaSeconds - age)
      : null;
  /** An earlier leg ends `gapM` from this leg's first stop; `beyondStops` stops on from its end to the stop. */
  const toStop = stopS - shape.stopS[0]!;
  /** This leg's stops up to and including the stop. */
  const fromStart = occurrence + 1 - passBysBetween(sequence, -1, occurrence);
  const previous = previousLeg(ev, pattern);
  const judge = (key: PatternKey, endS: number, leg?: { gapM: number; beyondStops: number; fullTripOnly: boolean }): BusCandidate[] =>
    ev.routeBuses(key, t, o).map((bus): BusCandidate => {
      const drawn = o.drawn?.(bus.vehicle),
        at = drawn ?? bus;
      const found = progressToward(ev, key, routeId, bus, drawn ? drawn.s : bus.s, endS);
      const base = { vehicle: bus.vehicle, lat: at.lat, lon: at.lon, distanceM: null, stopsAway: null };
      // Its own stop events say it already left (only this direction's: an earlier leg's events are on the other pattern).
      const past = !leg && o.reportedPast ? o.reportedPast(bus.vehicle, newestMatchOn(ev, bus.vehicle, key)) : null;
      if (past) return { ...base, reason: 'reported-past', at: past.at };
      // Placed at (or past) the end of the earlier leg: its prediction parks there, so where it really is comes from its report.
      const atLegEnd = !!leg && (typeof found === 'string' ? found !== 'unrelated' : endS - found.s <= NEXT_BUS.turnaroundEndM);
      if (previous && (atLegEnd || (!leg && found === 'off-route'))) {
        // Driving the turnaround (a loop around the block) to the first stop: past the end of the earlier leg and not yet on this one,
        // whether its reports still carry the earlier direction or already this one (which starts it again with no match).
        const turn = inTurnaround(ev, bus.vehicle, leg ? endS : null, sequence[0]!.locationId, previous.gapM);
        if (turn)
          return {
            ...base,
            reason: 'previous-leg',
            distanceM: turn.toStartM + toStop,
            stopsAway: occurrence === 0 && turn.toStartM <= NEXT_BUS.atStopM ? 0 : fromStart,
          };
      }
      if (typeof found === 'string') return { ...base, reason: found };
      const along = endS - found.s;
      // A half-route bus turns back mid-route: one on the last stretch of the leg (or in the turnaround, above) carries on into this one.
      if (leg?.fullTripOnly && along > NEXT_BUS.turnaroundGapM) return { ...base, reason: 'may-short-turn' };
      // Just past the stop while the estimate is still well out: it means a later bus.
      if (!leg && along < 0 && remaining !== null && remaining > NEXT_BUS.atStopS) return { ...base, reason: 'passed' };
      const sh = ev.shapeFor(key)!,
        from = sh.stopIndexAt(found.s),
        last = leg ? sh.stopS.length - 1 : occurrence;
      const report = leg ? undefined : newestReportOn(ev, bus.vehicle, key);
      return {
        ...base,
        reason: leg ? 'previous-leg' : 'approaching',
        distanceM: Math.max(0, along + (leg ? leg.gapM + toStop : 0)),
        stopsAway:
          !leg && along <= NEXT_BUS.atStopM
            ? 0
            : Math.max(0, last - from - passBysBetween(ev.index.sequences[key], from, last)) + (leg?.beyondStops ?? 0),
        ...(report ? { report: { t: report.t, toStopM: endS - report.s } } : {}),
      };
    });
  let candidates = judge(pattern, stopS);
  if (!candidates.some(c => c.reason === 'approaching')) {
    if (previous)
      candidates = [
        ...candidates,
        ...judge(previous.pattern, previous.endS, {
          gapM: previous.gapM,
          beyondStops: fromStart,
          fullTripOnly: previous.branches,
        }),
      ];
  }
  const next = candidates.filter((c): c is NextBus => c.distanceM !== null).sort((a, b) => a.distanceM - b.distanceM)[0] ?? null;
  // A bus reported leaving while the estimate is still due and predates the departure (plus settling time): the estimate may still be
  // about that bus, so do not hand it to the following one until the estimate moves on.
  const departed = eta && remaining !== null && remaining <= NEXT_BUS.atStopS ? candidates.filter(c => c.reason === 'reported-past') : [];
  if (departed.some(c => eta!.sourceUpdatedAt < c.at! + A2.etaSettleS * 1000))
    return { next: null, held: 'eta-before-departure', candidates };
  if (!next) return { next: null, held: 'none-approaching', candidates };
  if (remaining === null) return { next: null, held: 'no-eta', candidates };
  if (next.distanceM > NEXT_BUS.slackM + (remaining + NEXT_BUS.slackS) * NEXT_BUS.maxMps)
    return { next: null, held: 'too-far-for-eta', candidates };
  return { next, candidates };
}

/** A bus's newest report matched to `pattern` (source clock, metres along it). */
function newestMatchOn(ev: NextBusEvidence, vehicle: VehicleKey, pattern: PatternKey): { t: number; s: number } | undefined {
  const r = ev.reports(vehicle);
  return r?.pattern === pattern ? r.lastMatch : undefined;
}

/** A bus's newest report, when that report itself is matched to `pattern` (a newer unmatched one may mean it left the route). */
function newestReportOn(ev: NextBusEvidence, vehicle: VehicleKey, pattern: PatternKey): { t: number; s: number } | undefined {
  const r = ev.reports(vehicle);
  return r?.pattern === pattern && r.lastMatch && r.lastMatch.t === r.newest.t ? r.lastMatch : undefined;
}

/** Where a bus is on its way to `stopS`, or why it is not on its way there. */
function progressToward(
  ev: NextBusEvidence,
  pattern: PatternKey,
  routeId: string,
  bus: Prediction,
  s: number | null,
  stopS: number,
): { s: number } | 'passed' | 'off-route' | 'unrelated' {
  const byPath = ev.index.routeIdByPath;
  if (bus.pathId && byPath?.[bus.pathId] && byPath[bus.pathId] !== routeId) return 'unrelated';
  const limit = stopS + NEXT_BUS.atStopM;
  if (s !== null) return s <= limit ? { s } : 'passed';
  // Not matched right now. A report already matched beyond the stop settles it; otherwise judge the newest GPS against the route.
  const r = ev.reports(bus.vehicle);
  if (!r) return 'off-route'; // no report to judge it by
  const fix = r.newest,
    last = r.lastMatch;
  if (last && last.s > limit) return 'passed';
  const near = (ev.shapeFor(pattern)?.project(fix.lat, fix.lon) ?? []).filter(c => c.lateralM <= NEXT_BUS.matchLateralM);
  if (!near.length) return 'off-route';
  // Where the route runs both ways past this point, the heading says which leg the bus is on.
  const heading =
    fix.azDeg !== null && (fix.speedMps ?? 0) > 1
      ? near.filter(c => Math.abs(angDiff(c.segHeading, fix.azDeg!)) <= NEXT_BUS.headingDeg)
      : [];
  const before = (heading.length ? heading : near).filter(c => c.s <= limit);
  return before.length ? { s: Math.max(...before.map(c => c.s)) } : 'passed';
}

/**
 * A bus in the turnaround, its newest report no farther from `startId` (this leg's first stop) than the turnaround link (`gapM`, with
 * `turnaroundEndM` slack). On the earlier leg (`endS` given) it was last placed on that leg's last `turnaroundGapM`, or not at all yet (reports
 * are sparse: a bus held at a light short of the end may next report from the turnaround; after a launch it may have no history); on this
 * leg it has no place yet. Judged on the report itself: a prediction stays parked at the end of the earlier leg's shape. Null otherwise.
 */
function inTurnaround(ev: NextBusEvidence, vehicle: VehicleKey, endS: number | null, startId: string, gapM: number) {
  const r = ev.reports(vehicle),
    last = r?.lastMatch,
    fix = r?.newest,
    start = ev.index.locations[startId];
  if (!fix || !start) return null;
  if (last && (endS === null || last.s < endS - NEXT_BUS.turnaroundGapM)) return null;
  const toStartM = distM(fix.lat, fix.lon, start.lat, start.lon);
  return toStartM <= gapM + NEXT_BUS.turnaroundEndM ? { toStartM } : null;
}

/**
 * Taipei can split a continuous trip into two directions at the turnaround. Consecutive source stop numbers and a short physical link
 * establish that buses on the other direction carry on into this one. On a route with half-route branches (`branches`), a bus may turn
 * back mid-route, so only one on the last `turnaroundGapM` of the other direction, or past its end in the turnaround, is known to carry on.
 */
function previousLeg(
  ev: NextBusEvidence,
  pattern: PatternKey,
): { pattern: PatternKey; endS: number; gapM: number; branches: boolean } | null {
  const { index } = ev;
  const routeId = pattern.slice(0, -2);
  const branches = (index.routes[routeId]?.variants?.length ?? 0) > 1;
  const other: PatternKey = `${routeId}:${pattern.endsWith(':0') ? '1' : '0'}`;
  const last = index.sequences[other]?.at(-1),
    first = index.sequences[pattern]?.[0];
  if (!last || !first || last.seq + 1 !== first.seq) return null;
  const end = index.locations[last.locationId],
    start = index.locations[first.locationId];
  const endS = ev.shapeFor(other)?.stopS.at(-1);
  if (!end || !start || endS === undefined) return null;
  const gapM = distM(end.lat, end.lon, start.lat, start.lon);
  return gapM > NEXT_BUS.turnaroundGapM ? null : { pattern: other, endS, gapM, branches };
}

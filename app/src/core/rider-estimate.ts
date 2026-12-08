// Where the rider is along their trip, from evidence (D2, app/docs/architecture/active-journey.md, "The rider estimate"). Pure: the
// caller hands in every piece of evidence with its own time, and gets the inferred progress with its confidence and provenance. It
// never invents a position, never snaps a rider with no reason to be aboard onto a passing bus (D1), and never raises the get-off alert:
// the native runtime and its matcher decide that.
//
// Age limits come from core/freshness.ts, by purpose. Today the journey bar reads it for the reminder's progress (`freshJourneyProgress`);
// the journey controller (refactor step 5.3) feeds it bus predictions and the rider's fixes and hands `riderLocation` to the renderer.
import { FRESHNESS, type EstimatePurpose, type FreshnessPolicy } from './freshness';
import { distM } from './geo';
import type { EstimatedJourneyPosition, LocationPresentationInput } from './journey-position';
import { VEHICLE_MATCH } from './journey-vehicle';
import type { RideStatus } from './ride-reminder';
import type { LonLat } from '../renderer-api';

export interface Evidence {
  id: string;
  kind: 'busPrediction' | 'reminderMatch' | 'deviceFix' | 'motion';
  /**
   * Metres along the trip's route, and where. A bus prediction gives the predictor's position for now (played forward from its last
   * report), not where that report was; `observedAt` is still the report's time, which its freshness is judged by.
   */
  progressM?: number;
  coordinate?: LonLat;
  accuracyM?: number;
  /** The next stop occurrence (displayed numbering), when the source knows it. */
  nextOccurrence?: number;
  /** The source's own confidence (the matcher's); absent for sources that have none. */
  confidence?: 'high' | 'medium' | 'low';
  /** When it was measured (device clock, epoch ms). */
  observedAt: number;
  /** Ids of the evidence it was computed from: such pairs are not independent, so they never corroborate each other. */
  derivedFrom?: string[];
}

/** Whether the rider is on board: nothing says so yet, assumed (an explicit start), or confirmed. */
export type Boarding = 'unknown' | 'assumed' | 'confirmed';

export interface RiderEstimate {
  progressM: number | null;
  nextOccurrence: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  /** The kinds of evidence the estimate rests on, the deciding one first. Empty for `none`. */
  provenance: Evidence['kind'][];
  /** When the deciding evidence was measured; `now` for `none`. */
  at: number;
  /**
   * Where the deciding evidence puts the rider, when it says (additive to the design: the renderer's estimated position needs one). Even
   * `high` may have none: the reminder's status gives the next stop, not a position.
   */
  coordinate?: LonLat;
  accuracyM?: number;
}

/** Evidence measured more than this far in the future is not used (the reminder's progress rule). */
const FUTURE_SLACK_MS = 1000;

const none = (now: number): RiderEstimate => ({ progressM: null, nextOccurrence: null, confidence: 'none', provenance: [], at: now });

const within = (e: Evidence, now: number, maxAgeMs: number) =>
  Number.isFinite(e.observedAt) && e.observedAt <= now + FUTURE_SLACK_MS && now - e.observedAt <= maxAgeMs;

const independent = (a: Evidence, b: Evidence) => a.id !== b.id && !a.derivedFrom?.includes(b.id) && !b.derivedFrom?.includes(a.id);

/** Whether two pieces of evidence put the rider in the same place: by coordinates when both have them, else by route progress. */
function agree(a: Evidence, b: Evidence): boolean {
  if (a.coordinate && b.coordinate) return distM(a.coordinate[1], a.coordinate[0], b.coordinate[1], b.coordinate[0]) <= VEHICLE_MATCH.nearM;
  if (a.progressM !== undefined && b.progressM !== undefined) return Math.abs(a.progressM - b.progressM) <= VEHICLE_MATCH.nearM;
  return false;
}

const freshest = (list: Evidence[]): Evidence | undefined =>
  list.reduce<Evidence | undefined>((b, e) => (!b || e.observedAt > b.observedAt ? e : b), undefined);

function estimate(e: Evidence, confidence: RiderEstimate['confidence'], also: Evidence[]): RiderEstimate {
  const provenance = [e.kind];
  for (const a of also) if (!provenance.includes(a.kind)) provenance.push(a.kind);
  return {
    progressM: e.progressM ?? null,
    nextOccurrence: e.nextOccurrence ?? null,
    confidence,
    provenance,
    at: e.observedAt,
    ...(e.coordinate ? { coordinate: e.coordinate } : {}),
    ...(e.accuracyM !== undefined ? { accuracyM: e.accuracyM } : {}),
  };
}

/**
 * The rider's estimate for `purpose`:
 * - the native matcher's position, with high confidence and fresh, is `high`;
 * - otherwise, with no reason to think the rider is aboard (`boarding: 'unknown'`), `none`;
 * - a bus prediction within its own limit counts alone (`high` when boarding is confirmed or an independent source agrees, else
 *   `medium`); an older one, up to the corroborated limit, counts only with an independent source that agrees (`medium`);
 * - the `alert` purpose takes only `high`.
 * The rider's own fix (as accurate as the plate matcher asks, `VEHICLE_MATCH.riderAccuracyM`) and the matcher below high confidence
 * (not low) corroborate a bus when they give a position within `VEHICLE_MATCH.nearM` of it; they never stand in for one. The reminder's
 * status gives no position (`reminderEvidence`), so today only the rider's fix can corroborate.
 */
export function estimateRider(i: {
  evidence: readonly Evidence[];
  boarding: Boarding;
  purpose: EstimatePurpose;
  now: number;
  freshness?: FreshnessPolicy;
}): RiderEstimate {
  const { evidence, boarding, purpose, now } = i;
  const f = (i.freshness ?? FRESHNESS).estimate[purpose];
  const match = freshest(evidence.filter(e => e.kind === 'reminderMatch' && e.confidence === 'high' && within(e, now, f.reminderMs)));
  if (match) return estimate(match, 'high', []);
  if (boarding === 'unknown') return none(now);

  const witnesses = evidence.filter(
    e =>
      (e.kind === 'deviceFix' && e.accuracyM !== undefined && e.accuracyM <= VEHICLE_MATCH.riderAccuracyM && within(e, now, f.deviceMs)) ||
      (e.kind === 'reminderMatch' && e.confidence !== 'low' && within(e, now, f.reminderMs)),
  );
  const agreeing = (bus: Evidence) => witnesses.filter(w => independent(bus, w) && agree(bus, w));
  const buses = evidence
    .filter(e => e.kind === 'busPrediction' && (e.progressM !== undefined || e.coordinate !== undefined))
    .sort((a, b) => b.observedAt - a.observedAt);
  let best: RiderEstimate | null = null;
  for (const bus of buses) {
    const also = agreeing(bus);
    let confidence: RiderEstimate['confidence'] | null = null;
    if (within(bus, now, f.busMs)) confidence = boarding === 'confirmed' || also.length ? 'high' : 'medium';
    else if (also.length && within(bus, now, f.busCorroboratedMs)) confidence = 'medium';
    if (!confidence) continue;
    if (confidence === 'high') return estimate(bus, confidence, also);
    best ??= estimate(bus, confidence, also);
  }
  if (!best || purpose === 'alert') return none(now);
  return best;
}

/** The native reminder's status as evidence: its matched position while it tracks toward the alert, else nothing. */
export function reminderEvidence(status: RideStatus): Evidence | null {
  if ((status.state !== 'tracking' && status.state !== 'approaching') || status.lastFixAtMs === undefined) return null;
  return {
    id: `reminder:${status.sessionId}`,
    kind: 'reminderMatch',
    confidence: status.confidence,
    observedAt: status.lastFixAtMs,
    ...(status.nextOccurrence !== undefined ? { nextOccurrence: status.nextOccurrence } : {}),
  };
}

/**
 * What the renderer's location presentation takes from the estimate: `ridingConfident` with the estimated position only at `high`
 * confidence (and the position only when the evidence gave one); otherwise the browsing mode the caller is in, and no estimate.
 */
export function riderLocation(
  e: RiderEstimate,
  otherwise: 'browsing' | 'remoteFollow',
): Pick<LocationPresentationInput, 'mode' | 'estimatedJourney'> {
  if (e.confidence !== 'high') return { mode: otherwise, estimatedJourney: null };
  const estimatedJourney: EstimatedJourneyPosition | null =
    e.coordinate && e.accuracyM !== undefined
      ? {
          coordinate: e.coordinate,
          accuracyMetres: e.accuracyM,
          takenAtMs: e.at,
          source: e.provenance[0] === 'reminderMatch' ? 'matchedRoute' : 'busFallback',
        }
      : null;
  return { mode: 'ridingConfident', estimatedJourney };
}

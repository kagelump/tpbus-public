// 公車在附近 / "Bus nearby" (#290): the stop card's softer reading of an overdue estimate, given only when live GPS backs it. Pure.
//
// A held near-term estimate (core/eta-history) reads 到站時間未確認 45 s after the bus was due. Often that bus is just short of the stop,
// stuck at a light or in a queue. The card then says 公車在附近 instead, but only on evidence: the route's own GPS, a report no older than
// FRESHNESS.busNearbyMs (core/freshness), matched to this direction (so heading toward the stop) and at most BUS_NEARBY_M before it.
// Nothing is guessed past that report, and the card shows no time. Without such a report the row keeps 到站時間未確認; the map shows no
// uncertainty either way (docs/product-north-star.md).
import { FRESHNESS } from './freshness';
import type { NextBusResult } from './prediction/contract';
import type { PatternKey } from './prediction/types';
import type { Arrival, StaticIndex } from './types';

/** How far before the stop, along the route, a bus's report may put it. The 150 m of the 2026-11-25 replay that raised #290. */
export const BUS_NEARBY_M = 150;

/** The stop occurrence an arrival row is for: its route direction's pattern and the row's place in it. Null when the index has none. */
export function nearbyQuery(
  index: Pick<StaticIndex, 'sequences'>,
  a: Pick<Arrival, 'routeId' | 'direction' | 'stopId'>,
): { pattern: PatternKey; occurrence: number } | null {
  const pattern: PatternKey = `${a.routeId}:${a.direction}`;
  const occurrence = index.sequences[pattern]?.findIndex(v => v.stopId === a.stopId) ?? -1;
  return occurrence < 0 ? null : { pattern, occurrence };
}

/**
 * Whether the next-bus judgement for a stop (`nextBusToStop`, asked at source time `sourceNow`) has a bus approaching it whose newest
 * report, matched to this direction and at most `maxAgeMs` old, puts it 0–BUS_NEARBY_M before the stop.
 */
export function busNearby(
  r: Pick<NextBusResult, 'candidates'> | null,
  sourceNow: number,
  maxAgeMs: number = FRESHNESS.busNearbyMs,
): boolean {
  return !!r?.candidates.some(
    c =>
      c.reason === 'approaching' &&
      c.report !== undefined &&
      c.report.toStopM >= 0 &&
      c.report.toStopM <= BUS_NEARBY_M &&
      sourceNow - c.report.t <= maxAgeMs,
  );
}

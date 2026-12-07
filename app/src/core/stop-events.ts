// Live bus stop events (the cities' "A2" `GetBusEvent` feed): which stop each bus last arrived at or left. Pure: no fetching, no timers.
// Used only to REMOVE a bus from the route view's next-bus pick once it reported leaving (or passing) the selected stop occurrence; it never
// adds a bus, moves one, or changes an arrival estimate. See docs/bus-predictor.md ("Next bus to a stop") and app/DESIGN.md.
import type { Id, StaticIndex } from './types';
import type { NextBusResult } from './prediction/contract';
import { NEXT_BUS } from './prediction/policy';
import type { PatternKey, SourceId, VehicleKey } from './prediction/types';

/**
 * - `maxEventAgeS`: an event older than this (source clock) says nothing (a leave persists until the bus's next arrive; most stop gaps are
 *   under 2 min).
 * - `feedMaxAgeS`: the city's feed clock must have moved within this (six missed 15 s polls), or the whole log gives no opinion.
 * - `futureS`: events stamped further ahead of the source clock than this are bad rows.
 * - `beyondMaxStops`: an event up to this many occurrences past the selected one also proves the bus passed it (the leave there is often
 *   overwritten by the next stop's arrive before a poll sees it). Bounded so a loop bus's end-of-trip event cannot clear a whole trip.
 * - `gpsOverrideS`: a GPS fix this much newer than the event that puts the bus clearly before the stop wins.
 * - `etaSettleS`: an estimate published earlier than this after the departure may still describe the bus that left. 0: only one published
 *   before the leave record. The board rolls over to the next bus a few seconds after the leave (#39: median 8 s), and on a real hour of
 *   敦化幹線 (tests/bus-replay-a2.test.ts) 30 s of settling mostly blanked a following bus that its own counting-down estimate described.
 */
export const A2 = { maxEventAgeS: 300, feedMaxAgeS: 90, futureS: 30, beyondMaxStops: 3, gpsOverrideS: 20, etaSettleS: 0 } as const;
/** Poll period of the stop-event feed while the route view's near gate is on (the same as GPS: at 30 s most of the gain over GPS is lost). */
export const A2_POLL_MS = 15_000;
/** The near gate: poll while a bus is within this many stops or metres of the selected stop... */
export const A2_NEAR_STOPS = 3,
  A2_NEAR_M = 1500;
/** ...and keep polling this long after it stops being true. */
export const A2_HOLD_MS = 60_000;
/** A bus up to this far past the stop (GPS and shape error) still counts as at it: the next-bus pick's own threshold. */
const AT_STOP_M = NEXT_BUS.atStopM;

/** One bus's latest event, matched to a stop occurrence of the static index. `t` is the record time on the source clock (Taipei local). */
export interface StopEvent {
  vehicle: VehicleKey;
  source: SourceId;
  pattern: PatternKey;
  occurrence: number;
  stopId: Id;
  /** true: at the stop (arrived); false: left it. */
  onStop: boolean;
  t: number;
}
/** One poll of one city's stop-event feed. */
export interface StopEventBatch {
  source: SourceId;
  /** Source clock of the snapshot (`UpdateTime`); null when absent (the log then ignores the batch). */
  publishedAt: number | null;
  /** DEVICE clock when the body finished downloading. */
  receivedAt: number;
  events: StopEvent[];
  /** Parse-level drops by reason. */
  dropped: Record<string, number>;
}

/** Where a stop id sits: its pattern and occurrence, or 'ambiguous' when the index lists it more than once. */
export type StopOccurrence = { pattern: PatternKey; occurrence: number } | 'ambiguous';
const occurrenceCache = new WeakMap<object, Map<Id, StopOccurrence>>();
/** Stop id -> occurrence, from the same sequences the predictor's shapes use. Built once per index object. */
export function stopOccurrences(index: Pick<StaticIndex, 'sequences'>): Map<Id, StopOccurrence> {
  const hit = occurrenceCache.get(index.sequences);
  if (hit) return hit;
  const out = new Map<Id, StopOccurrence>();
  for (const [pattern, visits] of Object.entries(index.sequences))
    visits.forEach((v, occurrence) => {
      if (!v.stopId) return;
      out.set(v.stopId, out.has(v.stopId) ? 'ambiguous' : { pattern: pattern as PatternKey, occurrence });
    });
  occurrenceCache.set(index.sequences, out);
  return out;
}

/** A vehicle whose two events at the same record time disagree: no event until a strictly newer one arrives. */
interface Conflict {
  conflict: true;
  t: number;
}
interface CityLog {
  /** The newest accepted snapshot clock. */
  publishedAt: number;
  byVehicle: ReadonlyMap<VehicleKey, StopEvent | Conflict>;
}
/** Per city, the newest event of each bus. Immutable: `ingestStopEvents` returns a new log. */
export interface StopEventLog {
  readonly cities: Readonly<Partial<Record<SourceId, CityLog>>>;
}
export const emptyStopEventLog = (): StopEventLog => ({ cities: {} });

/**
 * Fold one snapshot into the log. A snapshot with no clock, or one not newer than the last accepted (an unchanged or stale CDN copy), is
 * ignored. Per bus only a strictly newer event replaces the stored one; an older one is out of order; an equal-time event that disagrees
 * drops the bus's event. A bus missing from the snapshot keeps its event (absence is not evidence) until it ages out.
 */
export function ingestStopEvents(log: StopEventLog, batch: StopEventBatch): StopEventLog {
  const pub = batch.publishedAt,
    prev = log.cities[batch.source];
  if (pub === null || !Number.isFinite(pub) || (prev && pub <= prev.publishedAt)) return log;
  const byVehicle = new Map<VehicleKey, StopEvent | Conflict>();
  const oldest = pub - A2.maxEventAgeS * 1000;
  for (const [k, e] of prev?.byVehicle ?? []) if (e.t >= oldest) byVehicle.set(k, e);
  for (const ev of batch.events) {
    if (ev.source !== batch.source || ev.t < oldest) continue;
    const stored = byVehicle.get(ev.vehicle);
    if (!stored || ev.t > stored.t) byVehicle.set(ev.vehicle, ev);
    else if (ev.t === stored.t && !('conflict' in stored) && (stored.stopId !== ev.stopId || stored.onStop !== ev.onStop))
      byVehicle.set(ev.vehicle, { conflict: true, t: ev.t });
  }
  return { cities: { ...log.cities, [batch.source]: { publishedAt: pub, byVehicle } } };
}
/** The stored event of a bus (diagnostics and tests). */
export function stopEventOf(log: StopEventLog, vehicle: VehicleKey): StopEvent | null {
  const e = log.cities[vehicle.split(':', 1)[0] as SourceId]?.byVehicle.get(vehicle);
  return e && !('conflict' in e) ? e : null;
}

/** Why a bus is known to have passed the stop: it left this occurrence, or reported from one up to `beyondMaxStops` after it. */
export interface PassedEvidence {
  kind: 'left' | 'beyond';
  /** Record time of the event, source clock ms. */
  at: number;
}
export interface PassedQuery {
  /** The city's source clock now (`BusPredictor.sourceNow(city)`); never the device clock. */
  now: number;
  /** The selected occurrence's distance along the pattern. */
  stopS: number;
  /** The bus's newest GPS report matched to this pattern. */
  gps?: { t: number; s: number | null };
}
/**
 * Did this bus pass this stop occurrence, by its own stop events? Null means no opinion (GPS and the estimate decide as without the feed):
 * the city's feed is stale, the bus has no usable event on this pattern, the event is too old or in the future, it is at or before the
 * stop, more than `beyondMaxStops` past it, or a clearly newer GPS report puts the bus before the stop.
 */
export function reportedPast(
  log: StopEventLog,
  vehicle: VehicleKey,
  pattern: PatternKey,
  occurrence: number,
  q: PassedQuery,
): PassedEvidence | null {
  const city = log.cities[vehicle.split(':', 1)[0] as SourceId];
  if (!city || !Number.isFinite(q.now) || q.now - city.publishedAt > A2.feedMaxAgeS * 1000) return null;
  const ev = city.byVehicle.get(vehicle);
  if (!ev || 'conflict' in ev || ev.pattern !== pattern) return null;
  if (q.now - ev.t > A2.maxEventAgeS * 1000 || ev.t > q.now + A2.futureS * 1000) return null;
  const kind =
    ev.occurrence === occurrence && !ev.onStop
      ? 'left'
      : ev.occurrence > occurrence && ev.occurrence <= occurrence + A2.beyondMaxStops
        ? 'beyond'
        : null;
  if (!kind) return null;
  const g = q.gps;
  if (g && g.s !== null && g.t > ev.t + A2.gpsOverrideS * 1000 && g.s < q.stopS - AT_STOP_M) return null;
  return { kind, at: ev.t };
}

/**
 * The near gate: the feed is worth polling while some bus on this pattern is within `A2_NEAR_STOPS` stops or `A2_NEAR_M` of the selected
 * stop, or while a departure it reported is shaping the pick.
 */
export function wantsStopEvents(result: Pick<NextBusResult, 'candidates' | 'held'> | null | undefined): boolean {
  if (!result) return false;
  if (result.held === 'eta-before-departure') return true;
  return result.candidates.some(
    c =>
      c.reason === 'reported-past' ||
      (c.reason === 'approaching' &&
        ((c.stopsAway !== null && c.stopsAway <= A2_NEAR_STOPS) || (c.distanceM !== null && c.distanceM <= A2_NEAR_M))),
  );
}

/**
 * The near gate around one city's poller, without timers of its own: `want` is called whenever the next-bus pick is re-judged (every GPS or
 * event batch). Polling starts as soon as it is wanted and stops `holdMs` after it last was, or at once when the city changes or the route
 * view is left (`want(null, …)` / `stop()`).
 */
export class StopEventFeed {
  private source: SourceId | null = null;
  private wantedAt = -Infinity;
  private poller: { start(): void; stop(): void } | null = null;
  constructor(
    private make: (source: SourceId) => { start(): void; stop(): void },
    private holdMs = A2_HOLD_MS,
  ) {}
  /** The city being polled, or null. */
  get polling(): SourceId | null {
    return this.poller ? this.source : null;
  }
  // The 60 s hold only times out when want() is called again (on every GPS or event batch); stopBuses stops the feed.
  want(source: SourceId | null, on: boolean, now: number): boolean {
    if (source !== this.source) this.stop();
    if (source === null) return false;
    this.source = source;
    if (on) this.wantedAt = now;
    if (now - this.wantedAt > this.holdMs) {
      this.stop();
      this.source = source;
      return false;
    }
    if (!this.poller) {
      this.poller = this.make(source);
      this.poller.start();
    }
    return true;
  }
  stop() {
    this.poller?.stop();
    this.poller = null;
    this.source = null;
    this.wantedAt = -Infinity;
  }
}

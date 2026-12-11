// Recently departed buses. Pure: no DOM, no network, no clock of its own.
//
// The ETA feed has no vehicle identity and no departure status, so a departure can only be INFERRED from a transition of the same
// (route, stop occurrence) row: the board was showing a due bus and then rolls over to a far one (or to 未發車 / 末班已過). Observatory data
// (see docs/archive) puts that rule at ~99 % confirmed by bus-arrival events and ~1 % retracted at app cadence.
// Never inferred from a missing row, a failed or reused request, an unchanged or out-of-order source clock, a long gap (resume), or any
// stale / unknown / unconfirmed data. An entry lives DEPARTED_WINDOW_MS counted from the source clock of the evidence snapshot (converted
// to device time once, at receipt), so polling never resets the timer.
import type { Arrival, ArrivalStatus, ArrivalsResult, Direction, Id } from './types';
import { etaUnconfirmed, freshness, remainingSeconds } from './status';
import { isCityRow } from './intercity';
import { judgeFeedClock } from './eta-clock';

export const DEPARTED_WINDOW_MS = 60_000;
export const DEPARTURE_MAX_GAP_S = 120;
export const DEPARTURE_PREV_MAX_S = 180;
export const DEPARTURE_DUE_S = 60;
export const DEPARTURE_JUMP_S = 180;
export const DEPARTURE_RETRACT_S = 90;
/** The next bus counts as imminent (and stays the prominent card) when it is at most this many seconds away at receipt. */
export const NEXT_IMMINENT_S = 300;

export type DepartureEvidence = 'rollover' | 'none_en_route' | 'last_bus';
export interface DepartureObservation {
  status: ArrivalStatus;
  etaSeconds: number | null;
  /** The arrival's own clock (a repeated New Taipei forecast is held to its first sighting). */
  arrivalClock: number | null;
  /** The clock of the feed (city) this row comes from. */
  feedClock: number | null;
  /** Device ms at receipt. */
  fetchedAt: number;
  usable: boolean;
}
export interface DepartedEntry {
  key: string;
  routeId: Id;
  stopId: Id;
  locationId: Id;
  direction: Direction;
  /** Source clock (ms) of the first snapshot that showed the transition. */
  departedAt: number;
  /** Device ms. */
  expiresAt: number;
  evidence: DepartureEvidence;
  nextImminent: boolean;
}
export interface DepartureLog {
  readonly last: ReadonlyMap<string, DepartureObservation>;
  readonly departed: ReadonlyMap<string, DepartedEntry>;
}

export const emptyDepartureLog = (): DepartureLog => ({ last: new Map(), departed: new Map() });

const isNtpc = (a: Pick<Arrival, 'routeId'>) => a.routeId.startsWith('ntpc:');
/** A clock that can date evidence at receipt `at`, else null: a missing one, or one ahead of the device (core/eta-clock), which is never
 *  remembered, so one future stamp cannot hold back the real feeds after it (it would read as newer than all of them; #264). */
const usableClock = (c: number | null | undefined, at: number): number | null =>
  c !== null && c !== undefined && judgeFeedClock(c, at) === 'ok' ? c : null;

function observe(a: Arrival, r: ArrivalsResult): DepartureObservation {
  const ntpc = isNtpc(a);
  const feedClock = usableClock(ntpc && r.ntpcSourceUpdatedAt !== undefined ? r.ntpcSourceUpdatedAt : r.sourceUpdatedAt, r.fetchedAt);
  const arrivalClock = usableClock(a.sourceUpdatedAt !== undefined ? a.sourceUpdatedAt : r.sourceUpdatedAt, r.fetchedAt);
  const usable =
    !r.fromReuse &&
    !(ntpc && r.sourcePending) &&
    freshness(arrivalClock, r.fetchedAt) === 'fresh' &&
    freshness(feedClock, r.fetchedAt) === 'fresh' &&
    !etaUnconfirmed(a, r.fetchedAt) &&
    a.status !== 'no_data';
  return { status: a.status, etaSeconds: a.etaSeconds, arrivalClock, feedClock, fetchedAt: r.fetchedAt, usable };
}

/** The evidence that `P` -> `N` is a departure, or null. `P` and `N` are both already known usable. */
function evidenceFor(P: DepartureObservation, N: DepartureObservation): DepartureEvidence | null {
  if (P.status !== 'eta' || P.etaSeconds === null || P.etaSeconds > DEPARTURE_PREV_MAX_S) return null;
  if (P.feedClock === null || N.feedClock === null || P.arrivalClock === null) return null;
  const g = N.feedClock - P.feedClock,
    receiptGap = N.fetchedAt - P.fetchedAt;
  if (!(g > 0 && g <= DEPARTURE_MAX_GAP_S * 1000)) return null;
  if (!(receiptGap > 0 && receiptGap <= DEPARTURE_MAX_GAP_S * 1000)) return null;
  const p = P.etaSeconds - (N.feedClock - P.arrivalClock) / 1000;
  if (p > DEPARTURE_DUE_S) return null;
  if (N.status === 'not_departed') return 'none_en_route';
  if (N.status === 'last_bus_gone') return 'last_bus';
  if (N.status === 'eta' && N.etaSeconds !== null && N.etaSeconds >= Math.max(p, 0) + DEPARTURE_JUMP_S) return 'rollover';
  return null;
}

/** Pure: a new log. Call only with successful poll results (never from an error path). */
export function observeDepartures(log: DepartureLog, result: ArrivalsResult, now: number): DepartureLog {
  const last = new Map(log.last),
    departed = new Map<string, DepartedEntry>();
  for (const [k, e] of log.departed) if (e.expiresAt > now) departed.set(k, e);
  // A reused download carries no new evidence.
  if (!result.fromReuse) {
    for (const a of result.arrivals) {
      if (!isCityRow(a)) continue; // a departure is inferred from a city feed's estimates only
      const N = observe(a, result),
        P = last.get(a.key);
      // Only a strictly newer feed clock advances the chain; an unchanged or out-of-order one changes nothing.
      if (N.feedClock === null) {
        if (!P) last.set(a.key, N);
        continue;
      }
      if (P && P.feedClock !== null && N.feedClock <= P.feedClock) continue;
      const active = departed.get(a.key);
      if (active) {
        if (N.usable && N.status === 'eta' && N.etaSeconds !== null && N.etaSeconds <= DEPARTURE_RETRACT_S) departed.delete(a.key);
      } else if (P && P.usable && N.usable) {
        const evidence = evidenceFor(P, N);
        const receiptAge = N.fetchedAt - N.feedClock;
        if (evidence && receiptAge < DEPARTED_WINDOW_MS) {
          const age = Math.max(0, receiptAge);
          const rem =
            evidence === 'rollover' ? remainingSeconds(N as Pick<Arrival, 'status' | 'etaSeconds'>, N.arrivalClock, N.fetchedAt) : null;
          departed.set(a.key, {
            key: a.key,
            routeId: a.routeId,
            stopId: a.stopId,
            locationId: a.locationId,
            direction: a.direction,
            departedAt: N.feedClock,
            expiresAt: N.fetchedAt + DEPARTED_WINDOW_MS - age,
            evidence,
            nextImminent: rem !== null && rem <= NEXT_IMMINENT_S,
          });
        }
      }
      last.set(a.key, N);
    }
  }
  const horizon = now - (DEPARTURE_MAX_GAP_S * 1000 + DEPARTED_WINDOW_MS);
  for (const [k, o] of last) if (o.fetchedAt < horizon) last.delete(k);
  return { last, departed };
}

/** The active entry for an arrival, or null (none, expired, or a different key). */
export function activeDeparture(log: DepartureLog | null | undefined, a: Pick<Arrival, 'key'>, now: number): DepartedEntry | null {
  const e = log?.departed.get(a.key);
  return e && e.key === a.key && now < e.expiresAt ? e : null;
}

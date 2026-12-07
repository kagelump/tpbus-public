import type { TransitProvider, StaticIndex, ArrivalsResult, ArrivalScope, Id } from '../core/types';
import { nowMs, tlog } from '../perf';
import { NTPC_BLOB, TAIPEI_BLOB } from '../config';
import { fetchJsonGz, fetchJsonGzTimed } from './gunzip';
import { parseStatic, parseArrivals, type Feed, type RawLoc, type RawStop, type RawRoute, type RawEta } from './taipei-parse';
import { fetchNtpcStatic, mergeIndexes } from './ntpc';
import { NtpcEtaSnapshots, type NtpcEtaSnapshot } from './ntpc-eta';
import { TaipeiEtaSnapshots } from './eta-history';
import { EtaGate } from './eta-gate';
import { combineEta, failedSources, isPending } from './eta-sources';
import { TaipeiEtaGuard } from './taipei-eta';

export const BASE = TAIPEI_BLOB;
export { NTPC_BLOB };
/** What one ETA poll returns: each source independently, null when that source failed (the other still serves). */
export interface CombinedFeed {
  tpe: Feed<RawEta> | null;
  ntpc: NtpcEtaSnapshot | null;
}
/** Live arrival feeds from both cities. New Taipei routes and stops come from the city's own blob container (ntpcbus), like its ETAs and bus GPS. */
export class TaipeiProvider implements TransitProvider {
  readonly id = 'taipei-open-data';
  readonly simulated = false;
  readonly coverage = '臺北市、新北市';
  readonly attribution =
    '資料來源：臺北市政府資料開放平臺（臺北市公車動態資訊）、臺北市公車動態資訊中心所發布之新北市公車路線、站位與預估到站時間資料（新北市政府交通局）；非官方應用';
  /** Taipei is required. New Taipei is additive: if it is unavailable the Taipei index still loads, and `sources` says what is inside. */
  async loadStatic(signal?: AbortSignal): Promise<StaticIndex> {
    const tAll = nowMs();
    const ntpc = fetchNtpcStatic(signal).catch(e => {
      console.warn('[tpbus] New Taipei static data unavailable:', String(e));
      return null;
    });
    const [loc, stop, route] = await Promise.all([
      fetchJsonGz<Feed<RawLoc>>(`${BASE}/GetStopLocation.gz`, signal),
      fetchJsonGz<Feed<RawStop>>(`${BASE}/GetStop.gz`, signal),
      fetchJsonGz<Feed<RawRoute>>(`${BASE}/GetRoute.gz`, signal),
    ]);
    tlog('static: taipei fetched', tAll);
    const tp = nowMs(),
      tpe = parseStatic(loc, stop, route);
    tlog('parse taipei static', tp);
    const nt = await ntpc;
    tlog('static: all fetched', tAll);
    const tm = nowMs(),
      out = nt ? mergeIndexes(tpe, nt) : tpe;
    if (nt) tlog('merge indexes', tm);
    tlog('loadStatic total', tAll);
    return out;
  }
  private readonly ntpcSnapshots = new NtpcEtaSnapshots();
  private readonly tpeGuard = new TaipeiEtaGuard();
  private readonly tpeGate = new EtaGate(async () => {
    const { json, receivedAt } = await fetchJsonGzTimed<unknown>(`${BASE}/GetEstimateTime.gz`);
    return this.tpeGuard.accept(json, receivedAt);
  });
  private readonly tpeHistory = new TaipeiEtaSnapshots();
  private readonly ntpcGate = new EtaGate(async () => {
    const { json, receivedAt } = await fetchJsonGzTimed<Feed<RawEta>>(`${NTPC_BLOB}/GetEstimateTime.gz`);
    const snapshot = this.ntpcSnapshots.ingest(json, receivedAt);
    if (!snapshot) throw new Error('New Taipei ETA: invalid, out-of-order or empty snapshot');
    return snapshot;
  });

  /** The device is back online: let both cities download on the next poll instead of waiting out an offline backoff (#35 D5). */
  connectionRestored(): void {
    this.tpeGate.clearBackoff();
    this.ntpcGate.clearBackoff();
  }

  /** Scoped route polls and stop views share the same citywide downloads and indexes. */
  getFeed(index: StaticIndex, locationIds: Id[], scope?: ArrivalScope) {
    const locations = new Set(locationIds);
    const visits = scope
      ? (index.sequences[`${scope.routeId}:${scope.direction}`] ?? []).filter(v => locations.has(v.locationId))
      : locationIds.flatMap(id => index.visitsByLocation[id] ?? []);
    return this.poll(
      visits.some(v => v.routeId.startsWith('tpe:')),
      visits.some(v => v.routeId.startsWith('ntpc:')),
    );
  }

  private async poll(tpe: boolean, ntpc: boolean) {
    const r = await combineEta(tpe ? this.tpeGate : null, ntpc ? this.ntpcGate : null);
    tlog('eta sources', undefined, r.states);
    return r;
  }

  async fetchFeed(signal?: AbortSignal): Promise<CombinedFeed> {
    signal?.throwIfAborted();
    return (await abortable(this.poll(true, true), signal)).feed;
  }

  arrivalsFrom(index: StaticIndex, locationIds: Id[], feed: unknown, scope?: ArrivalScope): ArrivalsResult {
    const f = feed as CombinedFeed;
    // Idempotent per feed clock: every stop rendered from one download shares one Taipei prediction history. The guard already ran in
    // the gate (rejected payloads never get here; a failed city's kept rows keep their clock), but a passed-through future clock is
    // not trusted history either: recording it would hide every real feed after it.
    return parseArrivals(
      index,
      locationIds,
      f.tpe,
      this.id,
      false,
      undefined,
      f.ntpc,
      scope,
      this.tpeHistory.ingest(this.tpeGuard.isFutureClock(f.tpe) ? null : f.tpe),
    );
  }

  async fetchArrivals(index: StaticIndex, locationIds: Id[], signal?: AbortSignal): Promise<ArrivalsResult> {
    signal?.throwIfAborted();
    const got = await abortable(this.getFeed(index, locationIds), signal),
      { feed, fetchedAt, fromReuse } = got;
    const failed = failedSources(got);
    return {
      ...this.arrivalsFrom(index, locationIds, feed),
      fetchedAt,
      fromReuse,
      ...(isPending(got) ? { sourcePending: true } : {}),
      ...(failed ? { failedSources: failed } : {}),
    };
  }
}
// One cancelled consumer must not cancel a citywide refresh shared by other callers.
function abortable<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Offline/dev provider backed by a trimmed copy of real feeds. Results are SIMULATED: ETAs are re-based to "now" and never presented as live. */
interface FixtureEta {
  eta: Feed<RawEta>;
  sourceUpdatedAt: number;
}
export class FixtureProvider implements TransitProvider {
  readonly id = 'fixture';
  readonly simulated = true;
  readonly coverage = '信義敦化周邊（模擬資料）';
  readonly attribution = '模擬資料，非即時';
  constructor(
    private load: () => Promise<{ loc: Feed<RawLoc>; stop: Feed<RawStop>; route: Feed<RawRoute> }>,
    private loadEta: () => Promise<Feed<RawEta>>,
  ) {}
  async loadStatic(): Promise<StaticIndex> {
    const f = await this.load();
    return parseStatic(f.loc, f.stop, f.route);
  }
  async fetchFeed(): Promise<FixtureEta> {
    return { eta: await this.loadEta(), sourceUpdatedAt: Date.now() };
  }
  arrivalsFrom(index: StaticIndex, locationIds: Id[], feed: unknown, scope?: ArrivalScope): ArrivalsResult {
    const { eta, sourceUpdatedAt } = feed as FixtureEta;
    const r = parseArrivals(index, locationIds, eta, this.id, true, undefined, undefined, scope);
    return { ...r, sourceUpdatedAt }; // the synthetic clock stays the same when the gate reuses this download
  }
  async fetchArrivals(index: StaticIndex, locationIds: Id[]): Promise<ArrivalsResult> {
    return this.arrivalsFrom(index, locationIds, await this.fetchFeed());
  }
}

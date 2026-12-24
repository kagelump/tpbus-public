import type { TransitProvider, StaticIndex, ArrivalsResult, ArrivalScope, Id } from '../core/types';
import { nowMs, tlog } from '../perf';
import { parseArrivals, type Feed, type RawEta } from './taipei-parse';
import { mergeSources, sourceIndex } from './static-index';
import { FEED_HOSTS, liveFeeds, type SourceFeeds, type TransitFeeds } from './transit-feeds';
import { NtpcEtaSnapshots, type NtpcEtaSnapshot } from './ntpc-eta';
import { TaipeiEtaGuard, TaipeiEtaSnapshots } from './taipei-eta';
import { EtaGate } from './eta-gate';
import { combineEta, failedSources, isPending, type CombineOptions } from './eta-sources';
import { runsLate } from '../core/late-routes';
import { applyPinFixes, readPinFixes, type PinFix } from '../core/pin-fixes';
import { asset } from './asset';

/**
 * The shipped list of stop pins moved onto their kerb (core/pin-fixes.ts). A build without the file (404) or with a broken one moves no
 * pin. A failed read throws, so the refresh fails and is retried instead of storing an index whose pins are back in the road.
 */
export async function loadShippedPinFixes(signal?: AbortSignal): Promise<PinFix[]> {
  const r = await fetch(asset('/geo/pin-fixes.json'), { signal });
  if (!r.ok) return [];
  return readPinFixes(await r.json().catch(() => null));
}
/** TaipeiProvider's options: the ETA clocks, and where the pin fixes come from (default: none; the app's worker reads the shipped list). */
export interface ProviderOptions extends CombineOptions {
  pinFixes?: (signal?: AbortSignal) => Promise<PinFix[]>;
}

/** The cities' blob containers (data/transit-feeds.ts FEED_HOSTS), under the names the tests and older imports use. */
export const BASE = FEED_HOSTS.tpe;
export const NTPC_BLOB = FEED_HOSTS.ntpc;
/** What one ETA poll returns: each source independently, null when that source failed (the other still serves). */
export interface CombinedFeed {
  tpe: Feed<RawEta> | null;
  ntpc: NtpcEtaSnapshot | null;
}
/**
 * Arrivals from both cities over a feeds registry (live by default). New Taipei routes and stops come from the city's own blob container
 * (ntpcbus), like its ETAs and bus GPS. A registry without New Taipei serves Taipei alone.
 */
export class TaipeiProvider implements TransitProvider {
  readonly id = 'taipei-open-data';
  /** False on the live feeds; a recorded session's (`?replay=`, step 4.7) is simulated, and every result built from it says so. */
  readonly simulated: boolean;
  private readonly tpe: SourceFeeds;
  private readonly ntpc: SourceFeeds | undefined;
  private readonly ntpcSnapshots = new NtpcEtaSnapshots();
  private readonly tpeGuard = new TaipeiEtaGuard();
  private readonly tpeGate: EtaGate<Feed<RawEta>>;
  private readonly tpeHistory = new TaipeiEtaSnapshots();
  /** Never downloads when the feeds have no New Taipei source: no poll asks it then. */
  private readonly ntpcGate: EtaGate<NtpcEtaSnapshot>;
  private readonly clocks: CombineOptions;
  private readonly pinFixes: (signal?: AbortSignal) => Promise<PinFix[]>;
  /**
   * `now`: the gates' clock (reuse window and backoff); `after`: the timer of New Taipei's grace wait (eta-sources). The device's by
   * default; DataCore gives its own.
   */
  constructor(feeds: TransitFeeds = liveFeeds(), o: ProviderOptions = {}) {
    const tpe = feeds.get('tpe');
    if (!tpe) throw new Error('TaipeiProvider: the feeds have no Taipei source');
    // Sample, synthetic or replayed feeds are never presented as live: the results carry the registry's `simulated`.
    this.simulated = feeds.simulated;
    this.clocks = o;
    this.pinFixes = o.pinFixes ?? (async () => []);
    this.tpe = tpe;
    this.ntpc = feeds.get('ntpc');
    this.tpeGate = new EtaGate(
      async () => {
        const { body, receivedAt } = await tpe.eta.fetch();
        return this.tpeGuard.accept(body, receivedAt);
      },
      { now: o.now },
    );
    this.ntpcGate = new EtaGate(
      async () => {
        if (!this.ntpc) throw new Error('New Taipei ETA: no feed');
        const { body, receivedAt } = await this.ntpc.eta.fetch();
        const snapshot = this.ntpcSnapshots.ingest(body as Feed<RawEta>, receivedAt);
        if (!snapshot) throw new Error('New Taipei ETA: invalid, out-of-order or empty snapshot');
        return snapshot;
      },
      { now: o.now },
    );
  }
  /** Taipei is required. New Taipei is additive: if it is unavailable the Taipei index still loads, and `sources` says what is inside. */
  async loadStatic(signal?: AbortSignal): Promise<StaticIndex> {
    const tAll = nowMs();
    const ntpc = this.ntpc
      ? this.ntpc.static
          .fetch(signal)
          .then(({ body }) => {
            const t = nowMs(),
              idx = sourceIndex('ntpc', body);
            tlog('parse ntpc static', t);
            return idx;
          })
          .catch(e => {
            console.warn('[tpbus] New Taipei static data unavailable:', String(e));
            return null;
          })
      : Promise.resolve(null);
    const { body } = await this.tpe.static.fetch(signal);
    tlog('static: taipei fetched', tAll);
    // asked only once the city's feed answered, so a session with no live feed never reads it
    const fixes = this.pinFixes(signal);
    fixes.catch(() => {}); // awaited below; never an unhandled rejection while Taipei parses
    const tp = nowMs(),
      tpe = sourceIndex('tpe', body);
    tlog('parse taipei static', tp);
    const nt = await ntpc;
    tlog('static: all fetched', tAll);
    const tm = nowMs(),
      out = applyPinFixes(mergeSources(tpe, nt), await fixes);
    if (nt) tlog('merge indexes', tm);
    tlog('loadStatic total', tAll);
    return out;
  }

  /** The device is back online: let both cities download on the next poll instead of waiting out an offline backoff. */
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
    const r = await combineEta(tpe ? this.tpeGate : null, ntpc && this.ntpc ? this.ntpcGate : null, this.clocks);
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
      this.simulated,
      this.clocks.now?.() ?? Date.now(), // what has expired is judged on the provider's clock (DataCore's), not the device's
      f.ntpc,
      scope,
      this.tpeHistory.ingest(this.tpeGuard.isFutureClock(f.tpe) ? null : f.tpe),
      runsLate,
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

interface FixtureEta {
  eta: Feed<RawEta>;
  sourceUpdatedAt: number;
}
/**
 * Offline/dev provider over Taipei-only sample feeds (data/transit-feeds.ts `fixtureFeeds`). Results are SIMULATED: each ETA download's
 * source clock is its receipt time, so ETAs are re-based to "now" and never presented as live.
 */
export class FixtureProvider implements TransitProvider {
  readonly id = 'fixture';
  readonly simulated = true;
  private readonly feeds: SourceFeeds;
  /** `now`: the clock arrivals are judged on (DataCore's; the device's by default). */
  constructor(
    feeds: TransitFeeds,
    private readonly o: { now?: () => number } = {},
  ) {
    const tpe = feeds.get('tpe');
    if (!tpe) throw new Error('FixtureProvider: the feeds have no Taipei source');
    if (!feeds.simulated) throw new Error('FixtureProvider: live feeds would be labelled simulated');
    this.feeds = tpe;
  }
  async loadStatic(): Promise<StaticIndex> {
    return sourceIndex('tpe', (await this.feeds.static.fetch()).body);
  }
  async fetchFeed(): Promise<FixtureEta> {
    const { body, receivedAt } = await this.feeds.eta.fetch();
    return { eta: body as Feed<RawEta>, sourceUpdatedAt: receivedAt };
  }
  arrivalsFrom(index: StaticIndex, locationIds: Id[], feed: unknown, scope?: ArrivalScope): ArrivalsResult {
    const { eta, sourceUpdatedAt } = feed as FixtureEta;
    const r = parseArrivals(index, locationIds, eta, this.id, true, this.o.now?.() ?? Date.now(), undefined, scope);
    return { ...r, sourceUpdatedAt }; // the synthetic clock stays the same when the gate reuses this download
  }
  async fetchArrivals(index: StaticIndex, locationIds: Id[]): Promise<ArrivalsResult> {
    return this.arrivalsFrom(index, locationIds, await this.fetchFeed());
  }
}

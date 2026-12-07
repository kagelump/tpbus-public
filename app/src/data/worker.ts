/// <reference lib="webworker" />
// Owns the static index (seed → IndexedDB → live refresh) and ETA parsing so the 8 MB JSON never touches the UI thread.
import '../perf-clock'; // first: perf scenario builds pin the clock here too, so ETAs and the main thread agree
import type { ArrivalScope, StaticIndex, TransitProvider } from '../core/types';
import { TaipeiProvider, FixtureProvider } from './providers';
import { fetchJsonGz } from './gunzip';
import { nowMs, tlog, enablePerf } from '../perf';
import { EtaGate } from './eta-gate';
import { failedSources, isPending } from './eta-sources';
import {
  cacheGet,
  cachePut,
  refreshOutcome,
  migrateStaticIndex,
  missingSources,
  nextRefreshIn,
  rejectedRefreshDelay,
  REFRESH_REJECTION_KEY,
  REFRESH_TIMEOUT_MS,
  TTL_MS,
  type RefreshRejection,
} from './cache';

let provider: TransitProvider = new TaipeiProvider();
let index: StaticIndex | undefined;
// The fixture provider has one feed; the live provider owns one gate per city.
let gate = new EtaGate<unknown>(() => provider.fetchFeed());
type Req =
  | { id: number; op: 'init'; fixture?: boolean | 'long'; perf?: boolean; seedUrl: string }
  | { op: 'prefetch'; locationIds: string[] }
  | { op: 'connection-restored' }
  | { id: number; op: 'arrivals'; locationIds: string[]; scope?: ArrivalScope };
const post = (m: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

async function init(m: Extract<Req, { op: 'init' }>) {
  enablePerf(!!m.perf);
  if (m.fixture === 'long') {
    // Scoped #45 fixture: a minimal static index with one >25 km route, never a fabricated live route.
    const idx = (await (await fetch(new URL('fixtures/long-route-index.json', m.seedUrl))).json()) as StaticIndex;
    index = idx;
    return { index, source: 'fixture:long' };
  }
  if (m.fixture) {
    const g = async (n: string) => (await fetch(new URL(`fixtures/${n}.json`, m.seedUrl))).json();
    provider = new FixtureProvider(
      async () => {
        const [loc, stop, route] = await Promise.all([g('GetStopLocation'), g('GetStop'), g('GetRoute')]);
        return { loc, stop, route };
      },
      () => g('GetEstimateTime'),
    );
    gate = new EtaGate<unknown>(() => provider.fetchFeed());
    index = await provider.loadStatic();
    return { index, source: 'fixture' };
  }
  const tInit = nowMs();
  tlog('worker init start');
  const tc = nowMs(),
    [raw, rejection] = await Promise.all([cacheGet<StaticIndex>('static-v1'), cacheGet<RefreshRejection>(REFRESH_REJECTION_KEY)]);
  tlog('idb read', tc, { hit: !!raw });
  const cached = migrateStaticIndex(raw);
  if (cached) {
    index = cached.index;
    if (cached.upgraded || !cached.hasEnglish) {
      // Old cache: keep its Chinese names as the safe fallback, then fetch English from the source.
      void cachePut('static-v1', index);
      startRefresh(rejection); // not awaited: persisting is never on the path to showing the app
      return { index, source: cached.upgraded ? 'cache-migrated' : 'cache' };
    }
    // A cache written before New Taipei support is Taipei-only: refresh now instead of waiting out the 24 h TTL.
    tlog('cache ready', tInit, {
      ageH: Math.round((Date.now() - cached.index.builtAt) / 3600_000),
      sources: (index.sources ?? ['tpe']).join(','),
    });
    if (Date.now() - cached.index.builtAt > TTL_MS || missingSources(index).length) startRefresh(rejection);
    else scheduleRefresh(); // fresh now: come back when it turns a day old (the app may stay open that long)
    return { index, source: 'cache' };
  }
  try {
    // Android's asset merger inflates *.gz files and drops the suffix, and Capacitor answers the missing .gz path with index.html; fetchJsonGz accepts plain JSON, so retry without ".gz".
    const seedRaw = await fetchJsonGz<StaticIndex>(m.seedUrl).catch(() => fetchJsonGz<StaticIndex>(m.seedUrl.replace(/\.gz$/, '')));
    const seed = migrateStaticIndex(seedRaw);
    tlog('seed ready', tInit);
    if (!seed) throw new Error('seed has an unsupported index version');
    // The seed is a bundled local file: re-reading it next launch costs ~0.25 s, so it is not written to IndexedDB (that write was 0.4 s on the boot path).
    // The refresh below writes the merged index; if it never finishes, the next launch starts from the seed again.
    index = seed.index;
    startRefresh(rejection);
    return { index, source: seed.upgraded ? 'seed-migrated' : 'seed' };
  } catch {
    index = await provider.loadStatic();
    void cachePut('static-v1', index);
    scheduleRefresh();
    return { index, source: 'live' };
  }
}
// A refresh is never the last one: a failed or rejected attempt is retried with a backoff, and a good one is repeated when its index turns
// a day old (cache.ts nextRefreshIn). Without this a launch with no network, or an app left open for days, stayed on the index it started with.
let refreshing = false,
  refreshFails = 0,
  refreshRejected = false,
  refreshTimer: ReturnType<typeof setTimeout> | undefined;
/** Refresh now, unless this index generation's last refresh was rejected less than REFRESH_REJECTED_MS ago (persisted): then wait out the rest. */
function startRefresh(rejection: RefreshRejection | undefined) {
  const wait = index ? rejectedRefreshDelay(index.builtAt, rejection, Date.now()) : null;
  if (wait === null) return void refresh();
  refreshRejected = true;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(), wait);
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (!index) return;
  refreshTimer = setTimeout(() => void refresh(), nextRefreshIn(index.builtAt, refreshFails, Date.now(), refreshRejected));
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  clearTimeout(refreshTimer);
  const t = nowMs();
  tlog('refresh start');
  try {
    const next = await provider.loadStatic(AbortSignal.timeout(REFRESH_TIMEOUT_MS));
    const outcome = refreshOutcome(next, index);
    if (outcome.kind === 'retry') throw new Error(outcome.reason); // e.g. the New Taipei proxy was down: retry soon, keep the index
    refreshRejected = outcome.kind === 'reject';
    if (outcome.kind === 'reject') {
      post({ event: 'refresh-rejected', reason: outcome.reason });
      // Persist only a rejected dataset; a lost source or transport failure ('retry') stays in memory so a launch after the network is back refreshes at once.
      void cachePut(REFRESH_REJECTION_KEY, {
        at: Date.now(),
        indexBuiltAt: index?.builtAt ?? 0,
        reason: outcome.reason,
      } satisfies RefreshRejection);
      return;
    }
    refreshFails = 0;
    index = next;
    post({ event: 'index', index: next, source: 'refresh', sentAt: Date.now() });
    tlog('refresh done (index posted)', t);
    const tw = nowMs();
    await cachePut('static-v1', next);
    tlog('idb write refresh (after post)', tw); // persisted after the UI has it
  } catch (e) {
    refreshFails++;
    refreshRejected = false;
    post({ event: 'refresh-failed', reason: String(e) });
  } finally {
    refreshing = false;
    scheduleRefresh();
  }
}
self.onmessage = async (ev: MessageEvent<Req>) => {
  const m = ev.data;
  // Fire-and-forget: warm the ETA gates for the stop the app is about to open, while the main thread is still setting up the map.
  // The first poll then reuses these downloads (gate reuse window) instead of starting its own.
  if (m.op === 'prefetch') {
    if (index && provider instanceof TaipeiProvider) {
      const t = nowMs();
      void provider.getFeed(index, m.locationIds).then(
        () => tlog('eta prefetch done', t),
        e => tlog('eta prefetch failed', t, { err: String(e).slice(0, 80) }),
      );
    }
    return;
  }
  if (m.op === 'connection-restored') {
    // Clear the ETA gates' failure backoff; the pollers then retry at once (main.ts 'online'). Failure counts are kept.
    gate.clearBackoff();
    if (provider instanceof TaipeiProvider) provider.connectionRestored();
    return;
  }
  try {
    if (m.op === 'init') {
      const ok = await init(m);
      post({ id: m.id, sentAt: Date.now(), ok });
    } else {
      const tg = nowMs(),
        got = provider instanceof TaipeiProvider ? await provider.getFeed(index!, m.locationIds, m.scope) : await gate.get(),
        { feed, fetchedAt, fromReuse } = got;
      tlog('arrivals gate', tg, { reuse: fromReuse });
      // fetchedAt is when the bytes were downloaded, not when this caller asked: a reused feed must not look newly fetched.
      const tp = nowMs(),
        res = provider.arrivalsFrom(index!, m.locationIds, feed, m.scope);
      tlog('arrivalsFrom (parse+match)', tp, { arrivals: res.arrivals.length });
      const failed = failedSources(got);
      post({
        id: m.id,
        sentAt: Date.now(),
        ok: {
          ...res,
          fetchedAt,
          fromReuse,
          ...(isPending(got) ? { sourcePending: true } : {}),
          ...(failed ? { failedSources: failed } : {}),
        },
      });
    }
  } catch (e) {
    post({ id: m.id, error: String(e), retryAfterMs: (e as { retryAfterMs?: unknown })?.retryAfterMs });
  }
};

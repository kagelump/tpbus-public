// The transit feeds registry (Phase 4 step 4.2, docs/architecture/data-services.md#feed-sources): each source's upstream feeds behind one
// shape, so what reads them (the providers today, DataCore from step 4.3) does not care whether they are live, the ?fixture samples or,
// from step 4.7, a recorded session. A feed only downloads and returns the body with its receipt time; parsing and index building stay
// pure and shared with the pipelines (data/static-index.ts, data/taipei-parse.ts, data/ntpc.ts).
//
// What 4.2 does not change: the URLs, the transport (data/gunzip.ts: its timeout, gzip without Content-Encoding), the fixture's plain
// fetches and its device-clock stamp are as before, and so are the app's tlog lines (the provider logs the New Taipei parse now). The bus GPS and stop-event feeds keep their pollers and their
// wiring in main.ts (BUS_FEEDS) for now; they read their hosts from FEED_HOSTS. The fixture registry lives here rather than in sim/ while
// the worker picks it itself (data/ may not import sim/); it moves when the worker's composition does (4.3).
import type { City } from '../core/types';
import { NTPC_BLOB, TAIPEI_BLOB } from '../config';
import { nowMs, tlog } from '../perf';
import { fetchJsonGz, fetchJsonGzTimed } from './gunzip';
import type { StaticTables } from './static-index';
import type { Feed, RawLoc, RawRoute, RawStop } from './taipei-parse';

/** One download: the body as published and the device clock when it finished arriving. */
export interface FeedSnapshot<T> {
  source: City;
  body: T;
  receivedAt: number;
}
export interface FeedSource<T> {
  /** Rejects when the download fails (live: a network error, a timeout, a non-2xx status) or the payload has the wrong shape. */
  fetch(signal?: AbortSignal): Promise<FeedSnapshot<T>>;
}
/** One source's feeds. */
export interface SourceFeeds {
  readonly id: City;
  /** The tables the static index is built from (data/static-index.ts `sourceIndex`). */
  readonly static: FeedSource<StaticTables>;
  /** The citywide ETA feed (GetEstimateTime), unvalidated: the provider's guard or snapshot store judges it. */
  readonly eta: FeedSource<unknown>;
}
export interface TransitFeeds {
  /** Sample or synthetic data: everything built from it is SIMULATED and never presented as live. */
  readonly simulated: boolean;
  /** Every registered source, in registration order. */
  all(): readonly SourceFeeds[];
  get(id: City): SourceFeeds | undefined;
}

/** A registry over these sources. A source registered twice is a wiring error. */
export function createTransitFeeds(sources: readonly SourceFeeds[], o: { simulated: boolean }): TransitFeeds {
  const byId = new Map(sources.map(s => [s.id, s] as const));
  if (byId.size !== sources.length) throw new Error('TransitFeeds: a source is registered twice');
  const all = [...sources];
  return { simulated: o.simulated, all: () => all, get: id => byId.get(id) };
}

/** Each city's container on the bus-data blob host: static data, ETAs, bus GPS and stop events. The app's one place for these URLs. */
export const FEED_HOSTS: Readonly<Record<City, string>> = { tpe: TAIPEI_BLOB, ntpc: NTPC_BLOB };

const snapshot = <T>(source: City, body: T, receivedAt = Date.now()): FeedSnapshot<T> => ({ source, body, receivedAt });

/** The citywide ETA download, stamped with the device clock at receipt (the clock-skew estimate needs it). */
const liveEta = (source: City, host: string): FeedSource<unknown> => ({
  async fetch(signal) {
    const { json, receivedAt } = await fetchJsonGzTimed<unknown>(`${host}/GetEstimateTime.gz`, signal);
    return snapshot(source, json, receivedAt);
  },
});
/** Taipei publishes its boarding locations as a table of their own. */
const taipeiStatic = (host: string): FeedSource<StaticTables> => ({
  async fetch(signal) {
    const [loc, stop, route] = await Promise.all([
      fetchJsonGz<Feed<RawLoc>>(`${host}/GetStopLocation.gz`, signal),
      fetchJsonGz<Feed<RawStop>>(`${host}/GetStop.gz`, signal),
      fetchJsonGz<Feed<RawRoute>>(`${host}/GetRoute.gz`, signal),
    ]);
    return snapshot('tpe', { loc, stop, route });
  },
});
/**
 * New Taipei's GetRoute and GetStop (same format as Taipei's, CORS-open). Not its GetStopLocation: the locations come from the stop rows
 * (data/ntpc.ts adaptNtpc, issue #282).
 */
const ntpcStatic = (host: string): FeedSource<StaticTables> => {
  const rows = async <T>(name: 'GetRoute' | 'GetStop', signal?: AbortSignal): Promise<Feed<T>> => {
    const t0 = nowMs();
    const f = await fetchJsonGz<Partial<Feed<T>>>(`${host}/${name}.gz`, signal);
    if (!f || !Array.isArray(f.BusInfo)) throw new Error(`New Taipei ${name}: unexpected payload`);
    tlog(`fetch ntpc/${name}`, t0, { rows: f.BusInfo.length });
    return f as Feed<T>;
  };
  return {
    async fetch(signal) {
      const [route, stop] = await Promise.all([rows<RawRoute>('GetRoute', signal), rows<RawStop>('GetStop', signal)]);
      return snapshot('ntpc', { route, stop });
    },
  };
};

/** The live feeds of both cities: Taipei first (required for an index), New Taipei additive. `hosts` defaults to the production blob host. */
export function liveFeeds(hosts: Readonly<Record<City, string>> = FEED_HOSTS): TransitFeeds {
  return createTransitFeeds(
    [
      { id: 'tpe', static: taipeiStatic(hosts.tpe), eta: liveEta('tpe', hosts.tpe) },
      { id: 'ntpc', static: ntpcStatic(hosts.ntpc), eta: liveEta('ntpc', hosts.ntpc) },
    ],
    { simulated: false },
  );
}

/**
 * `?fixture`: the trimmed copy of real Taipei feeds the app ships (`fixtures/*.json` next to the seed). Taipei only. Each ETA download
 * is stamped with the device clock at receipt, which the fixture provider uses as its source clock, so its ETAs are always "now".
 */
export function fixtureFeeds(baseUrl: string): TransitFeeds {
  // A missing file (a 404, or a dev server's index.html) rejects with its name and status, as a live feed does (#600), not as a parse error.
  const json = async <T>(name: string): Promise<T> => {
    const r = await fetch(new URL(`fixtures/${name}.json`, baseUrl));
    if (!r.ok) throw new Error(`fixture ${name}: HTTP ${r.status}`);
    return (await r.json()) as T;
  };
  return createTransitFeeds(
    [
      {
        id: 'tpe',
        static: {
          async fetch() {
            const [loc, stop, route] = await Promise.all([
              json<Feed<RawLoc>>('GetStopLocation'),
              json<Feed<RawStop>>('GetStop'),
              json<Feed<RawRoute>>('GetRoute'),
            ]);
            return snapshot('tpe', { loc, stop, route });
          },
        },
        eta: {
          async fetch() {
            return snapshot('tpe', await json<unknown>('GetEstimateTime'));
          },
        },
      },
    ],
    { simulated: true },
  );
}

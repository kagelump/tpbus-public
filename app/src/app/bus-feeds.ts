// The live buses' GPS feeds for the environment main.ts chose (docs/architecture/app-shell.md#srcapp-the-composition-root): each
// city's open-data feed, the bundled fixture feeds under `?fixture`, a recorded session's under `?replay=`/`?record`, or the synthetic
// fleet in a perf scenario build. Moved out of bootstrap.ts unchanged (#137). Each choice is read behind its build's flag here too, so a
// build without it folds the choice to a constant and drops the code it guards (the synthetic fleet, the fixture and replay paths).
import { fetchTpeBatch, toBatch as tpeToBatch } from '../data/busfeeds/tpe';
import { fetchNtpcBatch } from '../data/busfeeds/ntpc';
import { gpsBatch } from '../data/busfeeds/parse';
import { fleetLines, fleetRows, type FleetLine } from '../core/synthetic-fleet';
import type { City, StaticIndex } from '../core/types';
import type { DevData } from './dev-data';

type BusSource = City;
export type BusFeed = (idx: StaticIndex, signal: AbortSignal) => ReturnType<typeof fetchTpeBatch>;

/** Perf scenario builds: the synthetic fleet (core/synthetic-fleet) instead of the live feeds, the same buses every run. */
export interface PerfFleet {
  index: StaticIndex;
  lines: FleetLine[];
  startMs: number;
}

export interface BusFeedEnv {
  /** `?fixture` (dev and test builds only): the bundled fixture feeds. */
  fixtureOffline: boolean;
  /** Where the fixture feeds are served. */
  fixtureFeeds: Record<BusSource, string>;
  /** `?replay=`/`?record` (dev and test builds only): the session's or the recorded live GPS. */
  devData: Promise<DevData> | null;
  /** `VITE_PERF_SCENARIO`: the synthetic fleet. */
  perfScenario: string;
}

export interface BusFeeds {
  feeds: Record<BusSource, BusFeed>;
  /** The perf build's synthetic fleet for the index `idx` (kept across index changes from its first start), or null in other builds. */
  perfFleetFor: ((idx: StaticIndex) => PerfFleet) | null;
}

export function busFeeds(env: BusFeedEnv): BusFeeds {
  const feeds: Record<BusSource, BusFeed> = {
    tpe: (idx, s) => fetchTpeBatch(idx, s),
    ntpc: (idx, s) => fetchNtpcBatch(idx, s),
  };
  // The __FIXTURES__ checks repeat bootstrap's on purpose: this module drops the fixture and replay paths by itself.
  if (__FIXTURES__ && env.fixtureOffline) {
    const fixtureFeeds = env.fixtureFeeds;
    feeds.tpe = (idx, s) => fetchTpeBatch(idx, s, fixtureFeeds.tpe);
    feeds.ntpc = (idx, s) => fetchNtpcBatch(idx, s, fixtureFeeds.ntpc);
  }
  const devData = __FIXTURES__ ? env.devData : null;
  if (devData) {
    // The session's or the recorded live GPS (a source without one has no buses).
    const gps = (src: BusSource) => async (idx: StaticIndex, s: AbortSignal) => {
      const feed = (await devData).feeds.get(src)?.gps;
      if (!feed) return { source: src, publishedAt: null, receivedAt: Date.now(), fixes: [], dropped: {} };
      return gpsBatch(src, feed, idx, s);
    };
    feeds.tpe = gps('tpe');
    feeds.ntpc = gps('ntpc');
  }
  if (!(import.meta.env.VITE_PERF_SCENARIO && env.perfScenario)) return { feeds, perfFleetFor: null };
  let perfFleet: PerfFleet | null = null;
  const perfFleetFor = (idx: StaticIndex) => {
    if (perfFleet?.index !== idx)
      perfFleet = { index: idx, lines: fleetLines(idx, { max: 40 }), startMs: perfFleet?.startMs ?? Date.now() };
    return perfFleet;
  };
  feeds.tpe = async idx => {
    const f = perfFleetFor(idx),
      now = Date.now();
    return tpeToBatch({ BusInfo: fleetRows(f.lines, f.startMs, now, { perLine: 3 }) }, now, idx);
  };
  feeds.ntpc = async () => ({ source: 'ntpc', publishedAt: null, receivedAt: Date.now(), fixes: [], dropped: {} });
  return { feeds, perfFleetFor };
}

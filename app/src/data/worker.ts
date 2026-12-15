/// <reference lib="webworker" />
// The data worker: a shim around one DataCore (data/data-core.ts, Phase 4 step 4.3) on the live ports, so the static index (8 MB of
// JSON) and ETA parsing never touch the UI thread. Each launch is a fresh core. Messages: data/worker-protocol.ts.
import '../perf-clock'; // first: perf scenario builds pin the clock here too, so ETAs and the main thread agree
import { enablePerf } from '../perf';
import { liveClock, liveScheduler } from '../platform/clock';
import { liveKv } from '../platform/kv';
import { liveLog } from '../platform/log';
import { DataCore, downloadIntercity, downloadRegionFile, downloadRegionsManifest } from './data-core';
import { PACKS_BASE } from '../config';
import { publishedPacks } from './pack-publisher';
import { serveDataCore, type DataRequest } from './worker-protocol';
import { loadShippedPinFixes } from './providers';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const core = new DataCore({
  clock: liveClock,
  scheduler: liveScheduler,
  kv: liveKv,
  log: liveLog,
  publisher: PACKS_BASE ? publishedPacks(PACKS_BASE) : null,
  appVersion: __APP_VERSION__,
  intercity: downloadIntercity,
  regionsManifest: downloadRegionsManifest,
  regionFile: downloadRegionFile,
  pinFixes: loadShippedPinFixes,
});
const serve = serveDataCore(core, m => scope.postMessage(m), liveClock, liveScheduler);
scope.onmessage = (ev: MessageEvent<DataRequest>) => {
  if (ev.data.op === 'init') enablePerf(!!ev.data.perf);
  return serve(ev.data);
};

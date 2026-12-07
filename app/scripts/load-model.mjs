// Launch-load model (#18): per-client data and requests, per-DAU/day, and aggregates at each DAU scenario. Pure arithmetic, no network.
//   node scripts/load-model.mjs [--health h.json] [--probe p.json] [--session s.json] [--assumptions scripts/load-assumptions.json] [--json]
// --health: `python -m obs.feed_health --json` (observatory); --probe: probe-feeds.mjs; --session: measure-session-load.mjs.
// Each is optional: missing inputs fall back to the measured defaults in load-assumptions.json `sizes`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { feedsFrom, loadModel, sizesFrom } from './load-lib.mjs';

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : null;
};
const readJson = p => (p ? JSON.parse(readFileSync(p, 'utf8')) : null);
const a = readJson(opt('assumptions') ?? fileURLToPath(new URL('./load-assumptions.json', import.meta.url)));
const health = readJson(opt('health')),
  probe = readJson(opt('probe')),
  session = readJson(opt('session'));
const sizes = sizesFrom({ health, probe, session }, a.sizes);
const assumptions = { ...a, feeds: feedsFrom(probe, a.feeds) };
const m = loadModel(sizes, assumptions, a.client);

if (args.includes('--json')) {
  console.log(JSON.stringify({ sizes, feeds: assumptions.feeds, usage: a.usage, ...m }, null, 1));
  process.exit(0);
}
const KB = 1024,
  MB = KB * KB;
const n = (x, d = 0) => x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const out = [];
out.push(
  `Inputs: ${[health && 'feed_health', probe && 'probe', session && 'session'].filter(Boolean).join(', ') || 'defaults only'}. ` +
    `Source clock ${assumptions.feeds.etaSourcePeriodS} s (ETA) / ${assumptions.feeds.gpsSourcePeriodS} s (GPS), lag ${assumptions.feeds.serverLagS} s.`,
  '',
  `Sizes per fetch (KB, compressed on the wire): Taipei ETA ${n(sizes.tpeEta / KB)}, New Taipei ETA ${n(sizes.ntpcEta / KB)}, ` +
    `Taipei GPS ${n(sizes.tpeGps / KB)}, New Taipei GPS ${n(sizes.ntpcGps / KB)}, Taipei stop events ${n(sizes.tpeA2 / KB)}, ` +
    `New Taipei stop events ${n(sizes.ntpcA2 / KB)}; static refresh Taipei ${n(sizes.tpeStatic / KB)}, ` +
    `New Taipei blob ${n(sizes.ntpcBlobStatic / KB)}, proxy ${n(sizes.proxyStatic / KB)}; tiles per session cold ${n(sizes.tilesColdBytes / KB)} ` +
    `(${n(sizes.tileRequestsCold)} req), warm ${n(sizes.tilesWarmBytes / KB)} (${n(sizes.tileRequestsWarm)} req).`,
  '',
  `ETA poll interval ${n(m.hour.eta.intervalS, 1)} s (${n(m.hour.eta.pollsPerHour, 1)} polls/h, ${n(m.hour.eta.unchangedShare * 100, 1)}% unchanged); ` +
    `bus polls find the blob unchanged ${n(m.hour.busNotModifiedShare * 100, 0)}% of the time.`,
  '',
  '| Foreground hour | requests/h | MB/h | radio wakes/h |',
  '| --- | ---: | ---: | ---: |',
);
const label = {
  stopTpe: 'Stop or route, Taipei only (ETA)',
  stopBoth: 'Stop or route both cities serve (ETA)',
  busesTpe: '+ live buses, Taipei',
  busesBoth: '+ live buses, both cities',
  routeA2: '+ stop events while a bus is near the selected stop, Taipei (route view)',
};
for (const [k, v] of Object.entries(m.hour.views)) out.push(`| ${label[k]} | ${n(v.requests)} | ${n(v.mbPerHour, 1)} | ${n(v.wakes)} |`);
const d = m.perDau,
  u = a.usage;
out.push(
  '',
  `Per DAU per day (${u.sessionsPerDay} sessions x ${u.foregroundMinutesPerSession} min, ${u.twoCityShare * 100}% two-city, ` +
    `${u.busesOnShare * 100}% buses on, ${u.a2Share * 100}% of that with stop events, ${u.warmTileShare * 100}% warm tiles): ${n(d.total.requests)} requests, ${n(d.total.mb, 1)} MB ` +
    `(Taipei blob ${n(d.tpeBlob.bytes / MB, 2)} MB / ${n(d.tpeBlob.requests, 1)} req, New Taipei blob ${n(d.ntpcBlob.bytes / MB, 2)} MB / ` +
    `${n(d.ntpcBlob.requests, 1)} req, Worker ${n(d.worker.requests, 1)} req / ${n(d.worker.bytes / MB, 2)} MB, tiles ${n(d.tiles.bytes / MB, 2)} MB / ${n(d.tiles.requests, 1)} req).`,
  '',
  `Workers Free quota (${n(a.cloudflare.freeRequestsPerDay)}/day, shared by proxy, ota, watch) is reached at ~${n(m.quotaDau)} DAU.`,
  '',
  '| DAU | Taipei blob req/day | GB/day | New Taipei blob req/day | GB/day | peak blob req/s | Worker req/day (of Free quota) | tile req/day | tile GB/day | peak tile req/s |',
  '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
);
for (const s of m.scenarios)
  out.push(
    `| ${n(s.dau)} | ${n(s.tpeBlobRequestsPerDay)} | ${n(s.tpeBlobGbPerDay, 1)} | ${n(s.ntpcBlobRequestsPerDay)} | ${n(s.ntpcBlobGbPerDay, 1)} | ` +
      `${n(s.peakBlobRequestsPerS, 1)} | ${n(s.workerRequestsPerDay)} (${n(s.workerQuotaShare * 100)}%) | ${n(s.tileRequestsPerDay)} | ` +
      `${n(s.tileGbPerDay, 1)} | ${n(s.peakTileRequestsPerS, 1)} |`,
  );
console.log(out.join('\n'));

// Short, polite live probe of what the app downloads (#18): blob rewrite cadence vs source clock, conditional GET, the New Taipei proxy,
// and a handful of OpenFreeMap requests. Read-only; JSON on stdout (or --out). Never commit its output.
//   node scripts/probe-feeds.mjs                 # 10 minutes
//   node scripts/probe-feeds.mjs --minutes 2     # the pre-release check (docs/release.md)
//   node scripts/probe-feeds.mjs --minutes 0     # one-shot: proxy, row ratio, 304 and tiles only
// Bounded by design: one HEAD per dynamic feed every 2 s, a GET only when the blob changed, one request each for the rest, 9 tiles.
// OpenFreeMap's terms forbid bulk/automated tile collection: do not raise the tile count or loop this.
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { changeIntervals, clockSteps, rowRatio, stats, taipeiClock, tileBlock, tileUrl } from './load-lib.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const MINUTES = Number(opt('minutes', '10')),
  OUT = opt('out', null),
  PERIOD_MS = 2_000;
if (!(MINUTES >= 0 && MINUTES <= 10)) throw new Error('--minutes must be 0..10 (be polite)');

const UA = 'tpbus-probe (+https://tpbus.hinoka.org/support)';
const BLOB = 'https://tcgbusfs.blob.core.windows.net';
const PROXY = 'https://tpbus.hinoka.org/ntpc';
const OFM = 'https://tiles.openfreemap.org';
const TAIPEI_MAIN = [25.0478, 121.517];
const DYNAMIC = {
  'tpe/eta': `${BLOB}/blobbus/GetEstimateTime.gz`,
  'ntpc/eta': `${BLOB}/ntpcbus/GetEstimateTime.gz`,
  'tpe/gps': `${BLOB}/blobbus/GetBusData.gz`,
  'ntpc/gps': `${BLOB}/ntpcbus/GetBusData.gz`,
};
const KEEP = [
  'content-type',
  'content-encoding',
  'content-length',
  'cache-control',
  'etag',
  'last-modified',
  'age',
  'cf-cache-status',
  'server',
];
const pick = h => Object.fromEntries(KEEP.filter(k => h.get(k) != null).map(k => [k, h.get(k)]));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function req(url, init = {}) {
  const t0 = performance.now();
  try {
    const r = await fetch(url, { ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
    const body = init.method === 'HEAD' ? null : Buffer.from(await r.arrayBuffer());
    return { ok: r.ok, status: r.status, ms: Math.round(performance.now() - t0), headers: r.headers, body };
  } catch (e) {
    return { ok: false, status: 0, ms: Math.round(performance.now() - t0), error: String(e), headers: new Headers(), body: null };
  }
}
const blobJson = body => JSON.parse(gunzipSync(body).toString('utf8'));

/** Watch one dynamic feed: HEAD every 2 s, GET on change. */
async function watch(key, url, untilMs) {
  const samples = [],
    gets = [];
  let lastEtag = null;
  while (Date.now() < untilMs) {
    const t = Date.now(),
      h = await req(url, { method: 'HEAD' });
    const lm = h.headers.get('last-modified'),
      etag = h.headers.get('etag');
    const s = { t, status: h.status, ms: h.ms, lastModified: lm, etag };
    if (h.ok && etag && etag !== lastEtag) {
      lastEtag = etag;
      const g = await req(url, { cache: 'no-store' });
      if (g.ok && g.body) {
        try {
          const j = blobJson(g.body);
          s.updateTime = j.EssentialInfo?.UpdateTime ?? null;
          s.clock = taipeiClock(s.updateTime);
          s.rows = j.BusInfo?.length ?? null;
          s.contentSha = createHash('sha256')
            .update(JSON.stringify(j.BusInfo ?? []))
            .digest('hex')
            .slice(0, 16);
          gets.push({ t: Date.now(), gzBytes: g.body.length, ms: g.ms });
        } catch (e) {
          s.parseError = String(e);
        }
      }
    }
    samples.push(s);
    await sleep(Math.max(0, PERIOD_MS - (Date.now() - t)));
  }
  const withGet = samples.filter(s => s.clock != null);
  return {
    key,
    heads: samples.length,
    headErrors: samples.filter(s => s.status !== 200).length,
    gets: gets.length,
    gzBytes: stats(gets.map(g => g.gzBytes)),
    rewriteIntervalS: stats(changeIntervals(samples, 'etag')),
    lastModifiedIntervalS: stats(changeIntervals(samples, 'lastModified')),
    clockStepS: stats(clockSteps(withGet.map(s => s.clock))),
    contentChangeIntervalS: stats(changeIntervals(withGet, 'contentSha')),
    // Rewrites that changed neither the clock nor the rows: each one costs a client a full download instead of a 304.
    rewritesWithSameClock: withGet.filter((s, i) => i > 0 && s.clock === withGet[i - 1].clock).length,
    rewritesWithSameContent: withGet.filter((s, i) => i > 0 && s.contentSha === withGet[i - 1].contentSha).length,
    serverLagS: stats(withGet.map(s => (s.t - s.clock) / 1000)),
  };
}

async function conditional(url) {
  const a = await req(url);
  const etag = a.headers.get('etag');
  const b = etag ? await req(url, { headers: { 'if-none-match': etag } }) : null;
  return {
    first: { status: a.status, bytes: a.body?.length ?? 0 },
    revalidate: b && { status: b.status, ms: b.ms, bytes: b.body?.length ?? 0 },
  };
}

async function proxy(name) {
  // Node's fetch decodes br/gzip; content-length (when sent) is the wire size.
  const r = await req(`${PROXY}/${name}`, { headers: { 'accept-encoding': 'br, gzip' } });
  let rows = null;
  try {
    const j = JSON.parse(r.body?.toString('utf8') ?? '');
    rows = Array.isArray(j) ? j.length : null;
  } catch {
    /* not JSON: reported via status/headers */
  }
  return { status: r.status, ms: r.ms, error: r.error, decodedBytes: r.body?.length ?? 0, rows, headers: pick(r.headers) };
}

async function tiles() {
  const index = await req(`${OFM}/planet`);
  const out = { index: { status: index.status, ms: index.ms, bytes: index.body?.length ?? 0, headers: pick(index.headers) } };
  let template = null;
  try {
    const tj = JSON.parse(index.body.toString('utf8'));
    template = tj.tiles?.[0] ?? null;
    out.index.release = template;
  } catch {
    /* reported below */
  }
  const sprite = [];
  for (const ext of ['json', 'png', '@2x.png']) {
    const r = await req(`${OFM}/sprites/ofm_f384/ofm${ext.startsWith('@') ? ext : `.${ext}`}`);
    sprite.push({ ext, status: r.status, ms: r.ms, bytes: r.body?.length ?? 0, cache: r.headers.get('cache-control') });
  }
  out.sprite = sprite;
  out.tiles = [];
  if (template)
    for (const t of tileBlock(...TAIPEI_MAIN, 14)) {
      const r = await req(tileUrl(template, t));
      out.tiles.push({
        ...t,
        status: r.status,
        ms: r.ms,
        bytes: r.body?.length ?? 0, // decoded
        wireBytes: Number(r.headers.get('content-length')) || null, // as sent (compressed when content-encoding is set)
        encoding: r.headers.get('content-encoding'),
        cache: r.headers.get('cache-control'),
      });
    }
  out.tileBytes = stats(out.tiles.map(t => t.bytes));
  out.tileWireBytes = stats(out.tiles.map(t => t.wireBytes).filter(Boolean));
  out.tileMs = stats(out.tiles.map(t => t.ms));
  return out;
}

const started = new Date().toISOString();
const until = Date.now() + MINUTES * 60_000;
const [dynamic, routes, stops, ntpcBlobStops, cond, ofm] = await Promise.all([
  Promise.all(Object.entries(DYNAMIC).map(([k, u]) => (MINUTES > 0 ? watch(k, u, until) : null))),
  proxy('routes'),
  proxy('stops'),
  req(`${BLOB}/ntpcbus/GetStop.gz`).then(r => (r.ok ? blobJson(r.body).BusInfo?.length : null)),
  conditional(DYNAMIC['tpe/eta']),
  tiles(),
]);
const out = {
  started,
  finished: new Date().toISOString(),
  minutes: MINUTES,
  userAgent: UA,
  dynamic: dynamic.filter(Boolean),
  conditionalGet: cond,
  proxy: { routes, stops, ntpcBlobStopRows: ntpcBlobStops, stopRowRatio: rowRatio(stops.rows, ntpcBlobStops) },
  openfreemap: ofm,
};
const json = JSON.stringify(out, null, 1);
if (OUT) writeFileSync(OUT, json + '\n');
else console.log(json);
if (out.proxy.stopRowRatio.flag) {
  process.exitCode = 1;
  console.error(
    `WARNING: proxy /ntpc/stops has ${stops.rows} rows vs ${ntpcBlobStops} in ntpcbus/GetStop.gz (< 80%): New Taipei stops look truncated.`,
  );
}

// Measures how long buses take between stops, from days of observed GPS passes (the replay benchmark's input: observatory
// obs/planner_passes.py in the private repo), to replace the planner's flat speed estimate (core/planner/network.ts RIDE_M_PER_S).
// Also measures how often routes that publish no headway actually run.
//
// Writes the planner's ride-time pack (core/planner/ride-times.ts): --out public/geo/ride-times.json (Taipei) and ride-times-ntpc.json
// beside it (New Taipei, kept in the private repo like the other New Taipei data).
//   npx vite-node scripts/build-ride-times.ts -- --passes a.csv.gz,b.csv.gz,… [--dir feeds] --quantile 0.8 --out public/geo/ride-times.json
// --evaluate: fits on the --passes days and scores ride-time models on the --test day instead of writing anything: flat (the planner's
//   own estimate), global (one ratio per time bucket), route (a ratio per route direction and time bucket), fit (the route's per-hop shape
//   × its bucket ratio: what the pack holds; ride-time-fit.ts) and, with --pack, the pack files given (fitted on other days).
//   npx vite-node scripts/build-ride-times.ts -- --passes a.csv.gz,b.csv.gz --test c.csv.gz [--dir feeds] [--quantile 0.8] [--pack x.json,y.json] --evaluate
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { distM } from '../src/core/geo';
import type { TransitNetwork } from '../src/core/planner/network';
import {
  mergeRideTimes,
  parseRideTimes,
  RATIO_SCALE,
  RIDE_BANDS,
  RIDE_BUCKETS,
  rideBucket,
  timedNetwork,
  type RideTimesFile,
} from '../src/core/planner/ride-times';
import { taipeiLocal } from '../src/core/planner/timing';
import { loadPlannerFeeds } from './planner-feeds';
import { buildTrips, parsePasses, type Trip } from './planner-replay';
import { fitRideTimes, quantile, shapedS, spans, type Span } from './ride-time-fit';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1]! : null;
};

const bucketOf = (epochS: number) => rideBucket(epochS * 1000);

/** Trips from each passes file, and how many weekdays and weekend days the files cover (each file is one service day). */
function loadTrips(net: TransitNetwork, files: string[]): { trips: Trip[]; days: { weekday: number; weekend: number } } {
  const trips: Trip[] = [];
  const days = { weekday: 0, weekend: 0 };
  for (const f of files) {
    const buf = readFileSync(f);
    const passes = parsePasses((buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8'));
    const ts = passes.map(p => p.t).sort((a, b) => a - b);
    const { weekday } = taipeiLocal((ts[ts.length >> 1] ?? 0) * 1000);
    days[weekday === 0 || weekday === 6 ? 'weekend' : 'weekday']++;
    for (const t of buildTrips(net, passes).trips) trips.push(t);
  }
  return { trips, days };
}

/**
 * Observed minutes between buses, per route direction and bucket: trips past the pattern's middle position in the bucket, over the
 * hours that bucket covered on the fitted days. Zero where none was seen.
 */
function headways(net: TransitNetwork, trips: Trip[], days: { weekday: number; weekend: number }): Map<number, Uint8Array> {
  const counts = new Map<number, Float64Array>();
  for (const t of trips) {
    const mid = net.patterns[t.pattern]!.at.length >> 1;
    if (t.first > mid || t.last < mid) continue;
    const c = counts.get(t.pattern) ?? counts.set(t.pattern, new Float64Array(RIDE_BUCKETS)).get(t.pattern)!;
    c[bucketOf(t.at[mid]!)]!++;
  }
  const out = new Map<number, Uint8Array>();
  for (const [pi, c] of counts) {
    const h = new Uint8Array(RIDE_BUCKETS);
    for (let b = 0; b < RIDE_BUCKETS; b++) {
      const [from, to] = RIDE_BANDS[b % RIDE_BANDS.length]!;
      const n = b < RIDE_BANDS.length ? days.weekday : days.weekend;
      // The night band only counts from 05:00 (no bus runs all of it).
      const hours = (to - Math.max(from, b % RIDE_BANDS.length === 0 ? 5 : from)) * n;
      if (c[b]! > 0 && n > 0) h[b] = Math.min(255, Math.max(1, Math.round((hours * 60) / c[b]!)));
    }
    out.set(pi, h);
  }
  return out;
}

const hex = (a: Uint8Array) => Buffer.from(a).toString('hex');
const byte = (ratio: number) => Math.max(1, Math.min(255, Math.round(ratio * RATIO_SCALE)));

/**
 * --quantile q: the route and citywide ratios at this quantile of the observed rides instead of the median (0.5). Above it plans a
 * little slower than the typical bus, so fewer riders arrive later than shown.
 * The shipped pack is at 0.8, measured over whole rides (RIDE_SPAN_S): on the replay, a lower one shows more trips as faster than they were.
 */
const QUANTILE = Number(arg('--quantile') ?? 0.5);
const PASSES = (arg('--passes') ?? '').split(',').filter(Boolean);
if (!PASSES.length) throw new Error('--passes a.csv.gz,b.csv.gz is required');
const { net } = await loadPlannerFeeds(arg('--dir'));
const { trips: fitTrips, days } = loadTrips(net, PASSES);
const f = fitRideTimes(net, fitTrips, QUANTILE);
console.log(`fit: ${PASSES.length} days (${days.weekday} weekday, ${days.weekend} weekend), ${fitTrips.length} trips`);

if (args.includes('--evaluate')) {
  const TEST = arg('--test');
  if (!TEST) throw new Error('--evaluate needs --test day.csv.gz');
  const { trips } = loadTrips(net, [TEST]);
  // Rides between two passes of their own (whole seconds; a filled-in position is not one).
  const seen = (s: Span, t: Trip) => Number.isInteger(t.at[s.a]!) && Number.isInteger(t.at[s.b]!);
  const cut = (minS: number, keep: (s: Span, t: Trip) => boolean = () => true) =>
    trips.flatMap(t => spans(net, [t], minS).filter(s => seen(s, t) && keep(s, t)));
  const metres = (s: Span) => {
    const [x, y] = [net.patterns[s.pattern]!.stops[s.a]!, net.patterns[s.pattern]!.stops[s.b]!];
    return x < 0 || y < 0 ? 0 : distM(net.lat[x]!, net.lon[x]!, net.lat[y]!, net.lon[y]!);
  };
  const sets: Record<string, Span[]> = {
    'rides of 2+ min': cut(120),
    'rides of 10+ min': cut(600),
    'rides of 25+ min': cut(1500),
    'first hops': cut(1, s => s.a === 0 && s.b === 1),
    'hops over 4 km': cut(1, s => s.b === s.a + 1 && metres(s) > 4000),
  };
  const models: Record<string, (s: Span) => number> = {
    flat: s => s.est,
    global: s => s.est * (f.unknown.global.get(`${s.bucket}`) ?? f.unknown.all),
    route: s => s.est * f.unknown.of(s.pattern, s.bucket),
    fit: s => shapedS(net, f.shape, s) * f.ratio.of(s.pattern, s.bucket),
  };
  // --pack: files as shipped, scored through the planner's own timedNetwork.
  const pack = mergeRideTimes(
    (arg('--pack') ?? '')
      .split(',')
      .filter(Boolean)
      .map(p => parseRideTimes(JSON.parse(readFileSync(p, 'utf8')))),
  );
  if (pack) {
    const nets = Array.from({ length: RIDE_BUCKETS }, (_, b) => timedNetwork(net, pack, b));
    models.pack = s => {
      const { at } = nets[s.bucket]!.patterns[s.pattern]!;
      return at[s.b]! - at[s.a]!;
    };
  }
  for (const [set, test] of Object.entries(sets)) {
    console.log(
      `\n${set}: ${test.length}, ${(
        quantile(
          test.map(s => s.obs),
          0.5,
        ) / 60
      ).toFixed(1)} min observed at the median`,
    );
    for (const [name, model] of Object.entries(models)) {
      const err = test.map(s => (model(s) - s.obs) / 60);
      const abs = err.map(Math.abs);
      const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
      const late = err.filter(e => e < -2).length / err.length;
      console.log(
        `  ${name.padEnd(6)} |err| mean ${mean.toFixed(2)} min, p50 ${quantile(abs, 0.5).toFixed(2)}, p90 ${quantile(abs, 0.9).toFixed(2)}; bias p50 ${quantile(err, 0.5).toFixed(2)}; over 2 min longer than planned ${(100 * late).toFixed(1)}%`,
      );
    }
  }
} else {
  const OUT = arg('--out');
  if (!OUT) throw new Error('--out ride-times.json is required (or --evaluate)');
  const hw = headways(net, fitTrips, days);
  const file: RideTimesFile = {
    v: 1,
    bands: RIDE_BANDS.map(([a, b]) => [a, b]),
    global: Array.from({ length: RIDE_BUCKETS }, (_, b) => byte(f.unknown.global.get(`${b}`) ?? f.unknown.all)),
    p: {},
  };
  net.patterns.forEach((p, pi) => {
    if (p.rail || !f.ratio.routeAny.has(`${pi}`)) return;
    const shape = Uint8Array.from({ length: p.at.length - 1 }, (_, i) => byte(f.shape.get(`${pi}|${i}`) ?? 1));
    // A bucket with too few rides: the route's all-day ratio, as the shape was fitted against (ride-time-fit.ts Ratios.of).
    const ratios = Uint8Array.from({ length: RIDE_BUCKETS }, (_, b) => byte(f.ratio.of(pi, b)));
    const key = `${p.routeId}:${p.direction}`;
    // Two patterns of one route direction (never in the feeds today): keep the first.
    file.p[key] ??= [p.at.length, hex(shape), hex(ratios), hex(hw.get(pi) ?? new Uint8Array(RIDE_BUCKETS))];
  });
  // One file per city, as the app ships its data (geo-bundles route shapes): Taipei's at --out, New Taipei's beside it (-ntpc), which
  // stays in the private repo.
  for (const city of ['tpe', 'ntpc']) {
    const path = city === 'tpe' ? OUT : OUT.replace(/\.json$/, `-${city}.json`);
    const p = Object.fromEntries(Object.entries(file.p).filter(([k]) => k.startsWith(`${city}:`)));
    const text = JSON.stringify({ ...file, p });
    writeFileSync(path, text);
    console.log(`wrote ${path}: ${Object.keys(p).length} route directions, ${text.length} bytes`);
  }
}

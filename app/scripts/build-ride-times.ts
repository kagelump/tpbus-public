// Measures how long buses take between stops, from days of observed GPS passes (the replay benchmark's input: observatory
// obs/planner_passes.py in the private repo), to replace the planner's flat speed estimate (core/planner/network.ts RIDE_M_PER_S).
// Also measures how often routes that publish no headway actually run.
//
// Writes the planner's ride-time pack (core/planner/ride-times.ts): --out public/geo/ride-times.json (Taipei) and ride-times-ntpc.json
// beside it (New Taipei, kept in the private repo like the other New Taipei data).
//   npx vite-node scripts/build-ride-times.ts -- --passes a.csv.gz,b.csv.gz,… [--dir feeds] --out public/geo/ride-times.json
// --evaluate: fits on the --passes days and scores ride-time models on the --test day instead of writing anything:
//   flat (the planner today), global (one ratio per time bucket), route (a ratio per route direction and time bucket) and
//   hop (a ratio per stop-to-stop hop and time bucket) and shape (the route's per-hop shape × its bucket ratio: what the pack holds).
//   npx vite-node scripts/build-ride-times.ts -- --passes a.csv.gz,b.csv.gz --test c.csv.gz [--dir feeds] --evaluate
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { TransitNetwork } from '../src/core/planner/network';
import { RATIO_SCALE, RIDE_BANDS, RIDE_BUCKETS, rideBucket, type RideTimesFile } from '../src/core/planner/ride-times';
import { taipeiLocal } from '../src/core/planner/timing';
import { loadPlannerFeeds } from './planner-feeds';
import { buildTrips, parsePasses, type Trip } from './planner-replay';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1]! : null;
};

const bucketOf = (epochS: number) => rideBucket(epochS * 1000);

/** Rides between consecutive observed-or-filled positions, of at least MIN_SPAN_S estimated (single hops are GPS-timing noise). */
const MIN_SPAN_S = 120;
interface Span {
  pattern: number;
  a: number;
  b: number;
  bucket: number;
  est: number;
  obs: number;
}
function spans(net: TransitNetwork, trips: Trip[]): Span[] {
  const out: Span[] = [];
  for (const trip of trips) {
    const pat = net.patterns[trip.pattern]!;
    let a = trip.firstObserved;
    for (let b = a + 1; b <= trip.last; b++) {
      const est = pat.at[b]! - pat.at[a]!;
      if (est < MIN_SPAN_S) continue;
      const obs = trip.at[b]! - trip.at[a]!;
      if (obs > 0 && Number.isFinite(obs)) out.push({ pattern: trip.pattern, a, b, bucket: bucketOf(trip.at[a]!), est, obs });
      a = b;
    }
  }
  return out;
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((x, y) => x - y);
  return s[s.length >> 1]!;
};
const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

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

/** Ratio models: observed ÷ estimated, by key, with at least `min` samples (else the fallback answers). */
function ratioBy(train: Span[], key: (s: Span) => string, min: number, q = 0.5): Map<string, number> {
  const groups = new Map<string, number[]>();
  for (const s of train) {
    const k = key(s);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(s.obs / s.est);
  }
  const out = new Map<string, number>();
  for (const [k, v] of groups) if (v.length >= min) out.set(k, q === 0.5 ? median(v) : pct(v, q));
  return out;
}

/** Per hop: each span's ratio spread over its hops, a hop's ratio the median over the spans covering it. */
function hopRatios(train: Span[], min: number): Map<string, number> {
  const groups = new Map<string, number[]>();
  for (const s of train)
    for (let i = s.a; i < s.b; i++) {
      const k = `${s.pattern}|${i}|${s.bucket}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(s.obs / s.est);
    }
  const out = new Map<string, number>();
  for (const [k, v] of groups) if (v.length >= min) out.set(k, median(v));
  return out;
}

interface Fit {
  all: number;
  global: Map<string, number>;
  route: Map<string, number>;
  routeAny: Map<string, number>;
  /** Per hop, observed ÷ (estimate × its route's bucket ratio), over the day: the route's shape. */
  shape: Map<string, number>;
  routeRatio: (s: Pick<Span, 'pattern' | 'bucket'>) => number;
}

function fit(train: Span[], q = 0.5): Fit {
  // The shape is fitted against the median ratios; the ratios the pack ships (and its route ratio) are at quantile q.
  const ratios = (qq: number) => {
    const global = ratioBy(train, s => `${s.bucket}`, 1, qq);
    const all =
      qq === 0.5
        ? median(train.map(s => s.obs / s.est))
        : pct(
            train.map(s => s.obs / s.est),
            qq,
          );
    const route = ratioBy(train, s => `${s.pattern}|${s.bucket}`, 3, qq);
    const routeAny = ratioBy(train, s => `${s.pattern}`, 3, qq);
    const routeRatio = (s: Pick<Span, 'pattern' | 'bucket'>) =>
      route.get(`${s.pattern}|${s.bucket}`) ?? routeAny.get(`${s.pattern}`) ?? global.get(`${s.bucket}`) ?? all;
    return { all, global, route, routeAny, routeRatio };
  };
  const med = ratios(0.5);
  const groups = new Map<string, number[]>();
  for (const s of train) {
    const r = s.obs / s.est / med.routeRatio(s);
    for (let i = s.a; i < s.b; i++)
      (groups.get(`${s.pattern}|${i}`) ?? groups.set(`${s.pattern}|${i}`, []).get(`${s.pattern}|${i}`)!).push(r);
  }
  const shape = new Map<string, number>();
  for (const [k, v] of groups) if (v.length >= 3) shape.set(k, median(v));
  return { ...(q === 0.5 ? med : ratios(q)), shape };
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

const b64 = (a: Uint8Array) => Buffer.from(a).toString('base64');
const byte = (ratio: number) => Math.max(1, Math.min(255, Math.round(ratio * RATIO_SCALE)));

/**
 * --quantile q: the route and citywide ratios at this quantile of the observed rides instead of the median (0.5). Above it plans a
 * little slower than the typical bus, so fewer riders arrive later than shown.
 */
const QUANTILE = Number(arg('--quantile') ?? 0.5);
const PASSES = (arg('--passes') ?? '').split(',').filter(Boolean);
if (!PASSES.length) throw new Error('--passes a.csv.gz,b.csv.gz is required');
const { net } = await loadPlannerFeeds(arg('--dir'));
const { trips: fitTrips, days } = loadTrips(net, PASSES);
const train = spans(net, fitTrips);
const f = fit(train, QUANTILE);
console.log(`fit: ${PASSES.length} days (${days.weekday} weekday, ${days.weekend} weekend), ${train.length} rides`);

if (args.includes('--evaluate')) {
  const TEST = arg('--test');
  if (!TEST) throw new Error('--evaluate needs --test day.csv.gz');
  const test = spans(net, loadTrips(net, [TEST]).trips);
  const hop = hopRatios(train, 3);
  const models: Record<string, (s: Span) => number> = {
    flat: s => s.est,
    global: s => s.est * (f.global.get(`${s.bucket}`) ?? f.all),
    route: s => s.est * f.routeRatio(s),
    hop: s => {
      // Each hop's own ratio where it has 3+ rides, else the route's; weighted by the hop's estimated seconds.
      const pat = net.patterns[s.pattern]!;
      let t = 0;
      for (let i = s.a; i < s.b; i++) t += (pat.at[i + 1]! - pat.at[i]!) * (hop.get(`${s.pattern}|${i}|${s.bucket}`) ?? f.routeRatio(s));
      return t;
    },
    // What the pack ships: the route's shape × its bucket ratio.
    shape: s => {
      const pat = net.patterns[s.pattern]!;
      let t = 0;
      for (let i = s.a; i < s.b; i++) t += (pat.at[i + 1]! - pat.at[i]!) * (f.shape.get(`${s.pattern}|${i}`) ?? 1);
      return t * f.routeRatio(s);
    },
  };
  console.log(`test: ${test.length} rides`);
  for (const [name, model] of Object.entries(models)) {
    const err = test.map(s => (model(s) - s.obs) / 60);
    const abs = err.map(Math.abs);
    const rel = test.map((s, i) => Math.abs(err[i]! * 60) / s.obs);
    console.log(
      `${name.padEnd(6)} |err| p50 ${median(abs).toFixed(2)} min, p90 ${pct(abs, 0.9).toFixed(2)}; bias p50 ${median(err).toFixed(2)}; |err|/ride p50 ${median(rel).toFixed(2)} p90 ${pct(rel, 0.9).toFixed(2)}`,
    );
  }
} else {
  const OUT = arg('--out');
  if (!OUT) throw new Error('--out ride-times.json is required (or --evaluate)');
  const hw = headways(net, fitTrips, days);
  const file: RideTimesFile = {
    v: 1,
    bands: RIDE_BANDS.map(([a, b]) => [a, b]),
    global: Array.from({ length: RIDE_BUCKETS }, (_, b) => byte(f.global.get(`${b}`) ?? f.all)),
    p: {},
  };
  net.patterns.forEach((p, pi) => {
    if (p.rail || !f.routeAny.has(`${pi}`)) return;
    const shape = Uint8Array.from({ length: p.at.length - 1 }, (_, i) => byte(f.shape.get(`${pi}|${i}`) ?? 1));
    // A bucket with too few rides: the route's all-day ratio, as the shape was fitted against (fit routeRatio).
    const ratios = Uint8Array.from({ length: RIDE_BUCKETS }, (_, b) => byte(f.routeRatio({ pattern: pi, bucket: b })));
    const key = `${p.routeId}:${p.direction}`;
    // Two patterns of one route direction (never in the feeds today): keep the first.
    file.p[key] ??= [p.at.length, b64(shape), b64(ratios), b64(hw.get(pi) ?? new Uint8Array(RIDE_BUCKETS))];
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

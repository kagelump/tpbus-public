// Measures how long buses take between stops, from days of observed GPS passes (the replay benchmark's input: observatory
// obs/planner_passes.py in the private repo), to replace the planner's flat speed estimate (core/planner/network.ts RIDE_M_PER_S).
// Also measures how often routes that publish no headway actually run.
//
// --evaluate: fits on the --passes days and scores ride-time models on the --test day instead of writing anything:
//   flat (the planner today), global (one ratio per time bucket), route (a ratio per route direction and time bucket) and
//   hop (a ratio per stop-to-stop hop and time bucket, shrunk towards its route's).
//   npx vite-node scripts/build-ride-times.ts -- --passes a.csv.gz,b.csv.gz --test c.csv.gz [--dir feeds] --evaluate
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { TransitNetwork } from '../src/core/planner/network';
import { taipeiLocal } from '../src/core/planner/timing';
import { loadPlannerFeeds } from './planner-feeds';
import { buildTrips, parsePasses, type Trip } from './planner-replay';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1]! : null;
};

/** Time buckets: weekday or weekend, by local hour band. */
const BANDS: readonly [number, number][] = [
  [0, 7],
  [7, 9],
  [9, 16],
  [16, 19],
  [19, 22],
  [22, 24],
];
export const BUCKETS = BANDS.length * 2;
export function bucketOf(epochS: number): number {
  const { minute, weekday } = taipeiLocal(epochS * 1000);
  const h = minute / 60;
  const band = BANDS.findIndex(([a, b]) => h >= a && h < b);
  return (weekday === 0 || weekday === 6 ? BANDS.length : 0) + band;
}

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

function loadTrips(net: TransitNetwork, files: string[]): Trip[] {
  const out: Trip[] = [];
  for (const f of files) {
    const buf = readFileSync(f);
    const passes = parsePasses((buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8'));
    out.push(...buildTrips(net, passes).trips);
  }
  return out;
}

/** Ratio models: observed ÷ estimated, by key, with at least `min` samples (else the fallback answers). */
function ratioBy(train: Span[], key: (s: Span) => string, min: number): Map<string, number> {
  const groups = new Map<string, number[]>();
  for (const s of train) {
    const k = key(s);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(s.obs / s.est);
  }
  const out = new Map<string, number>();
  for (const [k, v] of groups) if (v.length >= min) out.set(k, median(v));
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

const PASSES = (arg('--passes') ?? '').split(',').filter(Boolean);
if (!PASSES.length) throw new Error('--passes a.csv.gz,b.csv.gz is required');
const { net } = await loadPlannerFeeds(arg('--dir'));
const train = spans(net, loadTrips(net, PASSES));
console.log(`fit: ${PASSES.length} days, ${train.length} rides`);

if (args.includes('--evaluate')) {
  const TEST = arg('--test');
  if (!TEST) throw new Error('--evaluate needs --test day.csv.gz');
  const test = spans(net, loadTrips(net, [TEST]));
  const global = ratioBy(train, s => `${s.bucket}`, 1);
  const all = median(train.map(s => s.obs / s.est));
  const route = ratioBy(train, s => `${s.pattern}|${s.bucket}`, 3);
  const routeAny = ratioBy(train, s => `${s.pattern}`, 3);
  const hop = hopRatios(train, 3);
  const routeRatio = (s: Span) => route.get(`${s.pattern}|${s.bucket}`) ?? routeAny.get(`${s.pattern}`) ?? global.get(`${s.bucket}`) ?? all;
  const models: Record<string, (s: Span) => number> = {
    flat: s => s.est,
    global: s => s.est * (global.get(`${s.bucket}`) ?? all),
    route: s => s.est * routeRatio(s),
    hop: s => {
      // Each hop's own ratio where it has 3+ rides, else the route's; weighted by the hop's estimated seconds.
      const pat = net.patterns[s.pattern]!;
      let t = 0;
      for (let i = s.a; i < s.b; i++) t += (pat.at[i + 1]! - pat.at[i]!) * (hop.get(`${s.pattern}|${i}|${s.bucket}`) ?? routeRatio(s));
      return t;
    },
  };
  console.log(`test: ${test.length} rides`);
  for (const [name, f] of Object.entries(models)) {
    const err = test.map(s => (f(s) - s.obs) / 60);
    const abs = err.map(Math.abs);
    const rel = test.map((s, i) => Math.abs(err[i]! * 60) / s.obs);
    console.log(
      `${name.padEnd(6)} |err| p50 ${median(abs).toFixed(2)} min, p90 ${pct(abs, 0.9).toFixed(2)}; bias p50 ${median(err).toFixed(2)}; |err|/ride p50 ${median(rel).toFixed(2)} p90 ${pct(rel, 0.9).toFixed(2)}`,
    );
  }
  const covered = (m: Map<string, number>, k: (s: Span) => string) => test.filter(s => m.has(k(s))).length / test.length;
  console.log(
    `coverage: route ${covered(route, s => `${s.pattern}|${s.bucket}`).toFixed(2)}, hop (first hop) ${covered(hop, s => `${s.pattern}|${s.a}|${s.bucket}`).toFixed(2)}; ` +
      `route directions with a ratio ${new Set([...route.keys()].map(k => k.split('|')[0])).size}/${net.patterns.length}`,
  );
}

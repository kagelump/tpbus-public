// Times the journey planner on the real two-city network: plans N seeded random trips between bus stops 1–15 km apart at 10:00 on a
// weekday with headway waits (no live data, so runs repeat), and prints p50 / p95 / max milliseconds per plan. With the MRT
// (public/geo/metro.json) unless --no-metro, so the rail's cost shows against a bus-only run on the same trips. Read-only.
//   npx vite-node scripts/bench-planner.ts -- --dir /tmp/feeds [--n 300] [--no-metro]
import { distM } from '../src/core/geo';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan } from '../src/core/planner/router';
import { loadPlannerFeeds } from './planner-feeds';

const args = process.argv.slice(2);
const arg = (k: string) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
const DIR = arg('--dir') ?? null;
const N = Number(arg('--n') ?? 300);
const { index, metro } = await loadPlannerFeeds(DIR, { metro: !args.includes('--no-metro') });
const t = performance.now();
const net = buildTransitNetwork(index, metro);
const buildMs = performance.now() - t;

// Seeded pairs among bus stops (the same trips whether or not the MRT is in).
let seed = 20261216;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const stops = Object.values(index.locations);
const pairs: { from: { lat: number; lon: number }; to: { lat: number; lon: number } }[] = [];
while (pairs.length < N) {
  const a = stops[Math.floor(rnd() * stops.length)]!,
    b = stops[Math.floor(rnd() * stops.length)]!;
  const m = distM(a.lat, a.lon, b.lat, b.lon);
  if (m < 1000 || m > 15000) continue;
  pairs.push({ from: { lat: a.lat, lon: a.lon }, to: { lat: b.lat, lon: b.lon } });
}
const departAt = Date.parse('2026-12-16T10:00:00+08:00');
for (const p of pairs.slice(0, 20)) plan(net, { ...p, departAt }); // warm up
const ms: number[] = [];
let rail = 0;
for (const p of pairs) {
  const t0 = performance.now();
  const r = plan(net, { ...p, departAt });
  ms.push(performance.now() - t0);
  if (r.itineraries.some(it => it.legs.some(l => l.kind !== 'walk' && l.kind !== 'bus'))) rail++;
}
ms.sort((a, b) => a - b);
const q = (x: number) => ms[Math.min(ms.length - 1, Math.floor(x * ms.length))]!;
console.log({
  metro: !!metro,
  stops: net.ids.length,
  patterns: net.patterns.length,
  buildMs: Math.round(buildMs),
  trips: N,
  withRailOption: rail,
  p50: +q(0.5).toFixed(1),
  p95: +q(0.95).toFixed(1),
  max: +q(1).toFixed(1),
});

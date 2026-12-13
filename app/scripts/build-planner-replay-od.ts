// Builds the origin–destination set the replay benchmark (score-planner-replay.ts) plans: places sampled around Taipei and New Taipei
// bus stops, busier stops more often (a stop's number of route directions stands in for demand), in four straight-line distance bands,
// each place moved up to JITTER_M from its stop so the walk to the first stop is exercised. Seeded, so a rebuild over the same feeds
// gives the same set; it is committed (tests/fixtures/planner-od/replay-od.json) so runs on different days plan the same trips.
//   npx vite-node scripts/build-planner-replay-od.ts -- [--dir /tmp/feeds]
import { writeFileSync } from 'node:fs';
import { distM } from '../src/core/geo';
import { loadPlannerFeeds } from './planner-feeds';

const args = process.argv.slice(2);
const dirAt = args.indexOf('--dir');
const { index, net, dataTime } = await loadPlannerFeeds(dirAt >= 0 ? args[dirAt + 1]! : null);

const SEED = 373;
const BANDS: [number, number, number][] = [
  // [min km, max km, pairs]
  [1, 3, 30],
  [3, 8, 40],
  [8, 15, 30],
  [15, 25, 20],
];
const JITTER_M = 300;

let state = SEED;
const rand = () => {
  // mulberry32
  state = (state + 0x6d2b79f5) | 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Stops weighted by the route directions through them (a loop that passes a stop twice counts once).
const weights: number[] = [];
let total = 0;
for (let s = 0; s < net.ids.length; s++) {
  const through = new Set<number>();
  for (let e = net.patternsAt[s]!; e < net.patternsAt[s + 1]!; e++) through.add(net.patternOf[e]!);
  const w = through.size;
  total += w;
  weights.push(total);
}
const pickStop = () => {
  const x = rand() * total;
  let lo = 0,
    hi = weights.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (weights[m]! <= x) lo = m + 1;
    else hi = m;
  }
  return lo;
};
const place = (s: number) => {
  const r = Math.sqrt(rand()) * JITTER_M,
    a = rand() * 2 * Math.PI;
  const lat = net.lat[s]! + (r * Math.sin(a)) / 111_195;
  const lon = net.lon[s]! + (r * Math.cos(a)) / (111_195 * Math.cos((net.lat[s]! * Math.PI) / 180));
  return { near: index.locations[net.ids[s]!]?.name ?? net.ids[s]!, lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
};

const cases: { id: string; band: string; km: number; from: ReturnType<typeof place>; to: ReturnType<typeof place> }[] = [];
for (const [lo, hi, count] of BANDS) {
  let made = 0;
  for (let tries = 0; made < count && tries < 100_000; tries++) {
    const a = pickStop(),
      b = pickStop();
    const km = distM(net.lat[a]!, net.lon[a]!, net.lat[b]!, net.lon[b]!) / 1000;
    if (km < lo || km >= hi) continue;
    made++;
    cases.push({
      id: `od-${lo}-${hi}km-${String(made).padStart(2, '0')}`,
      band: `${lo}–${hi} km`,
      km: Math.round(km * 10) / 10,
      from: place(a),
      to: place(b),
    });
  }
}

const out = {
  version: 1,
  builtFrom: `Taipei and New Taipei GetStop and GetRoute as of ${dataTime}`,
  how: `seed ${SEED}; stops weighted by route directions through them; places within ${JITTER_M} m of their stop; bands ${BANDS.map(b => `${b[0]}–${b[1]} km × ${b[2]}`).join(', ')}`,
  /** Local clock times each pair is planned at (score-planner-replay.ts); the day comes from the observed passes. */
  times: ['07:45', '10:30', '13:00', '17:45', '21:30'],
  cases,
};
writeFileSync(new URL('../tests/fixtures/planner-od/replay-od.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log(`${cases.length} pairs`);

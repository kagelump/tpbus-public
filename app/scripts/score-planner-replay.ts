// Replays the journey planner against a day of observed buses (scripts/planner-replay.ts says what is measured and how). Plans every
// pair of tests/fixtures/planner-od/replay-od.json at each of its clock times on the passes' day, with the phone's default headway waits
// and, for comparison, with two tuned variants (see modes), with live waits as the phone gets them (liveFirst: the stops near the start,
// as today; liveAll: every stop) and with waits a perfect live board would give (the next observed bus), and prints the summary and the
// worst cases. Trains run to their timetable (no rail GPS).
// Read-only; never commit its output. The passes file comes from the observatory's GPS archive (observatory: obs/planner_passes.py in
// the private repo); its static feeds should be from the same week (--dir, or the live feeds).
//   npx vite-node scripts/score-planner-replay.ts -- --passes passes-2026-12-10.csv.gz [--dir /tmp/feeds] [--json out.json] [--times 07:45,17:45] [--ride-times pack.json] [--timetables /tmp/feeds]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { TransitNetwork } from '../src/core/planner/network';
import { accessLocations } from '../src/core/planner/live';
import { parseRideTimes, rideBucket, timedNetwork } from '../src/core/planner/ride-times';
import { ACCESS_MAX_M, plan } from '../src/core/planner/router';
import { headwayWait, type WaitProvider } from '../src/core/planner/timing';
import { withDepartures } from '../src/core/planner/departures';
import { loadPlannerFeeds, readDepartures } from './planner-feeds';
import {
  buildTrips,
  hopStats,
  observedWait,
  OracleSearch,
  parsePasses,
  railTrips,
  snapshotWait,
  replayCase,
  summarize,
  TripIndex,
  type ReplayResult,
} from './planner-replay';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1]! : null;
};
const PASSES = arg('--passes');
if (!PASSES) throw new Error('--passes <file.csv[.gz]> is required');
const JSON_PATH = arg('--json');
/** Override the set's clock times (e.g. for a passes file covering a few hours): --times 17:45,18:15 */
const TIMES = arg('--times');

interface ReplayOd {
  times: string[];
  cases: {
    id: string;
    band: string;
    km: number;
    from: { near: string; lat: number; lon: number };
    to: { near: string; lat: number; lon: number };
  }[];
}
const od = JSON.parse(readFileSync(new URL('../tests/fixtures/planner-od/replay-od.json', import.meta.url), 'utf8')) as ReplayOd;
if (TIMES) od.times = TIMES.split(',');

const { index, net, dataTime } = await loadPlannerFeeds(arg('--dir'));
const buf = readFileSync(PASSES);
const passes = parsePasses((buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8'));
if (!passes.length) throw new Error(`${PASSES}: no passes`);
const { trips, unmatched, implausible } = buildTrips(net, passes);
// The service day: the Taipei date of the median pass.
const ts = passes.map(p => p.t).sort((a, b) => a - b);
const day = new Date((ts[ts.length >> 1]! + 8 * 3600) * 1000).toISOString().slice(0, 10);
// Trains run to the timetable (no rail GPS): from 04:00 that day to 04:00 the next.
const dayStart = Date.parse(`${day}T04:00:00+08:00`) / 1000;
const trains = railTrips(net, dayStart, dayStart + 86400);
const tripIndex = new TripIndex([...trips, ...trains]);
const t0 = performance.now();
const oracle = new OracleSearch(net, [...trips, ...trains]);
const patternsObserved = new Set(trips.map(t => t.pattern)).size;
const name = (id: string) => index.routes[id]?.name ?? id;

console.log(
  `day ${day}: ${passes.length} passes, ${trips.length} trips on ${patternsObserved}/${net.patterns.length} route directions, ${unmatched} passes unmatched, ${implausible} dropped as too fast to be the same bus; ${trains.length} timetable trains; ` +
    `${oracle.connections} connections (${Math.round(performance.now() - t0)} ms); static data ${dataTime}`,
);
const hops = hopStats(net, trips);
console.log('\nRide times, observed ÷ planner estimate (rides of 2+ estimated minutes):', hops.all);
for (const h of hops.byHour) console.log(`  ${String(h.hour).padStart(2, '0')}h  n=${h.n}  p10 ${h.p10}  p50 ${h.p50}  p90 ${h.p90}`);

// Experiments, planned on the same network (only the planner's numbers change; the replay is the same):
// - unknown15: routes that publish no headway are assumed to run every 15 minutes (the default before December 2026 assumed that).
// - tuned: the default waits, and ride times scaled by RIDE_SCALE (observed rides take about 0.8 of the planner's estimate).
const RIDE_SCALE = Number(arg('--ride-scale') ?? 0.8);
const unknown15: WaitProvider = (pattern, pos, readyAt) => {
  const w = headwayWait(pattern, pos, readyAt);
  return w && w.source === 'unknown' && w.maxS !== undefined ? { ...w, waitS: 7.5 * 60, maxS: 15 * 60 } : w;
};
const tunedNet: TransitNetwork = { ...net, patterns: net.patterns.map(p => ({ ...p, at: p.at.map(x => x * RIDE_SCALE) })) };
const modes: Record<string, { wait?: WaitProvider; net: TransitNetwork }> = {
  headway: { net },
  unknown15: { wait: unknown15, net },
  tuned: { net: tunedNet },
  observed: { wait: observedWait(net, tripIndex), net },
};
// Live waits as the phone gets them at the moment it plans (scripts/planner-replay.ts snapshotWait): liveFirst has rows for the stops
// near the start only (what the phone fetches today), liveAll for every stop (live waits at changes too).
const live: Record<string, (c: ReplayOd['cases'][number], at: number) => WaitProvider> = {
  liveFirst: (c, at) =>
    snapshotWait(net, tripIndex, at, new Set(accessLocations(net, c.from, ACCESS_MAX_M).map(id => net.indexOf.get(id)!))),
  liveAll: (_c, at) => snapshotWait(net, tripIndex, at),
};
const report: Record<string, unknown> = { day, passes: passes.length, trips: trips.length, trains: trains.length, patternsObserved, hops };
// --ride-times pack.json (scripts/build-ride-times.ts, fitted on OTHER days): measured ride times and headways (core/planner/ride-times.ts),
// with the default waits (measured) and with live waits near the start (measuredLive).
const RIDE_TIMES = arg('--ride-times');
const rideTimes = RIDE_TIMES ? parseRideTimes(JSON.parse(readFileSync(RIDE_TIMES, 'utf8'))) : null;
if (RIDE_TIMES && !rideTimes) throw new Error(`${RIDE_TIMES}: not a ride-times pack`);
// measuredRides: the measured ride times only (routes with no published headway keep the hourly guess).
const timed = new Map<string, TransitNetwork>();
const timedAt = (at: number, rides: boolean) => {
  const b = rideBucket(at);
  const k = `${b}|${rides}`;
  let t = timed.get(k);
  if (!t) {
    t = timedNetwork(net, rideTimes!, b);
    if (rides) t = { ...t, patterns: t.patterns.map(({ measuredHeadwayMin: _, ...p }) => p) };
    timed.set(k, t);
  }
  return t;
};
// --timetables dir (the cities' GetTimeTable and GetSemiTimeTable, named as --dir's files): measuredDepartures and
// measuredDeparturesLive also wait by the departures listed for the day (core/planner/departures.ts), as the phone does.
const TIMETABLES = arg('--timetables');
const listed = new Map<TransitNetwork, TransitNetwork>();
const cityDays = TIMETABLES ? readDepartures(TIMETABLES, `${day}T12:00:00+08:00`) : null;
const listedOn = (t: TransitNetwork) => {
  let l = listed.get(t);
  if (!l) listed.set(t, (l = withDepartures(t, index, cityDays!.days, cityDays!.day)));
  return l;
};
const measured = rideTimes
  ? ['measured', 'measuredLive', 'measuredRides', ...(cityDays ? ['measuredDepartures', 'measuredDeparturesLive'] : [])]
  : [];
for (const mode of [...Object.keys(modes), ...Object.keys(live), ...measured]) {
  const { wait, net: fixedNet } = modes[mode] ?? { net };
  const results: (ReplayResult & { time: string; band: string })[] = [];
  for (const time of od.times)
    for (const c of od.cases) {
      const departAt = Date.parse(`${day}T${time}:00+08:00`);
      const timedNet = mode.startsWith('measured') ? timedAt(departAt, mode === 'measuredRides') : fixedNet;
      const planNet = mode.startsWith('measuredDepartures') ? listedOn(timedNet) : timedNet;
      const liveWaits = mode === 'measuredLive' || mode === 'measuredDeparturesLive' ? live.liveFirst! : live[mode];
      const p = plan(planNet, { from: c.from, to: c.to, departAt }, { wait: liveWaits?.(c, departAt) ?? wait });
      results.push({ ...replayCase(net, tripIndex, oracle, { id: c.id, departAt, plan: p }, c), time, band: c.band });
    }
  const all = summarize(results);
  const metroPlans = results.filter(r => r.planned?.routes.some(id => id.startsWith('metro:'))).length;
  console.log(`\n== waits: ${mode} == (${metroPlans} plans ride the metro)`, all);
  const byTime = Object.fromEntries(od.times.map(t => [t, summarize(results.filter(r => r.time === t))]));
  const byBand = Object.fromEntries([...new Set(od.cases.map(c => c.band))].map(b => [b, summarize(results.filter(r => r.band === b))]));
  for (const [t, s] of Object.entries(byTime))
    console.log(
      `  ${t}: realized ${s.realized}/${s.cases}, promise p50 ${s.promiseMin.p50} p90 ${s.promiseMin.p90}, regret p50 ${s.regretMin.p50} p90 ${s.regretMin.p90}, within 10 ${s.regretWithin10}`,
    );
  for (const [b, s] of Object.entries(byBand))
    console.log(
      `  ${b}: realized ${s.realized}/${s.cases}, promise p50 ${s.promiseMin.p50} p90 ${s.promiseMin.p90}, regret p50 ${s.regretMin.p50} p90 ${s.regretMin.p90}, within 10 ${s.regretWithin10}`,
    );
  const worst = results
    .filter(r => r.realized?.arriveAt !== undefined && r.oracle.arriveAt !== undefined)
    .map(r => ({ r, regret: (r.realized!.arriveAt! - r.oracle.arriveAt!) / 60_000 }))
    .sort((a, b) => b.regret - a.regret)
    .slice(0, 12);
  console.log('  worst regret:');
  for (const { r, regret } of worst)
    console.log(
      `    ${r.id} ${r.time}: +${Math.round(regret)} min; plan ${r.planned!.routes.map(name).join(' → ') || 'walk'} ` +
        `(shown ${Math.round((r.planned!.arriveAt - Date.parse(`${day}T${r.time}:00+08:00`)) / 60_000)} min, real ${Math.round((r.realized!.arriveAt! - Date.parse(`${day}T${r.time}:00+08:00`)) / 60_000)}); ` +
        `best ${r.oracle.routes.map(name).join(' → ') || 'walk'} (${Math.round((r.oracle.arriveAt! - Date.parse(`${day}T${r.time}:00+08:00`)) / 60_000)} min)`,
    );
  report[mode] = { all, byTime, byBand, results };
}
if (JSON_PATH) writeFileSync(JSON_PATH, JSON.stringify(report));

// Finds the route directions whose buses keep leaving after the last departure their city publishes, from recorded nights of the arrivals
// feeds, and writes them to src/core/late-routes.json: their live times never get the 「末班」 tag (src/core/last-bus.ts). Rebuild it when
// timetables change, from about a week of nights:
//   npx vite-node scripts/build-late-routes.ts -- --dir nights --cache parts --nights 2026-12-16,2026-12-17 [--cities tp,ntpc] [--out file]
// --dir: <tp|ntpc>/<eta|route|stop>/date=YYYY-MM-DD/hour=HH/*.gz, the feeds as the cities serve them (GetEstimateTime every three minutes
//   from 20:30 to 02:00, GetRoute and GetStop at least once; a night without its own uses the newest there is).
// Each city and night is measured once into --cache, so runs over different nights can go side by side; without --out it stops there.
// With --out, every night in the cache goes into the list, and the report says how often the tag is wrong on each night with the list
// made from the others.
//
// What counts as wrong: the rule tags the bus coming to a stop, and once that bus has passed, the feed counts another one down there (three
// falling times; a frozen time that comes back is no bus). Learning looks from 5 minutes after the published last departure, not LEFT_MS, so
// that a route that is often a little late is caught on more nights.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { lastBusOf, lastHasLeft, LEFT_MS, type StopSays } from '../src/core/last-bus';
import { adaptNtpc } from '../src/data/ntpc';
import { parseStatic, parseTaipeiTime } from '../src/data/taipei-parse';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1]! : null;
};
const dir = arg('--dir'),
  cache = arg('--cache'),
  out = arg('--out');
if (!cache) throw new Error('--cache is required');
const cities = (arg('--cities') ?? 'tp,ntpc').split(',');

const LEARN_LEFT_MS = 5 * 60_000;
const MIN = 60_000;

/** Per route direction: the buses tagged that night, and those another bus followed; from LEARN_LEFT_MS and from LEFT_MS. */
type Night = Record<string, { learn: [tagged: number, wrong: number]; shown: [tagged: number, wrong: number] }>;

const read = (p: string) => JSON.parse(gunzipSync(readFileSync(p)).toString());
function filesOf(city: string, feed: string, night: string): string[] {
  const base = join(dir!, city, feed);
  let date = `date=${night}`;
  if (feed !== 'eta' && !existsSync(join(base, date))) date = readdirSync(base).sort().at(-1)!;
  return readdirSync(join(base, date))
    .sort()
    .flatMap(h =>
      readdirSync(join(base, date, h))
        .sort()
        .map(f => join(base, date, h, f)),
    );
}

/** Whether another bus comes to a stop after the one due in `value[from]` seconds, by the times shown there from then on. */
function anotherCame(at: readonly number[], value: readonly (number | undefined)[], from: number): boolean {
  const seen = new Set([value[from]]);
  let due = at[from]! + value[from]! * 1000,
    passed = false,
    run: number[] = [];
  for (let k = from + 1; k < at.length; k++) {
    const s = value[k];
    if (s === undefined || s < 0) {
      passed ||= s !== undefined && s !== -2;
      run = [];
      continue;
    }
    const then = at[k]! + s * 1000;
    if (then > due + 8 * MIN && at[k]! > due - 4 * MIN) passed = true;
    if (!passed) {
      seen.add(s);
      due = then;
    } else if (seen.has(s)) run = [];
    else {
      run = run.length && s < run.at(-1)! ? [...run, s] : [s];
      if (run.length === 3) return true;
    }
  }
  return false;
}

function measure(city: string, night: string): Night {
  const ns = city === 'tp' ? 'tpe' : 'ntpc';
  const raw = adaptNtpc(read(filesOf(city, 'route', night).at(-1)!).BusInfo, read(filesOf(city, 'stop', night).at(-1)!).BusInfo);
  const idx = parseStatic(raw.loc, raw.stop, raw.route, 0, ns);
  const at: number[] = [];
  /** The feed's number at each stop and time. */
  const values = new Map<string, (number | undefined)[]>();
  const files = filesOf(city, 'eta', night);
  files.forEach((f, k) => {
    const feed = read(f);
    at.push(parseTaipeiTime(feed.EssentialInfo.UpdateTime));
    for (const r of feed.BusInfo) {
      const key = `${ns}:R${Number(r.RouteID)}|${ns}:S${Number(r.StopID)}`;
      let v = values.get(key);
      if (!v) values.set(key, (v = new Array(files.length)));
      v[k] = Number(r.EstimateTime);
    }
  });
  const says = (v: number | undefined): StopSays =>
    v === undefined ? 'unknown' : v >= 0 ? v : v === -3 ? 'none' : v === -1 ? 'coming' : 'unknown';
  const result: Night = {};
  for (const [key, seq] of Object.entries(idx.sequences)) {
    const service = idx.routes[key.slice(0, -2)]?.service?.[Number(key.slice(-1)) as 0 | 1];
    const rows = seq.map(v => values.get(`${v.routeId}|${v.stopId}`) ?? []);
    /** A bus at a stop, told apart by when it is due (to ten minutes): wrong if any of its rows was. */
    const buses = { learn: new Map<string, boolean>(), shown: new Map<string, boolean>() };
    // The last hour only shows what came after; a bus tagged then could not be checked.
    for (let k = 0; k < at.length - 20; k++) {
      if (!lastHasLeft(service, at[k]! + LEFT_MS - LEARN_LEFT_MS)) continue;
      const shown = lastHasLeft(service, at[k]!);
      const last = lastBusOf(true, seq.length, i => says(rows[i]![k]));
      rows.forEach((v, i) => {
        if (!last.isLast(i)) return;
        const bus = `${Math.round((at[k]! + v[k]! * 1000) / (10 * MIN))}`,
          wrong = anotherCame(at, v, k);
        for (const m of shown ? [buses.learn, buses.shown] : [buses.learn]) m.set(bus, wrong || !!m.get(bus));
      });
    }
    const count = (m: Map<string, boolean>): [number, number] => [m.size, [...m.values()].filter(Boolean).length];
    if (buses.learn.size) result[key] = { learn: count(buses.learn), shown: count(buses.shown) };
  }
  return result;
}

mkdirSync(cache, { recursive: true });
for (const night of arg('--nights')?.split(',') ?? [])
  for (const city of cities) {
    const file = join(cache, `${night}-${city}.json`);
    if (existsSync(file)) continue;
    writeFileSync(file, JSON.stringify(measure(city, night)));
    console.log(`measured ${file}`);
  }

if (out) {
  const nights = new Map<string, Night>();
  for (const f of readdirSync(cache).sort()) {
    const night = f.slice(0, 10);
    nights.set(night, { ...nights.get(night), ...JSON.parse(readFileSync(join(cache, f), 'utf8')) });
  }
  const lateOn = (names: string[]) =>
    new Set(names.flatMap(n => Object.entries(nights.get(n)!).flatMap(([key, r]) => (r.learn[1] ? [key] : []))));
  const names = [...nights.keys()];
  const total = { without: [0, 0], with: [0, 0] };
  for (const night of names) {
    const late = lateOn(names.filter(n => n !== night));
    for (const [key, { shown }] of Object.entries(nights.get(night)!))
      for (const t of late.has(key) ? [total.without] : [total.without, total.with]) {
        t[0]! += shown[0];
        t[1]! += shown[1];
      }
  }
  for (const [k, [tagged, wrong]] of Object.entries(total))
    console.log(`${k} the list: ${tagged} buses tagged, ${wrong} followed by another (${((100 * wrong!) / tagged!).toFixed(2)}%)`);
  const routes = [...lateOn(names)].sort();
  writeFileSync(out, `${JSON.stringify({ nights: names, routes }, null, 1)}\n`);
  console.log(`${routes.length} route directions run late: ${out}`);
}

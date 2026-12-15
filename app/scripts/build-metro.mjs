// Builds public/geo/metro.json, the Greater Taipei MRT and light-rail network the app bundles (core/metro.ts reads it): lines, stations,
// track polylines, service patterns with running and dwell times, headways, first and last trains, line-change walks and station exits.
// Static only: nothing here is live. The inputs are not in this repo: pass the directory of saved TDX metro responses (one sub-directory
// per endpoint, one `<operator>.json[.gz]` per operator, as `GET https://tdx.transportdata.tw/api/basic/v2/Rail/Metro/<Endpoint>/<Operator>?$format=JSON`
// returns them) and the date they were pulled.
//
// Run: node scripts/build-metro.mjs --snapshot 2026-12-10 <dir of saved v2/Rail/Metro responses>
//
// Operators: Taipei Metro (TRTC), New Taipei Metro (NTMC: Circular, Sanying), Danhai and Ankeng light rail (NTDLRT, NTALRT) and the
// Taoyuan Airport MRT (TYMC). Maokong Gondola and the other cities' systems are left out.
//
// Rules, so a rebuild from the same responses writes the same bytes:
// - Ids are TDX's StationID / LineID / RouteID. A pattern is one route in one direction: `<RouteID>:<Direction>`. The Airport MRT's
//   routes mix commuter and express trains, so its patterns come from its station timetables instead, one per train type, direction
//   and destination: `A-c:0:A22` (c commuter, x express).
// - A complex groups the stations of one interchange, the stations one changes lines between: every LineTransfer pair, stations with
//   the same Chinese name (a trailing 站 ignored) within 600 m, and a short list kept in the script (台北車站 BL12/R10/A1, 三重 O15/A2,
//   新北產業園區 Y20/A3, 紅樹林 R27/V01, 十四張 Y08/K09). Its id is the lowest station id in it. Not every change in a complex stays
//   inside the fare gates: a transfer row says when it passes them (between Taipei Metro, which the Circular and Sanying lines share,
//   the Airport MRT and each light rail).
// - Line-change walks are TDX's LineTransfer minutes (the same figures as Taipei Metro's own 轉乘步行時間 dataset). A pair of stations
//   in one complex with no published figure gets an estimate, flagged: max(3, ceil(3 + metres between the two stations / 60)), i.e. a
//   3-minute allowance for stairs and gates plus a 1 m/s walk. Example: Airport MRT A1 to Taipei Main Station R10 (413 m) is 10 min.
// - Running times: S2STravelTime (RunTime between adjacent stations, StopTime as the dwell at the station the hop arrives at). Where a
//   hop has none (the light-rail lines, new stations), the median departure-to-departure gap in the station timetables, each train
//   followed from one station to the next, less the dwell where the gap ends (a terminal's last hop: the same hop the other way, less
//   the dwell at its other end); failing that, the distance at 30 km/h. Timetables give whole minutes, so a short light-rail hop can
//   come out at the 45 s floor. Counts of each source are printed.
// - Headways: the Frequency table where TDX has one for the route (its last window, which stops at 24:00, runs on to the pattern's
//   latest last train), else the pattern's first-station timetable, hour by hour, the last window ending at the last train.
// - Patterns with fewer than 6 trains a day are dropped before anything else is built from them.
// - First and last trains: FirstLastTimetable, else the station timetables. Times are minutes after midnight; past midnight runs on
//   (00:30 is 1470) so a service day sorts in order.
// - Days are a bit mask: bit 0 Monday ... bit 6 Sunday, bit 7 national holidays.
// - Polylines: each line's Shape (an unordered MULTILINESTRING) is densified to 10 m, its parts joined where they meet within 30 m, and
//   the track between each pair of adjacent stations found as the shortest path along it. Each station's nearest track point is kept as
//   a vertex, and the shape lists which (a station's TDX position is the station building, up to ~120 m from the track at big
//   interchanges: draw a station's mark on its line at that vertex). The rest is simplified (Douglas-Peucker, 6 m). A branch that shares
//   track with a longer pattern draws only its own part; an express (a subset of a longer pattern's stops) draws nothing of its own.
// - Coordinates are rounded to 1e-5° (about 1 m).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const OUT = new URL('../public/geo/metro.json', import.meta.url);
const OPERATORS = ['TRTC', 'NTMC', 'NTDLRT', 'NTALRT', 'TYMC'];

const args = process.argv.slice(2);
const at = args.indexOf('--snapshot');
const snapshot = at >= 0 ? args.splice(at, 2)[1] : undefined;
if (!snapshot || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot) || args.length !== 1) {
  console.error('usage: node scripts/build-metro.mjs --snapshot YYYY-MM-DD <dir of saved TDX v2/Rail/Metro responses>');
  process.exit(2);
}
const DIR = args[0];

function load(endpoint, op) {
  for (const f of [`${op}.json.gz`, `${op}.json`]) {
    const p = join(DIR, endpoint, f);
    if (!existsSync(p)) continue;
    const raw = readFileSync(p);
    return JSON.parse((f.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
  }
  return null;
}
const list = (v, key) => (Array.isArray(v) ? v : v && Array.isArray(v[key]) ? v[key] : []);

const round5 = x => Math.round(x * 1e5) / 1e5;
const LAT0 = 25.05;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180),
  KY = 110574;
const xy = (lon, lat) => [lon * KX, lat * KY];
const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY); // [lon,lat] pairs, metres

function dayMask(sd) {
  if (!sd) return 0x7f;
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'NationalHolidays'];
  let m = 0;
  days.forEach((d, i) => {
    if (sd[d]) m |= 1 << i;
  });
  return m || 0x7f;
}
function minutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  if (!m) return null;
  let t = Number(m[1]) * 60 + Number(m[2]);
  if (t < 240) t += 1440; // before 04:00 belongs to the previous service day
  return t;
}
const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const hex = c => (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c) ? `#${c.replace('#', '').toUpperCase()}` : '');
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Station ids sort by line letters, then number, then suffix (BL2 before BL10, R22 before R22A).
const idKey = id => {
  const m = /^([A-Z]+)(\d+)([A-Za-z]*)$/.exec(id);
  return m ? `${m[1]}|${m[2].padStart(3, '0')}|${m[3]}` : id;
};
const byId = (a, b) => cmp(idKey(a), idKey(b));

// ---- read everything -------------------------------------------------------------------------------------------------------------
const stations = new Map(); // id -> {id, op, zh, en, lon, lat, lines:Set}
const lines = new Map(); // id -> {id, op, zh, en, colour}
const patterns = []; // {id, line, op, route, dir, stops[], trainType}
const s2s = new Map(); // `${op}|${type}|from|to` -> {run, stop}
const dwellAt = new Map(); // station -> seconds
const timetables = []; // {op, route, station, dest, mask, deps[], types[]}
const freq = new Map(); // `${op}|${route}` -> [{mask, windows}]
const firstLastRows = [];
const transfers = new Map(); // `${from}|${to}` -> {min, est}
const exits = [];
const shapes = new Map(); // line -> [[ [lon,lat]... ] ...]
const counts = {
  run: { s2s: 0, timetable: 0, distance: 0 },
  headway: { frequency: 0, timetable: 0, none: 0 },
  firstLast: { table: 0, timetable: 0 },
};

for (const op of OPERATORS) {
  for (const l of list(load('Line', op))) {
    lines.set(l.LineID, { id: l.LineID, op, zh: l.LineName?.Zh_tw ?? l.LineID, en: l.LineName?.En ?? '', colour: hex(l.LineColor) });
  }
  for (const s of list(load('Station', op))) {
    const p = s.StationPosition;
    if (!s.StationID || !p || !Number.isFinite(p.PositionLon) || !Number.isFinite(p.PositionLat)) continue;
    if (stations.has(s.StationID)) throw new Error(`station ${s.StationID} listed twice`);
    stations.set(s.StationID, {
      id: s.StationID,
      op,
      zh: (s.StationName?.Zh_tw ?? '').trim(),
      en: (s.StationName?.En ?? '').trim(),
      lon: round5(p.PositionLon),
      lat: round5(p.PositionLat),
      lines: new Set(),
    });
  }
  for (const r of list(load('S2STravelTime', op))) {
    for (const t of r.TravelTimes ?? []) {
      s2s.set(`${op}|${r.TrainType ?? 0}|${t.FromStationID}|${t.ToStationID}`, { run: t.RunTime, stop: t.StopTime });
      if (t.StopTime > 0 && !dwellAt.has(t.ToStationID)) dwellAt.set(t.ToStationID, t.StopTime);
    }
  }
  for (const t of list(load('StationTimeTable', op))) {
    const deps = [],
      types = [];
    for (const x of t.Timetables ?? []) {
      const m = minutes(x.DepartureTime ?? x.ArrivalTime);
      if (m == null) continue;
      deps.push(m);
      types.push(x.TrainType ?? 0);
    }
    timetables.push({
      op,
      route: t.RouteID ?? '',
      dir: t.Direction,
      station: t.StationID,
      dest: t.DestinationStaionID,
      mask: dayMask(t.ServiceDay),
      deps,
      types,
    });
  }
  for (const f of list(load('Frequency', op))) {
    const windows = [];
    for (const h of f.Headways ?? []) {
      const a = minutes(h.StartTime),
        b = minutes(h.EndTime === '24:00' ? '00:00' : h.EndTime);
      // a 0-minute headway is how the table says the route does not run then (short turns outside the peaks)
      if (a == null || b == null || !(h.MinHeadwayMins > 0)) continue;
      windows.push([a, b <= a ? b + 1440 : b, h.MinHeadwayMins, Math.max(h.MinHeadwayMins, h.MaxHeadwayMins)]);
    }
    windows.sort((x, y) => x[0] - y[0]);
    const k = `${op}|${f.RouteID}`;
    if (!freq.has(k)) freq.set(k, []);
    freq.get(k).push({ mask: dayMask(f.ServiceDay), windows });
  }
  for (const f of list(load('FirstLastTimetable', op))) {
    if ((f.TrainType ?? 0) > 1) continue;
    const a = minutes(f.FirstTrainTime),
      b = minutes(f.LastTrainTime);
    if (a == null || b == null) continue;
    firstLastRows.push({ station: f.StationID, dest: f.DestinationStaionID, mask: dayMask(f.ServiceDay), first: a, last: b });
  }
  for (const t of list(load('LineTransfer', op))) {
    if (!Number.isFinite(t.TransferTime)) continue;
    transfers.set(`${t.FromStationID}|${t.ToStationID}`, { min: t.TransferTime, est: 0 });
  }
  for (const e of list(load('StationExit', op))) {
    const p = e.ExitPosition;
    if (!p || !Number.isFinite(p.PositionLon) || !Number.isFinite(p.PositionLat)) continue;
    exits.push([e.StationID, String(e.ExitID), round5(p.PositionLon), round5(p.PositionLat), e.Elevator ? 1 : 0]);
  }
  for (const s of list(load('Shape', op))) shapes.set(s.LineID, parseWkt(s.Geometry));
  if (op === 'TYMC') patterns.push(...tymcPatterns(op));
  else
    for (const r of list(load('StationOfRoute', op))) {
      const stops = (r.Stations ?? [])
        .slice()
        .sort((a, b) => a.Sequence - b.Sequence)
        .map(s => s.StationID);
      if (stops.length < 2) continue;
      patterns.push({ id: `${r.RouteID}:${r.Direction}`, line: r.LineID, op, route: r.RouteID, dir: r.Direction, stops, trainType: null });
    }
}
// Only lines with stations of their own (drops lines a timetable mentions but no station serves).
for (const p of patterns) for (const s of p.stops) if (!stations.has(s)) throw new Error(`pattern ${p.id}: unknown station ${s}`);

function parseWkt(w) {
  const inner = w.slice(w.indexOf('(') + 1, w.lastIndexOf(')'));
  return inner
    .split(/\)\s*,\s*\(/)
    .map(part =>
      part
        .replace(/[()]/g, '')
        .split(',')
        .map(pt => pt.trim().split(/\s+/).map(Number))
        .filter(p => p.length === 2 && p.every(Number.isFinite)),
    )
    .filter(p => p.length >= 2);
}

// The Airport MRT: one pattern per (train type, direction, destination), stops = the stations with such departures, in line order.
function tymcPatterns(op) {
  const sor = list(load('StationOfRoute', op)).find(r => r.Direction === 0 && r.RouteID === 'A-1');
  const order = (sor?.Stations ?? [])
    .slice()
    .sort((a, b) => a.Sequence - b.Sequence)
    .map(s => s.StationID);
  const pos = new Map(order.map((s, i) => [s, i]));
  const groups = new Map();
  for (const t of list(load('StationTimeTable', op))) {
    for (const x of t.Timetables ?? []) {
      const type = x.TrainType === 2 ? 'x' : 'c';
      const k = `${type}:${t.Direction}:${t.DestinationStaionID}`;
      if (!groups.has(k)) groups.set(k, new Set());
      groups.get(k).add(t.StationID);
    }
  }
  const out = [];
  for (const [k, set] of [...groups].sort((a, b) => cmp(a[0], b[0]))) {
    const [type, dir, dest] = k.split(':');
    set.add(dest);
    const stops = [...set].filter(s => pos.has(s)).sort((a, b) => pos.get(a) - pos.get(b));
    if (Number(dir) === 1) stops.reverse();
    if (stops.length < 2 || stops[stops.length - 1] !== dest) continue;
    out.push({
      id: `A-${type}:${dir}:${dest}`,
      line: 'A',
      op,
      route: `A-${type}`,
      dir: Number(dir),
      stops,
      trainType: type === 'x' ? 2 : 1,
    });
  }
  return out;
}

// ---- times -----------------------------------------------------------------------------------------------------------------------
const WEEKDAY = 0x01; // Monday: which timetable stands in when deriving times
// A timetable row belongs to a pattern when it names the pattern's route (and direction), or, where rows name no route (Sanying) or
// the pattern is the Airport MRT's own, when it runs to the pattern's last station.
function ttRows(p, station, wantMask, exact = false) {
  const dest = p.stops[p.stops.length - 1];
  const own = p.op !== 'TYMC' && timetables.some(t => t.op === p.op && t.route === p.route);
  return timetables.filter(
    t =>
      t.op === p.op &&
      t.station === station &&
      (exact ? t.mask === wantMask : t.mask & wantMask) &&
      (own ? t.route === p.route && (t.dir == null || t.dir === p.dir) && t.dest === dest : t.dest === dest),
  );
}
const ttDeps = (p, rows) =>
  rows
    .flatMap(t => (p.trainType == null ? t.deps : t.deps.filter((_, i) => (p.trainType === 2 ? t.types[i] === 2 : t.types[i] !== 2))))
    .sort((x, y) => x - y);
function ttHop(p, a, b) {
  const A = ttDeps(p, ttRows(p, a, WEEKDAY)),
    B = ttDeps(p, ttRows(p, b, WEEKDAY));
  if (!A.length || !B.length) return null;
  // Follow the trains: pair the k-th departure from a with the (k + shift)-th from b, for the shift whose gaps agree best (a hop
  // longer than the headway meets its own train, not the one ahead; trains that start or end between a and b shift the pairing).
  // Gaps of 1 to 30 minutes only (timetables give whole minutes, and no hop is instant).
  let gaps = [],
    best = -1;
  for (let shift = -8; shift <= 8; shift++) {
    const gs = [];
    for (let k = 0; k < A.length; k++) {
      const j = k + shift;
      if (j >= 0 && j < B.length && B[j] - A[k] >= 1 && B[j] - A[k] <= 30) gs.push(B[j] - A[k]);
    }
    if (gs.length < Math.min(A.length, B.length) / 2) continue;
    const m = median(gs);
    const score = gs.filter(x => Math.abs(x - m) <= 1).length / gs.length;
    if (score > best || (score === best && m < median(gaps))) [best, gaps] = [score, gs];
  }
  const g = median(gaps);
  return g == null ? null : g * 60;
}
const LRT_DWELL = 20;
const distanceHops = new Set();
function hopTimes(p) {
  const run = [],
    dwell = [];
  for (let i = 0; i < p.stops.length; i++) {
    const s = p.stops[i];
    dwell.push(i === 0 || i === p.stops.length - 1 ? 0 : (dwellAt.get(s) ?? (p.op === 'NTDLRT' || p.op === 'NTALRT' ? LRT_DWELL : 25)));
  }
  for (let i = 0; i + 1 < p.stops.length; i++) {
    const a = p.stops[i],
      b = p.stops[i + 1];
    const types = p.trainType != null ? [p.trainType] : [0, 1];
    let r = null;
    for (const ty of types) r ??= s2s.get(`${p.op}|${ty}|${a}|${b}`) ?? s2s.get(`${p.op}|${ty}|${b}|${a}`) ?? null;
    if (r) {
      run.push(r.run);
      counts.run.s2s++;
      continue;
    }
    // A terminal has no departures towards itself: its last hop takes the opposite direction's first hop.
    // A departure-to-departure gap is the run plus the dwell where it ends: at b, or (borrowed from the other direction) at a.
    let tt = ttHop(p, a, b),
      dwellIn = dwell[i + 1] || 0;
    for (const q of patterns) {
      if (tt != null) break;
      if (q.line !== p.line || q === p) continue;
      const k = q.stops.indexOf(b);
      if (k >= 0 && q.stops[k + 1] === a) {
        tt = ttHop(q, b, a);
        dwellIn = i === 0 ? (dwellAt.get(a) ?? (p.op === 'NTDLRT' || p.op === 'NTALRT' ? LRT_DWELL : 25)) : dwell[i];
      }
    }
    if (tt != null) {
      run.push(Math.max(45, tt - dwellIn));
      counts.run.timetable++;
      continue;
    }
    const sa = stations.get(a),
      sb = stations.get(b);
    run.push(Math.round(dist([sa.lon, sa.lat], [sb.lon, sb.lat]) / (30 / 3.6)));
    counts.run.distance++;
    distanceHops.add(`${a}-${b}`);
  }
  return { run, dwell };
}

// Hour by hour, the gaps between departures from the pattern's first station. Gaps over an hour are not a headway (the service has a
// break): an hour with no shorter gap gets no window, and the planner falls back on first/last trains there.
function ttHeadways(p) {
  const out = [];
  const masks = [...new Set(timetables.filter(t => t.op === p.op && t.station === p.stops[0]).map(t => t.mask))].sort((a, b) => a - b);
  for (const mask of masks) {
    const d = ttDeps(p, ttRows(p, p.stops[0], mask, true));
    if (d.length < 2) continue;
    const windows = [];
    for (let h = Math.floor(d[0] / 60); h * 60 <= d[d.length - 1]; h++) {
      const gaps = [];
      for (let i = 1; i < d.length; i++)
        if (d[i - 1] >= h * 60 && d[i - 1] < (h + 1) * 60 && d[i] - d[i - 1] <= 60) gaps.push(d[i] - d[i - 1]);
      if (!gaps.length) continue;
      const lo = Math.min(...gaps),
        hi = Math.max(...gaps);
      const w = [h * 60, (h + 1) * 60, lo, hi];
      const prev = windows[windows.length - 1];
      if (prev && prev[1] === w[0] && prev[2] === w[2] && prev[3] === w[3]) prev[1] = w[1];
      else windows.push(w);
    }
    if (!windows.length) continue;
    windows[0][0] = Math.max(windows[0][0], d[0]);
    // The last train ends the service: no window runs on to the end of its hour (a minute past it, so the last train is inside).
    const last = windows[windows.length - 1];
    last[1] = Math.min(last[1], d[d.length - 1] + 1);
    out.push({ mask, windows, trips: d.length });
  }
  return out;
}
/** Departures per day of the busiest day type, from the timetables (0 when there are none). */
const dailyTrips = p =>
  Math.max(0, ...[...new Set(timetables.map(t => t.mask))].map(m => ttDeps(p, ttRows(p, p.stops[0], m, true)).length));

// ---- first / last trains ---------------------------------------------------------------------------------------------------------
const firstLast = new Map(); // `${station}|${dest}|${mask}` -> [first,last]
for (const r of firstLastRows) {
  if (!stations.has(r.station) || !stations.has(r.dest)) continue;
  const k = `${r.station}|${r.dest}|${r.mask}`;
  const prev = firstLast.get(k);
  firstLast.set(k, prev ? [Math.min(prev[0], r.first), Math.max(prev[1], r.last)] : [r.first, r.last]);
  counts.firstLast.table++;
}
const hasFL = new Set([...firstLast.keys()].map(k => k.split('|').slice(0, 2).join('|')));
for (const t of timetables) {
  if (!stations.has(t.station) || !stations.has(t.dest) || !t.deps.length) continue;
  if (hasFL.has(`${t.station}|${t.dest}`)) continue;
  const k = `${t.station}|${t.dest}|${t.mask}`;
  const lo = Math.min(...t.deps),
    hi = Math.max(...t.deps);
  const prev = firstLast.get(k);
  firstLast.set(k, prev ? [Math.min(prev[0], lo), Math.max(prev[1], hi)] : [lo, hi]);
  if (!prev) counts.firstLast.timetable++;
}

// A pattern with only a handful of trains a day (a depot run, a late short trip) is not a service to plan on: dropped, and printed.
const MIN_DAILY_TRIPS = 6;
const dropped = [];
for (let i = patterns.length - 1; i >= 0; i--) {
  const p = patterns[i];
  if (freq.has(`${p.op}|${p.route}`)) continue;
  const n = dailyTrips(p);
  if (n < MIN_DAILY_TRIPS) {
    dropped.push(`${p.id} (${n} trains a day)`);
    patterns.splice(i, 1);
  }
}
// Before anything else is built from the patterns: a dropped pattern serves no station, draws no track and keeps no line.
for (const p of patterns) for (const s of p.stops) stations.get(s).lines.add(p.line);

// ---- complexes and transfers -----------------------------------------------------------------------------------------------------
const parent = new Map([...stations.keys()].map(k => [k, k]));
const find = k => (parent.get(k) === k ? k : (parent.set(k, find(parent.get(k))), parent.get(k)));
const union = (a, b) => {
  const ra = find(a),
    rb = find(b);
  if (ra === rb) return;
  if (byId(ra, rb) < 0) parent.set(rb, ra);
  else parent.set(ra, rb);
};
for (const k of transfers.keys()) {
  const [a, b] = k.split('|');
  if (stations.has(a) && stations.has(b)) union(a, b);
}
const all = [...stations.values()];
// The Airport MRT's names end in 站 (三重站, 新北產業園區站) where the other lines' don't (三重): compare without it.
const baseName = zh => zh.replace(/站$/, '');
for (let i = 0; i < all.length; i++)
  for (let j = i + 1; j < all.length; j++)
    if (all[i].zh && baseName(all[i].zh) === baseName(all[j].zh) && dist([all[i].lon, all[i].lat], [all[j].lon, all[j].lat]) <= 600)
      union(all[i].id, all[j].id);
// The interchanges no published transfer row names, listed so a renamed station cannot drop one silently (the build fails instead).
const INTERCHANGES = [
  ['A1', 'BL12'],
  ['A1', 'R10'],
  ['A2', 'O15'],
  ['A3', 'Y20'],
  ['R27', 'V01'],
  ['K09', 'Y08'],
];
for (const [a, b] of INTERCHANGES) {
  if (!stations.has(a) || !stations.has(b)) throw new Error(`interchange ${a}-${b}: unknown station`);
  union(a, b);
}
// Fare systems: a change between two of them passes fare gates (out and in again). Taipei Metro, the Circular and the Sanying lines
// share one paid area (their changes are TDX LineTransfer rows); each light rail and the Airport MRT (another operator, its own
// fares) is its own.
const FARE_SYSTEM = { A: 'airport', V: 'danhai', K: 'ankeng' };
const fareSystem = id => FARE_SYSTEM[[...stations.get(id).lines][0]] ?? FARE_SYSTEM[id.replace(/\d.*$/, '')] ?? 'metro';
const complexOf = id => {
  // lowest id in the group
  let best = id;
  for (const k of stations.keys()) if (find(k) === find(id) && byId(k, best) < 0) best = k;
  return best;
};
let estimated = 0;
for (const a of all)
  for (const b of all) {
    if (a.id === b.id || find(a.id) !== find(b.id)) continue;
    const k = `${a.id}|${b.id}`;
    if (transfers.has(k)) continue;
    transfers.set(k, { min: Math.max(3, Math.ceil(3 + dist([a.lon, a.lat], [b.lon, b.lat]) / 60)), est: 1 });
    estimated++;
  }
for (const [k, v] of transfers) {
  const [a, b] = k.split('|');
  v.gates = stations.has(a) && stations.has(b) && fareSystem(a) !== fareSystem(b) ? 1 : 0;
}

// ---- geometry --------------------------------------------------------------------------------------------------------------------
function buildGraph(parts) {
  // densify each part to <= 10 m and link consecutive points; then join each part's ends to the nearest point of another part within 30 m
  const pts = [],
    adj = [],
    partOf = [];
  const add = (p, part) => {
    pts.push(p);
    adj.push([]);
    partOf.push(part);
    return pts.length - 1;
  };
  const link = (a, b) => {
    const d = dist(pts[a], pts[b]);
    adj[a].push([b, d]);
    adj[b].push([a, d]);
  };
  const ends = [];
  parts.forEach((part, pi) => {
    let prev = -1;
    for (let i = 0; i < part.length; i++) {
      if (i > 0) {
        const a = part[i - 1],
          b = part[i];
        const n = Math.ceil(dist(a, b) / 10);
        for (let k = 1; k < n; k++) {
          const q = add([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], pi);
          link(prev, q);
          prev = q;
        }
      }
      const q = add(part[i], pi);
      if (prev >= 0) link(prev, q);
      if (i === 0) ends.push(q);
      prev = q;
    }
    ends.push(prev);
  });
  for (const e of ends) {
    let best = -1,
      bd = 30;
    for (let i = 0; i < pts.length; i++) {
      if (partOf[i] === partOf[e]) continue;
      const d = dist(pts[e], pts[i]);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) link(e, best);
  }
  return { pts, adj };
}
function nearest(g, p) {
  let best = 0,
    bd = Infinity;
  for (let i = 0; i < g.pts.length; i++) {
    const d = dist(g.pts[i], p);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return [best, bd];
}
function shortest(g, from, to) {
  const n = g.pts.length;
  const d = new Float64Array(n).fill(Infinity),
    prev = new Int32Array(n).fill(-1),
    done = new Uint8Array(n);
  d[from] = 0;
  // binary heap
  const heap = [[0, from]];
  const push = x => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0],
      last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [du, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === to) break;
    for (const [v, w] of g.adj[u])
      if (du + w < d[v]) {
        d[v] = du + w;
        prev[v] = u;
        push([d[v], v]);
      }
  }
  if (!Number.isFinite(d[to])) return null;
  const path = [];
  for (let u = to; u >= 0; u = prev[u]) path.push(u);
  return { path: path.reverse(), length: d[to] };
}
function simplify(points, keep, tol) {
  // Douglas-Peucker in metres, never dropping an index in `keep`
  const P = points.map(p => xy(p[0], p[1]));
  const mark = new Uint8Array(points.length);
  mark[0] = mark[points.length - 1] = 1;
  for (const k of keep) mark[k] = 1;
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  const rec = (i, j) => {
    let best = -1,
      bd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(P[k], P[i], P[j]);
      if (d > bd) {
        bd = d;
        best = k;
      }
    }
    if (best >= 0) {
      mark[best] = 1;
      rec(i, best);
      rec(best, j);
    }
  };
  const fixed = [...mark.keys()].filter(i => mark[i]);
  for (let i = 0; i + 1 < fixed.length; i++) rec(fixed[i], fixed[i + 1]);
  // rounded, consecutive duplicates merged; `at` maps each kept input index to its output index
  const out = [],
    at = new Map();
  points.forEach((p, i) => {
    if (!mark[i]) return;
    const q = [round5(p[0]), round5(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
    at.set(i, out.length - 1);
  });
  return { points: out, at };
}

const lineShapes = [];
const geometryNotes = [];
for (const line of [...lines.keys()].sort(cmp)) {
  const pats = patterns.filter(p => p.line === line);
  if (!pats.length) continue;
  const parts = shapes.get(line);
  // canonical runs: each pattern's stops in direction-0 order, longest first
  const seqs = [];
  for (const p of pats) {
    const s = p.dir === 1 ? [...p.stops].reverse() : [...p.stops];
    if (!seqs.some(q => q.join() === s.join())) seqs.push(s);
  }
  seqs.sort((a, b) => b.length - a.length || cmp(a.join(), b.join()));
  // An express (stops a subset of a longer pattern's, in the same order) runs on that pattern's track: nothing more to draw.
  const within = (s, q) => {
    let j = 0;
    for (const x of q) if (x === s[j]) j++;
    return j === s.length;
  };
  for (let i = seqs.length - 1; i > 0; i--) if (seqs.slice(0, i).some(q => within(seqs[i], q))) seqs.splice(i, 1);
  const covered = new Set();
  const hopKey = (a, b) => [a, b].sort(cmp).join('|');
  const runs = [];
  for (const s of seqs) {
    let cur = null;
    for (let i = 0; i + 1 < s.length; i++) {
      const k = hopKey(s[i], s[i + 1]);
      if (covered.has(k)) {
        cur = null;
        continue;
      }
      covered.add(k);
      if (!cur) runs.push((cur = [s[i]]));
      cur.push(s[i + 1]);
    }
  }
  const g = parts ? buildGraph(parts) : null;
  for (const run of runs) {
    const points = [],
      keep = [];
    for (let i = 0; i < run.length; i++) {
      const st = stations.get(run[i]);
      const here = [st.lon, st.lat];
      if (i === 0) {
        keep.push(points.length);
        points.push(g ? g.pts[nearest(g, here)[0]] : here);
        continue;
      }
      const prevSt = stations.get(run[i - 1]);
      let seg = null;
      if (g) {
        const [a] = nearest(g, [prevSt.lon, prevSt.lat]),
          [b, bd] = nearest(g, here);
        const r = shortest(g, a, b);
        const straight = dist([prevSt.lon, prevSt.lat], here);
        if (r && r.length <= straight * 2.5 + 200 && bd <= 150) seg = r.path.map(k => g.pts[k]);
        else
          geometryNotes.push(
            `${line} ${run[i - 1]}-${run[i]}: ${r ? `track path ${Math.round(r.length)} m vs ${Math.round(straight)} m straight` : 'no track path'}${bd > 150 ? `, station ${Math.round(bd)} m off track` : ''}; drawn straight`,
          );
      }
      if (!seg) seg = [points[points.length - 1], here];
      for (let k = 1; k < seg.length; k++) points.push(seg[k]);
      keep.push(points.length - 1);
    }
    const simple = simplify(points, keep, 6);
    lineShapes.push([line, run, keep.map(k => simple.at.get(k)), simple.points.flat()]);
  }
}

// ---- output ----------------------------------------------------------------------------------------------------------------------
const usedLines = [...lines.values()].filter(l => patterns.some(p => p.line === l.id)).sort((a, b) => cmp(a.id, b.id));
const stationRows = [...stations.values()]
  .filter(s => s.lines.size)
  .sort((a, b) => byId(a.id, b.id))
  .map(s => [s.id, complexOf(s.id), s.zh, s.en === s.zh ? '' : s.en, s.lon, s.lat, [...s.lines].sort(cmp)]);
const keptStations = new Set(stationRows.map(r => r[0]));

patterns.sort((a, b) => cmp(a.id, b.id));
const patternRows = [];
const headwayRows = [];
const noHeadway = [];
for (const p of patterns) {
  const { run, dwell } = hopTimes(p);
  patternRows.push([p.id, p.line, p.dir, p.trainType === 2 ? 'x' : '', p.stops, run, dwell]);
  let hw = (freq.get(`${p.op}|${p.route}`) ?? []).filter(f => f.windows.length).map(f => ({ ...f, windows: f.windows.map(w => [...w]) }));
  // A Frequency table stops at 24:00, but the last trains run on past midnight: the last window lasts until the pattern's latest last
  // train (any of its stations, towards its terminus).
  for (const f of hw) {
    const end = lastDeparture(p, f.mask);
    const w = f.windows[f.windows.length - 1];
    if (end != null && end + 1 > w[1]) w[1] = end + 1;
  }
  if (hw.length) counts.headway.frequency++;
  else {
    hw = ttHeadways(p);
    if (hw.length) counts.headway.timetable++;
    else counts.headway.none++;
  }
  for (const h of hw.sort((a, b) => a.mask - b.mask)) headwayRows.push([p.id, h.mask, h.windows]);
  if (!hw.length) noHeadway.push(p.id);
}
function lastDeparture(p, mask) {
  const dest = p.stops[p.stops.length - 1];
  let out = null;
  for (const [k, v] of firstLast) {
    const [s, d, m] = k.split('|');
    if (d === dest && Number(m) & mask && p.stops.includes(s) && s !== dest) out = Math.max(out ?? 0, v[1]);
  }
  return out;
}
const firstLastOut = [...firstLast]
  .map(([k, v]) => {
    const [s, d, m] = k.split('|');
    return [s, d, Number(m), v[0], v[1]];
  })
  .filter(r => keptStations.has(r[0]) && keptStations.has(r[1]))
  .sort((a, b) => byId(a[0], b[0]) || byId(a[1], b[1]) || a[2] - b[2]);
const transferRows = [...transfers]
  .map(([k, v]) => [...k.split('|'), v.min, v.est, v.gates])
  .filter(r => keptStations.has(r[0]) && keptStations.has(r[1]))
  .sort((a, b) => byId(a[0], b[0]) || byId(a[1], b[1]));
// An exit placed more than EXIT_MAX_M from its station is a feed error (象山 R02 exit 2 sits ~3 km away); Taipei Main's real exits
// reach about 640 m from its station point.
const EXIT_MAX_M = 800;
const exitNear = e => {
  const s = stations.get(e[0]);
  if (!s) return false;
  const dx = (e[2] - s.lon) * 111320 * Math.cos((s.lat * Math.PI) / 180),
    dy = (e[3] - s.lat) * 110540;
  return Math.hypot(dx, dy) <= EXIT_MAX_M;
};
const droppedExits = exits.filter(e => keptStations.has(e[0]) && !exitNear(e));
for (const e of droppedExits) console.log(`dropped exit ${e[0]} ${e[1]}: over ${EXIT_MAX_M} m from its station`);
const exitRows = exits.filter(e => keptStations.has(e[0]) && exitNear(e)).sort((a, b) => byId(a[0], b[0]) || cmp(a[1], b[1]));

const out = {
  version: 1,
  license: 'Open Government Data License, version 1.0 (Taiwan)',
  source:
    'MOTC Transport Data eXchange (TDX): Taipei Metro, New Taipei Metro and Taoyuan Metro lines, stations, shapes, running times, headways, first/last trains, line transfers and exits',
  snapshot,
  days: 'bit 0 Monday ... bit 6 Sunday, bit 7 national holidays',
  fields: {
    lines: ['id', 'nameZh', 'nameEn', 'colour', 'operator'],
    stations: ['id', 'complex', 'nameZh', 'nameEn', 'lon', 'lat', 'lines'],
    shapes: ['line', 'stations', 'stationVertex', 'lonLatPairsFlat'],
    patterns: ['id', 'line', 'direction', 'kind', 'stations', 'runSeconds', 'dwellSeconds'],
    headways: ['pattern', 'days', 'windows[startMin,endMin,minHeadway,maxHeadway]'],
    firstLast: ['station', 'destination', 'days', 'firstMin', 'lastMin'],
    transfers: ['from', 'to', 'minutes', 'estimated', 'throughGates'],
    exits: ['station', 'exit', 'lon', 'lat', 'elevator'],
  },
  lines: usedLines.map(l => [l.id, l.zh, l.en, l.colour, l.op]),
  stations: stationRows,
  shapes: lineShapes,
  patterns: patternRows,
  headways: headwayRows,
  firstLast: firstLastOut,
  transfers: transferRows,
  exits: exitRows,
};
// One row per line of text, so a refresh's diff shows what changed.
const sections = ['lines', 'stations', 'shapes', 'patterns', 'headways', 'firstLast', 'transfers', 'exits'];
const head = { ...out };
for (const s of sections) delete head[s];
let text = JSON.stringify(head).slice(0, -1);
for (const s of sections) text += `,\n"${s}":[\n${out[s].map(r => JSON.stringify(r)).join(',\n')}\n]`;
text += '}\n';
writeFileSync(OUT, text);

const byOp = {};
for (const r of stationRows) byOp[stations.get(r[0]).op] = (byOp[stations.get(r[0]).op] ?? 0) + 1;
console.log(
  `wrote ${OUT.pathname}: ${usedLines.length} lines, ${stationRows.length} stations ${JSON.stringify(byOp)}, ${lineShapes.length} shapes, ${patternRows.length} patterns`,
);
console.log(
  `run times ${JSON.stringify(counts.run)}, headways ${JSON.stringify(counts.headway)}, first/last ${JSON.stringify(counts.firstLast)}`,
);
console.log(`transfers ${transferRows.length} (${estimated} estimated), exits ${exitRows.length}`);
for (const n of geometryNotes) console.log(`geometry: ${n}`);
if (distanceHops.size) console.log(`run time from distance (no table, no timetable): ${[...distanceHops].join(' ')}`);
if (dropped.length) console.log(`dropped: ${dropped.join(', ')}`);
if (noHeadway.length) console.log(`no headway: ${noHeadway.join(', ')}`);

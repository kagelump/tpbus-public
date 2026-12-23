// An MRT station's sheet and its search rows (MRT design §2 and §3, 2026-12-15), pure: no DOM, no map. One row per line through the
// station, with its two ends and how often trains run now; near a direction's last train the line's row splits per direction, and a
// closed line says when the first train is. Times are the timetable's (core/metro.ts), never live: frequencies read `每 N 分`, never a
// countdown. In the MRT chunk (features/metro): nothing here is in the launch bundle.
import { distM } from './geo';
import { tr, type Lang } from './i18n';
import {
  firstLastAt,
  formatServiceMinute,
  headwayAt,
  isSecondBuilding,
  metroStationName,
  serviceTime,
  type MetroLine,
  type MetroNetwork,
  type MetroPattern,
  type MetroStation,
} from './metro';
import { metroShortName, type MetroMark } from './metro-style';

/** Within this many minutes of a direction's last train the line's row splits per direction and says when it is (design §2). */
export const LAST_TRAIN_SOON_MIN = 60;
/** In the last this-many minutes the last train's time is the warning colour. */
export const LAST_TRAIN_URGENT_MIN = 15;

export type MetroDirState =
  /** Trains run; `headway` minutes apart (null: not published). */
  | { kind: 'running'; headway: number | null }
  /** The last train leaves at `last` (minutes after midnight, past 1440 after it), within LAST_TRAIN_SOON_MIN. */
  | { kind: 'last'; last: number; urgent: boolean }
  /** The last train has gone. */
  | { kind: 'gone' }
  /** Before the first train (or after the last): the first train leaves at `first`. */
  | { kind: 'closed'; first: number | null };

export interface MetroDirection {
  /** Where this row's trains go: the branch's terminus, or near the last train the farthest place a train still goes to tonight. */
  toward: string;
  state: MetroDirState;
}

export interface MetroLineRow {
  line: MetroLine;
  /** The station on this line (an interchange has one per line). */
  station: string;
  /**
   * The line's ends as seen from here: each side's branch termini joined with `/` (`南勢角 ⇄ 蘆洲/迴龍`). One entry at a terminus (trains
   * leave it one way only): the row then reads `往 …`.
   */
  ends: readonly string[];
  /** One per branch trains leave this station on (one per direction on a line without branches). */
  dirs: readonly MetroDirection[];
  /** How often trains run now, each direction's services combined, the less frequent direction (null: not published). */
  lineHeadway: number | null;
}

export interface MetroStationSheet {
  /** The complex's display name (no 站 ending). */
  name: string;
  rows: readonly MetroLineRow[];
}

const name = (net: MetroNetwork, id: string, lang: Lang) => {
  const s = net.stationById.get(id);
  return s ? metroShortName(metroStationName(s, lang)) : id;
};

/** A station's full name for speech, the planner and titles: 「捷運中山站」, 「捷運台北車站」 (its 站 not doubled); "Zhongshan Station". */
export function metroFullName(short: string, lang: Lang): string {
  return tr(lang, `捷運${short}${short.endsWith('站') ? '' : '站'}`, /\bstation$/i.test(short) ? short : `${short} Station`);
}

/** Headways combine across the services calling here (R-1 and R-2): one train every 1/Σ(1/h) minutes, rounded up. */
function combined(hs: readonly number[]): number | null {
  const pos = hs.filter(h => h > 0);
  if (!pos.length) return null;
  return Math.ceil(1 / pos.reduce((n, h) => n + 1 / h, 0));
}

const headwayNow = (net: MetroNetwork, patterns: readonly MetroPattern[], ms: number) =>
  patterns.map(p => headwayAt(net, p.id, ms)?.max).filter((h): h is number => h !== undefined);

/** Whether `p` only runs part of `q` (a short run, or an express over it): same line and way, every station of `p` on `q`. */
const shortOf = (p: MetroPattern, q: MetroPattern) =>
  p !== q &&
  p.line === q.line &&
  p.direction === q.direction &&
  p.stations.length < q.stations.length &&
  p.stations.every(id => q.stations.includes(id));

/** A branch leaving `station`: its full service and the short runs over it, with where each goes, farthest first. */
interface Branch {
  direction: number;
  terminus: string;
  patterns: readonly MetroPattern[];
  /** Each service's last stop, farthest along the branch first (the terminus first). */
  dests: readonly string[];
}

/** The branches trains leave `station` on: per direction, each full service (not a short run of another) and the short runs over it. */
function branchesAt(net: MetroNetwork, lineId: string, station: string): Branch[] {
  const leaving = net.patterns.filter(p => p.line === lineId && p.stations.indexOf(station) >= 0 && p.stations.at(-1) !== station);
  const full = leaving
    .filter(p => !leaving.some(q => shortOf(p, q)))
    // the shorter branch first (蘆洲 before 迴龍), then by id: a rebuild draws the same text
    .sort((a, b) => a.direction - b.direction || a.stations.length - b.stations.length || (a.id < b.id ? -1 : 1));
  const out: Branch[] = [];
  for (const q of full) {
    const terminus = q.stations.at(-1)!;
    if (out.some(b => b.direction === q.direction && b.terminus === terminus)) continue;
    const runs = [q, ...leaving.filter(p => shortOf(p, q))];
    const dests = [...new Set(runs.map(p => p.stations.at(-1)!))].sort((a, b) => q.stations.indexOf(b) - q.stations.indexOf(a));
    out.push({ direction: q.direction, terminus, patterns: runs, dests });
  }
  return out;
}

/**
 * A branch's state at `ms`: before its first train, when that is; within an hour of the last train that goes all the way, that train
 * (`toward` its own destination); once it has gone, the last train to the next-farthest place still served; then 末班已過. Each time is
 * paired with the place that train goes, never the latest time of any train (a 23:38 to the airport is not a 23:38 to 老街溪).
 */
function branchState(
  net: MetroNetwork,
  station: string,
  b: Branch,
  ms: number,
  lang: Lang,
): { toward: string; state: MetroDirState; dests: readonly string[] } {
  const { minute } = serviceTime(ms);
  const fls = b.dests.map(d => ({ d, fl: firstLastAt(net, station, d, ms) }));
  const known = fls.filter((x): x is { d: string; fl: { first: number; last: number } } => !!x.fl);
  const hs = headwayNow(net, b.patterns, ms);
  const toward = name(net, b.terminus, lang);
  if (!known.length)
    return { toward, state: hs.length ? { kind: 'running', headway: combined(hs) } : { kind: 'closed', first: null }, dests: b.dests };
  const first = Math.min(...known.map(x => x.fl.first));
  if (minute < first) return { toward, state: { kind: 'closed', first }, dests: b.dests };
  const next = known.find(x => x.fl.last >= minute);
  if (!next) return { toward, state: { kind: 'gone' }, dests: b.dests };
  const left = next.fl.last - minute;
  if (left <= LAST_TRAIN_SOON_MIN)
    return {
      toward: name(net, next.d, lang),
      state: { kind: 'last', last: next.fl.last, urgent: left <= LAST_TRAIN_URGENT_MIN },
      dests: b.dests,
    };
  return { toward, state: { kind: 'running', headway: combined(hs) }, dests: b.dests };
}

/** The next service day's first train (the line has closed for the night): its table, from 04:00 Taipei time. */
function nextFirst(net: MetroNetwork, station: string, dests: readonly string[], ms: number): number | null {
  const { minute } = serviceTime(ms);
  const next = ms + (1680 - minute + 1) * 60_000;
  let first = Infinity;
  for (const d of dests) {
    const fl = firstLastAt(net, station, d, next);
    if (fl) first = Math.min(first, fl.first);
  }
  return Number.isFinite(first) ? first : null;
}

/** The sheet for the complex `complex` (a station id or complex id) at `ms`; null when unknown. */
export function metroStationSheet(net: MetroNetwork, complex: string, ms: number, lang: Lang): MetroStationSheet | null {
  const members = net.complexes.get(complex) ?? net.complexes.get(net.stationById.get(complex)?.complex ?? '');
  if (!members?.length) return null;
  const rows: MetroLineRow[] = [];
  for (const s of members)
    for (const lineId of s.lines) {
      const line = net.lineById.get(lineId);
      if (!line) continue;
      // Direction 1 first: its termini are the left end of `ends` (BL: 頂埔 ⇄ 南港展覽館).
      const branches = branchesAt(net, lineId, s.id).sort((a, b) => b.direction - a.direction);
      if (!branches.length) continue;
      const dirs = branches.map(b => branchState(net, s.id, b, ms, lang));
      // Every branch's last train gone: the line is closed for the night, and says when it opens.
      if (dirs.every(d => d.state.kind === 'gone'))
        dirs.forEach((d, i) => {
          d.state = { kind: 'closed', first: nextFirst(net, s.id, d.dests, ms) };
          d.toward = name(net, branches[i]!.terminus, lang);
        });
      const ends = [...new Set(branches.map(b => b.direction))].map(dir =>
        branches
          .filter(b => b.direction === dir)
          .map(b => name(net, b.terminus, lang))
          .join('/'),
      );
      // The line row's headway: each direction's services combined (R-1 and R-2 share the trunk), the worse direction shown.
      const perDir = [...new Set(branches.map(b => b.direction))].map(dir =>
        combined(headwayNow(net, [...new Set(branches.filter(b => b.direction === dir).flatMap(b => b.patterns))], ms)),
      );
      rows.push({
        line,
        station: s.id,
        ends,
        dirs: dirs.map(({ toward, state }) => ({ toward, state })),
        lineHeadway: perDir.some(h => h === null) ? null : Math.max(...(perDir as number[])),
      });
    }
  const first = members[0]!;
  return { name: metroShortName(metroStationName(first, lang)), rows };
}

/** How a line's row reads now: one line for the whole line, or one per branch (design §2's edge states). */
export type MetroRowView =
  | { kind: 'line'; text: string; trail: string; trailTone: 'est' | 'closed' }
  | { kind: 'dirs'; dirs: readonly { text: string; trail: string; trailTone: 'est' | 'last' | 'urgent' | 'gone' | 'closed' }[] };

/** `每 N 分` / `every N min` (no headway known: `?`). */
export function everyText(h: number | null, lang: Lang): string {
  return h === null ? '?' : tr(lang, `每 ${h} 分`, `every ${h} min`);
}

const toText = (lang: Lang, place: string) => tr(lang, `往 ${place}`, `To ${place}`);

/** The row as the sheet shows it. */
export function metroRowView(r: MetroLineRow, lang: Lang): MetroRowView {
  const both = r.ends.length > 1 ? r.ends.join(' ⇄ ') : toText(lang, r.ends[0] ?? '');
  const states = r.dirs.map(d => d.state);
  if (states.every(s => s.kind === 'running')) {
    return { kind: 'line', text: both, trail: everyText(r.lineHeadway, lang), trailTone: 'est' };
  }
  // Closed every way (before the first train, or after every last one): when the first train is.
  if (states.every(s => s.kind === 'closed' || s.kind === 'gone')) {
    const firsts = states.map(s => (s.kind === 'closed' ? s.first : null)).filter((f): f is number => f !== null);
    const trail = firsts.length
      ? tr(lang, `首班 ${formatServiceMinute(Math.min(...firsts))}`, `First ${formatServiceMinute(Math.min(...firsts))}`)
      : tr(lang, '今日已收班', 'Closed');
    return { kind: 'line', text: both, trail, trailTone: 'closed' };
  }
  return {
    kind: 'dirs',
    dirs: r.dirs.map(d => {
      const text = toText(lang, d.toward);
      const s = d.state;
      if (s.kind === 'last')
        return {
          text,
          trail: tr(lang, `末班 ${formatServiceMinute(s.last)}`, `Last ${formatServiceMinute(s.last)}`),
          trailTone: s.urgent ? 'urgent' : 'last',
        };
      // Not started yet this way (an early morning, one direction running): when its first train is, never "gone".
      if (s.kind === 'closed')
        return s.first === null
          ? { text, trail: tr(lang, '今日已收班', 'Closed'), trailTone: 'closed' }
          : { text, trail: tr(lang, `首班 ${formatServiceMinute(s.first)}`, `First ${formatServiceMinute(s.first)}`), trailTone: 'closed' };
      if (s.kind === 'gone') return { text, trail: tr(lang, '末班已過', 'Last train gone'), trailTone: 'gone' };
      return { text, trail: everyText(s.headway, lang), trailTone: 'est' };
    }),
  };
}

/** `約每 5 分一班（時刻表，不是即時）`: a timetable frequency, spoken. */
const everySpoken = (trail: string, lang: Lang) =>
  trail === '?'
    ? tr(lang, '班距未公布', 'frequency not published')
    : tr(lang, `約${trail}一班（時刻表，不是即時）`, `about ${trail} (timetable, not live)`);

/** A row for a screen reader (design §6): 「淡水信義線，往淡水與廣慈/奉天宮，約每 5 分一班（時刻表，不是即時）」. */
export function metroRowSpoken(r: MetroLineRow, lang: Lang): string {
  const v = metroRowView(r, lang);
  const lineName = lang === 'en' && r.line.nameEn ? r.line.nameEn : r.line.nameZh;
  const sep = tr(lang, '，', ', ');
  if (v.kind === 'line') {
    const when = v.trailTone === 'est' ? everySpoken(v.trail, lang) : v.trail;
    const where =
      r.ends.length > 1
        ? tr(lang, `往${r.ends[0]}與${r.ends[1]}`, `to ${r.ends[0]} and ${r.ends[1]}`)
        : tr(lang, `往${r.ends[0] ?? ''}`, `to ${r.ends[0] ?? ''}`);
    return [lineName, where, when].join(sep);
  }
  return [lineName, ...v.dirs.map(d => `${d.text} ${d.trailTone === 'est' ? everySpoken(d.trail, lang) : d.trail}`)].join(sep);
}

// ---- Search (design §3) ----

/** One station result: a complex, shown once. */
export interface MetroSearchRow {
  complex: string;
  /** Its TDX StationID (an interchange: one of them, as from its sheet): what a trip that starts or ends there is planned with. */
  station: string;
  name: string;
  /** The lines through it, in the network's order. */
  lines: readonly MetroLine[];
  lon: number;
  lat: number;
  /** 0 exact, 1 the name starts with the query, 2 it holds every typed word, 3 a station code, 4 it contains the query inside a word. */
  score: number;
}

/** Folds what people type for a station name: 臺 → 台, no spaces, no 捷運 / MRT prefix or 站 / Station / Sta. ending, lower case.
 *  車站 stays, and so does 火車站, which a typed "train station" becomes. */
export function metroSearchKey(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/臺/g, '台')
    .replace(/^\s*(?:捷運|mrt\b)/, '')
    .replace(/(?<=\S)\s+(?:rail(?:way)?|train)\s+st[ation]*\.?\s*$/, '火車站')
    .replace(/\bsta\.?\s*$/, '')
    .replace(/\s+/g, '')
    .replace(/(?<!車)站$/, '')
    .replace(/station$/, '')
    .replace(/[-‐‑'’.()（）]/g, '');
}

/** Whether a query searches stations: not only digits (but 101), and at least one Chinese character or two letters (`R1` counts). */
export function wantsMetro(q: string): boolean {
  const k = metroSearchKey(q);
  // 101 is a station (台北101/世貿) as well as a route; every other number is only a route's.
  if (k === '101') return true;
  if (!k || /^\d+$/.test(k)) return false;
  return /\p{Script=Han}/u.test(k) || (k.match(/[a-z]/g) ?? []).length >= 2 || /^[a-z]{1,2}\d{1,2}a?$/.test(k);
}

/** Words that say "a station", not which. */
const STATION_WORDS = new Set(['mrt', 'station', 'sta']);
const words = (s: string) =>
  (
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter(w => !STATION_WORDS.has(w));

/** A station's names to search for the key `k`: its own, each side of a slash (台北101/世貿 is also 世貿), and the airport terminals'
 *  (機場第一航廈, "Airport Terminal 1") as people say them, 桃園機場 / Taoyuan Airport. Typing only the city is not asking for the airport. */
function searchNames(s: MetroStation, k: string): { zh: string[]; en: string[] } {
  const parts = (name: string) => [...new Set([name, ...name.split('/')])];
  const zh = parts(s.nameZh),
    en = parts(s.nameEn);
  // Said without its 區, as the bus stops' offices are (core/search OFFICE, kept apart: importing it would grow the launch script).
  zh.push(s.nameZh.replace(/^(..)區(?=公所|行政)/u, '$1'));
  if (s.nameZh.startsWith('機場第') && !'桃園'.startsWith(k) && !'taoyuan'.startsWith(k)) {
    zh.push(`桃園${s.nameZh}`, `桃園國際${s.nameZh}`);
    en.push(`Taoyuan ${s.nameEn}`, `Taoyuan International ${s.nameEn}`);
  }
  return { zh, en };
}

/** Where the station rows go among the stops and routes: first when a station's name is or starts with the query, after the ones whose
 *  own name does when it holds every typed word ("city hall": Taipei City Hall), else last. */
export function metroSectionAt(rows: readonly MetroSearchRow[]): 'first' | 'near' | 'last' {
  const s = rows[0]?.score ?? 9;
  return s <= 1 ? 'first' : s === 2 ? 'near' : 'last';
}

/** The mark a complex is chosen as when none of its discs was tapped: its biggest (台北車站: the BL/R one, not the Airport MRT's 400 m
 *  off), else the metro line's (三重: the orange line's), else its first station's. */
function complexMark(net: MetroNetwork, marks: readonly MetroMark[], complex: string): MetroMark | null {
  let best: MetroMark | null = null;
  const members = net.complexes.get(complex) ?? [];
  for (const s of [...members.filter(s => !isSecondBuilding(s.id)), ...members.filter(s => isSecondBuilding(s.id))]) {
    const m = marks.find(x => x.stations.includes(s.id));
    if (m && m.stations.length > (best?.stations.length ?? 0)) best = m;
  }
  return best;
}

/** The start of "Station" being typed after a name (taipei main stat): not part of the name. "sta" and "station" whole are
 *  `metroSearchKey`'s. */
const STATION_BEGUN = /(?<=\S\s)\s*s(?:t|tat|tati|tatio)?\s*$/i;

/** How many stations that only hold the query are few enough to list whole. */
const HOLDS_LIMIT = 6;

/** Stations matching `q`, best first: by name in either language, or by a station code (`R11`, `BL12`). Of names that hold the query
 *  equally well, the nearest to `from` come first (醫院: the hospitals near you). Names that start with it keep one order wherever the
 *  rider is: a city's main station (台北, "taipei": 台北車站), then the shortest, in the language that is both typed and shown, else in
 *  English. At most `limit`, but when no name starts with the query, up to `HOLDS_LIMIT` that hold it are all listed ("university": which
 *  one is not said yet). */
export function searchMetroStations(
  net: MetroNetwork,
  marks: readonly MetroMark[],
  q: string,
  lang: Lang,
  from?: { lat: number; lon: number } | null,
  limit = 3,
): MetroSearchRow[] {
  const k = metroSearchKey(q);
  if (!k) return [];
  const typed = words(q);
  const holdsAll = (name: string) => {
    const ws = words(name);
    return typed.length > 0 && typed.every(t => ws.some(w => w.startsWith(t)));
  };
  const best = new Map<string, number>();
  /** The stations of each complex that match the query as well as any of it does. */
  const hits = new Map<string, MetroStation[]>();
  for (const s of net.stations) {
    const { zh, en } = searchNames(s, k);
    let score = Infinity;
    // Chinese has no spaces: any part of a name counts as words of it.
    const match = (name: string, inside: number) => {
      const n = metroSearchKey(name);
      if (n) score = Math.min(score, n === k ? 0 : n.startsWith(k) ? 1 : k.length >= 2 && n.includes(k) ? inside : Infinity);
    };
    for (const n of zh) match(n, 2);
    for (const n of en) match(n, 4);
    if (score > 2 && k.length >= 2 && en.some(holdsAll)) score = 2;
    if (s.id.toLowerCase() === k) score = Math.min(score, 3);
    if (score === Infinity) continue;
    const was = best.get(s.complex) ?? Infinity;
    if (score < was) hits.set(s.complex, [s]);
    else if (score === was) hits.get(s.complex)!.push(s);
    best.set(s.complex, Math.min(was, score));
  }
  const by = lang !== 'en' && /\p{Script=Han}/u.test(k) ? lang : 'en';
  /** Among equal matches: 0 for the main station of the place typed, else the name's length. */
  const order = new Map<string, number>();
  const out: MetroSearchRow[] = [];
  for (const [complex, score] of best) {
    const members = net.complexes.get(complex) ?? [];
    if (!members.length) continue;
    const lines = net.lines.filter(l => members.some(s => s.lines.includes(l.id)));
    // The complex's own mark, unless the query names its other building alone (新埔民生, not 新埔; A1, not BL12): then that one.
    const typedAs = hits.get(complex)!;
    let m = complexMark(net, marks, complex);
    const other = m && !typedAs.some(s => m!.stations.includes(s.id)) ? typedAs[0]! : null;
    if (other) m = marks.find(x => x.stations.includes(other.id)) ?? m;
    const main = members.some(s => /^(.+)車站$/u.exec(metroSearchKey(s.nameZh))?.[1] === k || metroSearchKey(s.nameEn) === `${k}main`);
    order.set(complex, main ? 0 : metroShortName(metroStationName(members[0]!, by)).length);
    out.push({
      complex,
      station: m?.stations[0] ?? members[0]!.id,
      name: metroShortName(metroStationName(other ?? members[0]!, lang)),
      lines,
      lon: m?.lon ?? members[0]!.lon,
      lat: m?.lat ?? members[0]!.lat,
      score,
    });
  }
  const far = (r: MetroSearchRow) => (from && r.score > 1 ? distM(from.lat, from.lon, r.lat, r.lon) : 0);
  out.sort(
    (a, b) => a.score - b.score || far(a) - far(b) || order.get(a.complex)! - order.get(b.complex)! || (a.complex < b.complex ? -1 : 1),
  );
  // A train station asked for by its own word: the MRT station in it first when that is the main station (台北火車站, "taipei train
  // station"), else after the stops named so (板橋車站; 鶯歌火車站 is not MRT 鶯歌車站, a street away).
  const place = /^(.{2,}?)(?:main)?(火?)車站$/u.exec(k);
  if (!out.length && place) {
    const exact = (n: string) => searchMetroStations(net, marks, n, lang, from, limit).filter(r => r.score === 0);
    const named = place[2] ? exact(`${place[1]}車站`) : [];
    const isMain = (r: MetroSearchRow) => net.stations.some(s => s.id === r.station && /\bmain\b/i.test(s.nameEn));
    const main = [...named.filter(isMain), ...exact(`${place[1]} main`)];
    if (main.length) return main.slice(0, 1);
    return [...named, ...exact(place[1]!)].slice(0, 1).map(r => ({ ...r, score: 2 }));
  }
  // Half a word typed: keep the stations of the words before it, unless it begins a word of a name itself.
  const before = out.length ? q : q.replace(STATION_BEGUN, '');
  if (before !== q && wantsMetro(before)) return searchMetroStations(net, marks, before, lang, from, limit);
  const holds = out[0]?.score === 2 ? out.filter(r => r.score === 2).length : 0;
  return out.slice(0, holds <= HOLDS_LIMIT ? Math.max(limit, holds) : limit);
}

// ---- Taps ----

/** A tap this close (points) to a station's disc opens it (design §2: disc or name, 22 pt). */
export const METRO_TAP_PT = 22;

/** Metres per screen point at `zoom` and latitude (MapLibre's 512-point tiles, a flat map). */
export function metresPerPt(zoom: number, lat: number): number {
  return (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/** The station marks within METRO_TAP_PT of a tap at `at` on a map at `zoom`, nearest first, with their distance in points. */
export function metroMarksNear(
  marks: readonly MetroMark[],
  at: readonly [number, number],
  zoom: number,
  minZoom = 11.5,
): { mark: MetroMark; pt: number }[] {
  if (zoom < minZoom) return [];
  const mPerPt = metresPerPt(zoom, at[1]);
  const k = Math.PI / 180,
    cos = Math.cos(at[1] * k);
  const out: { mark: MetroMark; pt: number }[] = [];
  for (const m of marks) {
    const d = Math.hypot((m.lon - at[0]) * k * cos, (m.lat - at[1]) * k) * 6_371_000;
    const pt = d / mPerPt;
    if (pt <= METRO_TAP_PT) out.push({ mark: m, pt });
  }
  return out.sort((a, b) => a.pt - b.pt);
}

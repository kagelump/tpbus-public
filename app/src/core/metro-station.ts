// An MRT station's sheet and its search rows (MRT design §2 and §3, 2026-12-15), pure: no DOM, no map. One row per line through the
// station, with its two ends and how often trains run now; near a direction's last train the line's row splits per direction, and a
// closed line says when the first train is. Times are the timetable's (core/metro.ts), never live: frequencies read `每 N 分`, never a
// countdown. In the MRT chunk (features/metro): nothing here is in the launch bundle.
import { tr, type Lang } from './i18n';
import { firstLastAt, formatServiceMinute, headwayAt, metroStationName, serviceTime, type MetroLine, type MetroNetwork } from './metro';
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
  /** The station trains run towards (the farthest of this line's services from here). */
  toward: string;
  state: MetroDirState;
}

export interface MetroLineRow {
  line: MetroLine;
  /** The station on this line (an interchange has one per line). */
  station: string;
  /** The line's two ends as seen from here: the longest service through the station, first and last stop. */
  ends: readonly [string, string];
  /** One per direction trains leave this station in (one at a terminus). */
  dirs: readonly MetroDirection[];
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

/** Headways combine across the services calling here (R-1 and R-2): one train every 1/Σ(1/h) minutes, rounded up. */
function combined(hs: readonly number[]): number | null {
  const pos = hs.filter(h => h > 0);
  if (!pos.length) return null;
  return Math.ceil(1 / pos.reduce((n, h) => n + 1 / h, 0));
}

/** The direction's state at `ms`: from the timetable's first and last trains, and the services' headways now. */
function dirState(net: MetroNetwork, station: string, dests: readonly string[], patterns: readonly string[], ms: number): MetroDirState {
  const { minute } = serviceTime(ms);
  let first = Infinity,
    last = -Infinity;
  for (const d of dests) {
    const fl = firstLastAt(net, station, d, ms);
    if (!fl) continue;
    first = Math.min(first, fl.first);
    last = Math.max(last, fl.last);
  }
  const hs = patterns.map(p => headwayAt(net, p, ms)?.max).filter((h): h is number => h !== undefined);
  const known = Number.isFinite(last);
  if (known && minute > last) return { kind: 'gone' };
  if (known && minute < first) return { kind: 'closed', first };
  if (known && last - minute <= LAST_TRAIN_SOON_MIN) return { kind: 'last', last, urgent: last - minute <= LAST_TRAIN_URGENT_MIN };
  // No first/last data: no published headway now means no service now.
  if (!known && !hs.length) return { kind: 'closed', first: null };
  return { kind: 'running', headway: combined(hs) };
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
      const through = net.patterns.filter(p => p.line === lineId && p.stations.includes(s.id));
      if (!through.length) continue;
      const longest = [...through].sort((a, b) => b.stations.length - a.stations.length || (a.id < b.id ? -1 : 1))[0]!;
      const ends: [string, string] = [name(net, longest.stations[0]!, lang), name(net, longest.stations.at(-1)!, lang)];
      const byDir = new Map<number, typeof through>();
      for (const p of through) {
        const i = p.stations.indexOf(s.id);
        if (i < 0 || i === p.stations.length - 1) continue; // ends here: no train leaves this way on it
        byDir.set(p.direction, [...(byDir.get(p.direction) ?? []), p]);
      }
      const dirs: { toward: string; state: MetroDirState; dests: readonly string[] }[] = [];
      for (const dir of [...byDir.keys()].sort()) {
        const ps = byDir.get(dir)!;
        const far = [...ps].sort((a, b) => b.stations.length - a.stations.length || (a.id < b.id ? -1 : 1))[0]!;
        const dests = [...new Set(ps.map(p => p.stations.at(-1)!))];
        const state = dirState(
          net,
          s.id,
          dests,
          ps.map(p => p.id),
          ms,
        );
        dirs.push({ toward: name(net, far.stations.at(-1)!, lang), state, dests });
      }
      // Every direction's last train gone: the line is closed for the night, and says when it opens.
      if (dirs.length && dirs.every(d => d.state.kind === 'gone'))
        for (const d of dirs) d.state = { kind: 'closed', first: nextFirst(net, s.id, d.dests, ms) };
      if (dirs.length) rows.push({ line, station: s.id, ends, dirs: dirs.map(({ toward, state }) => ({ toward, state })) });
    }
  const first = members[0]!;
  return { name: metroShortName(metroStationName(first, lang)), rows };
}

/** How a line's row reads now: one line for the whole line, or one per direction (design §2's edge states). */
export type MetroRowView =
  | { kind: 'line'; text: string; trail: string; trailTone: 'est' | 'closed' }
  | { kind: 'dirs'; dirs: readonly { text: string; trail: string; trailTone: 'est' | 'last' | 'urgent' | 'gone' }[] };

/** `每 N 分` / `every N min` (no headway known: `?`). */
export function everyText(h: number | null, lang: Lang): string {
  return h === null ? '?' : tr(lang, `每 ${h} 分`, `every ${h} min`);
}

/** The row as the sheet shows it. */
export function metroRowView(r: MetroLineRow, lang: Lang): MetroRowView {
  const both = `${r.ends[0]} ⇄ ${r.ends[1]}`;
  const states = r.dirs.map(d => d.state);
  if (states.every(s => s.kind === 'running')) {
    const hs = states.map(s => (s as { headway: number | null }).headway);
    const worst = hs.some(h => h === null) ? null : Math.max(...(hs as number[]));
    return { kind: 'line', text: both, trail: everyText(worst, lang), trailTone: 'est' };
  }
  // Closed both ways (before the first train, or after every last one): when the first train is.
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
      const text = tr(lang, `往 ${d.toward}`, `To ${d.toward}`);
      const s = d.state;
      if (s.kind === 'last')
        return {
          text,
          trail: tr(lang, `末班 ${formatServiceMinute(s.last)}`, `Last ${formatServiceMinute(s.last)}`),
          trailTone: s.urgent ? 'urgent' : 'last',
        };
      if (s.kind === 'gone' || s.kind === 'closed') return { text, trail: tr(lang, '末班已過', 'Last train gone'), trailTone: 'gone' };
      return { text, trail: everyText(s.headway, lang), trailTone: 'est' };
    }),
  };
}

/** A row for a screen reader (design §6): 「淡水信義線，往淡水與廣慈/奉天宮，約每 5 分一班（時刻表，不是即時）」. */
export function metroRowSpoken(r: MetroLineRow, lang: Lang): string {
  const v = metroRowView(r, lang);
  const lineName = lang === 'en' && r.line.nameEn ? r.line.nameEn : r.line.nameZh;
  if (v.kind === 'line') {
    const when =
      v.trailTone === 'est'
        ? v.trail === '?'
          ? tr(lang, '班距未公布', 'frequency not published')
          : tr(lang, `約${v.trail}一班（時刻表，不是即時）`, `about ${v.trail} (timetable, not live)`)
        : v.trail;
    return tr(lang, `${lineName}，往${r.ends[0]}與${r.ends[1]}，${when}`, `${lineName}, to ${r.ends[0]} and ${r.ends[1]}, ${when}`);
  }
  return [lineName, ...v.dirs.map(d => `${d.text} ${d.trail}`)].join(tr(lang, '，', ', '));
}

// ---- Search (design §3) ----

/** One station result: a complex, shown once. */
export interface MetroSearchRow {
  complex: string;
  name: string;
  /** The lines through it, in the network's order. */
  lines: readonly MetroLine[];
  lon: number;
  lat: number;
  /** 0 exact, 1 the name starts with the query, 2 contains it, 3 a station code. */
  score: number;
}

/** Folds what people type for a station name: 臺 → 台, no spaces, no 捷運 prefix or 站 / Station ending, lower case. */
export function metroSearchKey(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/臺/g, '台')
    .replace(/^捷運/, '')
    .replace(/\s+/g, '')
    .replace(/(?<!車)站$/, '')
    .replace(/station$/, '')
    .replace(/[-‐‑'’.()（）]/g, '');
}

/** Whether a query searches stations: not only digits, and at least one Chinese character or two letters (`R1` counts). */
export function wantsMetro(q: string): boolean {
  const k = metroSearchKey(q);
  if (!k || /^\d+$/.test(k)) return false;
  return /\p{Script=Han}/u.test(k) || (k.match(/[a-z]/g) ?? []).length >= 2 || /^[a-z]{1,2}\d{1,2}a?$/.test(k);
}

/** Stations matching `q`, best first (at most `limit`): by name in either language, or by a station code (`R11`, `BL12`). */
export function searchMetroStations(net: MetroNetwork, marks: readonly MetroMark[], q: string, lang: Lang, limit = 3): MetroSearchRow[] {
  const k = metroSearchKey(q);
  if (!k) return [];
  const best = new Map<string, number>();
  for (const s of net.stations) {
    const keys = [metroSearchKey(s.nameZh), metroSearchKey(s.nameEn)].filter(Boolean);
    let score = Infinity;
    for (const n of keys) score = Math.min(score, n === k ? 0 : n.startsWith(k) ? 1 : k.length >= 2 && n.includes(k) ? 2 : Infinity);
    if (s.id.toLowerCase() === k) score = Math.min(score, 3);
    if (score === Infinity) continue;
    best.set(s.complex, Math.min(best.get(s.complex) ?? Infinity, score));
  }
  const markOf = new Map<string, MetroMark>();
  for (const m of marks) for (const id of m.stations) if (!markOf.has(id)) markOf.set(id, m);
  const out: MetroSearchRow[] = [];
  for (const [complex, score] of best) {
    const members = net.complexes.get(complex) ?? [];
    if (!members.length) continue;
    const lines = net.lines.filter(l => members.some(s => s.lines.includes(l.id)));
    const m = markOf.get(members[0]!.id);
    out.push({
      complex,
      name: metroShortName(metroStationName(members[0]!, lang)),
      lines,
      lon: m?.lon ?? members[0]!.lon,
      lat: m?.lat ?? members[0]!.lat,
      score,
    });
  }
  return out.sort((a, b) => a.score - b.score || a.name.length - b.name.length || (a.complex < b.complex ? -1 : 1)).slice(0, limit);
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

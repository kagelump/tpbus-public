// The Greater Taipei MRT and light-rail network the app bundles (public/geo/metro.json, built by scripts/build-metro.mjs from saved TDX
// responses): lines, stations, track polylines, service patterns with running and dwell times, headways, first and last trains,
// line-change walks and exits. Static: no live trains. Times are Taipei wall-clock (UTC+8, no daylight saving) whatever the device's zone.
import { nameFor, type Lang } from './i18n';

export interface MetroLine {
  /** TDX LineID: `BL`, `R`, `Y`, `V`, `A`... */
  id: string;
  nameZh: string;
  /** Empty when the source has none. */
  nameEn: string;
  /** Official colour, `#RRGGBB` (empty when the source gives none). */
  colour: string;
  /** TDX operator code: TRTC, NTMC, NTDLRT, NTALRT, TYMC. */
  operator: string;
}

export interface MetroStation {
  /** TDX StationID (`BL12`, `R10`, `A1`, `Y16`). One per line: an interchange has one station per line it serves. */
  id: string;
  /**
   * The stations of one interchange share it (台北車站 BL12, R10 and A1): the stations one changes lines between. The lowest station
   * id in it. A change inside a complex may still pass fare gates (to the Airport MRT or a light rail): see `MetroTransfer.throughGates`.
   */
  complex: string;
  nameZh: string;
  /** Empty when the source has no English name. */
  nameEn: string;
  /** The station building's position (TDX). At big interchanges up to ~120 m off the track: draw marks on the line at `MetroShape.stationVertex`. */
  lon: number;
  lat: number;
  lines: readonly string[];
}

/** One drawable stretch of a line's track. */
export interface MetroShape {
  line: string;
  /** The stations along it, in order. */
  stations: readonly string[];
  /** For each of `stations`, the index of its point in `coords` (the nearest point of track to the station). */
  stationVertex: readonly number[];
  /** [lon, lat] pairs. */
  coords: readonly (readonly [number, number])[];
}

/** One service: a route in one direction (or, on the Airport MRT, a train type to one destination). */
export interface MetroPattern {
  /** `BL-1:0`, `R-3:1`, `A-x:0:A21`. */
  id: string;
  line: string;
  direction: number;
  /** Express (the Airport MRT's 直達車): stops only at some stations. */
  express: boolean;
  stations: readonly string[];
  /** Seconds from leaving `stations[i]` to arriving at `stations[i + 1]`. One fewer than `stations`. */
  runSeconds: readonly number[];
  /** Seconds standing at `stations[i]` (0 at the two ends). */
  dwellSeconds: readonly number[];
}

/** A window of the service day with its headway range in minutes. Times are minutes after midnight, running on past 1440. */
export interface HeadwayWindow {
  start: number;
  end: number;
  min: number;
  max: number;
}

export interface MetroHeadways {
  pattern: string;
  /** Bit 0 Monday ... bit 6 Sunday, bit 7 national holidays. */
  days: number;
  windows: readonly HeadwayWindow[];
}

/**
 * Whether a station (its TDX StationID) is on the Airport MRT, the Circular line or the Danhai light rail. Of a station's two buildings
 * (台北車站, 三重, 板橋, 新埔, 紅樹林), that line's is the second: the name alone means the metro line's.
 */
export const isSecondBuilding = (station: string): boolean => /^[AYV]\d/.test(station);

export interface MetroFirstLast {
  station: string;
  /** The terminus trains run towards. */
  destination: string;
  days: number;
  /** Minutes after midnight; a last train after midnight is past 1440. */
  first: number;
  last: number;
}

export interface MetroTransfer {
  from: string;
  to: string;
  minutes: number;
  /** No published figure: estimated from the distance between the two stations. */
  estimated: boolean;
  /** The change leaves one fare system's gates and enters another's (Taipei Metro to the Airport MRT or a light rail). */
  throughGates: boolean;
}

export interface MetroExit {
  station: string;
  /** The operator's exit number as signed (`1`, `2A`, `A1-E1`). */
  exit: string;
  lon: number;
  lat: number;
  elevator: boolean;
}

export interface MetroNetwork {
  snapshot: string;
  license: string;
  lines: readonly MetroLine[];
  stations: readonly MetroStation[];
  shapes: readonly MetroShape[];
  patterns: readonly MetroPattern[];
  headways: readonly MetroHeadways[];
  firstLast: readonly MetroFirstLast[];
  transfers: readonly MetroTransfer[];
  exits: readonly MetroExit[];
  lineById: ReadonlyMap<string, MetroLine>;
  stationById: ReadonlyMap<string, MetroStation>;
  patternById: ReadonlyMap<string, MetroPattern>;
  /** Complex id → its stations (every station is in one; most complexes hold one station). */
  complexes: ReadonlyMap<string, readonly MetroStation[]>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rows = (v: unknown): unknown[][] => (Array.isArray(v) ? v.filter((r): r is unknown[] => Array.isArray(r)) : []);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every(x => typeof x === 'string') ? (v as string[]) : null);
const numbers = (v: unknown): number[] | null => (Array.isArray(v) && v.every(num) ? (v as number[]) : null);

/** The network in a parsed metro.json, or null when the file is not one. Malformed rows are skipped, as are rows naming unknown ids. */
export function parseMetroNetwork(json: unknown): MetroNetwork | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as Record<string, unknown>;
  if (j.version !== 1 || !Array.isArray(j.stations) || !Array.isArray(j.lines)) return null;

  const lines: MetroLine[] = [];
  const lineById = new Map<string, MetroLine>();
  for (const [id, nameZh, nameEn, colour, operator] of rows(j.lines)) {
    if (typeof id !== 'string' || !id || lineById.has(id) || typeof nameZh !== 'string') continue;
    const l: MetroLine = { id, nameZh: nameZh || id, nameEn: str(nameEn), colour: str(colour), operator: str(operator) };
    lines.push(l);
    lineById.set(id, l);
  }

  const stations: MetroStation[] = [];
  const stationById = new Map<string, MetroStation>();
  for (const [id, complex, nameZh, nameEn, lon, lat, ls] of rows(j.stations)) {
    if (typeof id !== 'string' || !id || stationById.has(id) || !num(lon) || !num(lat)) continue;
    const s: MetroStation = {
      id,
      complex: str(complex) || id,
      nameZh: str(nameZh),
      nameEn: str(nameEn),
      lon,
      lat,
      lines: (strings(ls) ?? []).filter(l => lineById.has(l)),
    };
    stations.push(s);
    stationById.set(id, s);
  }

  const shapes: MetroShape[] = [];
  for (const [line, ss, sv, flat] of rows(j.shapes)) {
    const st = strings(ss),
      vx = numbers(sv),
      c = numbers(flat);
    if (typeof line !== 'string' || !lineById.has(line) || !st || !vx || !c || c.length < 4 || c.length % 2) continue;
    const coords: [number, number][] = [];
    for (let i = 0; i < c.length; i += 2) coords.push([c[i]!, c[i + 1]!]);
    if (vx.length !== st.length || vx.some(v => !Number.isInteger(v) || v < 0 || v >= coords.length)) continue;
    shapes.push({ line, stations: st, stationVertex: vx, coords });
  }

  const patterns: MetroPattern[] = [];
  const patternById = new Map<string, MetroPattern>();
  for (const [id, line, direction, kind, ss, run, dwell] of rows(j.patterns)) {
    const st = strings(ss),
      r = numbers(run),
      d = numbers(dwell);
    if (typeof id !== 'string' || !id || patternById.has(id) || typeof line !== 'string' || !lineById.has(line)) continue;
    if (!st || st.length < 2 || st.some(s => !stationById.has(s)) || !r || r.length !== st.length - 1 || !d || d.length !== st.length)
      continue;
    const p: MetroPattern = {
      id,
      line,
      direction: num(direction) ? direction : 0,
      express: kind === 'x',
      stations: st,
      runSeconds: r,
      dwellSeconds: d,
    };
    patterns.push(p);
    patternById.set(id, p);
  }

  const headways: MetroHeadways[] = [];
  for (const [pattern, days, ws] of rows(j.headways)) {
    if (typeof pattern !== 'string' || !patternById.has(pattern) || !num(days)) continue;
    const windows: HeadwayWindow[] = [];
    for (const w of rows(ws)) {
      const [start, end, min, max] = w;
      if (num(start) && num(end) && num(min) && num(max) && end > start && min > 0)
        windows.push({ start, end, min, max: Math.max(min, max) });
    }
    if (windows.length) headways.push({ pattern, days, windows });
  }

  const firstLast: MetroFirstLast[] = [];
  for (const [station, destination, days, first, last] of rows(j.firstLast)) {
    if (
      typeof station !== 'string' ||
      typeof destination !== 'string' ||
      !stationById.has(station) ||
      !stationById.has(destination) ||
      !num(days) ||
      !num(first) ||
      !num(last)
    )
      continue;
    firstLast.push({ station, destination, days, first, last });
  }

  const transfers: MetroTransfer[] = [];
  for (const [from, to, minutes, est, gates] of rows(j.transfers)) {
    if (typeof from !== 'string' || typeof to !== 'string' || !stationById.has(from) || !stationById.has(to) || !num(minutes)) continue;
    transfers.push({ from, to, minutes, estimated: est === 1, throughGates: gates === 1 });
  }

  const exits: MetroExit[] = [];
  for (const [station, exit, lon, lat, elevator] of rows(j.exits)) {
    if (typeof station !== 'string' || !stationById.has(station) || !num(lon) || !num(lat)) continue;
    exits.push({ station, exit: str(exit), lon, lat, elevator: elevator === 1 });
  }

  const complexes = new Map<string, MetroStation[]>();
  for (const s of stations) {
    const list = complexes.get(s.complex);
    if (list) list.push(s);
    else complexes.set(s.complex, [s]);
  }

  return {
    snapshot: str(j.snapshot),
    license: str(j.license),
    lines,
    stations,
    shapes,
    patterns,
    headways,
    firstLast,
    transfers,
    exits,
    lineById,
    stationById,
    patternById,
    complexes,
  };
}

/** The station's name in `lang` (English when the source has it, else the Chinese name). */
export function metroStationName(s: MetroStation, lang: Lang): string {
  return nameFor(lang, s.nameZh, s.nameEn || undefined);
}

/** The line's name in `lang`, likewise. */
export function metroLineName(l: MetroLine, lang: Lang): string {
  return nameFor(lang, l.nameZh, l.nameEn || undefined);
}

/** The stations in the same complex as `id` (itself included); empty for an unknown id. */
export function complexOf(net: MetroNetwork, id: string): readonly MetroStation[] {
  const s = net.stationById.get(id);
  return s ? (net.complexes.get(s.complex) ?? [s]) : [];
}

/** The published (or estimated) walk to change from station `from` to station `to`; null when there is none for the pair. */
export function transferMinutes(net: MetroNetwork, from: string, to: string): MetroTransfer | null {
  return net.transfers.find(t => t.from === from && t.to === to) ?? null;
}

const TAIPEI_OFFSET_MS = 8 * 3600_000;
/** Before this hour, Taipei time belongs to the previous service day (trains run past midnight). */
const SERVICE_DAY_START_MIN = 240;

/**
 * Where `ms` falls in Taipei's service day: the day-of-week bit (`days` masks: bit 0 Monday ... bit 6 Sunday; bit 7 national holidays,
 * set only when the caller says it is one) and minutes after that day's midnight (past 1440 before 04:00).
 */
export function serviceTime(ms: number, holiday = false): { dayBit: number; minute: number } {
  const local = new Date(ms + TAIPEI_OFFSET_MS);
  let minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  let weekday = local.getUTCDay(); // 0 Sunday
  if (minute < SERVICE_DAY_START_MIN) {
    minute += 1440;
    weekday = (weekday + 6) % 7;
  }
  const monFirst = (weekday + 6) % 7; // 0 Monday
  return { dayBit: (1 << monFirst) | (holiday ? 1 << 7 : 0), minute };
}

/** Which of `masks` applies: a holiday's own table first, else the weekday's. */
function pick<T extends { days: number }>(list: readonly T[], dayBit: number): T[] {
  const hol = dayBit & 0x80;
  if (hol) {
    const h = list.filter(x => x.days & 0x80);
    if (h.length) return h;
  }
  return list.filter(x => x.days & dayBit & 0x7f);
}

/**
 * The headway range (minutes) of `pattern` at `ms`, or null outside its published windows (no regular service then, or none known).
 * `holiday`: the day is a national holiday (the app has no holiday calendar: callers pass false and a holiday plans as its weekday).
 */
export function headwayAt(net: MetroNetwork, pattern: string, ms: number, holiday = false): { min: number; max: number } | null {
  const { dayBit, minute } = serviceTime(ms, holiday);
  for (const h of pick(
    net.headways.filter(x => x.pattern === pattern),
    dayBit,
  ))
    for (const w of h.windows) if (minute >= w.start && minute < w.end) return { min: w.min, max: w.max };
  return null;
}

/** The first and last train from `station` towards `destination` on the service day of `ms`, or null when not known. */
export function firstLastAt(
  net: MetroNetwork,
  station: string,
  destination: string,
  ms: number,
  holiday = false,
): { first: number; last: number } | null {
  const { dayBit } = serviceTime(ms, holiday);
  const hit = pick(
    net.firstLast.filter(f => f.station === station && f.destination === destination),
    dayBit,
  )[0];
  return hit ? { first: hit.first, last: hit.last } : null;
}

/** `HH:MM` for minutes after midnight (1470 → `00:30`). */
export function formatServiceMinute(m: number): string {
  const t = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/**
 * Seconds on board `pattern` from `from` to `to`, or null when `to` is not after `from` on it: from the train's arrival at `from` (the
 * rider boards while it stands there, so its dwell counts; the first station has none) to its arrival at `to`. The journey planner
 * times a rail ride the same way (core/planner/network.ts).
 */
export function rideSeconds(p: MetroPattern, from: string, to: string): number | null {
  const a = p.stations.indexOf(from),
    b = p.stations.indexOf(to);
  if (a < 0 || b <= a) return null;
  let s = 0;
  for (let i = a; i < b; i++) s += p.runSeconds[i]! + (i > 0 ? p.dwellSeconds[i]! : 0);
  return s;
}

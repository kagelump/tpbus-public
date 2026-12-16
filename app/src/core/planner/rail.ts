// The MRT and light rail in the journey planner: the bundled network (core/metro.ts, public/geo/metro.json) joined to the bus network
// as more stops and patterns, so the one router plans bus, rail and both (no separate rail router). Static: rail times are always the
// timetable's, never a live countdown (no live train data).
//
// How a rail leg's time is made:
// - Walk to the station: to its nearest exit where the station lists exits (else its building), plus a street-to-platform allowance
//   (PLATFORM_S: 3 min where the line runs underground, 2 min elevated and light rail). The same allowance applies getting out.
// - Wait: half the headway at the time the rider reaches the platform. Where shorter services share the track (R-1 and R-2 between
//   大安 and 北投, BL-1 and BL-2), a service that only runs part of a longer one is boarded at their combined frequency, so a rider going
//   within the shared stretch waits for whichever train comes first. Before the first train the wait runs to it (up to
//   RAIL_MAX_FIRST_WAIT_S); after the last train towards that service's end there is no ride.
// - Ride: the pattern's running and dwell seconds.
// - Change of line: the published walking minutes (Taipei Metro's line-change table), or the build's estimate where none is published
//   (flagged). A change between two stations of different complexes is an ordinary walk, out through one station and in at the other.
// Pure: no DOM, no clock.
import type { MetroFirstLast, MetroHeadways, MetroNetwork, MetroPattern, MetroShape, MetroStation } from '../metro';
import type { WaitEstimate } from './timing';

/** Street to platform (and back), seconds, by line: underground heavy rail 3 min; elevated, light rail and at-grade 2 min. */
export const PLATFORM_S = { underground: 180, elevated: 120 } as const;
/** Lines that run underground, but for the stations in ABOVE_GROUND. */
const UNDERGROUND_LINES: ReadonlySet<string> = new Set(['BL', 'G', 'O', 'R']);
/** The Tamsui branch from 圓山 north (elevated and at grade), and 小碧潭. */
const ABOVE_GROUND = /^(R1[4-9]|R2\d|R22A|G03A)$/;
/** Underground stations of mostly elevated lines: the Airport MRT's city end and its two airport stations, the Brown line's airport
 *  section (松山機場 BR13, 大直 BR14; 中山國中 BR12 and 劍南路 BR15 either side are elevated) and the Circular line's 大坪林 (Y07). */
const UNDERGROUND_STATIONS: ReadonlySet<string> = new Set(['A1', 'A2', 'A3', 'A12', 'A13', 'BR13', 'BR14', 'Y07']);
/** The planner does not plan around a first train further off than this (as for buses). */
export const RAIL_MAX_FIRST_WAIT_S = 45 * 60;
/** Within this of the last train (from the planned platform time), a train's WHEN names it (末班 00:36), not a frequency. */
export const LAST_NEAR_MS = 30 * 60_000;
/** … and in amber, bold, within this. */
export const LAST_SOON_MS = 15 * 60_000;
/**
 * An all-rail option (allRail) stays beside one that uses a bus and has as many changes or more unless that one arrives this much sooner:
 * trains run to a timetable, while a bus's ride time is a straight-line estimate and its wait often a headway guess.
 */
export const RAIL_KEEP_S = 10 * 60;
/** The location id prefix of rail stations in the planner's network (bus stops have none). */
export const RAIL_PREFIX = 'metro:';

export interface RailStation {
  /** TDX StationID. */
  id: string;
  zh: string;
  en: string;
  /** Index of the station's complex (stations one changes lines between share it). */
  complex: number;
  platformS: number;
  /** Its complex's exits; `station`: the station TDX files the exit under. */
  exits: readonly { label: string; lat: number; lon: number; station?: string }[];
  lat: number;
  lon: number;
}

/** What the router needs of a rail pattern. */
export interface RailPatternInfo {
  patternId: string;
  line: string;
  colour: string;
  express: boolean;
  /** The pattern's station ids, position by position. */
  stations: readonly string[];
  /** Its own headway tables. */
  headways: readonly MetroHeadways[];
  /**
   * Per position: the other services a rider here can take instead (they run on over every remaining stop of this one), each with its
   * own headways and its own first/last trains from this station (towards its own end), so a sharer counts only while it runs here.
   */
  sharers: readonly (readonly RailService[])[];
  /** Per position: first/last trains from that station towards this pattern's end (a shared stretch: its own service's end). */
  firstLast: readonly (readonly MetroFirstLast[])[];
}

/** One service a rider can board at a position: its headway tables and its first/last trains from there. */
export interface RailService {
  headways: readonly MetroHeadways[];
  firstLast: readonly MetroFirstLast[];
}

/** The network's rail part: stations by stop index, and the line changes inside complexes. */
export interface RailNetworkInfo {
  /** Stop index → rail station index (−1: a bus stop). */
  stationOf: Int32Array;
  stations: RailStation[];
  /** Line changes, CSR by stop index: target stop, seconds, 1 where estimated, 1 where through fare gates. */
  changeAt: Int32Array;
  changeTo: Int32Array;
  changeS: Float32Array;
  changeEst: Uint8Array;
  changeGates: Uint8Array;
  /** Street-to-platform seconds by stop index (0 for bus stops). */
  platformS: Float32Array;
  /** Station id → index in `stations`. */
  stationIx: ReadonlyMap<string, number>;
  /** The track, by line, for drawing a ride (core/metro MetroShape). */
  shapes: ReadonlyMap<string, readonly MetroShape[]>;
  /** The farthest any exit lies from its station's building, metres: how much farther to look for a station by its exits. */
  maxExitOffsetM: number;
}

/** Lines whose colour is pale: their disc's letters are dark (MRT design §4: Y, O, LB; K too). */
const PALE_LINES: ReadonlySet<string> = new Set(['Y', 'O', 'LB', 'K']);
export const isPaleLine = (line: string): boolean => PALE_LINES.has(line);

/** An option whose every ride is a train (MRT or light rail), walks aside: the planner keeps one beside a bus option a little faster. */
export const allRail = (it: { legs: readonly { kind: string }[] }): boolean =>
  it.legs.some(l => l.kind === 'rail') && it.legs.every(l => l.kind !== 'bus');

/**
 * A ride's line on the map, [lon, lat]: along the track from station `stations[from]` to `stations[to]`, hop by hop; a hop no track
 * stretch holds is drawn station to station.
 */
export function railPath(rail: RailNetworkInfo, line: string, stations: readonly string[], from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  const push = (p: readonly [number, number]) => {
    const l = out[out.length - 1];
    if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push([p[0], p[1]]);
  };
  const at = (id: string): [number, number] | null => {
    const st = rail.stations[rail.stationIx.get(id) ?? -1];
    return st ? [st.lon, st.lat] : null;
  };
  for (let k = from; k < to; k++) {
    const a = stations[k]!,
      b = stations[k + 1]!;
    let done = false;
    for (const sh of rail.shapes.get(line) ?? []) {
      const i = sh.stations.indexOf(a),
        j = sh.stations.indexOf(b);
      if (i < 0 || j < 0) continue;
      const vi = sh.stationVertex[i]!,
        vj = sh.stationVertex[j]!;
      if (vi <= vj) for (let v = vi; v <= vj; v++) push(sh.coords[v]!);
      else for (let v = vi; v >= vj; v--) push(sh.coords[v]!);
      done = true;
      break;
    }
    if (!done) {
      const pa = at(a),
        pb = at(b);
      if (pa) push(pa);
      if (pb) push(pb);
    }
  }
  return out;
}

/** A station name as shown: no trailing 站 (but 車站 stays) and no trailing "Station". Same rule as the map's (core/metro-style). */
export const railShortName = (s: string): string => s.replace(/(?<!車)站$/, '').replace(/\s+Station$/i, '');

export const railStopId = (stationId: string): string => RAIL_PREFIX + stationId;
export const isRailRoute = (routeId: string): boolean => routeId.startsWith(RAIL_PREFIX);

/** Whether `q` serves every station of `p` from `pos` on, in order (it runs on over the rest of `p`). */
function coversRest(p: MetroPattern, pos: number, q: MetroPattern): boolean {
  let at = q.stations.indexOf(p.stations[pos]!);
  if (at < 0) return false;
  for (let i = pos + 1; i < p.stations.length; i++) {
    const j = q.stations.indexOf(p.stations[i]!, at + 1);
    if (j < 0) return false;
    at = j;
  }
  return true;
}

/** One service's headways and its first/last trains from `station` towards its own end. */
function serviceAt(net: MetroNetwork, q: MetroPattern, station: string): RailService {
  const end = q.stations.at(-1)!;
  return {
    headways: net.headways.filter(h => h.pattern === q.id),
    firstLast: net.firstLast.filter(f => f.station === station && f.destination === end),
  };
}

/**
 * The rail patterns' router info. `shared`: a trunk two branches run over before they part (see sharedStretches): the pattern is the
 * stretch, its own service is `shared.own` and the other branch boards there too.
 */
export function railPatternInfo(net: MetroNetwork, p: MetroPattern, shared?: { own: MetroPattern; other: MetroPattern }): RailPatternInfo {
  const ownService = shared?.own ?? p;
  const others = shared ? [] : net.patterns.filter(q => q !== p && q.line === p.line && !q.express);
  return {
    patternId: p.id,
    line: p.line,
    colour: net.lineById.get(p.line)?.colour ?? '',
    express: p.express,
    stations: p.stations,
    headways: net.headways.filter(h => h.pattern === ownService.id),
    // An express is not combined: a slower train would not keep its times.
    sharers: p.stations.map((st, pos) =>
      p.express || pos === p.stations.length - 1
        ? []
        : shared
          ? [serviceAt(net, shared.other, st)]
          : others.filter(q => coversRest(p, pos, q)).map(q => serviceAt(net, q, st)),
    ),
    firstLast: p.stations.map(st => serviceAt(net, ownService, st).firstLast),
  };
}

/**
 * Trunks two branches share before they part (中和新蘆線 南勢角 → 大橋頭, then 迴龍 or 蘆洲; 淡海輕軌 紅樹林 → 濱海沙崙, then 崁頂 or
 * 淡水漁人碼頭): a rider going within one takes either branch's train, at their combined frequency. Each is an extra pattern over the
 * trunk (`<a>+<b>`); where the branches meet the other way (towards a shared end) the sharers already combine them (coversRest).
 */
export function sharedStretches(net: MetroNetwork): { pattern: MetroPattern; own: MetroPattern; other: MetroPattern }[] {
  const out: { pattern: MetroPattern; own: MetroPattern; other: MetroPattern }[] = [];
  const list = net.patterns.filter(p => !p.express);
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const p = list[i]!,
        q = list[j]!;
      if (p.line !== q.line) continue;
      // The longest run of stations both call at consecutively, in the same order.
      let best = { a: 0, len: 0 };
      for (let a = 0; a < p.stations.length; a++) {
        const b = q.stations.indexOf(p.stations[a]!);
        if (b < 0) continue;
        let len = 1;
        while (a + len < p.stations.length && b + len < q.stations.length && p.stations[a + len] === q.stations[b + len]) len++;
        if (len > best.len) best = { a, len };
      }
      if (best.len < 2) continue;
      const end = best.a + best.len - 1;
      // Runs on to one's end: that one's sharers already hold the other.
      if (end === p.stations.length - 1 || q.stations.indexOf(p.stations[end]!) === q.stations.length - 1) continue;
      const stations = p.stations.slice(best.a, end + 1);
      out.push({
        pattern: {
          ...p,
          id: `${p.id}+${q.id}`,
          stations,
          runSeconds: p.runSeconds.slice(best.a, end),
          dwellSeconds: p.dwellSeconds.slice(best.a, end + 1),
        },
        own: p,
        other: q,
      });
    }
  return out;
}

export function stationPlatformS(s: MetroStation): number {
  const under = UNDERGROUND_STATIONS.has(s.id) || (s.lines.some(l => UNDERGROUND_LINES.has(l)) && !ABOVE_GROUND.test(s.id));
  return under ? PLATFORM_S.underground : PLATFORM_S.elevated;
}

/** An exit's label as signed at the station: `A1-E3` → `3`, `LB01-3` → `3`, `M8` stays; an unnumbered exit (`0`) none. */
export function railExitLabel(raw: string): string {
  const s = raw.replace(/^.*-E?/, '');
  return s === '0' ? '' : s;
}

const TAIPEI_OFFSET_S = 8 * 3600;
/** Before 04:00 Taipei time a moment belongs to the previous service day. */
const SERVICE_DAY_START_MIN = 240;

/** The service day's weekday bit (bit 0 Monday) and minutes after its midnight (past 1440 before 04:00). Holidays plan as weekdays. */
export function railServiceTime(ms: number): { dayBit: number; minute: number } {
  const local = Math.floor(ms / 1000) + TAIPEI_OFFSET_S;
  const days = Math.floor(local / 86400);
  let minute = Math.floor((local - days * 86400) / 60);
  let weekday = (days + 4) % 7; // 0 Sunday; 1970-01-01 was a Thursday
  if (minute < SERVICE_DAY_START_MIN) {
    minute += 1440;
    weekday = (weekday + 6) % 7;
  }
  return { dayBit: 1 << ((weekday + 6) % 7), minute };
}

const forDay = <T extends { days: number }>(list: readonly T[], dayBit: number): T | undefined => list.find(x => x.days & dayBit);

/** The headway window (minutes) of one service at a service-day minute; the nearest window when it runs but none covers the minute. */
function headwayOf(
  tables: readonly MetroHeadways[],
  dayBit: number,
  minute: number,
  nearest: boolean,
): { min: number; max: number } | null {
  const t = forDay(tables, dayBit);
  if (!t || !t.windows.length) return null;
  for (const w of t.windows) if (minute >= w.start && minute < w.end) return w;
  if (!nearest) return null;
  let best = t.windows[0]!,
    gap = Infinity;
  for (const w of t.windows) {
    const g = minute < w.start ? w.start - minute : minute - w.end;
    if (g < gap) {
      gap = g;
      best = w;
    }
  }
  return best;
}

/**
 * The rail wait: "if I reach position `pos` of this rail pattern's platform at `readyAt`, when does a train leave?" Always a timetable
 * estimate (`headway`), never live. Null: no train towards this service's end (after the last, or the first is too far off). Near the
 * end of service the wait never runs past the last train (`lastAt`).
 */
export function railWait(info: RailPatternInfo, pos: number, readyAt: number): WaitEstimate | null {
  if (pos >= info.stations.length - 1) return null;
  // The answer only changes by the minute: the router asks the same pattern, position and minute many times in one plan.
  const minuteAt = Math.floor(readyAt / 60_000) * 60_000;
  const key = (minuteAt / 60_000) * 256 + pos;
  const cache = (waitCache.get(info) ?? waitCache.set(info, new Map()).get(info))!;
  let w = cache.get(key);
  if (w === undefined) {
    if (cache.size > 4096) cache.clear();
    w = railWaitAt(info, pos, minuteAt);
    cache.set(key, w);
  }
  if (!w || w.lastAt === undefined) return w;
  // The last train leaves within its minute: take it as leaving half way through, and never plan a later one.
  const capS = Math.max(0, (w.lastAt + LAST_TRAIN_IN_MINUTE_MS - readyAt) / 1000);
  return w.waitS > capS ? { ...w, waitS: capS, ...(w.maxS !== undefined ? { maxS: Math.min(w.maxS, capS) } : {}) } : w;
}

/** Where in its minute a last train is taken to leave (timetable minutes are whole). */
const LAST_TRAIN_IN_MINUTE_MS = 30_000;

const waitCache = new WeakMap<RailPatternInfo, Map<number, WaitEstimate | null>>();

/** One boardable service now: running (with its headway), not yet started (its first train), or done for the day. */
type ServiceNow =
  | { state: 'running'; headway: { min: number; max: number } | null; last?: number }
  | { state: 'before'; first: number }
  | { state: 'done' };

function serviceNow(s: RailService, dayBit: number, minute: number): ServiceNow {
  const fl = forDay(s.firstLast, dayBit);
  if (fl) {
    if (minute > fl.last) return { state: 'done' };
    if (minute < fl.first) return { state: 'before', first: fl.first };
    return { state: 'running', headway: headwayOf(s.headways, dayBit, minute, true), last: fl.last };
  }
  // No first/last for this station: it runs where a headway window covers now.
  const h = headwayOf(s.headways, dayBit, minute, false);
  return h ? { state: 'running', headway: h } : { state: 'done' };
}

function railWaitAt(info: RailPatternInfo, pos: number, minuteAt: number): WaitEstimate | null {
  const { dayBit, minute } = railServiceTime(minuteAt);
  const ownService: RailService = { headways: info.headways, firstLast: info.firstLast[pos] ?? [] };
  const services = [ownService, ...(info.sharers[pos] ?? [])].map(s => serviceNow(s, dayBit, minute));
  // Trains per minute over every service running here now (a sharer counts only while it runs at this station).
  let rate = 0,
    maxS = Infinity,
    last = -Infinity,
    lastKnown = true;
  for (const s of services) {
    if (s.state !== 'running' || !s.headway) continue;
    rate += 2 / (s.headway.min + s.headway.max);
    // The longest wait: the shortest of the running services' longest gaps (another train may come sooner, never later).
    maxS = Math.min(maxS, s.headway.max * 60);
    if (s.last === undefined) lastKnown = false;
    else last = Math.max(last, s.last);
  }
  if (rate > 0) {
    const headwayS = 60 / rate;
    return {
      waitS: headwayS / 2,
      maxS,
      headwayS,
      source: 'headway',
      ...(lastKnown && last > -Infinity ? { lastAt: minuteAt + (last - minute) * 60_000 } : {}),
    };
  }
  // Nothing running: wait for the first train that comes (a service not yet started, or tomorrow's own first after today's last).
  let firstWaitS = Infinity;
  for (const s of services) if (s.state === 'before') firstWaitS = Math.min(firstWaitS, (s.first - minute) * 60);
  if (services[0]!.state === 'done') {
    const next = forDay(ownService.firstLast, nextDayBit(dayBit));
    if (next) firstWaitS = Math.min(firstWaitS, (next.first + 1440 - minute) * 60);
  }
  if (firstWaitS > RAIL_MAX_FIRST_WAIT_S) return null;
  return { waitS: firstWaitS, source: 'headway' };
}

const nextDayBit = (bit: number): number => (bit === 1 << 6 ? 1 : bit << 1);

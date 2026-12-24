// The day's published departures for the journey planner. Most city routes publish no headway, and a guessed one puts a bus that runs
// three times a day in front of one that runs every half hour. But nearly all of them (about 98% of route directions, December 2026)
// list their departures in the cities' timetable feeds (core/timetable.ts, as the route sheet's "Today's timetable" reads them), so the
// planner waits for the next one listed.
//
// The feeds give the time a branch leaves its first stop, and no direction. Many routes list the two ways as two branches, so a branch
// runs one direction where its name says so outright (去程/返程), its first and last departures are the ones the route publishes for that
// direction alone, or its name tells by a place (往 one, or the stop it leaves from: `byName`). Otherwise the bus goes out and comes back on the same departure:
// the return passes a stop after the whole way out. The time at a later stop is the departure plus the planner's ride time to it, an
// estimate. Pure: the caller loads the feeds.
import type { Direction, Route, StaticIndex } from '../types';
import { branchNumberOf, minutesOf, type CityDay, type ServiceDay, type TimetableItem } from '../timetable';
import type { Pattern, TransitNetwork } from './network';

/** One service day's published departures of a route direction. */
export interface Departures {
  /** Epoch ms of the service day's Taipei midnight. */
  dayAt: number;
  /** Minutes after it that a bus leaves the first position (whole minutes plus the way out, for a return), ascending. */
  leave: Float64Array;
  /** Of each, the minutes of the way out it includes (0 for a bus that starts here). */
  outMin: Float64Array;
  /** Stretches of the day given as a frequency instead, on the same clock. */
  windows: { start: number; end: number; min: number; max: number }[];
  /** All of them are listed for the date itself, none by its weekday: they hold on a public holiday too. */
  forDate?: true;
}

/** Listed times before this (04:00) are the end of the day's service, not its start. */
export const NIGHT_END_MIN = 4 * 60;
const night = (min: number) => (min < NIGHT_END_MIN ? min + 24 * 60 : min);

type City = 'tpe' | 'ntpc';
export type CityDays = Partial<Record<City, CityDay>>;

const startOf = (i: TimetableItem) => night(minutesOf(i.kind === 'departure' ? i.time : i.start));
function endOf(i: TimetableItem): number {
  if (i.kind === 'departure') return startOf(i);
  const end = night(minutesOf(i.end));
  return end < startOf(i) ? end + 24 * 60 : end;
}
const sameTimes = (a: readonly TimetableItem[], b: readonly TimetableItem[]) =>
  a.length === b.length && a.every((x, i) => startOf(x) === startOf(b[i]!));
const clock = (s: string | null | undefined) => (s ? night(minutesOf(s)) : null);

/** Which direction a branch's first and last departures are the published ones of; null where they fit both alike, or neither. */
function byClock(items: readonly TimetableItem[], route: Route, weekend: boolean): Direction | null {
  const first = Math.min(...items.map(startOf));
  const last = Math.max(...items.map(endOf));
  const score = (d: Direction) => {
    const s = route.service?.[d];
    if (!s) return 0;
    const f = clock(weekend ? (s.holidayFirst ?? s.first) : s.first);
    const l = clock(weekend ? (s.holidayLast ?? s.last) : s.last);
    return (f === first ? 1 : 0) + (l === last ? 1 : 0);
  };
  const [go, back] = [score(0), score(1)];
  return go === back ? null : go > back ? 0 : 1;
}

/** A place's name as branch names shorten it: 捷運市政府站 → 市政府 (內科19(捷市政府-內科)). */
const place = (s: string | undefined) => (s ?? '').replace(/捷運|車站|站$|^捷|總站/g, '');
const same = (a: string, b: string) => a.length > 1 && b.length > 1 && (a.includes(b) || b.includes(a));

/** A branch named for how its route differs (791延福隆, 847繞, 棕5經指南), not for a stop it leaves from. */
const VARIANT = /^\s*[延繞經不未平假]/;

/** The direction a branch's name states outright; 往返 and 來回 are the round trip. */
function stated(name: string | undefined): Direction | null {
  const n = (name ?? '').replace(/往返|來回/g, '');
  return /返/.test(n) ? 1 : /去/.test(n) ? 0 : null;
}

/** Which direction a branch's name (GetRoute `pathAttributeName`) says by its places or time of day; null where it says none. */
function byName(name: string | undefined, route: Route, firstStop: (d: Direction) => string | undefined): Direction | null {
  if (!name || /往返|來回/.test(name)) return null;
  if (/[(（]下午[)）]/.test(name)) return 1;
  if (/[(（]上午[)）]/.test(name)) return 0;
  const starts = [place(route.departure), place(firstStop(0))];
  const ends = [place(route.destination), place(firstStop(1))];
  const at = (x: string): Direction | null => {
    const [s, e] = [starts.some(y => same(x, y)), ends.some(y => same(x, y))];
    return s === e ? null : s ? 0 : 1;
  };
  const flip = (d: Direction | null): Direction | null => (d === null ? null : d === 0 ? 1 : 0);
  const span = /[(（](.+)-(.+)[)）]$/.exec(name);
  if (span) return at(place(span[1])) ?? flip(at(place(span[2])));
  const to = /往([^()（）]+)[)）]?$/.exec(name);
  if (to) return flip(at(place(to[1])));
  // New Taipei names a one-way branch for the stop it leaves from (F137三芝國中).
  const tag = name.replace(route.name, '');
  return tag === name || VARIANT.test(tag) ? null : at(place(tag));
}

/** Buses for dogs and their people, a few a day: not a trip to plan for everyone. */
const PET_BUS = /狗狗|寵物/;

/** The network with the day's published departures on every bus route direction that has them. Shares everything but the patterns. */
export function withDepartures(
  net: TransitNetwork,
  index: Pick<StaticIndex, 'routes' | 'routeIdByPath' | 'sequences'>,
  days: CityDays,
  day: ServiceDay,
): TransitNetwork {
  const dayAt = Date.parse(`${day.date}T00:00:00+08:00`);
  const weekend = day.weekday === 1 || day.weekday === 7;
  const branches = new Map<string, { items: TimetableItem[]; dir: Direction | null; forDate: boolean }[]>();
  for (const [path, routeId] of Object.entries(index.routeIdByPath ?? {})) {
    const n = branchNumberOf(path);
    const route = index.routes[routeId];
    const listed = n === null ? undefined : days[path.slice(0, path.indexOf(':')) as City]?.get(n);
    const items = listed?.flatMap(d => d.items);
    const name = route?.servicePaths?.labels?.[path]?.zh;
    if (!items?.length || !route || (name && PET_BUS.test(name))) continue;
    const list = branches.get(routeId) ?? [];
    branches.set(routeId, list);
    const firstStop = (d: Direction) => index.sequences[`${routeId}:${d}`]?.[0]?.name;
    list.push({
      items,
      dir: stated(name) ?? byClock(items, route, weekend) ?? byName(name, route, firstStop),
      forDate: listed!.every(d => d.source !== 'weekly'),
    });
  }
  const outS = new Map<string, number>();
  for (const p of net.patterns) if (!p.rail && p.direction === 0) outS.set(p.routeId, p.at[p.at.length - 1] ?? 0);
  const patterns = net.patterns.map((p): Pattern => {
    const list = p.rail ? undefined : branches.get(p.routeId);
    if (!list) return p;
    const leave: { at: number; out: number }[] = [];
    const windows: Departures['windows'] = [];
    let forDate = true;
    for (const b of list) {
      if (b.dir !== null && b.dir !== p.direction) continue;
      // Some routes list the round trip and its two halves: the halves say when the bus really leaves each end.
      if (b.dir === null && list.some(o => o.dir !== null && sameTimes(o.items, b.items))) continue;
      forDate &&= b.forDate;
      const before = b.dir === null && p.direction === 1 ? (outS.get(p.routeId) ?? 0) / 60 : 0;
      for (const i of b.items) {
        if (i.kind === 'departure') leave.push({ at: startOf(i) + before, out: before });
        else windows.push({ start: startOf(i) + before, end: endOf(i) + before, min: i.min, max: i.max });
      }
    }
    if (!leave.length && !windows.length) return p;
    leave.sort((a, b) => a.at - b.at);
    // The same departure listed under two branches is one bus.
    const each = leave.filter((x, i) => i === 0 || x.at !== leave[i - 1]!.at);
    return {
      ...p,
      departures: {
        dayAt,
        leave: Float64Array.from(each, x => x.at),
        outMin: Float64Array.from(each, x => x.out),
        windows,
        ...(forDate ? { forDate } : {}),
      },
    };
  });
  return { ...net, patterns };
}

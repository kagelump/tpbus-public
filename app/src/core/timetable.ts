// Scheduled departures for a route's branches, from the cities' published timetables (route detail's "Today's timetable").
//
// The sources, all on the cities' blob containers (measured 2026-12-13; numbers in the PR that added this file):
// - GetTimeTable (Taipei and New Taipei): fixed departures, one row per branch (`PathAttributeId`, GetRoute `pathAttributeId`), service
//   day and time. `DepartureTime` is "HHmm" Taipei time: when the bus leaves the branch's first stop. No direction and no other stop.
// - GetSemiTimeTable (both cities): frequency windows: `StartTime`–`EndTime` with a headway range (`LongHeadway`, `LowHeadway`, in
//   minutes, either order).
// - `DateType` "0" rows are weekly: `DateValue` 1–7 is Sunday–Saturday (Taipei 紅3 runs Saturdays only and is listed under 7; 通勤26
//   runs Wednesdays only and is listed under 4). `DateType` "1" rows are one date, `DateValue` "YYYYMMDD"; a branch with rows for
//   today's date uses those rows instead of its weekly ones. No row speaks of a public holiday on a weekday: it runs Saturday's (core/holidays).
// - GetSpecTimeTable (Taipei only, TDX-shaped JSON): 業者機動預排班表, the operator's concrete plan for the next few dates, per branch
//   (`subRouteID` = `pathAttributeId`) with its first stop's name and time. Where it lists a branch for today it replaces that branch's
//   fixed and frequency rows (it is the same day's service written out departure by departure).
//
// Times are Taipei wall-clock times. Nothing here is a live estimate, and none of it may stand in for one.
import type { Id, RouteServicePaths } from './types';
import { isPublicHoliday } from './holidays';
import { nameFor, type Lang } from './i18n';

/** "HH:MM" in Taipei time. */
export type ClockTime = string;
export interface TimetableDeparture {
  kind: 'departure';
  time: ClockTime;
  /** The source marks it as the day's last bus. */
  last: boolean;
}
export interface TimetableWindow {
  kind: 'window';
  start: ClockTime;
  end: ClockTime;
  /** Headway range in minutes, `min <= max`. */
  min: number;
  max: number;
}
export type TimetableItem = TimetableDeparture | TimetableWindow;
/** One branch's service on one day, in time order. */
export interface BranchDay {
  source: 'weekly' | 'date' | 'operator-plan';
  items: TimetableItem[];
  /** The first stop the operator plan names (GetSpecTimeTable); the weekly tables name none. */
  firstStop?: { zh: string; en: string | null };
}
/** A city's timetables for one service day, keyed by branch number (`pathAttributeId`). */
export type CityDay = Map<number, BranchDay[]>;

/** The Taipei service day of `now`: its date and weekday (1 = Sunday … 7 = Saturday, as the feeds number them). */
export interface ServiceDay {
  /** "YYYY-MM-DD" */
  date: string;
  /** "YYYYMMDD", as `DateType` "1" rows write it. */
  compact: string;
  weekday: number;
  /** The weekday whose weekly rows run: Saturday's on a public holiday (core/holidays). */
  runsAs: number;
}
const TAIPEI_OFFSET_MS = 8 * 3600_000;
export function taipeiServiceDay(now: number): ServiceDay {
  const t = new Date(now + TAIPEI_OFFSET_MS);
  const y = t.getUTCFullYear(),
    m = String(t.getUTCMonth() + 1).padStart(2, '0'),
    d = String(t.getUTCDate()).padStart(2, '0');
  const weekday = t.getUTCDay() + 1;
  return {
    date: `${y}-${m}-${d}`,
    compact: `${y}${m}${d}`,
    weekday,
    runsAs: isPublicHoliday(Math.floor(t.getTime() / 86_400_000)) ? 7 : weekday,
  };
}
/** Minutes since Taipei midnight. */
export const taipeiMinutes = (now: number): number => Math.floor(((now + TAIPEI_OFFSET_MS) % 86_400_000) / 60_000);
export const minutesOf = (t: ClockTime): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** "0610", "06:10", "6:10" → "06:10"; anything else null. */
export function clockOf(raw: unknown): ClockTime | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,2}):?(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]),
    min = Number(m[2]);
  return h > 23 || min > 59 ? null : `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}
const branchNo = (raw: unknown): number | null => {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export interface RawFixedRow {
  PathAttributeId?: unknown;
  DateType?: unknown;
  DateValue?: unknown;
  DepartureTime?: unknown;
  IsLastBus?: unknown;
}
export interface RawWindowRow {
  PathAttributeId?: unknown;
  DateType?: unknown;
  DateValue?: unknown;
  StartTime?: unknown;
  EndTime?: unknown;
  LongHeadway?: unknown;
  LowHeadway?: unknown;
}
/** Which of the weekly/one-date rules a row matches today, or null when it is for another day. */
function rowDay(row: { DateType?: unknown; DateValue?: unknown }, day: ServiceDay): 'weekly' | 'date' | null {
  const type = String(row.DateType ?? '').trim(),
    value = String(row.DateValue ?? '').trim();
  if (type === '0') return value === String(day.runsAs) ? 'weekly' : null;
  if (type === '1') return value === day.compact ? 'date' : null;
  return null;
}
const byTime = (a: TimetableItem, b: TimetableItem): number =>
  minutesOf(a.kind === 'departure' ? a.time : a.start) - minutesOf(b.kind === 'departure' ? b.time : b.start) ||
  (a.kind === b.kind ? 0 : a.kind === 'window' ? -1 : 1);

/**
 * Today's rows of a city's fixed and frequency timetables, per branch. A branch with one-date rows for today keeps only those
 * (from both tables); otherwise its weekly rows for the weekday that runs today (`runsAs`). Rows that do not parse are dropped, never guessed.
 */
export function parseCityDay(fixed: readonly RawFixedRow[], windows: readonly RawWindowRow[], day: ServiceDay): CityDay {
  const acc = new Map<number, { weekly: TimetableItem[]; date: TimetableItem[] }>();
  const slot = (n: number) => {
    let s = acc.get(n);
    if (!s) acc.set(n, (s = { weekly: [], date: [] }));
    return s;
  };
  for (const r of fixed) {
    const which = rowDay(r, day);
    const n = branchNo(r.PathAttributeId);
    const time = clockOf(r.DepartureTime);
    if (!which || n === null || !time) continue;
    slot(n)[which].push({ kind: 'departure', time, last: String(r.IsLastBus ?? '').trim() === '1' });
  }
  for (const r of windows) {
    const which = rowDay(r, day);
    const n = branchNo(r.PathAttributeId);
    const start = clockOf(r.StartTime),
      end = clockOf(r.EndTime);
    const a = Number(r.LongHeadway),
      b = Number(r.LowHeadway);
    if (!which || n === null || !start || !end || minutesOf(end) <= minutesOf(start)) continue;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0 || a > 180 || b > 180) continue;
    slot(n)[which].push({ kind: 'window', start, end, min: Math.min(a, b), max: Math.max(a, b) });
  }
  const out: CityDay = new Map();
  for (const [n, s] of acc) {
    const source = s.date.length ? 'date' : 'weekly';
    const items = dedupe((source === 'date' ? s.date : s.weekly).sort(byTime));
    if (items.length) out.set(n, [{ source, items }]);
  }
  return out;
}
function dedupe(items: TimetableItem[]): TimetableItem[] {
  const seen = new Set<string>();
  return items.filter(i => {
    const k = i.kind === 'departure' ? `d${i.time}` : `w${i.start}${i.end}${i.min}-${i.max}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** GetSpecTimeTable's shape, as far as it is read. */
export interface RawOperatorPlan {
  specificTimeTables?: {
    specificTimeTable?: {
      subRouteID?: unknown;
      timeTables?: {
        timeTable?: {
          stopTimes?: { stopTime?: { stopSequence?: unknown; stopName?: { zhTw?: unknown; en?: unknown }; departureTime?: unknown }[] };
          specialDays?: { specialDay?: { dates?: { date?: unknown[] }; serviceStatus?: unknown }[] };
        }[];
      };
    }[];
  };
}
/**
 * Lays the operator's plan for today (Taipei's GetSpecTimeTable) over `city`: each branch it lists today is replaced by the plan's
 * departures, one group per first stop. Only service-status "1" (runs) days count; a plan entry for another date is ignored.
 */
export function applyOperatorPlan(city: CityDay, plan: RawOperatorPlan | null | undefined, day: ServiceDay): CityDay {
  const groups = new Map<number, Map<string, BranchDay>>();
  for (const entry of plan?.specificTimeTables?.specificTimeTable ?? []) {
    const n = branchNo(entry?.subRouteID);
    if (n === null) continue;
    for (const t of entry.timeTables?.timeTable ?? []) {
      const today = (t?.specialDays?.specialDay ?? []).some(
        s => String(s?.serviceStatus ?? '').trim() === '1' && (s.dates?.date ?? []).some(d => d === day.date),
      );
      if (!today) continue;
      const first = (t.stopTimes?.stopTime ?? []).find(s => Number(s?.stopSequence) === 1);
      const time = clockOf(first?.departureTime);
      const zh = typeof first?.stopName?.zhTw === 'string' ? first.stopName.zhTw.trim() : '';
      if (!time || !zh) continue;
      const en = typeof first?.stopName?.en === 'string' && first.stopName.en.trim() ? first.stopName.en.trim() : null;
      const byStop = groups.get(n) ?? new Map<string, BranchDay>();
      groups.set(n, byStop);
      let g = byStop.get(zh);
      if (!g) byStop.set(zh, (g = { source: 'operator-plan', items: [], firstStop: { zh, en } }));
      g.items.push({ kind: 'departure', time, last: false });
    }
  }
  if (!groups.size) return city;
  const out: CityDay = new Map(city);
  for (const [n, byStop] of groups)
    out.set(
      n,
      // The plan carries no last-bus flag, and it can move trips between branches, so no departure is marked as the last one.
      [...byStop.values()].map(g => ({ ...g, items: dedupe(g.items.sort(byTime)) })),
    );
  return out;
}

/** A branch of the route as the timetable section lists it. */
export interface TimetableBranch {
  /** `tpe:P11011` / `ntpc:P158998`, as `StaticIndex.routeIdByPath` keys it. */
  key: Id;
  label: string | null;
}
export interface BranchTimetable extends TimetableBranch {
  days: BranchDay[];
}
/**
 * The route's branches with their official service names (GetRoute `pathAttributeName`), named only when the route has several.
 * English names are often the route's own name for every branch: a tie falls back to the Chinese name (as RideServiceLabel says).
 */
export function timetableBranches(paths: readonly Id[], servicePaths: RouteServicePaths | undefined, lang: Lang): TimetableBranch[] {
  const labels = servicePaths?.labels ?? {};
  const enCount = new Map<string, number>();
  for (const k of paths) {
    const en = labels[k]?.en.trim();
    if (en) enCount.set(en, (enCount.get(en) ?? 0) + 1);
  }
  return paths.map(key => {
    const l = labels[key];
    const en = l?.en.trim() && enCount.get(l.en.trim()) === 1 ? l.en.trim() : null;
    return { key, label: paths.length > 1 && l?.zh ? nameFor(lang, l.zh, en) : null };
  });
}
/** The branch number of a `<city>:P<n>` key, or null. */
export const branchNumberOf = (key: Id): number | null => {
  const m = /^(?:tpe|ntpc):P(\d+)$/.exec(key);
  return m ? Number(m[1]) : null;
};
/** The route's branches that have service today, in the route's branch order; branches the source has nothing for are left out. */
export function routeTimetable(branches: readonly TimetableBranch[], city: CityDay): BranchTimetable[] {
  const out: BranchTimetable[] = [];
  for (const b of branches) {
    const n = branchNumberOf(b.key);
    const days = n === null ? undefined : city.get(n);
    if (days?.length) out.push({ ...b, days });
  }
  return out;
}

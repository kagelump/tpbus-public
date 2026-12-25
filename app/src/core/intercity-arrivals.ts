// Intercity arrivals at a set of boarding locations: the live Keelung eBus row where it is usable (tier `mid`), else the timetable,
// labelled (tier `scheduled`), with the reason it is shown. One row per route direction and stop, as for the city feeds. The rules:
// - a countdown on a fresh or aging direction is the time;
// - "not departed" with a scheduled time ("14:50") is that scheduled time; without one, the timetable's next trip (else 未發車);
// - service over / not today are statuses from the live feed;
// - by the timetable alone, the day's last bus stays for a while past its time: it may be late (core/last-bus LAST_LATE_MS);
// - a stale, failed or missing direction shows the timetable, and says why (`fallback`); so does one still on its first download.
// Pure.
import type { Arrival, ArrivalScope, ArrivalStatus, Direction, Id, RouteVisit, ScheduleFallback, StaticIndex } from './types';
import { isScheduledId, patternKey } from './intercity';
import { clockTimeNear, departuresAt, scheduledAt, taipeiDay } from './intercity-schedule';
import {
  dayOver,
  hoursAt,
  lastBusOf,
  lastListedAt,
  lastMayCome,
  latestBy,
  LEFT_MS,
  NIGHT_GAP_MS,
  STOP_RIDE_MS,
  taipeiDayNumber,
  type Departure,
  type StopSays,
} from './last-bus';
import { freshness } from './status';

/** Which sources a direction may use: both (`auto`), only the live feed, or only the timetable. A dev build can force one. */
export type IntercityMode = 'auto' | 'live' | 'schedule';

/** A live row mapped onto a pattern's stop, with the clock of its direction. */
export interface IntercityLiveRow {
  code: number | null;
  info: string;
  plate: string | null;
  /** The direction's change clock (core/kl-snapshots KlSnapshot.clock). */
  clock: number | null;
  /** The live site it came from (core/intercity LiveFeed); absent for Keelung eBus. */
  feed?: string;
}

/**
 * Keelung eBus countdowns for the Taipei–Keelung intercity routes (`kl:`) run long: scored against GPS arrivals of the same buses
 * (12-12 to 12-16, five days, about 500,000 rows), the bus came a median 92 s before the countdown said, at every horizon, on weekdays and
 * weekends alike; operator arrival events (TDX A2) gave +99 s. Subtracting a constant, fitted on other days and tested on a held-out
 * one, cut the mean error from 159 s to 131 s and raised the share within a minute from 24% to 41%; a different offset per horizon did
 * no better. So a `kl:` countdown from Keelung eBus is shown this much sooner (never below 0). Other feeds and Keelung's city routes
 * were not measured and are left as they are. The tier stays `mid`: still a relayed feed, not yet as good as Taipei's.
 */
export const KL_ETA_LEAD_S = 90;
const leadFor = (routeId: string, r: IntercityLiveRow): number => (!r.feed && routeId.startsWith('kl:') ? KL_ETA_LEAD_S : 0);
/** The live state of one pattern: its rows by sequence index (several paths can serve one pattern), or why there are none. */
export type IntercityLive =
  | { state: 'ok'; rows: (IntercityLiveRow | undefined)[][] }
  /** The last download failed and nothing usable is held. */
  | { state: 'failed' }
  /** This platform cannot reach the live feed (a web build). */
  | { state: 'unavailable' }
  /** The first download is still on its way: the timetable (or "loading") stands in, marked as loading. */
  | { state: 'loading' }
  /** The pattern has no live feed (timetable only). */
  | { state: 'none' };

/** The visits at these locations (or down the scoped pattern) that are intercity, with the next visit for the "next stop" line. */
function intercityVisits(idx: StaticIndex, locationIds: readonly Id[], scope?: ArrivalScope) {
  const out: { v: RouteVisit; lid: Id; next: RouteVisit | undefined }[] = [];
  const ids = new Set(locationIds);
  if (scope) {
    if (!isScheduledId(scope.routeId)) return out;
    const seq = idx.sequences[patternKey(scope.routeId, scope.direction)] ?? [];
    seq.forEach((v, i) => ids.has(v.locationId) && out.push({ v, lid: v.locationId, next: seq[i + 1] }));
    return out;
  }
  for (const lid of locationIds)
    for (const v of idx.visitsByLocation[lid] ?? []) {
      if (!isScheduledId(v.routeId)) continue;
      const seq = idx.sequences[patternKey(v.routeId, v.direction)] ?? [];
      out.push({ v, lid, next: seq[seq.findIndex(x => x.stopId === v.stopId) + 1] });
    }
  return out;
}

/**
 * A Keelung eBus "not departed" row's own scheduled time ("07:05"), while it can still be the next departure. The site keeps showing
 * a trip's time after it has gone (seen at a first stop more than an hour on, with that trip's bus already counting down at the next
 * stop), and polling never moves it on, so a time more than PAST_CLOCK_MS gone is no departure: the row reads as "not departed", and
 * the timetable's next trip stands in. Until then the gone time stays (core/status reads it 更新中 after 2 min): a coach leaving its
 * first stop a few minutes late is common (the 2026-12-10 fit: 2–5 min on 1813D1, a few at 10), and showing the next trip instead
 * would tell a rider at the kerb that the bus in front of them is not coming.
 */
export const PAST_CLOCK_MS = 10 * 60_000;
function liveClockAt(r: IntercityLiveRow, now: number): number | null {
  if (r.code !== -1) return null;
  const at = clockTimeNear(r.info, now);
  return at !== null && at >= now - PAST_CLOCK_MS ? at : null;
}

/**
 * On a public holiday Keelung eBus lists the weekday's departures: on 2026-12-25 it gave 22 for 1813's first stop by 10:05, where 11 buses
 * left, by the weekend timetable. So where the timetable says what a holiday runs, a row's own time is dropped and the timetable's next
 * trip stands in; countdowns are of real buses and stay.
 */
const withoutListed = (rows: (IntercityLiveRow | undefined)[][], now: number): (IntercityLiveRow | undefined)[][] =>
  rows.map(at => at?.map(r => (r?.code === -1 && !r.feed && ofHoliday(clockTimeNear(r.info, now)) ? { ...r, info: '' } : r)));
/** Before 04:00 it is still the service of the day before. */
const ofHoliday = (at: number | null): boolean => at !== null && taipeiDay(at - 4 * 3600_000).holiday;

/**
 * The best live row at one stop among the paths serving it: the soonest countdown, else a scheduled time still to come, else a status;
 * a row from a fresh or aging path before one from a stale path, so a stale path never hides a live time.
 */
function bestRow(rows: (IntercityLiveRow | undefined)[], now: number): IntercityLiveRow | undefined {
  const usable = (r: IntercityLiveRow) => ['fresh', 'aging'].includes(freshness(r.clock, now));
  const all = rows.filter((r): r is IntercityLiveRow => !!r);
  const present = all.some(usable) ? all.filter(usable) : all;
  const counting = present.filter(r => r.code !== null && r.code >= 0).sort((a, b) => a.code! - b.code!);
  if (counting.length) return counting[0];
  const rank = (r: IntercityLiveRow) =>
    r.code === -1 ? (liveClockAt(r, now) !== null ? 0 : 1) : r.code === -4 ? 2 : r.code === -3 ? 3 : 4;
  return present.sort((a, b) => rank(a) - rank(b))[0];
}

/** What a stop's live rows say of the next bus there (core/last-bus). Taichung's with neither a bus nor a time says nothing. */
function liveSays(rows: (IntercityLiveRow | undefined)[] | undefined, now: number): StopSays {
  const r = bestRow(rows ?? [], now);
  if (!r || r.code === null || !['fresh', 'aging'].includes(freshness(r.clock, now))) return 'unknown';
  if (r.code >= 0) return r.code;
  if (r.code === -1) return r.feed === 'tc' && liveClockAt(r, now) === null ? 'unknown' : 'coming';
  return r.code === -3 ? 'none' : 'unknown';
}

/** Taichung's stop with neither a bus coming nor a time: the listed time is over, or the site never times this stop. */
const isBlank = (rows: (IntercityLiveRow | undefined)[] | undefined, now: number): boolean => {
  const r = bestRow(rows ?? [], now);
  return !!r && r.feed === 'tc' && r.code === -1 && liveClockAt(r, now) === null;
};

/** A listed time this much further off than the ride to it says nothing of the stops before it. */
const LISTED_SLACK_MS = 2 * 60_000;
/**
 * The first stop after `i` with something to say has a listed time about to come, so a blank stop `i` has just lost its own. Further off,
 * the bus has yet to reach `i`, which the site then never times.
 */
const listedNext = (rows: (IntercityLiveRow | undefined)[][], i: number, now: number): boolean => {
  let k = i + 1;
  while (k < rows.length && isBlank(rows[k], now)) k++;
  const r = bestRow(rows[k] ?? [], now);
  const at = r ? liveClockAt(r, now) : null;
  return at !== null && at - now <= (k - i) * STOP_RIDE_MS + LISTED_SLACK_MS;
};

const LIVE_STATUS: Record<number, ArrivalStatus> = { [-1]: 'not_departed', [-2]: 'skipped', [-3]: 'last_bus_gone', [-4]: 'not_in_service' };

/**
 * The intercity arrivals at `locationIds` (or down `scope`), at `now`. `live(key)` gives each pattern's live state; `mode` restricts the
 * sources (a dev build's switch); `provider` prefixes each row's key.
 */
export function intercityArrivals(
  idx: StaticIndex,
  locationIds: readonly Id[],
  live: (key: string) => IntercityLive,
  now: number,
  o: { mode?: IntercityMode; provider?: string; scope?: ArrivalScope } = {},
): Arrival[] {
  const mode = o.mode ?? 'auto',
    provider = o.provider ?? 'kl';
  const out: Arrival[] = [];
  // The live last bus of each pattern, once its published departures from the first stop, and its published hours, are over: with neither
  // published there is no telling.
  const lastBuses = new Map<string, ReturnType<typeof lastBusOf>>();
  /** What is published of a pattern's departures from its first stop: by its timetable, and by its hours (empty: they cannot be read). */
  const publishedOf = new Map<string, Departure[][]>();
  const published = (key: string, v: RouteVisit): Departure[][] => {
    const known = publishedOf.get(key);
    if (known) return known;
    const tt = idx.intercity?.timetable[key],
      listed = tt ? departuresAt(tt, 0, now) : [],
      service = idx.routes[v.routeId]?.service?.[v.direction];
    const hours = !!(service?.first || service?.last || service?.holidayFirst || service?.holidayLast);
    const all = [...(listed.length ? [listed] : []), ...(hours ? [hoursAt(service, now) ?? []] : [])];
    publishedOf.set(key, all);
    return all;
  };
  /** The day's last published departure is `ago` gone. */
  const ended = (all: Departure[][], ago = 0) => all.length > 0 && all.every(d => dayOver(d, now - ago, now));
  const lastLive = (key: string, v: RouteVisit, rows: (IntercityLiveRow | undefined)[][]) => {
    let last = lastBuses.get(key);
    if (!last)
      lastBuses.set(
        key,
        (last = lastBusOf(ended(published(key, v), LEFT_MS), idx.sequences[key]?.length ?? 0, j => liveSays(rows[j], now))),
      );
    return last;
  };
  /** By pattern, for each stop: the first one after it without the mark. */
  const unmarked = new Map<string, number[]>();
  /**
   * What Taichung's mark for a stop that the last bus has passed is worth at stop `i`. `no`: buses run, or the morning's first is near
   * (when the marks go is not known). `gone`: the last departure is well past, and the site has that bus to show for it: the next stop
   * without the mark has a bus coming, or there is none. `late`: not so, for a bus the site has lost leaves its next stops marked too.
   * A single stop with nothing to say before one that has a bus coming is a stop the site never times, with the bus at it.
   */
  const markSays = (key: string, v: RouteVisit, rows: (IntercityLiveRow | undefined)[][]): 'no' | 'gone' | 'late' => {
    const all = published(key, v);
    if (!ended(all) || all.some(ds => ds.some(d => d.at > now && d.at - now < NIGHT_GAP_MS))) return 'no';
    let next = unmarked.get(key);
    if (!next) {
      unmarked.set(key, (next = []));
      for (let j = rows.length - 1; j > 0; j--) next[j - 1] = bestRow(rows[j] ?? [], now)?.code === -3 ? (next[j] ?? rows.length) : j;
    }
    const j = next[v.seq] ?? rows.length;
    const coming = (k: number) => typeof liveSays(rows[k], now) === 'number';
    const seen = j >= rows.length || coming(j) || (isBlank(rows[j], now) && coming(j + 1));
    return seen && ended(all, LEFT_MS) ? 'gone' : 'late';
  };
  for (const { v, lid, next } of intercityVisits(idx, locationIds, o.scope)) {
    const r = idx.routes[v.routeId];
    if (!r) continue;
    const key = patternKey(v.routeId, v.direction);
    const base = {
      key: `${provider}|${v.routeId}|${v.stopId}`,
      routeId: v.routeId,
      stopId: v.stopId,
      routeName: r.name,
      routeNameEn: r.nameEn,
      destination: v.direction === 0 ? r.destination : r.departure,
      destinationEn: v.direction === 0 ? r.destinationEn : r.departureEn,
      nextStop: next?.name ?? null,
      nextStopEn: next?.nameEn ?? (next?.locationId ? idx.locations[next.locationId]?.nameEn : undefined) ?? null,
      locationId: lid,
      direction: v.direction as Direction,
    };
    const tt = idx.intercity?.timetable[key];
    const here = () => (tt ? departuresAt(tt, v.seq, now) : []);
    /** A published time at this stop with none after it today. */
    const lastListed = (at: number) => (tt && lastListedAt(here(), at) ? { last: true as const } : {});
    /** The last bus is past its time and may still come. Most timetables time a trip at its first stop only: `ride` from there. */
    const timedHere = !!tt?.trips.some(t => t.at[v.seq] != null);
    const ride = timedHere ? 0 : v.seq * STOP_RIDE_MS;
    const lastTimes = () => (timedHere ? here() : (published(key, v)[0] ?? []));
    const mayCome = () => lastMayCome(lastTimes(), now, ride);
    /** When that bus was due here, for the row that says so: a time published for this stop, not a worked-out one or a headway's end. */
    const dueHere = () => {
      const trips = tt?.trips.filter(t => t.at[v.seq] != null) ?? [];
      const own = [
        ...(tt && trips.length ? departuresAt({ ...tt, trips, headways: [] }, v.seq, now) : []),
        ...(v.seq === 0 ? (hoursAt(r.service?.[v.direction], now) ?? []) : []),
      ];
      const at = latestBy([...own, ...here()], now);
      return own.some(d => d.at === at) ? { scheduledAt: at } : {};
    };
    let state = mode === 'schedule' ? ({ state: 'none' } as const) : live(key);
    if (state.state === 'ok' && tt && [...tt.trips, ...tt.headways].some(t => t.hol !== undefined))
      state = { state: 'ok', rows: withoutListed(state.rows, now) };
    let fallback: ScheduleFallback = state.state === 'ok' ? 'none' : state.state;
    if (state.state === 'ok') {
      const row = bestRow(state.rows[v.seq] ?? [], now);
      const f = row ? freshness(row.clock, now) : 'unknown';
      const usable = row && (f === 'fresh' || f === 'aging');
      if (row && (usable || mode === 'live')) {
        if (row.code !== null && row.code >= 0) {
          const etaSeconds = Math.max(0, row.code - leadFor(v.routeId, row));
          out.push({
            ...base,
            status: 'eta',
            etaSeconds,
            sourceUpdatedAt: row.clock,
            tier: 'mid',
            ...(lastLive(key, v, state.rows).isLast(v.seq) ? { last: true } : {}),
          });
          continue;
        }
        const at = liveClockAt(row, now);
        if (at !== null) {
          out.push({
            ...base,
            status: 'eta',
            etaSeconds: null,
            tier: 'scheduled',
            scheduledAt: at,
            siteListed: true,
            fallback: 'none',
            ...lastListed(at),
          });
          continue;
        }
        // Taichung marks a stop that its last bus has passed: not by day, and not yet for sure while it has lost the bus.
        const mark = row.code === -3 && row.feed === 'tc' ? markSays(key, v, state.rows) : null;
        const status = (row.code !== null && mark !== 'no' && LIVE_STATUS[row.code]) || 'no_data';
        const inferred = mark === 'late' && mayCome() ? { inferred: true as const, ...dueHere() } : {};
        // Nothing said here, after the last departure. Once the bus's time here is over, the site has lost it, and it may still be on its
        // way; before that it is not late. The timetable says more where it has a time to come.
        const dueLater = () => timedHere && here().some(d => d.at > now && d.at - now < NIGHT_GAP_MS);
        if (mode !== 'live' && isBlank(state.rows[v.seq], now) && markSays(key, v, state.rows) !== 'no' && !dueLater()) {
          const over = now >= latestBy(lastTimes(), now) + ride;
          const blank = { ...base, etaSeconds: null, sourceUpdatedAt: row.clock, tier: 'mid' as const };
          if ((over && mayCome()) || listedNext(state.rows, v.seq, now)) {
            out.push({ ...blank, status: 'last_bus_gone', inferred: true, ...dueHere() });
            continue;
          }
          if (!over) {
            out.push({ ...blank, status: 'no_data' });
            continue;
          }
        }
        // "Not departed" alone says nothing about when: the timetable's next trip says more (below), unless only live is allowed.
        if (status !== 'not_departed' || mode === 'live') {
          out.push({ ...base, status, etaSeconds: null, sourceUpdatedAt: row.clock, tier: 'mid', ...inferred });
          continue;
        }
      } else if (row) fallback = 'stale';
    }
    if (mode === 'live') {
      out.push({
        ...base,
        status: 'no_data',
        etaSeconds: null,
        sourceUpdatedAt: null,
        tier: 'mid',
        ...(state.state === 'loading' ? { fallback: 'loading' as const } : {}),
      });
      continue;
    }
    const s = scheduledAt(tt, v.seq, now);
    /** The live site has no bus on its way here any more. */
    const isGone = () => state.state === 'ok' && lastLive(key, v, state.rows).isGone(v.seq);
    const later = s.kind === 'trip' && s.at > now;
    if ((later || s.kind === 'done' || s.kind === 'none') && here().length && mayCome() && !isGone()) {
      out.push({ ...base, status: 'last_bus_gone', etaSeconds: null, tier: 'scheduled', fallback, inferred: true, ...dueHere() });
      continue;
    }
    if (s.kind === 'trip')
      out.push({ ...base, status: 'eta', etaSeconds: null, tier: 'scheduled', scheduledAt: s.at, fallback, ...lastListed(s.at) });
    else if (s.kind === 'headway')
      out.push({ ...base, status: 'eta', etaSeconds: null, tier: 'scheduled', headway: { min: s.min, max: s.max }, fallback });
    else {
      if (s.kind === 'unknown' && state.state === 'ok' && isGone()) {
        // The live site's word, so with its clock: the planner and a started trip leave the route out as well.
        const clocks = state.rows.flatMap(rs =>
          (rs ?? []).flatMap(r => (r?.clock != null && ['fresh', 'aging'].includes(freshness(r.clock, now)) ? [r.clock] : [])),
        );
        out.push({
          ...base,
          status: 'last_bus_gone',
          etaSeconds: null,
          sourceUpdatedAt: Math.min(...clocks),
          tier: 'mid',
        });
        continue;
      }
      // A later trip timed only at its first stops still comes: when is not known.
      const today = taipeiDayNumber(now);
      const untimed = s.kind === 'done' && here().some(d => d.at > now && d.day === today);
      const status: ArrivalStatus = untimed
        ? 'no_data'
        : s.kind === 'done'
          ? 'last_bus_gone'
          : s.kind === 'none'
            ? 'not_in_service'
            : 'no_data';
      // A city that publishes no timetable has empty ones.
      if (!idx.intercity?.live[key]?.length && !tt?.trips.length && !tt?.headways.length) fallback = 'nothing';
      out.push({ ...base, status, etaSeconds: null, tier: 'scheduled', fallback });
    }
  }
  return out;
}

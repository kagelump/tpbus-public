// Pure presentation model for one selected boarding location (issue #8).
// Everything here is a function of (result, locationId, now, lastError) — no DOM, no clocks of its own.
// Rules:
// - Every arrival with a usable ETA (進站中 / N 分) is a normal card, however far out it is; there is no
//   30-minute cut and no collapsed "30分以上" summary.
// - Arrivals without a usable ETA keep their per-route source status verbatim (未發車 / 交管不停靠 /
//   末班已過 / 今日未營運 / 無資料, or 資料過舊 / 時間未知 when the feed clock is stale/unreadable). A -4 at a stop
//   whose route runs today reads 本站今日無班次 (core/status notInServiceText).
// - Empty states say only what the evidence supports: no rows → "no data for this location"; never a
//   claim like "no buses within 30 minutes".
import type { Arrival, ArrivalsResult, City, Id, StaticIndex } from './types';
import { busNearbyLabel, etaLabel, freshness, heldEstimateOverdue, tierOf, type EtaLabel } from './status';
import { type Lang, routeNameText, tr, DEFAULT_LANG } from './i18n';
import { activeDeparture, type DepartedEntry, type DepartureLog } from './departures';
import { failedFetchAgeText } from './refresh';
import { feedClocksOf, judgeFeedClock } from './eta-clock';
import { isCityRow } from './intercity';
import type { DeviceClockEstimate } from './device-clock';
import { aheadClockAdvice } from './source';
import { repeatVisitHints, visitKey, visitHintText } from './repeat-visits';

export interface PresentRow {
  arrival: Arrival;
  label: EtaLabel;
  /** An active inferred departure of the previous bus on this row. */
  departed?: DepartedEntry;
  /** The route passes this location more than once in this direction: which visit this row is (core/repeat-visits), as the card shows it. */
  visit?: string;
}
export interface PresentNotice {
  kind: 'sim' | 'err' | 'stale' | 'unknown' | 'unchanged' | '';
  text: string;
}
export interface StatusGroup {
  text: string;
  rows: PresentRow[];
}
export interface Presentation {
  /** Every arrival with a usable ETA, sorted by sortKey then route name. Includes waits ≥30 min. */
  timed: PresentRow[];
  /** Arrivals without a usable ETA, in the same order; the label text is the route's source status. */
  statuses: PresentRow[];
  /**
   * Rows whose previous bus recently left (inferred, ~60 s) and whose next bus is not imminent: shown as 剛離站 cards, newest first.
   * Their label is still the truthful next-bus label. Not in `timed` or `statuses`.
   */
  recent: PresentRow[];
  /** `statuses` grouped by status text, first-seen order. */
  statusGroups: StatusGroup[];
  /** Neutral wording for the strip when there is nothing at all to show (no rows). Null otherwise. */
  emptyText: string | null;
  /** Banner messages, in the order they should be joined. */
  notices: PresentNotice[];
  /**
   * Source clock for this boarding side's freshness label: the older feed clock of the cities its arrivals come from, so a fresh Taipei feed
   * never vouches for New Taipei. Feed clocks, not arrival clocks: a repeated New Taipei forecast is held to its first sighting, which
   * dates the prediction, not the feed. A city with no usable clock is left out; null when none has one. The result's clock with no rows.
   */
  sourceUpdatedAt: number | null;
}

/**
 * The feed clock of each city serving `arrivals` (Taipei first, then New Taipei), null where that city's feed gave no usable clock; just the
 * result's clock when there are no arrivals. The numbers of `feedClocksOf` (core/eta-clock), which says which city each one is.
 */
export function cityClocks(r: ArrivalsResult, arrivals: readonly Arrival[] = r.arrivals, city?: City): (number | null)[] {
  return feedClocksOf(r, arrivals, city).map(c => c.sourceUpdatedAt);
}

/** The older feed clock among the cities serving `rows`; cities without a usable clock are left out. With no rows, the clock of `city`
 *  (the one city serving the location; Taipei's when there is none), null when that city's feed gave none. */
function locationClock(rows: PresentRow[], r: ArrivalsResult, city: City | undefined): number | null {
  if (!rows.length) return cityClocks(r, [], city)[0] ?? null;
  const clocks = cityClocks(
    r,
    rows.map(x => x.arrival),
  ).filter((c): c is number => c !== null);
  return clocks.length ? Math.min(...clocks) : null;
}

const sortRows = (x: PresentRow, y: PresentRow) =>
  x.label.sortKey - y.label.sortKey || x.arrival.routeName.localeCompare(y.arrival.routeName, 'en', { numeric: true });

/** The routes a feed notice is about, by number (at most three, then how many more). */
function pausedRoutes(rows: readonly PresentRow[], lang: Lang): string {
  const names = [...new Set(rows.map(({ arrival: a }) => routeNameText(lang, a.routeName, a.routeNameEn)))].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true }),
  );
  const shown = names.slice(0, 3).join(tr(lang, '、', ', ')),
    n = names.length;
  return n > 3 ? tr(lang, `${shown} 等 ${n} 條路線`, `${shown} and ${n - 3} more`) : shown;
}

export function presentLocation(input: {
  result: ArrivalsResult | null;
  locationId: Id;
  now: number;
  lastError?: string | null;
  /** A successful fetch returned the same source clock as the previous one. */
  unchanged?: boolean;
  lang?: Lang;
  /** Departure evidence from the stop poller. Omitted: no departed state. */
  departures?: DepartureLog | null;
  /** The one city whose routes serve the location (core/eta-clock `cityOfLocations`): an empty result is dated by its clock, never by
   *  the other city's. Omitted: Taipei's. */
  city?: City;
  /** The device clock's offset from trusted time (core/device-clock), when measured: data that only reads stale because the device
   *  clock is ahead is then explained as a clock problem, not as old data (#263). Omitted: the device clock alone. */
  deviceClock?: DeviceClockEstimate | null;
  /** The static index, to tell apart two visits of one route direction at the location (core/repeat-visits). Omitted: no visit hints. */
  index?: Pick<StaticIndex, 'sequences' | 'locations'>;
  /** Whether live GPS puts a bus of this row just before the stop (core/bus-nearby): an overdue held estimate then reads 公車在附近
   *  instead of 到站時間未確認. Asked only for such rows. Omitted: never (no live buses). */
  busNearby?: (a: Arrival) => boolean;
}): Presentation {
  const lang = input.lang ?? DEFAULT_LANG;
  const r = input.result;
  const here = (r?.arrivals ?? []).filter(a => a.locationId === input.locationId);
  const hints = input.index ? repeatVisitHints(input.index, here) : null;
  const rows = here
    .map((a): PresentRow => {
      const nearby = isCityRow(a) && heldEstimateOverdue(a, input.now) && !!input.busNearby?.(a);
      const row: PresentRow = {
        arrival: a,
        label: nearby ? busNearbyLabel(tierOf(a), lang) : etaLabel(a, r?.sourceUpdatedAt ?? null, input.now, lang, input.deviceClock),
      };
      const h = hints?.get(visitKey(a));
      if (h) row.visit = visitHintText(h, lang);
      return row;
    })
    .sort(sortRows);
  // An active departure is never shown on a row whose own label is stale/unknown: no note decorates data we refuse to show.
  const recent: PresentRow[] = [];
  const rest: PresentRow[] = [];
  for (const x of rows) {
    const e = x.label.kind === 'stale' ? null : activeDeparture(input.departures, x.arrival, input.now);
    if (!e) rest.push(x);
    else if (e.nextImminent) rest.push({ ...x, departed: e });
    else recent.push({ ...x, departed: e });
  }
  recent.sort(
    (x, y) =>
      y.departed!.departedAt - x.departed!.departedAt || x.arrival.routeName.localeCompare(y.arrival.routeName, 'en', { numeric: true }),
  );
  const timed = rest.filter(x => x.label.kind === 'now' || x.label.kind === 'minutes');
  const statuses = rest.filter(x => x.label.kind !== 'now' && x.label.kind !== 'minutes');
  const statusGroups: StatusGroup[] = [];
  for (const x of statuses) {
    const g = statusGroups.find(g => g.text === x.label.text);
    if (g) g.rows.push(x);
    else statusGroups.push({ text: x.label.text, rows: [x] });
  }
  const notices: PresentNotice[] = [];
  if (r?.simulated) notices.push({ kind: 'sim', text: tr(lang, '模擬資料，非即時到站時間', 'Simulated data, not live arrival times') });
  if (input.lastError)
    notices.push({
      kind: 'err',
      text: r
        ? failedFetchAgeText(r.fetchedAt, input.now, lang)
        : tr(lang, '無法取得到站資料，將自動重試', 'Could not get arrival data; retrying automatically'),
    });
  else if (r) {
    // One city's download failed while the other served. Its rows keep the last good feed's own clock (so they age into
    // 資料過舊 honestly) or, with none, read 時間未知. Either way the failure is named; it is never blamed on the device clock.
    const failed = new Set(r.failedSources ?? []);
    const cityOf = (a: Arrival): City => (a.routeId.startsWith('ntpc:') ? 'ntpc' : 'tpe');
    for (const city of ['tpe', 'ntpc'] as const) {
      // An empty side is its one city's (Taipei's when none is known): a failed download there is named too.
      const onSide = rows.length ? rows.some(x => isCityRow(x.arrival) && cityOf(x.arrival) === city) : (input.city ?? 'tpe') === city;
      if (!failed.has(city) || !onSide) continue;
      const kept = city === 'tpe' ? r.sourceUpdatedAt !== null : r.ntpcSourceUpdatedAt !== undefined && r.ntpcSourceUpdatedAt !== null;
      const [zh, en] = city === 'tpe' ? ['臺北市', 'Taipei'] : ['新北市', 'New Taipei'];
      notices.push({
        kind: 'err',
        text: kept
          ? tr(lang, `${zh}到站資料更新失敗，顯示較早的資料`, `${en} arrival update failed; showing earlier data`)
          : tr(lang, `${zh}到站資料暫時無法取得`, `${en} arrival times are unavailable right now`),
      });
    }
    // An intercity direction whose live feed failed, froze or is out of reach shows the timetable: the notice says so.
    // One notice per site whose rows fell back: each city's bus site for its city buses (`kee:` Keelung, on Keelung eBus, `tnn:` Tainan,
    // `tao:` Taoyuan, `hsz:` Hsinchu City, `hsq:` Hsinchu County, `yun:` Yunlin, `txg:` Taichung, and the counties TaiwanBus carries), else Keelung eBus for the Taipei–Keelung coaches.
    const CITY_SITES: [string, string, string][] = [
      ['kee:', '基隆市公車', 'Keelung City bus'],
      ['tnn:', '臺南市公車', 'Tainan bus'],
      ['tao:', '桃園市公車', 'Taoyuan bus'],
      ['hsz:', '新竹市公車', 'Hsinchu City bus'],
      ['hsq:', '新竹縣公車', 'Hsinchu County bus'],
      ['yun:', '雲林縣公車', 'Yunlin County bus'],
      ['txg:', '臺中市公車', 'Taichung bus'],
      ['ila:', '宜蘭縣公車', 'Yilan County bus'],
      ['hua:', '花蓮縣公車', 'Hualien County bus'],
      ['ttt:', '臺東縣公車', 'Taitung County bus'],
      ['pen:', '澎湖縣公車', 'Penghu County bus'],
      ['cyi:', '嘉義市公車', 'Chiayi City bus'],
      ['cyq:', '嘉義縣公車', 'Chiayi County bus'],
      ['mia:', '苗栗縣公車', 'Miaoli County bus'],
      ['nan:', '南投縣公車', 'Nantou County bus'],
      ['cha:', '彰化縣公車', 'Changhua County bus'],
      ['pif:', '屏東縣公車', 'Pingtung County bus'],
    ];
    const SITES: [(a: Arrival) => boolean, string, string][] = [
      ...CITY_SITES.map(([pre, zh, en]): [(a: Arrival) => boolean, string, string] => [a => a.routeId.startsWith(pre), zh, en]),
      [a => !CITY_SITES.some(([pre]) => a.routeId.startsWith(pre)), '基隆客運', 'Keelung eBus'],
    ];
    for (const [mine, zh, en] of SITES) {
      const own = rows.filter(x => mine(x.arrival));
      const paused = own.filter(x => x.arrival.fallback === 'failed' || x.arrival.fallback === 'stale');
      // Other routes here still have their live times: name the ones that do not, or the notice reads as about the whole stop.
      const routes = rows.some(x => !x.arrival.fallback) ? pausedRoutes(paused, lang) : '';
      if (paused.length)
        notices.push({
          kind: 'stale',
          text: routes
            ? tr(
                lang,
                `${zh}（${routes}）即時資料暫停更新，顯示時刻表`,
                `${en} ${routes}: live times are not updating; showing the timetable`,
              )
            : tr(lang, `${zh}即時資料暫停更新，顯示時刻表`, `${en} live times are not updating; showing the timetable`),
        });
      else if (own.some(x => x.arrival.fallback === 'unavailable'))
        notices.push({
          kind: 'unknown',
          text: tr(lang, `此版本無${zh}即時資料，顯示時刻表`, `No ${en} live times in this version; showing the timetable`),
        });
    }
    const clockOf = (a: Arrival) => (a.sourceUpdatedAt !== undefined ? a.sourceUpdatedAt : r.sourceUpdatedAt);
    const missing = (c: number | null) => c === null || !Number.isFinite(c);
    // A failed city's clock-less rows are explained by the notice above, not by a clock notice.
    // A timetable row has no feed clock to judge; an intercity live row carries its own (core/intercity-arrivals).
    const judged = rows.filter(
      ({ arrival }) => arrival.tier !== 'scheduled' && !(isCityRow(arrival) && failed.has(cityOf(arrival)) && missing(clockOf(arrival))),
    );
    const emptyClock = rows.length ? null : locationClock(rows, r, input.city),
      emptyFailed = !rows.length && failed.has(input.city ?? 'tpe') && missing(emptyClock);
    const clocks = rows.length ? judged.map(({ arrival }) => clockOf(arrival)) : emptyFailed ? [] : [emptyClock];
    const total = rows.length ? rows.length : 1;
    const fresh = clocks.map(c => freshness(c, input.now, input.deviceClock));
    const stale = fresh.filter(f => f === 'stale').length;
    // 'unknown' has three causes that need different advice: the source gave no clock at all, its clock is ahead of the device, or (with
    // a trusted-time estimate) the data is stale only by a fast device clock.
    const noClock = clocks.filter(missing).length;
    const aheadClocks = clocks.filter(c => judgeFeedClock(c, input.now) === 'ahead');
    const ahead = fresh.filter((f, i) => f === 'unknown' && !missing(clocks[i]!)).length;
    if (stale)
      notices.push({
        kind: 'stale',
        text:
          stale < total
            ? tr(lang, '部分資料已過舊，無法顯示其到站時間', 'Some data is too old; its arrival times are hidden')
            : tr(lang, '資料已過舊，暫不顯示到站時間', 'Data is too old; arrival times are hidden'),
      });
    if (noClock)
      notices.push({
        kind: 'unknown',
        text:
          noClock < total
            ? tr(lang, '部分資料來源未提供更新時間，無法顯示其到站時間', 'Some sources gave no update time; those arrival times are hidden')
            : tr(lang, '來源未提供更新時間，暫不顯示到站時間', 'The source gave no update time; arrival times are hidden'),
      });
    // One advice for both causes, the same for both cities (#264): a device clock measured fast (the data stale only by it) or slow, else
    // the ahead clocks' cause when trusted time can tell.
    const why = aheadClockAdvice(aheadClocks, input.now, input.deviceClock, lang);
    if (ahead)
      notices.push({
        kind: 'unknown',
        text:
          ahead < total
            ? tr(
                lang,
                `部分資料時間無法確認，無法顯示其到站時間（${why}）`,
                `Can't verify some data times; those arrival times are hidden (${why})`,
              )
            : tr(lang, `無法確認資料時間，暫不顯示到站時間（${why}）`, `Can't verify the data time; arrival times are hidden (${why})`),
      });
    if (input.unchanged)
      notices.push({
        kind: 'unchanged',
        text: tr(lang, '來源時間未更新，顯示仍為同一筆資料', 'Source time has not changed; still showing the same data'),
      });
  }
  return {
    timed,
    statuses,
    recent,
    statusGroups,
    emptyText: r && rows.length === 0 ? tr(lang, '目前沒有這個站位的到站資料', 'No arrival data for this boarding side right now') : null,
    notices,
    sourceUpdatedAt: r ? locationClock(rows, r, input.city) : null,
  };
}

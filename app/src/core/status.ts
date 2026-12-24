import type { ArrivalStatus, EtaTier, Freshness, Arrival } from './types';
import { type Lang, tr, DEFAULT_LANG } from './i18n';
import { judgeFeedClock } from './eta-clock';
import { deviceClockAhead, type DeviceClockEstimate } from './device-clock';
export { SKEW_TOLERANCE_MS } from './eta-clock';

/** Taipei EstimateTime: >=0 seconds; -1 not departed; -2 traffic control (skips stop); -3 last bus gone; -4 not operating today. */
export function statusFromEstimate(v: number | null | undefined): { status: ArrivalStatus; etaSeconds: number | null } {
  if (v === null || v === undefined || Number.isNaN(v)) return { status: 'no_data', etaSeconds: null };
  if (v >= 0) return { status: 'eta', etaSeconds: v };
  if (v === -1) return { status: 'not_departed', etaSeconds: null };
  if (v === -2) return { status: 'skipped', etaSeconds: null };
  if (v === -3) return { status: 'last_bus_gone', etaSeconds: null };
  if (v === -4) return { status: 'not_in_service', etaSeconds: null };
  return { status: 'no_data', etaSeconds: null }; // unknown code: never guess
}

/**
 * A -4 row's text. The feed's 今日未營運 is kept verbatim unless the same feed shows the route direction running today
 * (Arrival.routeServedToday), where the -4 is this stop's alone: still honest, it then says the stop, not the route, has no service.
 */
export const notInServiceText = (a: Pick<Arrival, 'routeServedToday'>, lang: Lang): string =>
  a.routeServedToday ? tr(lang, '本站今日無班次', 'No service at this stop today') : tr(lang, '今日未營運', 'Not operating today');

export const FRESH_MS = 120_000,
  STALE_MS = 300_000;
export const MAX_PLAUSIBLE_AGE_MS = 6 * 3600_000;
/**
 * Device clock is untrusted: a missing clock or one ahead of the device is 'unknown', never fresh. Data that reads stale on the device
 * clock reads 'unknown' instead when a trusted-time estimate (`clock`, core/device-clock) shows the device clock is clearly ahead and the
 * data may not be stale by trusted time: the clock, not the feed, is what we can say is wrong (#263). Both hide arrival times; the
 * estimate never turns stale data into fresh, and data stale even by the youngest age the estimate allows stays 'stale'.
 */
export function freshness(sourceUpdatedAt: number | null, now: number, clock?: DeviceClockEstimate | null): Freshness {
  if (sourceUpdatedAt === null || judgeFeedClock(sourceUpdatedAt, now) !== 'ok') return 'unknown'; // no clock, or the device is behind it
  const age = now - sourceUpdatedAt;
  const f: Freshness = age > MAX_PLAUSIBLE_AGE_MS ? 'stale' : age <= FRESH_MS ? 'fresh' : age <= STALE_MS ? 'aging' : 'stale'; // a real outage reads as stale
  if (f !== 'stale' || !deviceClockAhead(clock)) return f;
  const youngestTrustedAge = age - (clock.offsetMs + clock.errorMs);
  return youngestTrustedAge > STALE_MS ? 'stale' : 'unknown';
}
/** Seconds remaining now, i.e. the published estimate minus time elapsed since the source clock. Null when not an ETA. */
export function remainingSeconds(a: Pick<Arrival, 'status' | 'etaSeconds'>, sourceUpdatedAt: number | null, now: number): number | null {
  if (a.status !== 'eta' || a.etaSeconds === null || sourceUpdatedAt === null) return null;
  return Math.max(0, a.etaSeconds - Math.max(0, Math.round((now - sourceUpdatedAt) / 1000)));
}
export interface EtaLabel {
  /** `now` and `minutes` are timed (a card with a time); `status` and `stale` carry text only. */
  kind: 'now' | 'minutes' | 'status' | 'stale';
  text: string;
  sortKey: number;
  /** The time's tier (Arrival.tier): its mark is drawn next to every timed label. */
  tier: EtaTier;
  /** A timed label as a card draws it, big value then small unit: "7" "分", "21:10" "", "5–20" "分" after "每". Absent on `now`. */
  parts?: { value: string; unit: string; prefix?: string };
  /** A stand-in while an intercity direction's first live download is on its way (Arrival.fallback `loading`): its mark is a spinner. */
  pending?: true;
  /** A `now` label that says 公車在附近 rather than 進站中: an overdue estimate whose bus live GPS puts just before the stop (core/bus-nearby). */
  nearby?: true;
  /** The time is the last bus's (Arrival.last): the 「末班」 tag goes beside it (ui/last-tag). */
  last?: true;
  /** A last bus past its time: how long ago the timetable had it here ("Due 15 min ago by the timetable"), where that is published. */
  overdue?: string;
}
/**
 * Timed rows as a row shows them, in time order, except which bus leads: a live estimate outranks a timetable one (tier `scheduled`)
 * unless the timetable bus comes more than five minutes sooner, so a timetable "Soon" never hides a live "Arriving". Only the lead is
 * chosen that way: the buses after it stay in time order (a timetable bus at 2 min is not sent behind three live ones). A home row, its
 * card and its tab all lead with the same bus. Sorts `xs` in place.
 */
export function leadFirst<T extends { e: Pick<EtaLabel, 'sortKey' | 'tier'> }>(xs: T[]): T[] {
  xs.sort((x, y) => x.e.sortKey - y.e.sortKey);
  // The soonest bus leads unless it is a timetable one and the soonest live bus is at most five minutes behind it.
  const i = xs.findIndex(x => x.e.tier !== 'scheduled');
  if (i > 0 && xs[i]!.e.sortKey <= xs[0]!.e.sortKey + 300) xs.unshift(...xs.splice(i, 1));
  return xs;
}
/** The tier of an arrival; a row without one is a city feed's. */
export const tierOf = (a: Pick<Arrival, 'tier'>): EtaTier => a.tier ?? 'high';
/** How a tier is spoken (accessible names): the mark itself is an icon. */
export const tierSpoken = (tier: EtaTier, lang: Lang): string =>
  tier === 'high'
    ? tr(lang, '即時', 'live')
    : tier === 'mid'
      ? tr(lang, '即時，可能延遲', 'live, may lag')
      : tr(lang, '時刻表', 'timetable');
/**
 * What an accessible name adds after a time for its tier: nothing for the city feeds' (`high`, the usual one, so most rows do not
 * repeat "live"), else `，即時，可能延遲` / `，時刻表`; a stand-in adds that live times are loading.
 */
export const tierSuffix = (tier: EtaTier, lang: Lang, pending?: boolean): string =>
  (tier === 'high' ? '' : `${tr(lang, '，', ', ')}${tierSpoken(tier, lang)}`) +
  (pending ? tr(lang, '，即時資料載入中', ', loading live times') : '');
/**
 * A scheduled time counts down in minutes under this many seconds, like a live time; from here on it reads in whole hours ("約 3 小時"),
 * since a timetable is not minute-exact hours ahead. Never a clock time: it reads wrong on a phone set to another time zone (owner, 2026-12-13).
 */
export const SCHEDULED_MINUTES_S = 120 * 60;
const minutesLabel = (r: number, tier: EtaTier, lang: Lang): EtaLabel => {
  const m = Math.floor(r / 60);
  return {
    kind: 'minutes',
    text: tr(lang, `${m} 分`, `${m} min`),
    sortKey: r,
    tier,
    parts: { value: String(m), unit: tr(lang, '分', 'min') },
  };
};
/** The day's last bus past its time, with nothing to show that it has gone: a started trip says the same (core/trip/buses). */
export const lastLateText = (lang: Lang): string => tr(lang, '末班誤點或已過', 'Last bus late/gone');
/** How long ago the timetable had that bus at the stop, for a row that reads so; null where its time there is not published. */
export function lastOverdueText(a: Pick<Arrival, 'scheduledAt'>, now: number, lang: Lang): string | null {
  const m = a.scheduledAt === undefined ? 0 : Math.floor((now - a.scheduledAt) / 60_000);
  return m >= 1 ? tr(lang, `表定 ${m} 分前到站`, `Due ${m} min ago by the timetable`) : null;
}
/** The same after the row's words in an accessible name. */
export const overdueSpoken = (overdue: string | null | undefined, lang: Lang): string =>
  overdue ? tr(lang, `，${overdue}`, `, ${overdue.charAt(0).toLowerCase()}${overdue.slice(1)}`) : '';
const lastLate = (a: EtaInput, now: number, lang: Lang, tier: EtaTier): EtaLabel => {
  const overdue = lastOverdueText(a, now, lang);
  return { kind: 'status', text: lastLateText(lang), sortKey: 9e7, tier, ...(overdue ? { overdue } : {}) };
};
/**
 * A timetable row: "即將" when due (no GPS, so never 進站中), a minutes countdown under 2 h, then "約 N 小時"; a headway window as
 * "每 5–20 分". Never judged by a feed clock.
 */
function scheduledLabel(a: EtaInput, now: number, lang: Lang): EtaLabel | null {
  if (a.headway) {
    const { min, max } = a.headway,
      value = min === max ? `${min}` : `${min}–${max}`;
    return {
      kind: 'minutes',
      text: tr(lang, `每 ${value} 分`, `Every ${value} min`),
      sortKey: min * 60,
      tier: 'scheduled',
      parts: { prefix: tr(lang, '每', 'every'), value, unit: tr(lang, '分', 'min') },
    };
  }
  if (a.scheduledAt === undefined || !Number.isFinite(a.scheduledAt)) return null;
  const r = Math.round((a.scheduledAt - now) / 1000);
  if (r < -120 && a.last) return lastLate(a, now, lang, 'scheduled'); // no next poll moves it on
  if (r < -120) return { kind: 'status', text: tr(lang, '更新中', 'Updating'), sortKey: 5e8, tier: 'scheduled' }; // the next poll moves on
  if (r < 60) {
    const value = tr(lang, '即將', 'Soon');
    return {
      kind: 'minutes',
      text: tr(lang, '即將到站', 'Due soon'),
      sortKey: Math.max(0, r),
      tier: 'scheduled',
      parts: { value, unit: '' },
    };
  }
  if (r < SCHEDULED_MINUTES_S) return minutesLabel(r, 'scheduled', lang);
  const h = String(Math.round(r / 3600));
  return {
    kind: 'minutes',
    text: tr(lang, `約 ${h} 小時`, `About ${h} h`),
    sortKey: r,
    tier: 'scheduled',
    parts: { prefix: tr(lang, '約', 'about'), value: h, unit: tr(lang, '小時', 'h') },
  };
}
export const OVERDUE_S = 45;
export const etaUnconfirmed = (a: Pick<Arrival, 'status' | 'predictionExpiresAt'>, now: number): boolean =>
  a.status === 'unconfirmed' || (a.predictionExpiresAt !== undefined && now >= a.predictionExpiresAt);
export const unconfirmedEtaText = (lang: Lang): string => tr(lang, '到站時間未確認', 'Arrival time unconfirmed');
/** A held near-term estimate past its deadline (core/eta-history): the source's own prediction is overdue. Not a row the feed left out. */
export const heldEstimateOverdue = (a: Pick<Arrival, 'status' | 'predictionExpiresAt'>, now: number): boolean =>
  a.status === 'eta' && a.predictionExpiresAt !== undefined && now >= a.predictionExpiresAt;
/**
 * What an overdue held estimate reads instead of 到站時間未確認 while live GPS puts its bus just before the stop (core/bus-nearby, #290):
 * a due card with no time, sorted after the real 進站中 rows and before 1 分.
 */
export const busNearbyLabel = (tier: EtaTier, lang: Lang): EtaLabel => ({
  kind: 'now',
  text: tr(lang, '公車在附近', 'Bus nearby'),
  sortKey: 59.5,
  tier,
  nearby: true,
});

/** What a label is made from: an arrival, or the route sheet's trimmed row (core/route-arrivals RouteArrival). */
export type EtaInput = Pick<
  Arrival,
  | 'status'
  | 'etaSeconds'
  | 'sourceUpdatedAt'
  | 'predictionExpiresAt'
  | 'tier'
  | 'scheduledAt'
  | 'headway'
  | 'fallback'
  | 'routeServedToday'
  | 'last'
  | 'inferred'
>;
export function etaLabel(
  a: EtaInput,
  sourceUpdatedAtArg: number | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
  clock?: DeviceClockEstimate | null,
): EtaLabel {
  let e = baseLabel(a, sourceUpdatedAtArg, now, lang, clock);
  if (a.last && (e.kind === 'now' || e.kind === 'minutes')) e = { ...e, last: true };
  if (a.fallback !== 'loading') return e;
  // An intercity direction still on its first download: its timetable time stands in, with a spinner for a mark; with none, "loading".
  return e.kind === 'now' || e.kind === 'minutes'
    ? { ...e, pending: true }
    : { kind: 'status', text: tr(lang, '載入中', 'Loading'), sortKey: 5e8, tier: e.tier, pending: true };
}
function baseLabel(
  a: EtaInput,
  sourceUpdatedAtArg: number | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
  clock?: DeviceClockEstimate | null,
): EtaLabel {
  const tier = tierOf(a);
  if (tier === 'scheduled' && a.status === 'eta') {
    const s = scheduledLabel(a, now, lang);
    if (s) return s;
  }
  if (etaUnconfirmed(a, now)) return { kind: 'status', text: unconfirmedEtaText(lang), sortKey: 5e8, tier };
  const sourceUpdatedAt = a.sourceUpdatedAt !== undefined ? a.sourceUpdatedAt : sourceUpdatedAtArg;
  const f = freshness(sourceUpdatedAt, now, clock);
  // A timetable status (service over, not today) has no feed clock to judge.
  if (tier !== 'scheduled' && (f === 'stale' || f === 'unknown'))
    return {
      kind: 'stale',
      text:
        f === 'stale'
          ? tr(lang, '資料過舊', 'Data too old')
          : deviceClockAhead(clock) && freshness(sourceUpdatedAt, now) === 'stale'
            ? tr(lang, '請檢查裝置時間', 'Check device clock') // stale only by a fast device clock (#263)
            : tr(lang, '時間未知', 'Time unknown'),
      sortKey: 1e9,
      tier,
    };
  const r = remainingSeconds(a, sourceUpdatedAt, now);
  if (
    r !== null &&
    a.etaSeconds !== null &&
    sourceUpdatedAt !== null &&
    a.etaSeconds - Math.round((now - sourceUpdatedAt) / 1000) < -OVERDUE_S
  )
    return { kind: 'status', text: tr(lang, '更新中', 'Updating'), sortKey: 5e8, tier }; // bus probably gone; wait for the next feed
  if (r !== null) return r < 60 ? { kind: 'now', text: tr(lang, '進站中', 'Arriving'), sortKey: r, tier } : minutesLabel(r, tier, lang);
  if (a.status === 'last_bus_gone' && a.inferred) return lastLate(a, now, lang, tier);
  const t: Record<string, string> = {
    not_departed: tr(lang, '未發車', 'Not departed'),
    skipped: tr(lang, '交管不停靠', 'Skipped (traffic control)'),
    last_bus_gone: tr(lang, '末班已過', 'Last bus gone'),
    not_in_service: notInServiceText(a, lang),
    no_data: a.fallback === 'nothing' ? tr(lang, '無到站資訊', 'No times') : tr(lang, '無資料', 'No data'),
  };
  return {
    kind: 'status',
    text: t[a.status] ?? tr(lang, '無資料', 'No data'),
    sortKey: 1e8 + ['not_departed', 'skipped', 'last_bus_gone', 'not_in_service', 'no_data'].indexOf(a.status),
    tier,
  };
}

import type { ArrivalStatus, Freshness, Arrival } from './types';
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
  kind: 'now' | 'minutes' | 'status' | 'stale';
  text: string;
  sortKey: number;
}
export const OVERDUE_S = 45;
export const etaUnconfirmed = (a: Pick<Arrival, 'status' | 'predictionExpiresAt'>, now: number): boolean =>
  a.status === 'unconfirmed' || (a.predictionExpiresAt !== undefined && now >= a.predictionExpiresAt);
export const unconfirmedEtaText = (lang: Lang): string => tr(lang, '到站時間未確認', 'Arrival time unconfirmed');

export function etaLabel(
  a: Arrival,
  sourceUpdatedAtArg: number | null,
  now: number,
  lang: Lang = DEFAULT_LANG,
  clock?: DeviceClockEstimate | null,
): EtaLabel {
  if (etaUnconfirmed(a, now)) return { kind: 'status', text: unconfirmedEtaText(lang), sortKey: 5e8 };
  const sourceUpdatedAt = a.sourceUpdatedAt !== undefined ? a.sourceUpdatedAt : sourceUpdatedAtArg;
  const f = freshness(sourceUpdatedAt, now, clock);
  if (f === 'stale' || f === 'unknown')
    return {
      kind: 'stale',
      text: f === 'stale' ? tr(lang, '資料過舊', 'Data too old') : tr(lang, '時間未知', 'Time unknown'),
      sortKey: 1e9,
    };
  const r = remainingSeconds(a, sourceUpdatedAt, now);
  if (
    r !== null &&
    a.etaSeconds !== null &&
    sourceUpdatedAt !== null &&
    a.etaSeconds - Math.round((now - sourceUpdatedAt) / 1000) < -OVERDUE_S
  )
    return { kind: 'status', text: tr(lang, '更新中', 'Updating'), sortKey: 5e8 }; // bus probably gone; wait for the next feed
  if (r !== null)
    return r < 60
      ? { kind: 'now', text: tr(lang, '進站中', 'Arriving'), sortKey: r }
      : { kind: 'minutes', text: tr(lang, `${Math.floor(r / 60)} 分`, `${Math.floor(r / 60)} min`), sortKey: r };
  const t: Record<string, string> = {
    not_departed: tr(lang, '未發車', 'Not departed'),
    skipped: tr(lang, '交管不停靠', 'Skipped (traffic control)'),
    last_bus_gone: tr(lang, '末班已過', 'Last bus gone'),
    not_in_service: tr(lang, '今日未營運', 'Not operating today'),
    no_data: tr(lang, '無資料', 'No data'),
  };
  return {
    kind: 'status',
    text: t[a.status] ?? tr(lang, '無資料', 'No data'),
    sortKey: 1e8 + ['not_departed', 'skipped', 'last_bus_gone', 'not_in_service', 'no_data'].indexOf(a.status),
  };
}

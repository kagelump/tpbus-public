// Visible refresh state for the stop sheet, and display ticks that age arrival estimates.
// A refresh result is not a freshness claim: an unchanged or unknown source clock stays exactly what it
// is while the app keeps showing the previous rows.
import { type Lang, tr, DEFAULT_LANG } from './i18n';
import { isCityRow } from './intercity';
import type { Arrival, ArrivalsResult, City } from './types';
/** `partial`: the update succeeded for one city and failed for the other; it is never reported as 已更新. */
export type RefreshPhase = 'loading' | 'ok' | 'reused' | 'unchanged' | 'partial' | 'error' | 'backoff' | 'inactive';

export interface RefreshState {
  phase: RefreshPhase;
  /** Failure retry deadline (ms epoch). Used for a visible countdown during backoff. */
  retryAt?: number | null;
}

/** Which visible surface an aging display tick must repaint. */
export type DisplayRefreshTarget = 'stop' | 'route' | null;

export type DisplayRefreshInput =
  | {
      screen: 'map' | 'stop';
      /** The stop sheet is open, even when it has no successful result yet. */
      stopOpen: boolean;
      stopResult: boolean;
      stopRefresh: RefreshState | null;
    }
  | { screen: 'route'; routeResult: boolean };

const hasRetryCountdown = (state: RefreshState | null): boolean => {
  const at = state?.retryAt;
  return at !== null && at !== undefined && Number.isFinite(at);
};

/**
 * Pick the visible surface whose text ages: previous rows shift with the source clock, and a failure
 * retry deadline counts down even before the first result exists. Rendering never fetches.
 */
export function displayRefreshTarget(s: DisplayRefreshInput): DisplayRefreshTarget {
  if (s.screen === 'route') return s.routeResult ? 'route' : null;
  if (s.screen === 'stop' && s.stopOpen && (s.stopResult || hasRetryCountdown(s.stopRefresh))) return 'stop';
  return null;
}

/** Start the recurring display refresh. Pollers own all fetching; this only repaints what is visible. */
export function startDisplayRefresh(
  read: () => DisplayRefreshInput,
  render: { stop: () => void; route?: () => void },
  intervalMs = 10_000,
): () => void {
  const timer = setInterval(() => {
    const target = displayRefreshTarget(read());
    if (target) render[target]?.();
  }, intervalMs);
  return () => clearInterval(timer);
}

/** Wording for a manual refresh / retry. `clock` is the source clock, not the fetch time. */
export function refreshStatusText(state: RefreshState | null, now: number, clock: string | null, lang: Lang = DEFAULT_LANG): string | null {
  if (!state) return null;
  const seconds =
    state.retryAt !== null && state.retryAt !== undefined && Number.isFinite(state.retryAt)
      ? Math.max(0, Math.ceil((state.retryAt - now) / 1000))
      : null;
  switch (state.phase) {
    case 'loading':
      return tr(lang, '正在更新到站時間…', 'Updating arrival times…');
    case 'ok':
      return clock
        ? tr(lang, `已更新 · 資料時間 ${clock}`, `Updated · source time ${clock}`)
        : tr(lang, '已更新 · 來源未提供更新時間', 'Updated · source did not provide an update time');
    case 'reused':
      return clock
        ? tr(lang, `使用近期取得的資料 · 資料時間 ${clock}`, `Using recently fetched data · source time ${clock}`)
        : tr(lang, '使用近期取得的資料 · 來源未提供更新時間', 'Using recently fetched data · source did not provide an update time');
    case 'unchanged':
      return clock
        ? tr(lang, `來源時間未更新 · 資料時間 ${clock}`, `Source time unchanged · source time ${clock}`)
        : tr(lang, '來源時間未更新 · 來源未提供更新時間', 'Source time unchanged · source did not provide an update time');
    case 'partial':
      return clock
        ? tr(lang, `部分來源更新失敗 · 資料時間 ${clock}`, `Some sources failed to update · source time ${clock}`)
        : tr(lang, '部分來源更新失敗', 'Some sources failed to update');
    case 'error':
      return seconds !== null && seconds > 0
        ? tr(lang, `更新失敗，約 ${seconds} 秒後自動重試`, `Update failed; retrying automatically in about ${seconds} seconds`)
        : tr(lang, '更新失敗，將自動重試', 'Update failed; retrying automatically');
    case 'backoff':
      return seconds !== null && seconds > 0
        ? tr(lang, `更新暫停，約 ${seconds} 秒後自動重試`, `Updates paused; retrying automatically in about ${seconds} seconds`)
        : tr(lang, '更新暫停，將自動重試', 'Updates paused; retrying automatically');
    case 'inactive':
      return tr(lang, '目前無法更新到站時間', 'Arrival times cannot be updated right now');
  }
}

/** How long ago the rows on screen were fetched (never negative), as the failure copy words it: seconds, then whole minutes. */
export function showingFetchedText(fetchedAt: number, now: number, lang: Lang): string {
  const s = Math.max(0, Math.round((now - fetchedAt) / 1000)),
    m = Math.floor(s / 60);
  return tr(
    lang,
    `，顯示 ${m ? `${m} 分鐘` : `${s} 秒`}前取得的資料`,
    `; showing data fetched ${m ? `${m} min` : `${s} second${s === 1 ? '' : 's'}`} ago`,
  );
}

/**
 * A failed update while earlier rows stay on screen (stop and route sheets). `fetchedAt` is when those rows were downloaded,
 * not their source clock: the rows themselves still age with the source clock.
 */
export const failedFetchAgeText = (fetchedAt: number, now: number, lang: Lang = DEFAULT_LANG): string =>
  failedFetchAgeParts(fetchedAt, now, lang).join('');
/** The same sentence in two parts: the fixed failure (a live region's whole text) and the age, which changes on every tick. */
export function failedFetchAgeParts(fetchedAt: number, now: number, lang: Lang = DEFAULT_LANG): [string, string] {
  return [tr(lang, '更新失敗', 'Update failed'), showingFetchedText(fetchedAt, now, lang)];
}

/** The automatic retry after a failure, counting down to the poller's backoff deadline (route sheet, next to the failure note). */
export function retryCountdownText(retryAt: number | null | undefined, now: number, lang: Lang = DEFAULT_LANG): string {
  const seconds = retryAt !== null && retryAt !== undefined && Number.isFinite(retryAt) ? Math.ceil((retryAt - now) / 1000) : 0;
  return seconds > 0
    ? tr(lang, `約 ${seconds} 秒後自動重試`, `Retrying automatically in about ${seconds} seconds`)
    : tr(lang, '將自動重試', 'Retrying automatically');
}

/** Phases that report on the single freshness line instead of getting a banner row of their own. */
export const INLINE_PHASES: ReadonlySet<RefreshPhase> = new Set<RefreshPhase>(['loading', 'ok', 'reused', 'unchanged']);

/**
 * Short suffix for the source-time line ("資料時間 13:29:00 · 已更新"). It never repeats the clock, which the line already
 * carries, so a routine refresh costs no extra row. Failures and pauses are actionable and keep their own row (refreshStatusText).
 */
export function refreshInlineText(state: RefreshState | null, lang: Lang = DEFAULT_LANG): string | null {
  switch (state?.phase) {
    case 'loading':
      return tr(lang, '更新中…', 'Updating…');
    case 'ok':
      return tr(lang, '已更新', 'Updated');
    case 'reused':
      return tr(lang, '使用近期取得的資料', 'Using recently fetched data');
    case 'unchanged':
      return tr(lang, '來源時間未更新', 'Source time unchanged');
    default:
      return null;
  }
}

/** What to say of each city whose own download failed (ArrivalsResult.failedSources) and that has rows in `arrivals`; `empty`: the city
 *  of a list without rows. The home sheet says it too. */
export function failedCityTexts(r: ArrivalsResult, arrivals: readonly Arrival[], lang: Lang, empty?: City): string[] {
  return (['tpe', 'ntpc'] as const)
    .filter(
      city =>
        r.failedSources?.includes(city) &&
        (arrivals.length ? arrivals.some(a => isCityRow(a) && a.routeId.startsWith('ntpc:') === (city === 'ntpc')) : empty === city),
    )
    .map(city => {
      const kept = (city === 'tpe' ? r.sourceUpdatedAt : r.ntpcSourceUpdatedAt) != null;
      const [zh, en] = city === 'tpe' ? ['臺北市', 'Taipei'] : ['新北市', 'New Taipei'];
      return kept
        ? tr(lang, `${zh}到站資料更新失敗，顯示較早的資料`, `${en} arrival update failed; showing earlier data`)
        : tr(lang, `${zh}到站資料暫時無法取得`, `${en} arrival times are unavailable right now`);
    });
}

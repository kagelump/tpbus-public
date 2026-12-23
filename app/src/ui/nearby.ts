// Pure text model for the nearby hint: a card only for errors; success and empty results are announced / toasted (no modal, no list). It never receives or prints coordinates:
// only counts, straight-line distance and names. bootstrap.ts paints the result into #maphint.
import type { NearbyResult } from '../core/nearby';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { resultSourceLabel } from '../core/scope';

export type NearbyFailure = 'denied' | 'off' | 'unavailable' | 'timeout' | 'unsupported' | 'invalid';
export type HintView =
  | {
      kind: 'error';
      reason: NearbyFailure;
      /** Times in a row this same failure came back (0 = first). A repeat means the retry changed nothing. */ repeat?: number;
      /** Running inside the iOS/Android app shell: Settings can be opened and OS wording applies. */ native?: boolean;
      /** The app shell's OS, when native. */ platform?: 'ios' | 'android';
      /** For 'denied': the permission state checked after the request. Android asks again until it reports 'denied'. */
      permission?: 'denied' | 'prompt';
    }
  | {
      kind: 'results';
      result: NearbyResult;
      /** Reported fix accuracy radius in metres, if the device gave one. */ accuracyM?: number | null;
    };
export type HintActionId = 'locate' | 'search' | 'settings';
export interface Hint {
  text: string;
  action: { id: HintActionId; label: string } | null;
  announce: string;
}

export function nearbyDistanceText(m: number, lang: Lang = DEFAULT_LANG): string {
  if (!Number.isFinite(m) || m < 0) return tr(lang, '距離未知', 'Distance unknown');
  if (m < 1000)
    return tr(lang, `直線約 ${Math.max(1, Math.round(m / 10) * 10)} 公尺`, `about ${Math.max(1, Math.round(m / 10) * 10)} m straight-line`);
  const km = m / 1000;
  return tr(
    lang,
    `直線約 ${km < 10 ? km.toFixed(1) : Math.round(km)} 公里`,
    `about ${km < 10 ? km.toFixed(1) : Math.round(km)} km straight-line`,
  );
}
export function nearbyRadiusText(m: number, lang: Lang = DEFAULT_LANG): string {
  if (!Number.isFinite(m) || m < 0) return tr(lang, '半徑未知', 'Radius unknown');
  return m < 1000
    ? tr(lang, `${Math.round(m)} 公尺`, `${Math.round(m)} m`)
    : tr(lang, `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} 公里`, `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km`);
}

/** A fix this coarse (Wi-Fi/cell, indoors) can rank the wrong side of the street or the wrong block. */
export const NEARBY_COARSE_ACCURACY_M = 150;
export function accuracyWarning(accuracyM: number | null | undefined, radiusM: number, lang: Lang = DEFAULT_LANG): string | null {
  if (typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM < NEARBY_COARSE_ACCURACY_M) return null;
  const a = nearbyRadiusText(accuracyM, lang);
  return accuracyM >= radiusM
    ? tr(
        lang,
        `定位誤差約 ${a}，大於搜尋半徑，站位與距離可能不準。請到空曠處再試一次，或直接搜尋站牌。`,
        `Location accuracy is about ${a}, greater than the search radius, so stops and distances may be inaccurate. Try again in the open or search for stops directly.`,
      )
    : tr(
        lang,
        `定位誤差約 ${a}，距離與排序可能不準，也可能分不清街道哪一側。`,
        `Location accuracy is about ${a}; distances, ordering and which side of the street may be inaccurate.`,
      );
}

export function nearbyHint(view: HintView, lang: Lang = DEFAULT_LANG): Hint {
  const search = { id: 'search' as const, label: tr(lang, '搜尋', 'Search') },
    retry = { id: 'locate' as const, label: tr(lang, '再試一次', 'Try again') },
    settings = { id: 'settings' as const, label: tr(lang, '開啟設定', 'Open Settings') };
  const hint = (text: string, o: Partial<Hint> = {}): Hint => ({ text, action: null, announce: text, ...o });
  switch (view.kind) {
    case 'error': {
      const again =
        (view.repeat ?? 0) > 0
          ? view.reason === 'denied'
            ? tr(lang, '仍然未允許定位，所以沒有變化。', 'Location is still not allowed, so nothing changed. ')
            : tr(lang, '再試一次仍然失敗。', 'The retry also failed. ')
          : '';
      switch (view.reason) {
        case 'denied':
          // Android after one "Don't allow" can still ask: ◎ (or Try again) shows the prompt again, so no Settings detour.
          if (view.native && view.platform === 'android' && view.permission === 'prompt')
            return hint(
              (view.repeat ?? 0) > 0
                ? tr(lang, '仍未允許定位。', 'Location still not allowed.')
                : tr(lang, '未允許定位。', 'Location not allowed.'),
              { action: retry },
            );
          // Android denied, or a state never read: this app's page in Settings (bootstrap opens it through the RideReminder plugin).
          if (view.native && view.platform === 'android')
            return hint(tr(lang, `${again}請在設定中允許此 App 使用定位。`, `${again}Allow location for this app in Settings.`), {
              action: settings,
            });
          return view.native
            ? hint(
                tr(
                  lang,
                  `${again}系統已拒絕定位，不會再次詢問。請到「設定」→「搭巴啦！」→「位置」改為「使用 App 期間」，或直接搜尋站牌。`,
                  `${again}The system denied location and will not ask again. In Settings, open Dabala! and change Location to While Using the App, or search for stops directly.`,
                ),
                { action: settings },
              )
            : hint(
                tr(
                  lang,
                  `${again}未允許定位。可在瀏覽器設定中開啟，或直接搜尋站牌。`,
                  `${again}Location was not allowed. You can enable it in browser settings, or search for stops directly.`,
                ),
                { action: search },
              );
        case 'off':
          // Android opens the device's location settings. iOS has no public link there (`app-settings:` is this app's own page, the wrong
          // place), so the card says where the switch is and retries. The web retries.
          if (view.native && view.platform === 'ios')
            return hint(
              tr(
                lang,
                `${(view.repeat ?? 0) > 0 ? '定位服務仍未開啟。' : '定位服務已關閉。'}請到「設定」→「隱私權與安全性」→「定位服務」開啟。`,
                `${(view.repeat ?? 0) > 0 ? 'Location Services is still off.' : 'Location Services is off.'} Turn it on in Settings → Privacy & Security → Location Services.`,
              ),
              { action: retry },
            );
          return hint(
            (view.repeat ?? 0) > 0
              ? tr(lang, '定位服務仍未開啟。', 'Location is still off.')
              : tr(lang, '定位服務已關閉。', 'Location is off.'),
            { action: view.native && view.platform === 'android' ? settings : retry },
          );
        case 'unsupported':
          return hint(tr(lang, '此裝置無法定位，請搜尋站牌。', 'This device cannot provide location. Please search for stops.'), {
            action: search,
          });
        case 'timeout':
          return hint(tr(lang, `${again}定位逾時。`, `${again}Location timed out.`), { action: retry });
        case 'invalid':
          return hint(tr(lang, `${again}取得的位置無效。`, `${again}The location received was invalid.`), { action: retry });
        default:
          return hint(tr(lang, `${again}無法取得位置。`, `${again}Could not get your location.`), { action: retry });
      }
    }
    case 'results': {
      const r = view.result;
      if (r.status === 'ok') {
        const first = r.items[0]!,
          n = r.items.length,
          dist = nearbyDistanceText(first.distanceM, lang);
        const warn = accuracyWarning(view.accuracyM, r.radiusM, lang);
        return hint(
          tr(
            lang,
            `${warn ? `${warn} ` : ''}直線 ${nearbyRadiusText(r.radiusM, lang)}內有 ${n} 個站位。${resultSourceLabel(lang)}`,
            `${warn ? `${warn} ` : ''}${n} boarding sides within ${nearbyRadiusText(r.radiusM, lang)} straight-line. ${resultSourceLabel(lang)}`,
          ),
          {
            announce: tr(
              lang,
              `附近 ${n} 個站位，最近：${first.name}，${dist}。${resultSourceLabel(lang)}`,
              `${n} nearby boarding sides; nearest: ${first.name}, ${dist}. ${resultSourceLabel(lang)}`,
            ),
          },
        );
      }
      const nearest =
        r.nearestIndexedM === null
          ? ''
          : tr(
              lang,
              `最近的已收錄站位${nearbyDistanceText(r.nearestIndexedM, lang)}。`,
              `The nearest indexed boarding side is ${nearbyDistanceText(r.nearestIndexedM, lang)} away. `,
            );
      const empty =
        r.status === 'outside'
          ? tr(
              lang,
              `你的位置離目前資料來源收錄的站位很遠。${nearest}`,
              `Your location is far from the boarding sides in the current source. ${nearest}`,
            )
          : tr(
              lang,
              `${nearbyRadiusText(r.radiusM, lang)}內沒有目前資料來源收錄的站位。${nearest}`,
              `No boarding sides from the current source within ${nearbyRadiusText(r.radiusM, lang)}. ${nearest}`,
            );
      return hint(empty.trim(), { action: search });
    }
  }
}

export const geolocationFailure = (code: unknown): NearbyFailure =>
  code === 1 ? 'denied' : code === 2 ? 'unavailable' : code === 3 ? 'timeout' : 'unavailable';
/** A rejected location request as a failure: an answer with invalid coordinates (data/location's InvalidFixError) is 'invalid'. */
export const locateFailure = (e: unknown): NearbyFailure =>
  (e as { invalid?: unknown })?.invalid === true
    ? 'invalid'
    : (e as { off?: unknown })?.off === true
      ? 'off'
      : geolocationFailure((e as { code?: unknown })?.code);
/** The permission state a refusal carried (data/location's NotAllowedError), if any. */
export const refusedPermission = (e: unknown): 'denied' | 'prompt' | undefined => {
  const p = (e as { permission?: unknown })?.permission;
  return p === 'denied' || p === 'prompt' ? p : undefined;
};

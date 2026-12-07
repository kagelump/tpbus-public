// Source-scope wording shared by search, nearby, route detail and About (issue #11).
// The Taipei City and New Taipei City feeds are dataset scopes, not geographic boundaries: the parsers keep every valid
// feed coordinate, and absence from these sources must never be turned into a jurisdiction claim.
import { type Lang, tr } from './i18n';

/** General description used where the product explains its data source. */
export const sourceScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '資料來源是臺北市與新北市公車開放資料。範圍以資料集實際收錄的站位與路線為準，不是地理位置或行政區界線；部分跨縣市服務可能未收錄，來源站序也可能不完整。',
    'The sources are the Taipei City and New Taipei City bus open-data feeds. Their scope is the stops and routes actually included in the datasets, not a geographic location or jurisdiction boundary. Some services that run into other cities or counties may be missing, and source stop sequences may be incomplete.',
  );

/** Search no-result state: the full no-match/source caveat, never a claim that no service exists. */
export const searchScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '搜尋只涵蓋目前資料來源（臺北市與新北市公車開放資料）；部分跨縣市站位與路線可能未收錄。沒有結果只表示目前來源沒有符合項目，不代表實際上沒有服務。',
    'Search covers only the current sources, the Taipei City and New Taipei City bus feeds; some stops and routes in other cities or counties may be missing. No result means no match in the current source, not that no service exists.',
  );

/** Successful result lists: one short source label after the actions, not a blocking disclaimer. */
export const resultSourceLabel = (lang: Lang): string =>
  tr(lang, '資料來源：臺北市、新北市公車開放資料', 'Source: Taipei City and New Taipei City bus open data');

/** Nearby intro/explanation (the radius and straight-line wording stays in the nearby renderer). */
export const nearbyResultsScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '以下結果只涵蓋目前資料來源（臺北市與新北市公車開放資料）收錄的站位；部分跨縣市站位可能未收錄。',
    'Results cover only boarding sides included in the current sources, the Taipei City and New Taipei City bus feeds; some stops in other cities or counties may be missing.',
  );

/** Nearby no-result and distant-index states: these cannot prove absence or jurisdiction. */
export const nearbyEmptyScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '這只表示指定半徑內沒有目前資料來源（臺北市與新北市公車開放資料）收錄的站位；部分跨縣市服務可能未收錄。不代表附近一定沒有站牌，也不能證明這裡屬於或超出任何行政區或服務範圍。',
    'This only means no boarding side from the current sources, the Taipei City and New Taipei City bus feeds, is within the radius. Some services in other cities or counties may be missing. It does not prove there are no stops nearby, and it cannot establish which jurisdiction or service area this location is in.',
  );

/** Route detail: show the source sequence without asserting that it is complete or clipped. */
export const routeSequenceScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '站序依目前臺北市、新北市公車資料來源呈現；來源站序可能不完整，部分跨縣市服務也可能未收錄。',
    'The stop sequence is shown as published by the current Taipei City and New Taipei City bus sources; source sequences may be incomplete, and some services in other cities or counties may be missing.',
  );

/** Compact route views: same truth, shorter wording, never omitted. */
export const routeSequenceScopeCompactNote = (lang: Lang): string =>
  tr(lang, '來源站序可能不完整；跨市服務可能未收錄。', 'Source sequences may be incomplete; cross-border services may be missing.');

/** About: the full source-scope statement, including how New Taipei data reaches the app. */
export const aboutScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '本應用使用臺北市政府與新北市政府的公車開放資料；新北市資料因未開放瀏覽器直接存取，經由本專案的轉送伺服器取得。範圍以資料集實際收錄的站位與路線為準，不是地理裁切或行政區界線；部分跨縣市服務可能未收錄，來源站序也可能不完整，未顯示不代表現場沒有。',
    "This app uses the Taipei City Government and New Taipei City Government bus open data; New Taipei data is relayed through this project's proxy because it cannot be called from a browser directly. Their scope is the stops and routes actually included in the datasets, not a geographic clip or jurisdiction boundary. Some services in other cities or counties may be missing, and source stop sequences may be incomplete; absence here does not mean absence on the ground.",
  );

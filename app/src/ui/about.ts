// About page (opened from the ⋯ menu): what the app is, data sources and licences, map/derived-data attribution (ODbL), privacy and support links. Pure enough to unit-test.
import { esc } from './cards';
import { type Lang, tr, DEFAULT_LANG } from '../core/i18n';
import { aboutScopeNote } from '../core/scope';
import { SITE_ORIGIN } from '../config';
import { mascotSvg } from './mascot';

export interface AboutPlatforms {
  snapshot: string;
  stats?: { matchedPct: number };
}
export function renderAboutHtml(
  lang: Lang = DEFAULT_LANG,
  b?: AboutPlatforms | null,
  version?: string,
  channel: 'production' | 'beta' = 'production',
  native?: { platform: 'ios' | 'android'; version: string } | null,
  /** What the "Share usage and diagnostics" switch (Settings → Privacy) sends in this build; null where it sends neither. */
  telemetry: { analytics: boolean; diagnostics: boolean } | null = null,
): string {
  const sent =
    telemetry?.analytics && telemetry.diagnostics
      ? tr(lang, '使用情況與診斷資料', 'usage and diagnostic data')
      : telemetry?.analytics
        ? tr(lang, '使用情況資料', 'usage data')
        : telemetry?.diagnostics
          ? tr(lang, '診斷資料', 'diagnostic data')
          : '';
  const link = (path: string, zh: string, en: string) =>
    `<a href="${SITE_ORIGIN}${path}" target="_blank" rel="noopener">${tr(lang, zh, en)}</a>`;
  const coverage = b
    ? tr(
        lang,
        `，資料日期 ${esc(b.snapshot.slice(0, 10))}，約 ${b.stats?.matchedPct ?? '?'}% 的站位有對應月台`,
        `, data date ${esc(b.snapshot.slice(0, 10))}, about ${b.stats?.matchedPct ?? '?'}% of boarding sides have a matching platform`,
      )
    : '';
  const nativeName = native ? (native.platform === 'ios' ? 'iOS' : 'Android') : '';
  const verText = version
    ? native
      ? `${nativeName} ${esc(native.version)} / OTA ${esc(version)}`
      : `${tr(lang, '版本', 'Version')} ${esc(version)}`
    : '';
  return `<section class="about-app">${mascotSvg('default', { bubble: 'dots', className: 'about-mascot' })}<p class="about-name"><b>${tr(lang, '搭巴啦！', 'Dabala!')}</b>${version ? ` <span class="about-ver" data-about-action="ver">${verText}${channel === 'beta' ? tr(lang, ' · 測試通道', ' · beta channel') : ''}</span>` : ''}</p>
  <p>${tr(
    lang,
    '<b>非官方應用。</b>本應用與臺北市政府、新北市政府及任何公車業者無隸屬關係，到站時間可能與實際不符。',
    '<b>Unofficial app.</b> Not affiliated with the Taipei or New Taipei City Governments or any bus operator. Arrival times may not match reality.',
  )}</p></section>
  <h3>${tr(lang, '資料來源', 'Data sources')}</h3>
  <p>${tr(
    lang,
    '公車到站資料：臺北市政府資料開放平臺（臺北市公車動態資訊），依政府資料開放授權條款第 1 版。新北市公車路線、站位與預估到站時間資料（新北市政府交通局）經由臺北市公車動態資訊中心發布取得；新北市資料的授權條款尚未獲得確認。新北市到站資料約每 5 秒更新一次，並附有資料時間，但實際更新頻率可能不同。',
    'Bus arrival data: Taipei City Government Open Data Platform (Taipei City Bus Real-time Information), under the Government Open Data License, version 1. New Taipei City bus routes, stop locations and estimated arrival times (New Taipei City Transportation Department) are obtained as published through the Taipei City Bus Real-time Information service; the licence terms for the New Taipei data have not been confirmed. New Taipei arrival data updates roughly every 5 seconds and carries a data time, but the actual update rate may vary.',
  )}</p>
  <p class="about-scope">${esc(aboutScopeNote(lang))}</p>
  <h3>${tr(lang, '地圖與衍生資料', 'Map and derived data')}</h3>
  <p>${tr(lang, '地圖：', 'Map: ')}© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>${tr(lang, '（ODbL），圖磚 OpenMapTiles／', ' (ODbL), tiles OpenMapTiles / ')}<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>.</p>
  <p>${tr(lang, '候車月台與安全島：衍生自 OpenStreetMap（ODbL）', 'Bus platforms and traffic islands: derived from OpenStreetMap (ODbL)')}${coverage}${tr(
    lang,
    '。<b>沒有畫出月台代表 OSM 上沒有對應資料，不代表現場沒有。</b>道路分隔與月台寬度為示意，非測量資料；比對為自動進行，未經實地查核。',
    '. <b>No drawn platform means OSM has no matching data, not that none exists on the ground.</b> Road separation and platform widths are indicative, not surveyed; matching is automatic and has not been field-checked.',
  )}</p>
  <p>${tr(
    lang,
    '斑馬線：依 OpenStreetMap 標記為斑馬線／標線行人穿越道的路徑繪製，條紋寬度為示意；部分僅有點位的斑馬線，方向由所在道路推算。<b>BRT 中央月台為推測</b>：站位位於公車專用道上且道路兩側皆有車道時，假設該處有中央分隔月台（長約 30 公尺），並非實地測量。',
    'Zebra crossings: drawn from paths tagged in OpenStreetMap as zebra/marked pedestrian crossings; stripe width is indicative. Some crossings only have a node, so their direction is inferred from the road. <b>BRT median platforms are an assumption</b>: when a boarding side is on a busway with carriageways on both sides, a median platform (about 30 m long) is assumed, not surveyed.',
  )}</p>
  <p>${tr(
    lang,
    '路線規劃的步行時間：依 OpenStreetMap（ODbL）的步道與道路估算，步速約每分鐘 75 公尺，過馬路與樓梯另加時間；地圖沒有的人行道或捷徑不會算入，時間仍為估計。',
    'Walking times in trip plans: estimated along OpenStreetMap (ODbL) walkways and roads at about 75 m a minute, with time added for crossings and stairs; sidewalks or shortcuts missing from the map are not counted, and the times remain estimates.',
  )}</p>
  <p>${tr(
    lang,
    'YouBike 2.0：站點取自交通部 TDX，即時車數取自臺北市政府（政府資料開放授權條款第 1 版）。與 YouBike 無關。',
    'YouBike 2.0: stations from MOTC TDX, live Taipei counts from Taipei City (Open Government Data License v1). Not affiliated with YouBike.',
  )}</p>
  <p>${tr(
    lang,
    '捷運路線、車站、出口、班距與首末班車：交通部 TDX 運輸資料流通服務（臺北捷運、新北捷運、桃園捷運），政府資料開放授權條款第 1 版，資料日期 2026-12-10。捷運無即時列車資料，班距為時刻表資訊。',
    'MRT lines, stations, exits, frequencies and first/last trains: MOTC TDX (Taipei Metro, New Taipei Metro, Taoyuan Metro), Open Government Data License v1, data of 2026-12-10. There is no live train data; frequencies come from the timetable.',
  )}</p>
  <p>${tr(
    lang,
    '<b>剛離站為推斷</b>：官方資料沒有車輛離站狀態，本應用在某站預估由進站中改為下一班（或未發車／末班已過）時，推斷前一班剛離站，約顯示一分鐘；之後若又出現即將進站的預估即撤回，可能有誤。',
    '<b>"Just left" is inferred</b>: the official data has no departure status, so when a stop\'s estimate rolls over from a due bus to the next one (or to not departed / last bus gone) the app infers the previous bus just left and shows it for about a minute; it is withdrawn if a due estimate reappears, and can be wrong.',
  )}</p>
  <p>${tr(lang, '衍生資料依 ODbL 提供下載：', 'The derived data is available to download under the ODbL: ')}${link('/data/', '資料與授權頁面', 'data and licences page')}${tr(lang, '。', '.')}</p>
  <h3>${tr(lang, '隱私與支援', 'Privacy and support')}</h3>
  <p>${
    sent
      ? tr(
          lang,
          `本應用沒有帳號或廣告。您的 GPS 座標只在裝置上使用，不會傳送；但載入的地圖圖磚會讓地圖服務得知您檢視的大致區域。「設定 → 隱私權」中的「分享使用情況與診斷資料」開啟時，App 會傳送${sent}，不含 GPS 位置或搜尋內容，並附上這支 App 的安裝識別碼；您可以隨時關閉。`,
          `No accounts or ads. Your GPS coordinates stay on your device and are never transmitted; the map tiles you load tell the map provider roughly which area you are viewing. While “Share usage and diagnostics” (Settings → Privacy) is on, the app sends ${sent}, without your GPS location or search text, together with this app’s installation ID. You can turn it off at any time.`,
        )
      : tr(
          lang,
          '本應用沒有帳號、分析或廣告。您的 GPS 座標只在裝置上使用，不會傳送；但載入的地圖圖磚會讓地圖服務得知您檢視的大致區域。',
          'No accounts, analytics or ads. Your GPS coordinates stay on your device and are never transmitted; the map tiles you load do tell the map provider roughly which area you are viewing.',
        )
  }</p>
  <ul class="about-links"><li>${link(lang === 'en' ? '/privacy/' : '/privacy/zh-Hant/', '隱私權政策', 'Privacy policy')}</li><li>${link('/support/', '支援與聯絡', 'Support and contact')}</li></ul>`;
}

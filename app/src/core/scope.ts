// Source-scope wording shared by search, nearby, route detail and About.
// The Taipei City and New Taipei City feeds are dataset scopes, not geographic boundaries: the parsers keep every valid
// feed coordinate, and absence from these sources must never be turned into a jurisdiction claim.
import { type Lang, tr } from './i18n';

/** General description used where the product explains its data source. */
export const sourceScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '資料來源是臺北市與新北市公車開放資料，以及交通部 TDX 的其他縣市公車與公路客運路線與時刻表；其他縣市的資料在地圖移到當地時才會載入。範圍以資料集實際收錄的站位與路線為準，不是地理位置或行政區界線；部分跨縣市服務可能未收錄，來源站序也可能不完整。',
    "The sources are the Taipei City and New Taipei City bus open-data feeds, and other cities' buses and the Highway Bureau intercity routes and timetables from the Ministry of Transportation's TDX; other cities' data loads when the map shows them. Their scope is the stops and routes actually included in the datasets, not a geographic location or jurisdiction boundary. Some services that run into other cities or counties may be missing, and source stop sequences may be incomplete.",
  );

/** Search no-result state: the full no-match/source caveat, never a claim that no service exists. */
export const searchScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '搜尋只涵蓋目前資料來源（臺北市與新北市公車開放資料、已載入的其他縣市公車與公路客運時刻表）；其他縣市的路線在地圖移到當地後才會載入，部分跨縣市站位與路線可能未收錄。沒有結果只表示目前來源沒有符合項目，不代表實際上沒有服務。',
    "Search covers only the current sources, the Taipei City and New Taipei City bus feeds and the timetables loaded for other cities' buses and intercity coaches; other cities' routes load once the map shows them, and some stops and routes in other cities or counties may be missing. No result means no match in the current source, not that no service exists.",
  );

/** Successful result lists: one short source label after the actions, not a blocking disclaimer. */
export const resultSourceLabel = (lang: Lang): string =>
  tr(
    lang,
    '資料來源：臺北市、新北市公車開放資料；其他縣市與公路客運：交通部 TDX',
    'Source: Taipei City and New Taipei City bus open data; other cities and intercity: MOTC TDX',
  );

/** Nearby intro/explanation (the radius and straight-line wording stays in the nearby renderer). */
export const nearbyResultsScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '以下結果只涵蓋目前資料來源（臺北市與新北市公車開放資料、其他縣市公車與公路客運時刻表）收錄的站位；部分跨縣市站位可能未收錄。',
    "Results cover only boarding sides included in the current sources, the Taipei City and New Taipei City bus feeds and the timetables of other cities' buses and intercity coaches; some stops in other cities or counties may be missing.",
  );

/** Route detail: show the source sequence without asserting that it is complete or clipped. */
export const routeSequenceScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '站序依目前臺北市、新北市公車、其他縣市公車及公路客運資料來源呈現；來源站序可能不完整，部分跨縣市服務也可能未收錄。',
    "The stop sequence is shown as published by the current Taipei City, New Taipei City, other cities' and Highway Bureau bus sources; source sequences may be incomplete, and some services in other cities or counties may be missing.",
  );

/** Compact route views: same truth, shorter wording, never omitted. */
export const routeSequenceScopeCompactNote = (lang: Lang): string =>
  tr(lang, '來源站序可能不完整；跨市服務可能未收錄。', 'Source sequences may be incomplete; cross-border services may be missing.');

/** About: the full source-scope statement, including how New Taipei data reaches the app. */
export const aboutScopeNote = (lang: Lang): string =>
  tr(
    lang,
    '本應用使用臺北市政府與新北市政府的公車開放資料；新北市資料因未開放瀏覽器直接存取，經由本專案的轉送伺服器取得。其他縣市公車與公路客運的路線、站序與時刻表來自交通部運輸資料流通服務（TDX），依政府資料開放授權條款使用；臺北–基隆客運與基隆市公車的即時資料來自基隆市公車動態資訊，臺南市公車的即時資料來自臺南市公車動態資訊（2384.tainan.gov.tw），桃園市公車的即時資料來自桃園市公車動態資訊（tao.ibus.lhy.com.tw），新竹市、新竹縣與雲林縣公車的即時資料分別來自新竹市（hisatisfy.hccg.gov.tw）、新竹縣（ibus.hsinchu.gov.tw）與雲林縣（ebus.yunlin.gov.tw）公車動態資訊，臺中市公車的即時資料來自臺中市公車動態資訊（citybus.taichung.gov.tw），宜蘭縣、花蓮縣、臺東縣、澎湖縣、嘉義市、嘉義縣、苗栗縣、南投縣、彰化縣與屏東縣公車的即時資料來自公路局公路客運即時動態資訊網（www.taiwanbus.tw）。範圍以資料集實際收錄的站位與路線為準，不是地理裁切或行政區界線；部分跨縣市服務可能未收錄，來源站序也可能不完整，未顯示不代表現場沒有。',
    "This app uses the Taipei City Government and New Taipei City Government bus open data; New Taipei data is relayed through this project's proxy because it cannot be called from a browser directly. Other cities' bus and Highway Bureau intercity routes, stop sequences and timetables come from the Ministry of Transportation's Transport Data eXchange (TDX), under the Open Government Data License; live times for the Taipei–Keelung coaches and Keelung's city buses come from Keelung City's bus information service, for Tainan's city buses from Tainan City's bus information service (2384.tainan.gov.tw), for Taoyuan's city buses from Taoyuan City's bus information service (tao.ibus.lhy.com.tw), for Hsinchu City's, Hsinchu County's and Yunlin County's buses from their respective bus information services (hisatisfy.hccg.gov.tw, ibus.hsinchu.gov.tw and ebus.yunlin.gov.tw), for Taichung's city buses from Taichung City's bus information service (citybus.taichung.gov.tw), and for the buses of Yilan, Hualien, Taitung, Penghu, Chiayi City and County, Miaoli, Nantou, Changhua and Pingtung from the Highway Bureau's bus information service (www.taiwanbus.tw). Their scope is the stops and routes actually included in the datasets, not a geographic clip or jurisdiction boundary. Some services in other cities or counties may be missing, and source stop sequences may be incomplete; absence here does not mean absence on the ground.",
  );

import { inlineLocateIcon, tierMark } from './icons';
// Pure renderer for the zero-state sheet on the free map: state → HTML. bootstrap.ts owns the DOM, the drawer and the poller.
// Peek and mid show the glance (a carousel of boarding-side cards, then the nearby list); full shows the 附近 | 收藏 | 最近 tabs.
// Distances are straight-line and the sheet says so; a coarse fix says it may rank the wrong side of the street.
import type { DeviceClockEstimate } from '../core/device-clock';
import type { ArrivalsResult } from '../core/types';
import type { HomeModel, HomeRecent, HomeSide } from '../core/zero-state';
import { originIsCoarse } from '../core/zero-state';
import { etaLabel, tierSuffix, type EtaLabel } from '../core/status';
import { type Lang, tr } from '../core/i18n';
import { accuracyWarning, nearbyHint } from './nearby';
import { farText, howFarHtml, howFarWords } from './walk-label';
import { disp, esc, mins, routeNameFor } from './cards';
import { buttonNameHtml } from './button-name';
import { mascotSvg } from './mascot';

export type HomeTab = 'nearby' | 'starred' | 'recent';
export const HOME_TABS: readonly HomeTab[] = ['nearby', 'starred', 'recent'];
/** Where location stands for the sheet: a fix to rank from, or why there is none. */
export type HomeLocation = 'ok' | 'locating' | 'off' | 'denied' | 'unsupported';

export interface HomeEta {
  route: string;
  /** Minutes, or null for 進站中 / a source status. */
  minutes: number | null;
  /** 進站中 / Arriving, or the source status (未發車…) when nothing is timed. */
  text: string | null;
  /** A timed row's label: its time as drawn (minutes, a timetable clock time, a headway) and its tier. */
  label?: EtaLabel;
}

/**
 * The next buses at one side: the soonest timed ones (at most `n`); with none timed, up to `n` routes with their source status.
 * null while the side's arrivals have not loaded (no result, or a result fetched for other sides: `covered` lists the sides it was
 * fetched for); [] when the source has no rows for it.
 */
export function homeEtas(
  locationId: string,
  result: ArrivalsResult | null,
  now: number,
  lang: Lang,
  n = 3,
  covered?: ReadonlySet<string> | null,
  deviceClock?: DeviceClockEstimate | null,
): HomeEta[] | null {
  if (!result || (covered && !covered.has(locationId))) return null;
  const rows = result.arrivals
    .filter(a => a.locationId === locationId)
    .map(a => ({ a, e: etaLabel(a, result.sourceUpdatedAt, now, lang, deviceClock) }));
  const timed = rows.filter(x => x.e.kind === 'now' || x.e.kind === 'minutes').sort((x, y) => x.e.sortKey - y.e.sortKey);
  if (timed.length)
    return timed.slice(0, n).map(({ a, e }) => ({
      route: disp(routeNameFor(a, lang)),
      minutes: e.kind === 'minutes' && e.parts?.unit && !e.parts.prefix ? mins(e.sortKey) : null,
      text: e.kind === 'now' ? tr(lang, '進站中', 'Arriving') : e.kind === 'minutes' && !(e.parts?.unit && !e.parts.prefix) ? e.text : null,
      label: e,
    }));
  return rows
    .sort((x, y) => x.e.sortKey - y.e.sortKey)
    .slice(0, n)
    .map(({ a, e }) => ({ route: disp(routeNameFor(a, lang)), minutes: null, text: e.text }));
}

const etaChip = (e: HomeEta) => {
  const mark = e.label ? tierMark(e.label.tier, e.label.pending) : '';
  const p = e.label?.kind === 'minutes' ? e.label.parts : undefined;
  if (p)
    return `<span class="he"><span class="r">${esc(e.route)}</span>${p.prefix ? `<i>${esc(p.prefix)}</i>` : ''}<b>${esc(p.value)}</b>${p.unit ? `<i>${esc(p.unit)}</i>` : ''}${mark}</span>`;
  return `<span class="he st"><span class="r">${esc(e.route)}</span><i>${esc(e.text ?? '')}</i>${mark}</span>`;
};
const etaText = (e: HomeEta, lang: Lang) => {
  const tier = e.label ? tierSuffix(e.label.tier, lang, e.label.pending) : '';
  return e.minutes !== null
    ? tr(lang, `${e.route} ${e.minutes} 分`, `${e.route} ${e.minutes} min`) + tier
    : `${e.route} ${e.label?.kind === 'minutes' ? e.label.text : (e.text ?? '')}${tier}`;
};
/** Straight-line metres from you to a side: walk times are always from you, whatever the sheet ranks from (a stop, the map centre). */
const fromYou = (s: HomeSide, c: EtaContext) => (c.fromYou ? c.fromYou(s) : s.distanceM);
/** The side's direction, then how far it is on foot (ui/walk-label, as search shows it). HTML. */
const subLine = (s: HomeSide, c: EtaContext) => {
  const far = howFarHtml(fromYou(s, c), c.lang);
  return esc(s.direction) + (s.direction && far ? ' · ' : '') + far;
};
const spoken = (s: HomeSide, etas: HomeEta[] | null, c: EtaContext, failed = false) =>
  [
    s.starred ? tr(c.lang, '已收藏', 'Starred') : '',
    s.name,
    s.direction,
    howFarWords(fromYou(s, c), c.lang),
    etas === null
      ? failed
        ? tr(c.lang, '暫時無法取得到站時間', 'Arrivals unavailable for now')
        : tr(c.lang, '到站時間載入中', 'Loading arrivals')
      : etas.length
        ? etas.map(e => etaText(e, c.lang)).join(tr(c.lang, '、', ', '))
        : tr(c.lang, '無預估', 'No estimate'),
  ]
    .filter(Boolean)
    .join(tr(c.lang, '，', ', '));

function etaStrip(etas: HomeEta[] | null, lang: Lang, failed = false): string {
  if (etas === null && failed) return `<span class="he-wait">${tr(lang, '暫時無法取得到站時間', 'Arrivals unavailable for now')}</span>`;
  if (etas === null) return `<span class="he-wait">${tr(lang, '載入到站時間…', 'Loading arrivals…')}</span>`;
  if (!etas.length) return `<span class="he-wait">${tr(lang, '無預估', 'No estimate')}</span>`;
  return etas.map(e => etaChip(e)).join('');
}

/** What a card or row needs to show times: the latest result, the sides it covers, and whether the poll has failed without one. */
export interface EtaContext {
  result: ArrivalsResult | null;
  now: number;
  lang: Lang;
  /** The device clock's offset from trusted time (core/device-clock), when measured. */
  deviceClock?: DeviceClockEstimate | null;
  /** The sides `result` was fetched for; a side outside it reads as not loaded, never as "no estimate". */
  covered?: ReadonlySet<string> | null;
  /** The poll for the current sides failed before answering: say times are unavailable instead of loading. */
  failed?: boolean;
  /** Straight-line metres from the person to a side, or null without a fix (default: the sheet's own distance, from its origin). */
  fromYou?: (s: HomeSide) => number | null;
}

/** The map's stop marker in small (the white bus on the highlight square, as NativeRendererController draws it): the card in view wears it,
 *  so card and stop read as one. The square's colour comes from CSS (MARK_ACTIVE_HEX); the cut-outs use currentColor. */
const BUS_LOGO =
  '<svg viewBox="0 0 20 20" focusable="false"><rect x="3.9" y="6.3" width="1.1" height="2.8" rx=".55" fill="#fff"/><rect x="15" y="6.3" width="1.1" height="2.8" rx=".55" fill="#fff"/><rect x="5" y="3.4" width="10" height="11.6" rx="2.3" fill="#fff"/><rect x="7.6" y="4.3" width="4.8" height="1" rx=".5" fill="currentColor"/><rect x="6.3" y="6" width="7.4" height="4.4" rx=".9" fill="currentColor"/><circle cx="7.5" cy="12.6" r="1" fill="currentColor"/><circle cx="12.5" cy="12.6" r="1" fill="currentColor"/><rect x="6" y="14.4" width="2.3" height="2.4" rx=".8" fill="#fff"/><rect x="11.7" y="14.4" width="2.3" height="2.4" rx=".8" fill="#fff"/></svg>';

/** One carousel card: name, direction and distance, then the next buses. A tap opens the stop view on that side. */
export function homeCard(s: HomeSide, c: EtaContext): string {
  const { lang, failed = false } = c,
    etas = homeEtas(s.locationId, c.result, c.now, lang, 3, c.covered, c.deviceClock);
  return `<button type="button" class="hc${s.starred ? ' starred' : ''}" data-loc="${esc(s.locationId)}" data-focus-key="home:card:${esc(s.locationId)}">${buttonNameHtml(spoken(s, etas, c, failed))}<span class="hc-name" aria-hidden="true"><span class="hc-pin">${BUS_LOGO}</span><span class="hc-title">${s.starred ? '<span class="star">★</span>' : ''}${esc(s.name)}</span></span><span class="hc-sub" aria-hidden="true">${subLine(s, c)}</span><span class="hc-etas" aria-hidden="true">${etaStrip(etas, lang, failed)}</span></button>`;
}

/** One list row: name, direction and distance, and the next bus. `unstar` adds a ★ button that removes the favourite. */
export function homeRow(s: HomeSide, c: EtaContext, unstar = false): string {
  const { lang, failed = false } = c,
    etas = homeEtas(s.locationId, c.result, c.now, lang, 1, c.covered, c.deviceClock),
    first = etas?.[0];
  const eta =
    etas === null
      ? `<span class="hr-eta wait" aria-hidden="true">${failed ? '–' : '…'}</span>`
      : first
        ? `<span class="hr-eta" aria-hidden="true">${etaChip(first)}</span>`
        : '<span class="hr-eta wait" aria-hidden="true">–</span>';
  const remove = unstar
    ? `<button type="button" class="hr-unstar" data-unstar="${esc(s.locationId)}" data-focus-key="home:unstar:${esc(s.locationId)}" aria-label="${esc(tr(lang, `移除收藏：${s.name} ${s.direction}`, `Remove from favorites: ${s.name} ${s.direction}`))}">★</button>`
    : '';
  return `<li class="hr-item"><button type="button" class="hr" data-loc="${esc(s.locationId)}" data-focus-key="home:row:${esc(s.locationId)}">${buttonNameHtml(spoken(s, etas, c, failed))}${s.starred && !unstar ? '<span class="star" aria-hidden="true">★</span>' : ''}<span class="hr-text" aria-hidden="true"><b>${esc(s.name)}</b><small>${subLine(s, c)}</small></span>${eta}</button>${remove}</li>`;
}

function routeRow(r: Extract<HomeRecent, { kind: 'route' }>, lang: Lang): string {
  const name = disp(r.name),
    to = tr(lang, `往 ${r.toward}`, `to ${r.toward}`);
  return `<li class="hr-item"><button type="button" class="hr route" data-route="${esc(r.routeId)}" data-dir="${r.direction}" data-focus-key="home:route:${esc(r.routeId)}">${buttonNameHtml(tr(lang, `路線 ${name}，${to}`, `Route ${name}, ${to}`))}<span class="hr-badge" aria-hidden="true">${esc(name)}</span><span class="hr-text" aria-hidden="true"><b>${esc(to)}</b><small>${tr(lang, '路線', 'Route')}</small></span></button></li>`;
}

/** The note above the carousel, if any: location off or denied (with its button), a stop the person left, or a coarse fix. */
export function homeNote(model: HomeModel, location: HomeLocation, lang: Lang, native = false): string {
  const note = (title: string, sub: string, action?: { id: string; label: string }) =>
    `<div class="home-note" role="note"><span class="hn-text"><b>${esc(title)}</b>${sub ? `<small>${esc(sub).replace('◎', inlineLocateIcon(esc(tr(lang, '定位按鈕', 'the locate button'))))}</small>` : ''}</span>${action ? `<button type="button" class="hn-btn" data-home-action="${action.id}" data-focus-key="home:action:${action.id}">${esc(action.label)}</button>` : ''}</div>`;
  // Ranked around a stop they left: ◎ on the map ranks from them again. With location off or denied, ◎ cannot (it cannot open
  // Settings): the note keeps the way to turn it on instead.
  const turnOn =
    location === 'denied'
      ? native
        ? { id: 'settings', label: tr(lang, '開啟設定', 'Open Settings') }
        : { id: 'locate', label: tr(lang, '再試一次', 'Try again') }
      : location === 'off'
        ? { id: 'locate', label: tr(lang, '開啟定位', 'Turn on') }
        : undefined;
  const youHint = (ranked: string, rankedEn: string) =>
    turnOn
      ? tr(lang, `${ranked}，定位未開啟`, `${rankedEn}; location is off`)
      : tr(lang, `${ranked}，按 ◎ 改回你的位置`, `${rankedEn}; ◎ ranks from you`);
  // A map-centre origin needs no note: the map above is the context. Only location off or denied still says so, with its button.
  const area = model.origin?.source === 'area';
  if (area && !turnOn) return '';
  if (model.origin?.source === 'stop') {
    // The stop the person left (docs/stop-sheet-peek-design.md): its neighbourhood until ◎ or a pan.
    const pin = model.nearby.find(s => s.locationId === model.origin!.pin)?.name;
    return note(
      pin ? tr(lang, `${pin}附近`, `Near ${pin}`) : tr(lang, '這個站牌附近', 'Near this stop'),
      youHint('依這個站牌排序', 'Ranked around this stop'),
      turnOn,
    );
  }
  if (!model.origin || area)
    switch (location) {
      case 'locating':
        return note(tr(lang, '正在取得位置…', 'Getting your location…'), tr(lang, '取得後會列出附近站牌', 'Nearby stops will appear here'));
      case 'unsupported':
        return note(
          tr(lang, '此裝置無法定位', 'This device cannot provide location'),
          tr(lang, '可以用上方搜尋找站牌', 'Search for stops above'),
        );
      case 'denied':
        return native
          ? note(
              tr(lang, '定位已關閉', 'Location is off'),
              tr(lang, '到「設定」允許「使用 App 期間」即可看到附近站牌', 'Allow While Using the App in Settings to see stops near you'),
              {
                id: 'settings',
                label: tr(lang, '開啟設定', 'Open Settings'),
              },
            )
          : note(
              tr(lang, '定位未允許', 'Location not allowed'),
              tr(lang, '可在瀏覽器設定中開啟，或用上方搜尋', 'Enable it in browser settings, or search above'),
              {
                id: 'locate',
                label: tr(lang, '再試一次', 'Try again'),
              },
            );
      default:
        return note(tr(lang, '定位未開啟', 'Location is off'), tr(lang, '開啟後會列出附近站牌', 'Turn it on to see stops near you'), {
          id: 'locate',
          label: tr(lang, '開啟定位', 'Turn on'),
        });
    }
  if (originIsCoarse(model.origin)) {
    const w = accuracyWarning(model.origin.accuracyM, model.radiusM, lang);
    if (w) return `<div class="home-note coarse" role="note"><span class="hn-text"><small>${esc(w)}</small></span></div>`;
  }
  return '';
}

/**
 * Far from every indexed stop: one short note with a way to search, not the full source caveat (◎'s toast keeps that). It says
 * the data has no stop near here, never that the place is outside a service area or jurisdiction (core/scope).
 */
export function outsideNote(model: HomeModel, lang: Lang): string {
  const here = model.origin?.source === 'you';
  const title = here
    ? tr(lang, '附近沒有收錄的站牌', 'No stops near you in our data')
    : tr(lang, '這一帶沒有收錄的站牌', 'No stops here in our data');
  const far = model.nearestIndexedM === null ? '' : farText(model.nearestIndexedM, lang);
  const sub = far
    ? tr(lang, `最近的在約 ${far}外，可以搜尋路線或站牌`, `The nearest is about ${far} away. Search for a route or stop.`)
    : tr(lang, '可以搜尋路線或站牌', 'Search for a route or stop.');
  return `<div class="home-note home-outside" role="note"><span class="hn-text"><b>${esc(title)}</b><small>${esc(sub)}</small></span><button type="button" class="hn-btn" data-home-action="search" data-focus-key="home:action:search">${esc(tr(lang, '搜尋', 'Search'))}</button></div>`;
}

/** Why the nearby list is empty, in the same words ◎ uses (a radius miss or a distant index is not proof that nothing is there). */
function emptyNearby(model: HomeModel, lang: Lang): string {
  if (!model.origin) return '';
  if (model.nearbyStatus === 'outside') return outsideNote(model, lang);
  const h = nearbyHint(
    {
      kind: 'results',
      result: {
        status: model.nearbyStatus,
        radiusM: model.radiusM,
        limit: 0,
        items: [],
        nearestM: null,
        nearestIndexedM: model.nearestIndexedM,
      },
    },
    lang,
  );
  return `<p class="home-empty">${esc(h.text)}</p>`;
}
/** An empty favorites or recents tab: the bus buddy beside the hint (decorative; the text carries the meaning). */
const mascotNote = (text: string) => `<div class="mascot-note">${mascotSvg()}<p class="home-empty">${text}</p></div>`;
const straightNote = (lang: Lang) =>
  `<p class="home-foot">${tr(lang, '步行時間與距離依直線距離估算，非步行路線。', 'Walking times and distances are from straight-line distance, not walking routes.')}</p>`;

export interface HomeView extends EtaContext {
  model: HomeModel;
  location: HomeLocation;
  tab: HomeTab;
  recents: HomeRecent[];
  native?: boolean;
  /** The stop data could not be updated: when the data in use was built. */
  staleData?: { builtAt: number } | null;
  /** A newer version needs an app update from the store: which store, and its page. */
  nativeUpdate?: { store: 'ios' | 'android'; href: string } | null;
}

/**
 * A newer version of the app was published that this binary cannot run: the version in use keeps working, and the store has
 * the update. A note with a way to the store page, and a dismiss (until a newer version needs a newer app).
 */
export function nativeUpdateNote(u: HomeView['nativeUpdate'], lang: Lang): string {
  if (!u) return '';
  const store = u.store === 'ios' ? 'App Store' : 'Google Play';
  const link = `<a class="hn-btn" href="${esc(u.href)}" target="_blank" rel="noopener">${esc(tr(lang, '更新', 'Update'))}</a>`;
  return `<div class="home-note home-update" role="note"><span class="hn-text"><b>${esc(tr(lang, '新版本需要更新 App', 'A new version needs an app update'))}</b><small>${esc(tr(lang, `請到 ${store} 更新搭巴啦！，目前的版本仍可使用`, `Update the app in ${store}; this version keeps working`))}</small></span>${link}<button type="button" class="hn-btn" data-home-action="dismiss-update" data-focus-key="home:action:dismiss-update">${esc(tr(lang, '稍後', 'Later'))}</button></div>`;
}

/**
 * One quiet line while the stop data could not be updated (a refresh failed or was rejected; the app keeps the data it had):
 * the stop list may be out of date, and riders should know. It goes once a refresh lands.
 */
export function staleDataNote(stale: { builtAt: number } | null | undefined, lang: Lang): string {
  if (!stale) return '';
  const day = new Intl.DateTimeFormat(lang === 'en' ? 'en' : 'zh-TW', { month: 'short', day: 'numeric' }).format(stale.builtAt);
  return `<p class="home-stale" role="note">${esc(tr(lang, `無法更新站牌資料，目前使用 ${day} 的資料`, `Couldn't update stop data; using data from ${day}`))}</p>`;
}

/** Peek and mid: the note, the carousel (with its position dots), then the nearby sides the carousel does not show. */
export function renderHomeGlance(v: HomeView): string {
  const { model, lang } = v;
  const starHint =
    !model.starred.length && model.carousel.length
      ? `<p class="home-hint">${tr(lang, '在站牌頁點 ☆ 收藏，常用的站位就會排在最前面。', 'Tap ☆ on a stop to keep it first here.')}</p>`
      : '';
  const slots = model.carousel.map((s, i) => `<div role="listitem" class="hc-slot" data-i="${i}">${homeCard(s, v)}</div>`).join('');
  const dots =
    model.carousel.length > 1
      ? `<div class="hc-dots" aria-hidden="true">${model.carousel.map((_, i) => `<i data-i="${i}"${i === 0 ? ' class="on"' : ''}></i>`).join('')}</div>`
      : '';
  const carousel = slots
    ? `<div class="hc-track" role="list" aria-label="${esc(tr(lang, '收藏與最近的站位', 'Starred and nearest boarding sides'))}">${slots}</div>${dots}`
    : model.origin
      ? emptyNearby(model, lang)
      : '';
  const more = model.more.length
    ? `<h3 class="home-h">${tr(lang, '附近', 'Nearby')}</h3><ul class="hr-list">${model.more.map(s => homeRow(s, v)).join('')}</ul>${straightNote(lang)}`
    : model.carousel.some(s => s.distanceM !== null)
      ? straightNote(lang)
      : '';
  const outside = slots && model.nearbyStatus === 'outside' && model.origin ? outsideNote(model, lang) : '';
  return `${nativeUpdateNote(v.nativeUpdate, lang)}${staleDataNote(v.staleData, lang)}${homeNote(model, v.location, lang, v.native)}${outside}${carousel}<div class="home-peek-end"></div>${starHint}${more}`;
}

const TAB_LABEL: Record<HomeTab, [string, string]> = {
  nearby: ['附近', 'Nearby'],
  starred: ['收藏', 'Starred'],
  recent: ['最近', 'Recent'],
};

/** The tab bar for the full sheet. Arrow keys move between tabs (bootstrap.ts); only the selected tab is in the tab order. */
export function renderHomeTabBar(tab: HomeTab, lang: Lang): string {
  return HOME_TABS.map(t => {
    const [zh, en] = TAB_LABEL[t];
    return `<button type="button" role="tab" id="home-tab-${t}" class="home-tab" data-tab="${t}" data-focus-key="home:tab:${t}" aria-selected="${t === tab}" aria-controls="home-panel" tabindex="${t === tab ? 0 : -1}">${tr(lang, zh, en)}</button>`;
  }).join('');
}

/** The selected tab's panel content. */
export function renderHomePanel(v: HomeView): string {
  const { model, lang } = v;
  if (v.tab === 'starred') {
    const missing = model.missingStarred
      .map(
        id =>
          `<li class="hr-item"><span class="hr missing"><span class="hr-text"><b>${tr(lang, '站牌已不在目前資料中', 'Stop no longer in the current data')}</b><small>${esc(id)}</small></span></span><button type="button" class="hr-unstar" data-unstar="${esc(id)}" data-focus-key="home:unstar:${esc(id)}" aria-label="${esc(tr(lang, '移除收藏', 'Remove from favorites'))}">★</button></li>`,
      )
      .join('');
    if (!model.starred.length && !missing)
      return mascotNote(
        tr(
          lang,
          '還沒有收藏的站牌。開啟任一站牌後，點右上角的 ☆ 就能加入收藏。',
          'No favorite stops yet. Open a stop and tap the ☆ in its header to save it.',
        ),
      );
    return `<ul class="hr-list">${model.starred.map(s => homeRow(s, v, true)).join('')}${missing}</ul>${model.origin ? straightNote(lang) : ''}`;
  }
  if (v.tab === 'recent') {
    if (!v.recents.length) return mascotNote(tr(lang, '你開啟過的站牌和路線會出現在這裡。', 'Stops and routes you open appear here.'));
    const rows = v.recents.map(r => (r.kind === 'stop' ? homeRow(r.side, v) : routeRow(r, lang))).join('');
    return `<ul class="hr-list">${rows}</ul><div class="home-clear"><button type="button" class="hn-btn" data-home-action="clear-recents" data-focus-key="home:action:clear-recents">${tr(lang, '清除最近紀錄', 'Clear recents')}</button></div>`;
  }
  const note = homeNote(model, v.location, lang, v.native);
  if (!model.nearby.length) return `${note}${emptyNearby(model, lang)}`;
  return `${note}<ul class="hr-list">${model.nearby.map(s => homeRow(s, v)).join('')}</ul>${straightNote(lang)}`;
}

/** Every boarding side the sheet shows live times for: carousel, nearby, starred and recent stops. */
export function homeLocationIds(model: HomeModel, recents: readonly HomeRecent[]): string[] {
  const ids = new Set<string>();
  for (const s of [...model.carousel, ...model.nearby, ...model.starred]) ids.add(s.locationId);
  for (const r of recents) if (r.kind === 'stop') ids.add(r.side.locationId);
  return [...ids];
}

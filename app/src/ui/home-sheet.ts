import { inlineLocateIcon, tierMark } from './icons';
import { lastSpoken, lastTag } from './last-tag';
// Pure renderer for the zero-state sheet on the free map: state → HTML. bootstrap.ts owns the DOM, the drawer and the poller.
// Peek and mid show the glance (a carousel of boarding-side cards, then the nearby list); full shows the 附近 | 收藏 | 最近 tabs.
// Distances are straight-line and the sheet says so; a coarse fix says it may rank the wrong side of the street.
import type { DeviceClockEstimate } from '../core/device-clock';
import type { Arrival, ArrivalsResult } from '../core/types';
import type { HomeModel, HomeRecent, HomeSide } from '../core/zero-state';
import { originIsCoarse } from '../core/zero-state';
import { etaLabel, leadFirst, tierSuffix, type EtaLabel } from '../core/status';
import { failedCityTexts, failedFetchAgeText } from '../core/refresh';
import { EXACT } from '../core/short-name';
import { type Lang, tr, longRouteName } from '../core/i18n';
import { isScheduledId } from '../core/intercity';
import { NEARBY_RADIUS_M } from '../core/nearby';
import { accuracyWarning, nearbyHint, nearbyRadiusText } from './nearby';
import type { LocateAvailability } from '../core/location/locate-cycle';
import { howFarHtml, howFarWords } from './walk-label';
import { destinationFor, disp, esc, mins, routeNameFor, short } from './cards';
import { buttonNameHtml } from './button-name';
import { mascotSvg } from './mascot';
import './home-sheet.css';

export type HomeTab = 'nearby' | 'starred' | 'recent';
export const HOME_TABS: readonly HomeTab[] = ['nearby', 'starred', 'recent'];
/** Where location stands for the sheet: a fix to rank from, or why there is none. */
/** 'approximate': there is a fix, but the person allows only an approximate location. */
export type HomeLocation = 'ok' | 'approximate' | 'locating' | 'off' | 'denied' | 'unsupported';

export interface HomeEta {
  route: string;
  /** Minutes, or null for 進站中 / a source status. */
  minutes: number | null;
  /** 進站中 / Arriving, or the source status (未發車…) when nothing is timed. */
  text: string | null;
  /** A timed row's label: its time as drawn (minutes, a timetable clock time, a headway) and its tier. */
  label?: EtaLabel;
  /** The pill's route when it differs from `route`: an English 307 Xizang Sanmin is "307", the number painted on the bus. */
  pill?: string;
  /** Where it goes, named where the same number leaves from another card of this stop for somewhere else (`splitNumbers`). */
  to?: string;
}
/**
 * The branch of an intended look-alike gives way to its number: core/short-name EXACT holds just 307西藏三民 → 307, the bus that shows
 * "307" (isIntendedLookalike's pair; tests/home-sheet keeps the two in step). Every other branch stays whole.
 */
const pillOf = (a: { routeName: string }): string | undefined => EXACT[a.routeName];

/**
 * The next buses at one side: the soonest timed ones (at most `n`) in time order, led by the bus core/status leadFirst picks (a live
 * estimate outranks a timetable one up to five minutes sooner); with none timed, up to `n` routes with their source status.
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
  ends?: ReadonlySet<string>,
): HomeEta[] | null {
  if (!result || (covered && !covered.has(locationId))) return null;
  const rows = result.arrivals
    .filter(a => a.locationId === locationId)
    .map(a => ({ a, e: etaLabel(a, result.sourceUpdatedAt, now, lang, deviceClock) }));
  const timed = leadFirst(rows.filter(x => x.e.kind === 'now' || x.e.kind === 'minutes'));
  const toward = (a: Arrival) => {
    const to = ends?.has(shownNumber(a)) ? short(destinationFor(a, lang)) : '';
    return to ? { to: tr(lang, `往${to}`, `to ${to}`) } : {};
  };
  if (timed.length)
    return timed.slice(0, n).map(({ a, e }) => ({
      route: disp(routeNameFor(a, lang), a.routeId),
      pill: pillOf(a),
      ...toward(a),
      minutes: e.kind === 'minutes' && e.parts?.unit && !e.parts.prefix ? mins(e.sortKey) : null,
      text: e.kind === 'now' ? tr(lang, '進站中', 'Arriving') : e.kind === 'minutes' && !(e.parts?.unit && !e.parts.prefix) ? e.text : null,
      label: e,
    }));
  return rows
    .sort((x, y) => x.e.sortKey - y.e.sortKey)
    .slice(0, n)
    .map(({ a, e }) => ({ route: disp(routeNameFor(a, lang), a.routeId), pill: pillOf(a), ...toward(a), minutes: null, text: e.text }));
}

/** The number a pill shows for a route. */
const shownNumber = (a: Pick<Arrival, 'routeId' | 'routeName'>) => pillOf(a) ?? disp(a.routeName, a.routeId);
/** The numbers that leave from two or more of `sides` for different ends: a rider has to tell which side is theirs. */
export function splitNumbers(sides: readonly HomeSide[], result: ArrivalsResult | null): ReadonlySet<string> {
  const listed = new Set(sides.map(s => s.locationId));
  const ends = new Map<string, Map<string, Set<string>>>();
  for (const a of result?.arrivals ?? []) {
    if (!listed.has(a.locationId)) continue;
    const n = shownNumber(a);
    let bySide = ends.get(n);
    if (!bySide) ends.set(n, (bySide = new Map()));
    const to = bySide.get(a.locationId);
    if (to) to.add(short(a.destination));
    else bySide.set(a.locationId, new Set([short(a.destination)]));
  }
  const split = [...ends].filter(([, bySide]) => bySide.size > 1 && new Set([...bySide.values()].flatMap(to => [...to])).size > 1);
  return new Set(split.map(([n]) => n));
}

/** A pill's route: the whole name (the CSS ellipsis cuts a long one) less a trailing " Metro Bus"; the spoken name keeps it all. */
const pillRoute = (e: HomeEta) => esc(e.pill ?? e.route.replace(/ Metro Bus$/, ''));
const etaChip = (e: HomeEta, lang: Lang) => {
  const mark = e.label ? tierMark(e.label.tier, e.label.pending) : '';
  const p = e.label?.kind === 'minutes' ? e.label.parts : undefined;
  const to = e.to ? `<span class="to">${esc(e.to)}</span>` : '';
  const last = lastTag(e.label?.last, lang);
  if (p)
    return `<span class="he"><span class="r">${pillRoute(e)}</span>${to}${p.prefix ? `<i>${esc(p.prefix)}</i>` : ''}<b>${esc(p.value)}</b>${p.unit ? `<i>${esc(p.unit)}</i>` : ''}${mark}${last}</span>`;
  return `<span class="he st"><span class="r">${pillRoute(e)}</span>${to}<i>${esc(e.text ?? '')}</i>${mark}${last}</span>`;
};
const etaText = (e: HomeEta, lang: Lang) => {
  const tier = e.label ? tierSuffix(e.label.tier, lang, e.label.pending) + lastSpoken(e.label.last, lang) : '';
  const route = e.to ? `${e.route} ${e.to}` : e.route;
  return e.minutes !== null
    ? tr(lang, `${route} ${e.minutes} 分`, `${route} ${e.minutes} min`) + tier
    : `${route} ${e.label?.kind === 'minutes' ? e.label.text : (e.text ?? '')}${tier}`;
};
/** Straight-line metres from you to a side: walk times are always from you, whatever the sheet ranks from (a stop, the map centre). */
const fromYou = (s: HomeSide, c: EtaContext) => (c.fromYou ? c.fromYou(s) : s.distanceM);
/** How far the side is on foot (ui/walk-label, as search shows it), then its direction: a long direction is what the ellipsis cuts. HTML. */
const subLine = (s: HomeSide, c: EtaContext) => {
  const far = howFarHtml(fromYou(s, c), c.lang);
  return far + (s.direction && far ? ' · ' : '') + esc(s.direction);
};
const spoken = (s: HomeSide, etas: HomeEta[] | null, c: EtaContext, failed = false) =>
  [
    s.starred ? tr(c.lang, '已加星號', 'Starred') : '',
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
  return etas.map(e => etaChip(e, lang)).join('');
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
  /** The cards shown together: one names its buses' ends where another card of the same stop could be taken for it (`splitNumbers`). */
  beside?: readonly HomeSide[];
  /** The last poll failed: a side with no times says they are unavailable instead of loading, and older times say how old they are. */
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
    ends = splitNumbers(c.beside?.filter(x => x.name === s.name) ?? [], c.result),
    etas = homeEtas(s.locationId, c.result, c.now, lang, 3, c.covered, c.deviceClock, ends);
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
        ? `<span class="hr-eta" aria-hidden="true">${etaChip(first, lang)}</span>`
        : '<span class="hr-eta wait" aria-hidden="true">–</span>';
  const remove = unstar
    ? `<button type="button" class="hr-unstar" data-unstar="${esc(s.locationId)}" data-focus-key="home:unstar:${esc(s.locationId)}" aria-label="${esc(tr(lang, `移除星號：${s.name} ${s.direction}`, `Remove star: ${s.name} ${s.direction}`))}">★</button>`
    : '';
  return `<li class="hr-item"><button type="button" class="hr" data-loc="${esc(s.locationId)}" data-focus-key="home:row:${esc(s.locationId)}">${buttonNameHtml(spoken(s, etas, c, failed))}${s.starred && !unstar ? '<span class="star" aria-hidden="true">★</span>' : ''}<span class="hr-text" aria-hidden="true"><b>${esc(s.name)}</b><small>${subLine(s, c)}</small></span>${eta}</button>${remove}</li>`;
}

function routeRow(r: Extract<HomeRecent, { kind: 'route' }>, lang: Lang): string {
  const name = disp(r.name, r.routeId),
    to = tr(lang, `往 ${r.toward}`, `to ${r.toward}`),
    route = tr(lang, '路線', 'Route'),
    // A name too long for the badge (it is built for numbers) is the row's title, with "Route · to …" under it.
    long = longRouteName(name);
  return `<li class="hr-item"><button type="button" class="hr route" data-route="${esc(r.routeId)}" data-dir="${r.direction}" data-focus-key="home:route:${esc(r.routeId)}">${buttonNameHtml(tr(lang, `路線 ${name}，${to}`, `Route ${name}, ${to}`))}${long ? '' : `<span class="hr-badge" aria-hidden="true">${esc(name)}</span>`}<span class="hr-text" aria-hidden="true"><b>${esc(long ? name : to)}</b><small>${long ? `${route} · ${esc(to)}` : route}</small></span></button></li>`;
}

/** The note above the carousel, if any: locating, a stop the person left, or a coarse fix. Location off, denied or missing has no note
 * : ◎ shows it (slashed) and a tap explains or asks; an empty sheet says so quietly (`noOriginHint`). */
export function homeNote(model: HomeModel, location: HomeLocation, lang: Lang, locate: LocateAvailability = 'ok'): string {
  const note = (title: string, sub: string) =>
    `<div class="home-note" role="note"><span class="hn-text"><b>${esc(title)}</b>${sub ? `<small>${esc(sub).replace('◎', inlineLocateIcon(esc(tr(lang, '定位按鈕', 'the locate button'))))}</small>` : ''}</span></div>`;
  if (model.origin?.source === 'stop') {
    // The stop the person left (docs/stop-sheet-peek-design.md): its neighbourhood until ◎ or a pan. ◎ ranks from them again; when
    // ◎ cannot find them (its `locate` availability, off, denied or unsupported), the note does not point at it.
    const pin = model.nearby.find(s => s.locationId === model.origin!.pin)?.name;
    return note(
      pin ? tr(lang, `${pin}附近`, `Near ${pin}`) : tr(lang, '這個站牌附近', 'Near this stop'),
      locate === 'ok'
        ? tr(lang, '依這個站牌排序，按 ◎ 改回你的位置', 'Ranked around this stop; ◎ ranks from you')
        : tr(lang, '依這個站牌排序', 'Ranked around this stop'),
    );
  }
  // A map-centre origin needs no note: the map above is the context.
  if (model.origin?.source === 'area') return '';
  if (!model.origin)
    return location === 'locating'
      ? note(tr(lang, '正在取得位置…', 'Getting your location…'), tr(lang, '取得後會列出附近站牌', 'Nearby stops will appear here'))
      : '';
  if (originIsCoarse(model.origin)) {
    const w = accuracyWarning(model.origin.accuracyM, model.radiusM, lang, location === 'approximate');
    if (w) return `<div class="home-note coarse" role="note"><span class="hn-text"><small>${esc(w)}</small></span></div>`;
  }
  return '';
}

/**
 * Far from every indexed stop with nothing to show (no stars): the bus buddy and one short line; the search box above is the way on.
 * It says the data has no stop near here, never that the place is outside a service area or jurisdiction (core/scope). ◎ shows no
 * toast of its own: this line is the answer.
 */
export function outsideNote(model: HomeModel, lang: Lang): string {
  const text =
    model.origin?.source === 'you'
      ? tr(lang, '附近沒有收錄的站牌', 'No stops near you in our data')
      : tr(lang, '這一帶沒有收錄的站牌', 'No stops here in our data');
  return `<div class="mascot-note home-outside">${mascotSvg('puzzled')}<p class="home-empty">${esc(text)}</p></div>`;
}

/** Nothing to rank from and no location coming: one quiet line in place of the empty list (not a note, no button: ◎ is the way). */
function noOriginHint(model: HomeModel, location: HomeLocation, lang: Lang): string {
  if (model.origin || location === 'ok' || location === 'approximate' || location === 'locating') return '';
  const text =
    location === 'unsupported'
      ? esc(tr(lang, '移動地圖或用上方搜尋找站牌', 'Move the map or search above to find stops'))
      : esc(tr(lang, '移動地圖或按 ◎ 查看附近站牌', 'Move the map or tap ◎ to see stops nearby')).replace(
          '◎',
          inlineLocateIcon(esc(tr(lang, '定位按鈕', 'the locate button'))),
        );
  return `<p class="home-empty">${text}</p>`;
}

export const loadingStops = (lang: Lang) => tr(lang, '載入站牌資料…', 'Loading stop data…');

export const stopsFailedText = (lang: Lang) => tr(lang, '這一帶有些站牌無法載入', "Some stops here couldn't be loaded");

/**
 * Stops around here did not load (a county's data, core/sched-regions): said above whatever is listed, with a retry; it also retries by
 * itself. Not where most of the stops listed are Taipei's or New Taipei's own, which are always loaded: a neighbouring county's box
 * reaches in there, and the stops that matter are not missing. `pane`: both are in the page, so each button has its own focus key.
 */
function stopsFailedNote(v: HomeView, pane: 'glance' | 'panel'): string {
  if (!missingStops(v)) return '';
  const { lang, stopsArriving: busy } = v;
  const btn = busy ? tr(lang, '重試中…', 'Retrying…') : tr(lang, '重試', 'Retry');
  return `<div class="home-note" role="note"><span class="hn-text"><b>${stopsFailedText(lang)}</b><small>${tr(lang, '最近的站牌可能沒有列出', 'The closest stops may not be listed')}</small></span><button type="button" class="hn-btn" data-home-action="retry-stops" data-focus-key="home:action:retry-stops:${pane}"${busy ? ' aria-busy="true"' : ''}>${btn}</button></div>`;
}
/** Most of the stops listed are other counties', which load on demand; or none is listed. */
const mostlyScheduled = ({ model }: HomeView): boolean =>
  model.nearby.filter(s => isScheduledId(s.locationId)).length * 2 >= model.nearby.length;
const missingStops = (v: HomeView): boolean => !!v.stopsFailed && mostlyScheduled(v);
/** Under the cards while the county is still loading: a coach stop the app always has can be the only card, and is not the nearest stop. */
const moreStopsNote = (v: HomeView): string =>
  v.moreArriving && !missingStops(v) && mostlyScheduled(v)
    ? `<p class="home-hint">${tr(v.lang, '正在載入附近更多站牌…', 'Loading more stops near you…')}</p>`
    : '';

/**
 * What stands where the cards would. Nothing when stops did not load: the note above says so, and "no stops" would not be true. While
 * stops may still arrive, that they are loading. With stops nearby but none near enough for a card (homeModel widened the search past
 * NEARBY_RADIUS_M), how far the nearest is: the list below has them. With none at all, why, in
 * the same words ◎ uses (a radius miss or a distant index is not proof that nothing is there).
 */
function emptyNearby(v: HomeView): string {
  const { model, lang, stopsArriving } = v;
  if (!model.origin || missingStops(v)) return '';
  if (stopsArriving) return `<p class="home-empty">${loadingStops(lang)}</p>`;
  const nearest = model.nearby[0]?.distanceM;
  if (nearest != null) {
    const text = (m: number) => nearbyRadiusText(m, lang).replace(' ', '\u00a0'), // a number never parts from its unit
      r = text(NEARBY_RADIUS_M),
      m = text(nearest < 1000 ? Math.ceil(nearest / 10) * 10 : Math.round(nearest / 100) * 100);
    return `<p class="home-empty">${tr(lang, `${r}內沒有收錄的站牌，最近的站牌直線約 ${m}`, `No stops in our data within ${r}. The nearest is about ${m} away in a straight line.`)}</p>`;
  }
  if (model.nearbyStatus === 'outside') return outsideNote(model, lang);
  const h = nearbyHint(
    {
      kind: 'results',
      result: {
        status: model.nearbyStatus === 'ok' ? 'none' : model.nearbyStatus, // 'ok' reads its first item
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
/** An empty starred or recents tab: the bus buddy beside the hint (decorative; the text carries the meaning). */
const mascotNote = (text: string) => `<div class="mascot-note">${mascotSvg()}<p class="home-empty">${text}</p></div>`;
const straightNote = (lang: Lang) =>
  `<p class="home-foot">${tr(lang, '步行時間與距離依直線距離估算，非步行路線。', 'Walking times and distances are from straight-line distance, not walking routes.')}</p>`;

export interface HomeView extends EtaContext {
  model: HomeModel;
  location: HomeLocation;
  /** Whether ◎ can find the person (core/location/locate-cycle `fabLook`'s availability); left out, it can. */
  locate?: LocateAvailability;
  tab: HomeTab;
  recents: HomeRecent[];
  /** The stop data could not be updated: when the data in use was built. */
  staleData?: { builtAt: number } | null;
  /** Stops for where the map is may still arrive: an empty list is not the answer yet. */
  stopsArriving?: boolean;
  /** The origin's own county is still loading: cards already up may not be the nearest stops. */
  moreArriving?: boolean;
  /** Stops around the origin did not load: the list is not all there is. */
  stopsFailed?: boolean;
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

const quietLine = (text: string): string => `<p class="home-stale" role="note">${esc(text)}</p>`;

/**
 * One quiet line while the stop data could not be updated (a refresh failed or was rejected; the app keeps the data it had):
 * the stop list may be out of date, and riders should know. It goes once a refresh lands.
 */
export function staleDataNote(stale: { builtAt: number } | null | undefined, lang: Lang): string {
  if (!stale) return '';
  const day = new Intl.DateTimeFormat(lang === 'en' ? 'en' : 'zh-TW', { month: 'short', day: 'numeric' }).format(stale.builtAt);
  return quietLine(tr(lang, `無法更新站牌資料，目前使用 ${day} 的資料`, `Couldn't update stop data; using data from ${day}`));
}

/** Some of the times on `sides` are from before a failed poll: how old they are; or one city's download failed: which. In the stop page's
 *  words (core/present). */
const oldTimesNote = ({ failed, result, covered, now, lang }: HomeView, sides: readonly HomeSide[]): string => {
  if (!result) return '';
  const ids = sides.map(s => s.locationId);
  if (failed) return ids.some(id => covered?.has(id)) ? quietLine(failedFetchAgeText(result.fetchedAt, now, lang)) : '';
  const rows = result.arrivals.filter(a => ids.includes(a.locationId));
  return failedCityTexts(result, rows, lang).map(quietLine).join('');
};

/** Peek and mid: the note, the carousel (with its position dots), then the nearby sides the carousel does not show. */
export function renderHomeGlance(view: HomeView): string {
  const { model, lang } = view;
  const v = { ...view, beside: model.carousel };
  const starHint =
    !model.starred.length && model.carousel.length
      ? `<p class="home-hint">${tr(lang, '在站牌頁點 ☆ 加星號，常用的站位就會排在最前面。', 'Tap ☆ on a stop to keep it first here.')}</p>`
      : '';
  const slots = model.carousel.map((s, i) => `<div role="listitem" class="hc-slot" data-i="${i}">${homeCard(s, v)}</div>`).join('');
  const dots =
    model.carousel.length > 1
      ? `<div class="hc-dots" aria-hidden="true">${model.carousel.map((_, i) => `<i class="dot${i ? '' : ' on'}" data-i="${i}"></i>`).join('')}</div>`
      : '';
  const carousel = slots
    ? `<div class="hc-track" role="list" aria-label="${esc(tr(lang, '已加星號與最近的站位', 'Starred and nearest boarding sides'))}">${slots}</div>${dots}${moreStopsNote(v)}`
    : model.origin
      ? emptyNearby(v)
      : noOriginHint(model, v.location, lang);
  const more = model.more.length
    ? `<h3 class="home-h">${slots || missingStops(v) ? tr(lang, '附近', 'Nearby') : tr(lang, '最近的站牌', 'Nearest stops')}</h3><ul class="hr-list">${model.more.map(s => homeRow(s, v)).join('')}</ul>${straightNote(lang)}`
    : model.carousel.some(s => s.distanceM !== null)
      ? straightNote(lang)
      : '';
  return `${nativeUpdateNote(v.nativeUpdate, lang)}${staleDataNote(v.staleData, lang)}${stopsFailedNote(v, 'glance')}${oldTimesNote(v, model.nearby.concat(model.carousel))}${homeNote(model, v.location, lang, v.locate)}${carousel}<div class="home-peek-end"></div>${starHint}${more}`;
}

const TAB_LABEL: Record<HomeTab, [string, string]> = {
  nearby: ['附近', 'Nearby'],
  starred: ['已加星號', 'Starred'],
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
export function renderHomePanel(view: HomeView): string {
  const { model, lang } = view;
  const v = view;
  if (v.tab === 'starred') {
    const missing = model.missingStarred
      .map(
        id =>
          `<li class="hr-item"><span class="hr missing"><span class="hr-text"><b>${tr(lang, '站牌已不在目前資料中', 'Stop no longer in the current data')}</b></span></span><button type="button" class="hr-unstar" data-unstar="${esc(id)}" data-focus-key="home:unstar:${esc(id)}" aria-label="${esc(tr(lang, '移除星號', 'Remove star'))}">★</button></li>`,
      )
      .join('');
    if (!model.starred.length && !missing)
      return mascotNote(
        tr(
          lang,
          '還沒有加星號的站牌。開啟任一站牌後，點右上角的 ☆ 加星號。',
          'No starred stops yet. Open a stop and tap the ☆ in its header to star it.',
        ),
      );
    return `${oldTimesNote(v, model.starred)}<ul class="hr-list">${model.starred.map(s => homeRow(s, v, true)).join('')}${missing}</ul>${model.origin ? straightNote(lang) : ''}`;
  }
  if (v.tab === 'recent') {
    if (!v.recents.length) return mascotNote(tr(lang, '你開啟過的站牌和路線會出現在這裡。', 'Stops and routes you open appear here.'));
    const rows = v.recents.map(r => (r.kind === 'stop' ? homeRow(r.side, v) : routeRow(r, lang))).join('');
    return `${oldTimesNote(
      v,
      v.recents.flatMap(r => (r.kind === 'stop' ? r.side : [])),
    )}<ul class="hr-list">${rows}</ul><div class="home-clear"><button type="button" class="hn-btn" data-home-action="clear-recents" data-focus-key="home:action:clear-recents">${tr(lang, '清除最近紀錄', 'Clear recents')}</button></div>`;
  }
  const note = stopsFailedNote(v, 'panel') + homeNote(model, v.location, lang, v.locate);
  if (!model.nearby.length) return `${note}${model.origin ? emptyNearby(v) : noOriginHint(model, v.location, lang)}`;
  return `${oldTimesNote(v, model.nearby)}${note}<ul class="hr-list">${model.nearby.map(s => homeRow(s, v)).join('')}</ul>${straightNote(lang)}`;
}

/** Every boarding side the sheet shows live times for: carousel, nearby, starred and recent stops. */
export function homeLocationIds(model: HomeModel, recents: readonly HomeRecent[]): string[] {
  const ids = new Set<string>();
  for (const s of [...model.carousel, ...model.nearby, ...model.starred]) ids.add(s.locationId);
  for (const r of recents) if (r.kind === 'stop') ids.add(r.side.locationId);
  return [...ids];
}

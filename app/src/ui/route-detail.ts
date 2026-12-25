// Pure HTML renderer for route content hosted by the existing bottom sheet. All source strings pass through esc().
import { isScheduledId } from '../core/intercity';
import type { RouteContextMatch } from '../core/route-direction';
import type { RouteArrival, RouteArrivals } from '../core/route-arrivals';
import type { Direction, EtaTier } from '../core/types';
import {
  etaLabel,
  etaUnconfirmed,
  freshness,
  lastLateText,
  notInServiceText,
  remainingSeconds,
  tierOf,
  tierSuffix,
  unconfirmedEtaText,
  lastOverdueText,
  overdueSpoken,
} from '../core/status';
import { tierMark } from './icons';
import { lastSpoken, lastTag } from './last-tag';
import { buttonNameHtml } from './button-name';
import { deviceClockAhead, type DeviceClockEstimate } from '../core/device-clock';
import { aheadClockAdvice, deviceClockAheadText } from '../core/source';
import { judgeFeedClock } from '../core/eta-clock';
import {
  ROUTE_SOURCE_NOTE_LABEL,
  ROUTE_SOURCE_NOTE_LABEL_EN,
  type RouteDetail,
  type RouteDirectionDetail,
  type RouteHours,
  type RouteStopVisit,
} from '../core/route-detail';
import { isPublicHoliday, restDay } from '../core/holidays';
import { taipeiDayNumber } from '../core/last-bus';
import { esc } from './cards';
import { type Lang, tr, routeNameText, DEFAULT_LANG, reportButtonLabel, longRouteName } from '../core/i18n';
import { operatorText } from '../core/operator-name';
import { failedFetchAgeParts, retryCountdownText, showingFetchedText } from '../core/refresh';
import { routeSequenceScopeNote } from '../core/scope';
import { patchHtml } from './patch-html';
import { LIFT_RAMP, LOW_FLOOR } from '../core/next-bus';
import './route-detail.css';

/**
 * Show the route sheet's markup in `scope`: rebuilt, or on an ETA tick (`inPlace`) patched in place when the rows are the same
 * (ui/patch-html). Returns whether it was patched; the timetable and fares mounted into the sheet then stay as they are. What other code
 * adds to the rendered rows stays: the ride's bells, captions and marks (features/journey) are its own nodes and classes, re-applied after
 * every render; a disclosure the person opened stays open; the list keeps its scroll and its top-of-list flag.
 */
export function patchRouteSheet(scope: HTMLElement, inPlace: boolean, html: string): boolean {
  if (inPlace)
    return patchHtml(scope, html, {
      skip: '.rr-bell-slot, .rr-inline, .rr-mark, .rr-ride, .rr-next',
      keepClasses: ['rr-has-bell', 'rr-destination'],
      keepAttrs: ['open', 'data-at-top'],
      opaque: '[data-tt-body], [data-route-fares]', // filled by features/route (timetable, fares); a tick refills an open timetable
    });
  scope.innerHTML = html;
  return false;
}

/** Direction colours shared with the CSS. Both carry white text at >= 4.5:1. */
export const ROUTE_DIRECTION_COLOURS = ['#146d50', '#2f5f9e'] as const;
export const ROUTE_SELECTION_COLOUR = '#c7703a';
export const ROUTE_TEXT_COLOURS = {
  ink: '#183d33',
  sub: '#4e6a5d',
  bg: '#edf7ef',
  surface: '#ffffff',
  warmBg: '#fbf1e4',
  warmInk: '#6b3d12',
} as const;

const directionName = (d: Direction, lang: Lang) => tr(lang, d === 0 ? '去程' : '返程', d === 0 ? 'Outbound' : 'Inbound');
const codeOf = (routeId: string) => routeId.replace(/^(?:tpe|ntpc):R/, '');
const windowText = ({ first, last, windowVaries }: RouteHours, lang: Lang) => {
  if (windowVaries) return tr(lang, '各分支不同，未顯示', 'Varies by branch; not shown');
  if (first && last) return `${first}–${last}`;
  if (first) return tr(lang, `首班 ${first}`, `First ${first}`);
  if (last) return tr(lang, `末班 ${last}`, `Last ${last}`);
  return tr(lang, '未提供', 'Not provided');
};
const weekdaysOnlyText = (lang: Lang) => tr(lang, '僅平日行駛', 'Weekdays only');
const restOnlyText = (lang: Lang) => tr(lang, '僅假日行駛', 'Weekends and holidays only');
/** The hours of the day it is at `now`: at weekends and public holidays the 假日 ones, named so where they differ from the weekdays'. */
const todayHours = ({ service: s }: RouteDirectionDetail, now: number, lang: Lang): string => {
  // Before 04:00 the buses are still the day before's.
  const day = taipeiDayNumber(now - 4 * 3600_000);
  if (!restDay(day)) return s.restOnly ? tr(lang, '僅假日行駛', 'Weekends only') : windowText(s, lang);
  // A holiday on a Friday is a weekday too in English: "Weekdays only" would read as running.
  const holiday = isPublicHoliday(day);
  if (s.rest === 'none') return holiday ? tr(lang, '僅平日行駛', 'No holiday service') : weekdaysOnlyText(lang);
  const hours = windowText(s.rest ?? s, lang);
  if (hours === windowText(s, lang) || (s.rest ?? s).windowVaries) return hours;
  return tr(lang, `假日 ${hours}`, `${holiday ? 'Holiday' : 'Weekend'} ${hours}`);
};
const allHours = ({ service: s }: RouteDirectionDetail, lang: Lang): string => {
  const weekday = windowText(s, lang);
  if (!s.rest) return weekday;
  if (s.rest === 'none') return tr(lang, `${weekday}，僅平日行駛`, `Weekdays ${weekday}; no weekend or holiday service`);
  const rest = windowText(s.rest, lang);
  if (s.restOnly) return `${rest}${tr(lang, '，', '. ')}${restOnlyText(lang)}`;
  return weekday === rest ? weekday : tr(lang, `平日 ${weekday}；假日 ${rest}`, `Weekdays ${weekday}; weekends and holidays ${rest}`);
};
const allFrequencies = ({ service: s }: RouteDirectionDetail, lang: Lang): string => {
  const weekday =
    s.frequency ?? (s.frequencyVaries ? tr(lang, '各分支不同，未顯示', 'Varies by branch; not shown') : tr(lang, '未提供', 'Not provided'));
  if (s.restOnly && s.restFrequency) return s.restFrequency;
  const rest = s.restFrequency;
  if (weekday === rest || (!rest && (!s.frequency || !s.rest || s.rest === 'none'))) return weekday;
  // Within a sentence: "peak 5–8 min, off-peak 10–15 min".
  const inline = (x: string) => x.replace('Peak ', 'peak ').replace('Off-peak ', 'off-peak ').replace(' · ', ', ');
  return (
    tr(lang, `平日：${weekday}`, `Weekdays: ${inline(weekday)}`) +
    (rest ? tr(lang, `；假日：${rest}`, `; weekends and holidays: ${inline(rest)}`) : '')
  );
};
export const formatDestination = (destination: string, lang: Lang) =>
  tr(lang, `往 ${destination}`, /^to\b/i.test(destination) ? destination : `to ${destination}`);
const destinationText = (d: RouteDirectionDetail, lang: Lang) =>
  d.destination ? formatDestination(d.destination, lang) : tr(lang, '目的地未提供', 'Destination not provided');
const repeatVisitLabel = (n: number, lang: Lang) =>
  tr(lang, `第 ${n} 次停靠`, n === 2 ? '2nd visit' : n === 3 ? '3rd visit' : `Visit ${n}`);
const geometryCompactNote = (lang: Lang) =>
  tr(lang, '路線依道路繪製，部分路段為近似示意。', 'Route geometry follows roads where available.');

/** Direction toggle: one 44 px control, labelled with the direction it will switch to. */
const directionButton = (d: RouteDirectionDetail, lang: Lang) => {
  const target = d.direction;
  const disabled = !d.available;
  const targetName = d.destination ? formatDestination(d.destination, lang) : directionName(d.direction, lang);
  const label = disabled
    ? tr(lang, `另一個方向（${targetName}）沒有站序資料`, `The other direction (${targetName}) has no stop sequence`)
    : tr(lang, `切換方向，改為${targetName}`, `Switch direction: ${targetName}`);
  const disabledTitle = tr(lang, '另一個方向沒有站序資料', 'No stop sequence for the other direction');
  return (
    `<button type="button" class="rd-dir" data-dir="${target}" data-focus-key="rd:dir" aria-label="${esc(label)}"${disabled ? ` disabled aria-disabled="true" title="${esc(disabledTitle)}"` : ''}>` +
    `<span aria-hidden="true">⇅</span></button>`
  );
};
export interface RouteSheetSelection {
  contextLocationId?: string | null;
  /** The one occurrence matched to the context location, if the caller could resolve it. */
  contextOccurrence?: number | null;
  /** The stop nearest to the rider, on a route opened from search with their position known (core/route-direction). */
  nearestOccurrence?: number | null;
  selectedOccurrence?: number | null;
}
/** `refreshing`: a download is on its way after a pause (the phone was locked), and the times held are from before it. */
export type RouteArrivalPhase = 'loading' | 'refreshing' | 'error' | 'retrying' | 'offline';

export interface RouteSheetState extends RouteSheetSelection {
  reportEnabled?: boolean;
  arrivalPhase?: RouteArrivalPhase;
  /** The route poller's failure backoff deadline (ms epoch), counted down next to an 'error' note. */
  retryAt?: number | null;
  direction: Direction;
  /** Same-Place and nearby stop matches provide a notice and an optional peek card. */
  directionMatch?: RouteContextMatch;
  /** The single selected occurrence expands inline only when this is explicitly true. */
  selectedExpanded?: boolean;
  /** How far off the next bus to the selected stop is, already worded; empty when none is picked. */
  nextBus?: string;
  /** Legacy single-home shape retained for older callers/tests; the app passes favoriteLocationIds. */
  homeLocationId?: string | null;
  /** Current saved boarding sides in the app's multi-favorite store. When present, the row toggles a favorite. */
  favoriteLocationIds?: readonly string[];
  /** The device clock's offset from trusted time (core/device-clock), when measured: arrivals stale only by a fast device clock say so. */
  deviceClock?: DeviceClockEstimate | null;
  /** The active service notices on the shown direction, ready to show (app/service-alerts `onRoute`): the block's markup, shown under
   *  the notices, and the stop ids a stop notice names, each tagged. */
  alerts?: { html: string; stops: ReadonlySet<string> };
}
/** Each estimate belongs to one stop occurrence. A missing occurrence has no ETA text. */
export interface RouteSheetArrivals extends Partial<RouteArrivals> {
  now?: number;
}
type ResolvedState = Required<Pick<RouteSheetState, 'direction'>> &
  RouteSheetSelection &
  Pick<
    RouteSheetState,
    | 'selectedExpanded'
    | 'homeLocationId'
    | 'favoriteLocationIds'
    | 'directionMatch'
    | 'arrivalPhase'
    | 'retryAt'
    | 'nextBus'
    | 'reportEnabled'
    | 'deviceClock'
    | 'alerts'
  >;

/** Says when the other direction boards somewhere else: spoken on an explicit switch, and `short` labels the peek card. No banner. */
export function routeDirectionNotice(dir: RouteDirectionDetail, match: RouteContextMatch | undefined, lang: Lang) {
  if (!match || match.kind === 'same' || match.kind === 'none') return null;
  const stop = dir.stops.find(s => s.occurrence === match.occurrence);
  if (!stop) return null;
  const distance = Math.round(match.distanceM);
  if (match.kind === 'samePlace') {
    const dest = dir.destination ? formatDestination(dir.destination, lang) : null;
    return {
      stop,
      title: tr(lang, '這個方向在對側上車。', 'This direction boards across the street.'),
      description: tr(
        lang,
        `${stop.name}${dest ? `（${dest} 側）` : ''}，距你的站牌約 ${distance} m。`,
        `${stop.name}${dest ? ` (${dest})` : ''}, about ${distance} m from your stop.`,
      ),
      short: tr(lang, `對側上車 · ${distance} m`, `Across the street · ${distance} m`),
    };
  }
  return {
    stop,
    title: tr(lang, '附近候選站：', 'Nearby candidate stop:'),
    description: tr(lang, `${stop.name}（約 ${distance} m）`, `${stop.name} (about ${distance} m)`),
    short: tr(lang, `附近候選站 · ${distance} m`, `Nearby candidate · ${distance} m`),
  };
}

const noSequence = (other: RouteDirectionDetail, lang: Lang) => {
  const target = other.destination ? formatDestination(other.destination, lang) : directionName(other.direction, lang);
  const action = other.available
    ? `<button type="button" class="rd-dir-alternative" data-dir="${other.direction}" data-focus-key="rd:dir-alternative">${esc(tr(lang, `看${target}`, `View ${target}`))}</button>`
    : '';
  return `<div class="rd-no-sequence"><p class="rd-empty" role="status">${tr(lang, '此方向沒有站序資料', 'No stop sequence is available for this direction.')}</p>${action}</div>`;
};

const nearestText = (lang: Lang) => tr(lang, '離你最近', 'Nearest to you');
const minutesText = (seconds: number, lang: Lang) => {
  const minutes = Math.floor(seconds / 60);
  return tr(lang, `${minutes} 分`, `${minutes} min`);
};
const statusText = (arrival: RouteArrival, lang: Lang): string => {
  switch (arrival.status) {
    case 'not_departed':
      return tr(lang, '未發車', 'Not departed');
    case 'skipped':
      return tr(lang, '不停靠', 'Skipped');
    case 'last_bus_gone':
      return arrival.inferred ? lastLateText(lang) : tr(lang, '末班已過', 'Last bus gone');
    case 'not_in_service':
      return notInServiceText(arrival, lang);
    default:
      return '';
  }
};
interface ArrivalView {
  text: string;
  kind: 'arriving' | 'minutes' | 'skipped' | 'status';
  aging: boolean;
  tier: EtaTier;
  /** A stand-in while the live feed's first download is on its way (core/status EtaLabel.pending). */
  pending?: boolean;
  /** The day's last bus (core/last-bus). */
  last?: true;
  /** How long ago the last bus was due, on a row that says it is late or gone (core/status lastOverdueText). */
  overdue?: string;
}
const arrivalClock = (arrival: RouteArrival | undefined, arrivals: RouteSheetArrivals) =>
  arrival?.sourceUpdatedAt !== undefined ? arrival.sourceUpdatedAt : (arrivals.sourceUpdatedAt ?? null);
const arrivalView = (arrival: RouteArrival | undefined, arrivals: RouteSheetArrivals, now: number, lang: Lang): ArrivalView | null => {
  if (!arrival) return null;
  const tier = tierOf(arrival);
  if (tier === 'scheduled') {
    // A timetable row: never judged by a feed clock (core/status etaLabel); a status from the timetable reads as one.
    const e = etaLabel(arrival, null, now, lang);
    return {
      text: e.text,
      kind: e.kind === 'minutes' || e.kind === 'now' ? 'minutes' : 'status',
      aging: false,
      tier,
      ...(e.pending ? { pending: true } : {}),
      ...(e.last ? { last: true as const } : {}),
      ...(e.overdue ? { overdue: e.overdue } : {}),
    };
  }
  if (etaUnconfirmed(arrival, now)) return { text: unconfirmedEtaText(lang), kind: 'status', aging: false, tier };
  const source = arrivalClock(arrival, arrivals),
    f = freshness(source, now),
    aging = f === 'aging';
  if (f === 'stale' || f === 'unknown') return null;
  if (arrival.status === 'eta') {
    const remaining = remainingSeconds(arrival, source, now);
    if (remaining === null || !Number.isFinite(remaining)) return null;
    const last = arrival.last ? { last: true as const } : {};
    return remaining <= 60
      ? { text: tr(lang, '即將進站', 'Arriving'), kind: 'arriving', aging, tier, ...last }
      : { text: minutesText(remaining, lang), kind: 'minutes', aging, tier, ...last };
  }
  const text = statusText(arrival, lang);
  const overdue = arrival.inferred ? lastOverdueText(arrival, now, lang) : null;
  return text
    ? { text, kind: arrival.status === 'skipped' ? 'skipped' : 'status', aging: false, tier, ...(overdue ? { overdue } : {}) }
    : null;
};
/** A row's time text, with its tier's mark when it is a time. */
const arrivalHtml = (a: ArrivalView) =>
  `${esc(a.text)}${a.kind === 'arriving' || a.kind === 'minutes' || a.pending ? tierMark(a.tier, a.pending) : ''}`;
/** A row's time as its accessible name says it: a time from Keelung eBus or the timetable says so (core/status tierSuffix). */
const arrivalSpoken = (a: ArrivalView, lang: Lang) =>
  `${a.text}${a.kind === 'arriving' || a.kind === 'minutes' ? tierSuffix(a.tier, lang, a.pending) + lastSpoken(a.last, lang) : ''}${overdueSpoken(a.overdue, lang)}`;
const arrivalNotice = (arrivals: RouteSheetArrivals, now: number, lang: Lang, clock?: DeviceClockEstimate | null): string | null => {
  if (arrivals.noTimes) return tr(lang, '此方向無到站資訊', 'No arrival times for this direction');
  const all = Object.values(arrivals.byOccurrence ?? {}),
    rows = all.filter(a => a.tier !== 'scheduled'); // a timetable row has no feed clock
  if (all.length && !rows.length) return null;
  const clocks = rows.length ? rows.map(a => arrivalClock(a, arrivals)) : [arrivalClock(undefined, arrivals)];
  let minutes = 0,
    clockFast = false,
    noClock = false;
  const ahead: number[] = [];
  for (const source of new Set(clocks)) {
    const f = freshness(source, now, clock);
    // Stale on the device clock alone, unknown with the trusted-time estimate: the device clock is fast, not the data old (#263).
    if (f === 'unknown' && freshness(source, now) === 'stale') clockFast = true;
    else if (f === 'unknown' && source !== null && judgeFeedClock(source, now) === 'ahead') ahead.push(source);
    else if (f === 'unknown') noClock = true;
    // Take off the least the clock is measured fast by (the oldest age the evidence allows: it never reads fresher than it may be).
    const fastBy = deviceClockAhead(clock) ? clock.offsetMs - clock.errorMs : 0;
    if (f === 'stale' && source !== null) minutes = Math.max(minutes, Math.floor((now - fastBy - source) / 60_000));
  }
  // One fixed order, whatever order the rows come in: no clock, then a clock ahead of the device, then stale data, then a fast device.
  if (noClock) return tr(lang, '到站時間暫無法確認（更新時間未知）', 'Arrival times unavailable (source update time unknown)');
  // A clock ahead of the device gets the same advice as the stop sheet's (core/present `aheadClockAdvice`, #264).
  if (ahead.length) {
    const why = aheadClockAdvice(ahead, now, clock, lang);
    return tr(lang, `到站時間暫無法確認（${why}）`, `Arrival times unavailable (${why})`);
  }
  if (minutes) return tr(lang, `到站時間已 ${minutes} 分鐘未更新`, `Arrival times haven’t updated in ${minutes} min`);
  const fast = clockFast ? deviceClockAheadText(clock, lang) : null;
  return fast ? tr(lang, `到站時間暫無法確認（${fast}）`, `Arrival times unavailable (${fast})`) : null;
};

/**
 * The selected stop's next-bus line (`RouteSheetState.nextBus`, core/next-bus `nextBusText`: how far off, then crowding, then the bus's
 * equipment), then the last bus's tag, trimmed to fit: the words without their 下一班公車 lead (the row's accessible name keeps it), then the equipment as marks
 * (low-floor, ramp or lift) in place of words. The selected row always has
 * it, empty while no bus is picked, and route-detail.css gives it a fixed height (two lines in English, one in Chinese; longer words are cut
 * there, never wrapped onto a third), so a refresh never moves the rows below. The row's accessible name says all of it in words, and
 * the opened row's line (`rd-expand-meta`) spells the marks out once.
 */
export function nextBusLineHtml(line: string, lang: Lang, last?: boolean): string {
  // Each equipment word is taken out of the words and becomes its mark; without the row's 'Next bus:' lead, the English 'At the stop'
  // would read as the rider's own place.
  const words = equipmentWords(line, lang);
  for (const w of words) line = line.replace(w, '');
  return `<span class="rd-next-bus"><span class="rd-nb">${esc(line.replace('At the', 'Bus at the'))}</span>${words.map((w, i) => w && `<i class="rd-a11y a${i}"></i>`).join('')}${lastTag(last, lang)}</span>`;
}

/** The bus's equipment words in a next-bus line (core/next-bus), each with its ' · ' ('' if not there): low-floor, then ramp or lift. */
const equipmentWords = (line: string, lang: Lang) =>
  [LOW_FLOOR, LIFT_RAMP].map(([zh, en]) => (line.includes(tr(lang, zh, en)) ? tr(lang, zh, en) : ''));

/** Times are on their way: the grey placeholder stands in a row that has none to show. */
const fetching = (phase: RouteArrivalPhase | undefined) => phase === 'loading' || phase === 'refreshing' || phase === 'retrying';
/** The latest answer is what is shown. Offline, only a route whose timetable is on the phone was asked at all. */
const answered = (phase: RouteArrivalPhase | undefined, arrivals: RouteSheetArrivals | null, routeId: string) =>
  !!arrivals && !arrivals.pending && (!phase || (phase === 'offline' && isScheduledId(routeId)));
const noDataText = (lang: Lang) => tr(lang, '無資料', 'No data');

const stopRow = (
  s: RouteStopVisit,
  number: number,
  count: number,
  dir: RouteDirectionDetail,
  state: ResolvedState,
  arrivals: RouteSheetArrivals | null,
  now: number,
  lang: Lang,
  explained: boolean,
  routeId: string,
) => {
  const context =
    state.contextOccurrence !== null && state.contextOccurrence !== undefined ? state.contextOccurrence === s.occurrence : false;
  const nearest = !context && state.nearestOccurrence === s.occurrence;
  const selected = state.selectedOccurrence === s.occurrence;
  const expanded = selected && state.selectedExpanded === true;
  const before = state.contextOccurrence !== null && state.contextOccurrence !== undefined && s.occurrence < state.contextOccurrence;
  const first = number === 1;
  const last = number === count && !dir.loop; // with a loop, the bus carries on past the source's last stop
  const arrival = arrivals ? arrivalView(arrivals.byOccurrence?.[s.occurrence], arrivals, now, lang) : null;
  const eta = arrival?.kind === 'arriving' || arrival?.kind === 'minutes' ? arrival : null;
  // Nothing usable came for this stop. Not where nobody boards, nor where a notice above says why for all of them.
  const noData = !arrival && !explained && !s.dropOffOnly && answered(state.arrivalPhase, arrivals, routeId);
  const repeat = s.repeated ? repeatVisitLabel(s.visitNumber, lang) : null;
  const nextBus = selected && state.nextBus ? tr(lang, `下一班公車：${state.nextBus}`, `Next bus: ${state.nextBus}`) : null;
  const hasLocation = !!(s.location && s.locationId);
  const alerted = !!state.alerts?.stops.has(s.stopId);

  const tags: string[] = [];
  if (context) tags.push(`<span class="rd-tag ctx-tag">${tr(lang, '你的站牌', 'Your stop')}</span>`);
  if (nearest) tags.push(`<span class="rd-tag near-tag">${nearestText(lang)}</span>`);
  if ((context || nearest) && !selected && eta?.last) tags.push(lastTag(true, lang)); // the selected row has it on its next-bus line
  if (selected) tags.push(`<span class="rd-tag sel-tag">${tr(lang, '已選取', 'Selected')}</span>`);
  if (repeat) tags.push(`<span class="rd-tag repeat-tag">${repeat}</span>`);
  if (s.duplicateSequence) tags.push(`<span class="rd-tag branch-tag">${tr(lang, '分支', 'Branch')}</span>`);
  // A run of set-down stops (a coach's far end) is tagged once, where it starts; each row keeps the smaller dot, muted name and spoken label.
  if (s.dropOffOnly && !dir.stops[s.occurrence - 1]?.dropOffOnly) {
    const run = !!dir.stops[s.occurrence + 1]?.dropOffOnly;
    tags.push(
      `<span class="rd-tag dropoff-tag">${run ? tr(lang, '以下僅下車', 'Drop-off only from here') : tr(lang, '僅下車', 'Drop-off only')}</span>`,
    );
  }
  if (first) tags.push(`<span class="rd-tag terminal-tag">${tr(lang, '首站', 'First stop')}</span>`);
  if (last) tags.push(`<span class="rd-tag terminal-tag">${tr(lang, '末站', 'Last stop')}</span>`);
  if (!hasLocation) tags.push(`<span class="rd-tag missing">${tr(lang, '位置未提供', 'No location')}</span>`);
  if (alerted) tags.push(`<span class="rd-tag alert-tag">${tr(lang, '異動', 'Notice')}</span>`);

  const trail = arrival
    ? `<span class="rd-eta ${arrival.kind}${eta && (context || selected) ? ' major' : ''}${arrival.aging ? ' aging' : ''}">${arrivalHtml(arrival)}</span>`
    : fetching(state.arrivalPhase)
      ? '<span class="rd-eta-skeleton rd-skeleton" aria-hidden="true"></span>'
      : noData
        ? `<span class="rd-eta status">${noDataText(lang)}</span>`
        : '';
  const extras = [
    context ? tr(lang, '你的站牌', 'your stop') : null,
    nearest ? tr(lang, '離你最近', 'nearest to you') : null,
    selected ? tr(lang, '已選取', 'selected') : null,
    before ? tr(lang, '在你的站牌之前', 'before your stop') : null,
    repeat,
    s.duplicateSequence ? tr(lang, '分支站序不確定', 'branch order uncertain') : null,
    s.dropOffOnly ? tr(lang, '僅下車，無法在此上車', 'drop-off only, no boarding here') : null,
    !hasLocation ? tr(lang, '位置未提供', 'no location') : null,
    alerted ? tr(lang, '有公車異動', 'service notice') : null,
    first ? tr(lang, '首站', 'first stop') : null,
    last ? tr(lang, '末站', 'last stop') : null,
    arrival ? arrivalSpoken(arrival, lang) : noData ? noDataText(lang) : null,
    nextBus,
  ]
    .filter(Boolean)
    .join(tr(lang, '，', ', '));
  const aria = tr(
    lang,
    `第 ${number} 站，${s.name}${extras ? `，${extras}` : ''}`,
    `Stop ${number}, ${s.name}${extras ? `, ${extras}` : ''}`,
  );
  const stateAttrs = [
    selected ? ' aria-current="true"' : '',
    selected ? ` aria-expanded="${expanded ? 'true' : 'false'}"` : '',
    hasLocation ? ` data-location-id="${esc(s.locationId!)}"` : ' data-no-location="true"',
  ].join('');
  const favoriteMode = state.favoriteLocationIds !== undefined;
  const home = hasLocation && (favoriteMode ? state.favoriteLocationIds!.includes(s.locationId!) : state.homeLocationId === s.locationId);
  const locAttrs = hasLocation ? ` data-location-id="${esc(s.locationId!)}"` : ' disabled aria-disabled="true"';
  const expand = expanded
    ? `<div class="rd-expand">
      ${eta ? `<p class="rd-expand-meta"><span class="rd-expand-eta${eta.aging ? ' aging' : ''}">${esc(tr(lang, `下一班 ${eta.text}`, `Next ${eta.text}`))}</span>${esc(equipmentWords(state.nextBus ?? '', lang).join(''))}</p>` : arrival?.overdue ? `<p class="rd-expand-meta rd-overdue">${esc(arrival.overdue)}</p>` : ''}
      <div class="rd-expand-actions">
        <button type="button" class="rd-open" data-occurrence="${s.occurrence}" data-focus-key="rd:open:${esc(s.stopId)}:${s.occurrence}"${locAttrs}${hasLocation ? '' : ` title="${esc(tr(lang, '來源沒有這個站位的 boarding location', 'Source did not provide a boarding location for this stop'))}"`}>${tr(lang, '開啟這個站牌', 'Open this stop')}</button>
        <button type="button" class="rd-home" data-occurrence="${s.occurrence}" data-focus-key="rd:home:${esc(s.stopId)}:${s.occurrence}"${hasLocation ? ` data-home-location-id="${esc(s.locationId!)}"` : ' disabled aria-disabled="true"'} aria-pressed="${home ? 'true' : 'false'}"${home && !favoriteMode ? ' disabled aria-disabled="true"' : ''}>${favoriteMode ? (home ? tr(lang, '★ 移除星號', '★ Remove star') : tr(lang, '☆ 加星號', '☆ Star')) : home ? tr(lang, '★ 常用', '★ Already home') : tr(lang, '☆ 設為常用', '☆ Set as home')}</button>
      </div>
    </div>`
    : '';

  return `<li class="rd-li${context ? ' ctx' : ''}${selected ? ' sel' : ''}${before ? ' before' : ''}${hasLocation ? '' : ' no-location'}${s.dropOffOnly ? ' dropoff' : ''}${arrival?.kind === 'skipped' ? ' skipped' : ''}" data-occurrence="${s.occurrence}">
    <button type="button" class="rd-stop" data-stop-id="${esc(s.stopId)}" data-occurrence="${s.occurrence}" data-focus-key="rd:stop:${esc(s.stopId)}:${s.occurrence}"${stateAttrs}>${buttonNameHtml(aria)}
      <span class="rd-rail${first || last ? ' terminal' : ''}${hasLocation ? '' : ' missing'}" aria-hidden="true"></span>
      <span class="rd-main" aria-hidden="true"><span class="rd-name">${esc(s.name)}</span>${selected ? nextBusLineHtml(state.nextBus ?? '', lang, eta?.last) : ''}${tags.length ? `<span class="rd-tags">${tags.join('')}</span>` : ''}</span>
      <span class="rd-trail" aria-hidden="true">${trail}</span>
    </button>${expand}</li>`;
};

/** A stop of the loop after the last stop (RouteDirectionDetail.loop). It belongs to the other direction's sequence, so it carries
 *  that direction and occurrence (data-loop-*), never this direction's data-occurrence; a tap opens the other direction there. */
const loopRow = (s: RouteStopVisit, loopDir: Direction, position: number, arrivals: RouteSheetArrivals | null, now: number, lang: Lang) => {
  const arrival = arrivals ? arrivalView(arrivals.loopByOccurrence?.[s.occurrence], arrivals, now, lang) : null;
  const hasLocation = !!(s.location && s.locationId);
  const extras = [tr(lang, '繞行後回程', 'loop before the return trip'), arrival && arrivalSpoken(arrival, lang)]
    .filter(Boolean)
    .join(tr(lang, '，', ', '));
  const aria = tr(lang, `第 ${position} 站，${s.name}，${extras}`, `Stop ${position}, ${s.name}, ${extras}`);
  const trail = arrival ? `<span class="rd-eta ${arrival.kind}${arrival.aging ? ' aging' : ''}">${arrivalHtml(arrival)}</span>` : '';
  return `<li class="rd-li loop${arrival?.kind === 'skipped' ? ' skipped' : ''}" data-loop-dir="${loopDir}" data-loop-occ="${s.occurrence}">
    <button type="button" class="rd-stop rd-loop-stop" data-loop-dir="${loopDir}" data-loop-occ="${s.occurrence}" data-focus-key="rd:loop:${esc(s.stopId)}:${s.occurrence}"${hasLocation ? ` data-location-id="${esc(s.locationId!)}"` : ' data-no-location="true"'}>${buttonNameHtml(aria)}
      <span class="rd-rail dir-${loopDir}${hasLocation ? '' : ' missing'}" aria-hidden="true"></span>
      <span class="rd-main" aria-hidden="true"><span class="rd-name">${esc(s.name)}</span></span>
      <span class="rd-trail" aria-hidden="true">${trail}</span>
    </button></li>`;
};

/** At peek, an unselected candidate stop shows its confidence and distance. */
const pinnedCard = (
  dir: RouteDirectionDetail,
  state: ResolvedState,
  arrivals: RouteSheetArrivals | null,
  now: number,
  lang: Lang,
  explained: boolean,
  routeId: string,
) => {
  const match = routeDirectionNotice(dir, state.directionMatch, lang);
  const occurrence = state.selectedOccurrence ?? state.contextOccurrence ?? state.nearestOccurrence ?? match?.stop.occurrence;
  const s = occurrence !== null && occurrence !== undefined ? dir.stops.find(x => x.occurrence === occurrence) : undefined;
  if (!s) return `<div class="rd-pin rd-pin-empty" role="note">${esc(tr(lang, '選站查看詳情。', 'Select a stop.'))}</div>`;
  const isPinnedContext = state.contextOccurrence === s.occurrence;
  const isPinnedSelected = state.selectedOccurrence === s.occurrence;
  const isPinnedNearest = !isPinnedContext && state.nearestOccurrence === s.occurrence;
  const sub = isPinnedNearest
    ? [nearestText(lang), isPinnedSelected && tr(lang, '已選取', 'Selected')].filter(Boolean).join(' · ')
    : isPinnedContext && isPinnedSelected
      ? tr(lang, '你的站牌 · 已選取', 'Your stop · Selected')
      : isPinnedSelected
        ? tr(lang, '已選取', 'Selected')
        : isPinnedContext
          ? tr(lang, '你的站牌', 'Your stop')
          : (match?.short ?? '');
  const arrival = arrivals ? arrivalView(arrivals.byOccurrence?.[s.occurrence], arrivals, now, lang) : null;
  const nextBus = isPinnedSelected ? state.nextBus : '';
  const loading = fetching(state.arrivalPhase);
  const eta = arrival
    ? `<span class="rd-eta ${arrival.kind} ${arrival.kind === 'arriving' || arrival.kind === 'minutes' ? 'major' : ''}${arrival.aging ? ' aging' : ''}">${arrivalHtml(arrival)}</span>`
    : `<span class="rd-pin-status">${esc(loading ? tr(lang, '載入中…', 'Loading…') : state.arrivalPhase === 'offline' && !answered(state.arrivalPhase, arrivals, routeId) ? tr(lang, '離線中', 'Offline') : arrivals?.noTimes ? tr(lang, '無到站資訊', 'No times') : explained || !answered(state.arrivalPhase, arrivals, routeId) ? tr(lang, '暫無到站資訊', 'No times now') : noDataText(lang))}</span>`;
  return `<div class="rd-pin" data-occurrence="${s.occurrence}">
    <div class="rd-pin-main"><b>${esc(s.name)}</b><div class="rd-pin-line"><span>${esc([nextBus || sub, s.repeated && repeatVisitLabel(s.visitNumber, lang)].filter(Boolean).join(' · '))}</span>${lastTag(arrival?.last, lang)}</div></div>
    ${eta}${arrival?.last ? `<span class="sr-only">${lastSpoken(true, lang)}</span>` : ''}
  </div>`;
};

/** One-way adult fare: a single price, a range that depends on how far you ride, or free. */
export const fareText = (fare: { min: number; max: number }, lang: Lang): string =>
  fare.max <= 0
    ? tr(lang, '免費', 'Free')
    : fare.min === fare.max
      ? `NT$${fare.max}`
      : tr(lang, `NT$${fare.min}–${fare.max}（依搭乘距離）`, `NT$${fare.min}–${fare.max} (by distance)`);

/** Optional source facts (phone, fare, TPASS), each shown only when the source gives it; none adds no markup. */
const tradeRows = (detail: RouteDetail, lang: Lang): string =>
  [
    detail.operatorPhone && [tr(lang, '客服電話', 'Phone'), detail.operatorPhone],
    detail.fare && [tr(lang, '全票票價', 'Adult fare'), fareText(detail.fare, lang)],
    detail.tpass && ['TPASS', tr(lang, '適用（範圍依各方案）', 'Eligible (coverage depends on the plan)')],
  ]
    .filter((row): row is [string, string] => Array.isArray(row))
    .map(([dt, dd]) => `<div><dt>${esc(dt)}</dt><dd>${esc(dd)}</dd></div>`)
    .join('');

/** A city route's fare rows (features/route/fares fills them when "Route info" opens); a route whose source gives its fare shows that. */
const cityFares = (detail: RouteDetail, dir: RouteDirectionDetail): string =>
  !detail.fare && /^(?:tpe|ntpc):/.test(detail.routeId) ? `<div class="rd-fares" data-route-fares="${dir.direction}" hidden></div>` : '';

const routeInfo = (detail: RouteDetail, dir: RouteDirectionDetail, lang: Lang) => {
  const variants =
    detail.variants.length > 0
      ? `<p class="rd-variants"><b>${detail.mergedBranches ? tr(lang, '來源分支', 'Source branches') : tr(lang, '來源序列', 'Source sequence')}</b> ${detail.variants.map((v, i) => esc(routeNameText(lang, v, detail.variantsEn[i]))).join(tr(lang, '、', ', '))}</p>`
      : '';
  return `<div class="rd-info-wrap"><details class="rd-info" data-route-info>
    <summary data-focus-key="rd:info">${tr(lang, '路線資訊', 'Route info')}</summary>
    <div class="rd-info-body">
      <dl class="rd-service">
        <div><dt>${tr(lang, '營運業者', 'Operator')}</dt><dd>${esc(detail.operator ? operatorText(lang, detail.operator) : tr(lang, '未提供', 'Not provided'))}</dd></div>${tradeRows(detail, lang)}
        <div><dt>${tr(lang, '服務時間', 'Service hours')}</dt><dd>${esc(allHours(dir, lang))}</dd></div>
        <div><dt>${tr(lang, '班距', 'Headway')}</dt><dd>${esc(allFrequencies(dir, lang))}</dd></div>
        <div><dt>${tr(lang, '來源代碼', 'Source code')}</dt><dd>${esc(codeOf(detail.routeId))}</dd></div>
      </dl>${cityFares(detail, dir)}
      ${dir.service.note ? `<p class="rd-note source-note"><b class="rd-note-label">${esc(tr(lang, ROUTE_SOURCE_NOTE_LABEL, ROUTE_SOURCE_NOTE_LABEL_EN))}</b> ${esc(dir.service.note)}</p>` : ''}
      ${variants}
      ${detail.branchNote ? `<p class="rd-note branch detail-branch">${esc(detail.branchNote)}</p>` : ''}
      <p class="rd-note info-approx">${esc(detail.geometryNote)}</p>
      <p class="rd-note info-scope">${esc(routeSequenceScopeNote(lang))}</p>
    </div>
  </details></div>`;
};

/**
 * Today's timetable (the cities' published departures): a closed disclosure whose body features/route/timetable-slot fills when it
 * opens. Only for the two cities' routes, whose timetables these are; kept apart from the live arrivals, which it never feeds.
 */
const routeTimetable = (detail: RouteDetail, lang: Lang) =>
  /^(?:tpe|ntpc):/.test(detail.routeId)
    ? `<div class="rd-info-wrap"><details class="rd-info rd-timetable" data-route-timetable="${esc(detail.routeId)}">
    <summary data-focus-key="rd:timetable">${tr(lang, '今日時刻表', "Today's timetable")}</summary>
    <div class="rd-info-body" data-tt-body><p class="rd-note" role="status">${tr(lang, '載入時刻表中…', 'Loading timetable…')}</p></div>
  </details></div>`
    : '';

const detentActions = (
  lang: Lang,
) => `<div class="rd-detents sr-only" role="group" aria-label="${esc(tr(lang, '調整路線面板高度', 'Adjust route panel height'))}">
  <button type="button" class="rd-detent" data-detent-target="full" data-focus-key="rd:detent:full">${tr(lang, '展開路線面板至全螢幕', 'Expand the route panel to full screen')}</button>
  <button type="button" class="rd-detent" data-detent-target="half" data-focus-key="rd:detent:half">${tr(lang, '將路線面板設為半高', 'Set the route panel to half height')}</button>
  <button type="button" class="rd-detent" data-detent-target="peek" data-focus-key="rd:detent:peek">${tr(lang, '收合路線面板至預覽', 'Collapse the route panel to peek')}</button>
</div>`;

export const renderRouteBackButton = (lang: Lang) => {
  const label = esc(tr(lang, '返回', 'Back'));
  return `<button type="button" id="routeback" class="rd-back" data-focus-key="rd:back" aria-label="${label}" title="${label}">‹</button>`;
};

/**
 * The header's route name: a badge for a route number; a name too long for the badge (longRouteName) is the title's first line instead,
 * up to two lines, with the destination under it. The loading header uses it too, so the header keeps its layout once the route loads.
 */
const headName = (name: string): [badge: string, title: string] =>
  longRouteName(name)
    ? ['', `<span class="rd-rname">${esc(name)}</span>`]
    : [`<span class="rd-badge"><span class="rd-badge-code">${esc(name)}</span></span>`, ''];

export function renderRouteLoadingHtml(badge: string | undefined, lang: Lang): string {
  const [b, t] = badge ? headName(badge) : ['<span class="rd-badge rd-skeleton" aria-hidden="true"></span>', ''];
  return `<div class="rd-panel rd-loading">
  <header class="rd-head">
    ${renderRouteBackButton(lang)}
    ${b}
    <div class="rd-titles"><div role="status"><h2 id="rd-title" tabindex="-1">${t}${tr(lang, '載入路線…', 'Loading route…')}</h2></div><span class="rd-sub-skeleton rd-skeleton" aria-hidden="true"></span></div>
  </header>
  <div class="rd-loading-stops" aria-hidden="true">${'<span class="rd-row-skeleton rd-skeleton"></span>'.repeat(6)}</div>
</div>`;
}

const hasFetchedAt = (arrivals: RouteSheetArrivals | null): arrivals is RouteSheetArrivals & { fetchedAt: number } =>
  !!arrivals && arrivals.fetchedAt !== undefined && Number.isFinite(arrivals.fetchedAt);
/** Offline: whether the times are the timetable's, or why there are none. Times from before, live ones among them, say their own age. */
const offlineText = (arrivals: RouteSheetArrivals | null, routeId: string, lang: Lang): string => {
  const rows = Object.values(arrivals?.byOccurrence ?? {});
  const timed = rows.some(r => r.status === 'eta');
  if (timed && rows.every(r => r.tier === 'scheduled')) return tr(lang, '離線中 · 顯示時刻表時間', 'Offline · showing timetable times');
  return arrivals || isScheduledId(routeId)
    ? tr(lang, '離線中', 'Offline')
    : tr(lang, '離線中，無法取得到站時間', 'Offline. Can’t get arrival times');
};
/**
 * The failure note, worded like the stop sheet: with kept rows it says how long ago they were fetched; otherwise that arrival
 * times could not be updated. Either way it counts down to the automatic retry, or says that one is running; the button stays, so the
 * list below does not move and focus is kept. Only the fixed failure phrase is a live region, so
 * the 10 s display tick (which patches this note in place) re-announces neither the age nor the countdown.
 */
const arrivalFallback = (
  phase: RouteArrivalPhase | undefined,
  arrivals: RouteSheetArrivals | null,
  retryAt: number | null | undefined,
  now: number,
  lang: Lang,
  routeId: string,
): string => {
  if (phase === 'offline') return `<p class="rd-note rd-fallback" role="status">${offlineText(arrivals, routeId, lang)}</p>`;
  if (phase !== 'error' && phase !== 'retrying') return '';
  // The live region holds only the fixed failure; the age beside it changes every tick and is read with the note, never announced.
  const [head, age] = hasFetchedAt(arrivals)
    ? failedFetchAgeParts(arrivals.fetchedAt, now, lang)
    : [tr(lang, '無法更新到站時間', 'Could not update arrival times'), ''];
  const next = phase === 'error' ? retryCountdownText(retryAt, now, lang) : tr(lang, '更新中…', 'Updating…');
  return `<p class="rd-note rd-fallback"><span role="status">${esc(head)}</span>${age && `<span class="rd-fetched-age">${esc(age)}</span>`} · <span class="rd-retry-countdown">${next}</span> · <button type="button" class="rd-arrival-retry" data-focus-key="rd:retry">${tr(lang, '重試', 'Retry')}</button></p>`;
};
/** Only the loop request failed: its rows are kept with their own clocks, or there are none; never silently dropped. */
const loopFailureNotice = (dir: RouteDirectionDetail, arrivals: RouteSheetArrivals | null, now: number, lang: Lang): string => {
  if (!dir.loop || !arrivals?.loopFailed) return '';
  const fetchedAt = arrivals.loopFetchedAt;
  const kept = Object.keys(arrivals.loopByOccurrence ?? {}).length > 0 && fetchedAt !== undefined && Number.isFinite(fetchedAt);
  const text = kept
    ? tr(lang, '繞行段到站時間更新失敗', 'Loop arrival update failed') + showingFetchedText(fetchedAt, now, lang)
    : tr(lang, '繞行段到站時間暫時無法取得', 'Loop arrival times are unavailable right now');
  return `<p class="rd-note rd-fallback rd-loop-failed">${esc(text)}</p>`;
};

function render(detail: RouteDetail, state: ResolvedState, arrivals: RouteSheetArrivals | null, lang: Lang): string {
  const dir = detail.directions[state.direction] ?? detail.directions[0];
  const other = detail.directions[dir.direction === 0 ? 1 : 0];
  // Points the bus only drives past are in the sequence, not in the list, the count or a row's spoken number.
  const listed = dir.stops.filter(s => !s.passBy);
  const now = Number.isFinite(arrivals?.now) ? arrivals!.now! : Date.now();
  const title = destinationText(dir, lang);
  const [badge, rname] = headName(detail.name);
  const subtitle =
    dir.available && state.arrivalPhase === 'loading'
      ? tr(lang, '到站時間載入中…', 'Loading arrival times…')
      : `${tr(lang, `${listed.length} 站`, `${listed.length} stop${listed.length === 1 ? '' : 's'}`)} · ${todayHours(dir, now, lang)}`;
  const stale = dir.available && arrivals && !state.arrivalPhase ? arrivalNotice(arrivals, now, lang, state.deviceClock) : null;
  const etaNotice = dir.available ? arrivalFallback(state.arrivalPhase, arrivals, state.retryAt, now, lang, detail.routeId) : '';
  const loopNotice = dir.available && !state.arrivalPhase ? loopFailureNotice(dir, arrivals, now, lang) : '';
  const hasGeometry = dir.stops.filter(s => s.location && Number.isFinite(s.location.lat) && Number.isFinite(s.location.lon)).length >= 2;
  const geometryNotice =
    dir.available && !hasGeometry
      ? `<p class="rd-note rd-fallback" role="status">${tr(lang, '來源缺少站位座標，無法畫出路線', 'The source provides too few stop coordinates to draw the route')}</p>`
      : '';
  const freshnessNotice = stale ? `<p class="rd-note rd-arrivals-stale">${esc(stale)}</p>` : '';
  const notices = freshnessNotice + geometryNotice + etaNotice + loopNotice;
  const notice = notices ? `<div class="rd-notices">${notices}</div>` : '';
  const alertsBlock = dir.available ? (state.alerts?.html ?? '') : '';
  const arrivalsCaption =
    arrivals && dir.available && !stale && !state.arrivalPhase
      ? `<span class="rd-arrival-caption">${arrivals.simulated ? tr(lang, '模擬到站時間', 'Simulated arrivals') : tr(lang, '各站下一班', 'Next arrivals by stop')}</span>`
      : '';
  const stopList = dir.available
    ? `<ol class="rd-stop-list" aria-label="${esc(tr(lang, `${detail.name} ${directionName(dir.direction, lang)}站序，共 ${listed.length} 站`, `${detail.name} ${directionName(dir.direction, lang)} stop sequence, ${listed.length} stops`))}">${listed.map((s, i) => stopRow(s, i + 1, listed.length, dir, state, arrivals, now, lang, !!stale, detail.routeId)).join('')}${(
        dir.loop?.stops ?? []
      )
        .filter(s => !s.passBy)
        .map((s, i) => loopRow(s, dir.loop!.direction, listed.length + i + 1, arrivals, now, lang))
        .join('')}</ol>`
    : '';
  // The scroll region contains the semantic stop list and the Route info disclosure, but the
  // disclosure is deliberately outside the <ol> so the list count and list semantics stay true.
  // Feedback is a rare, secondary action: a quiet text link at the end of the list (after Route info), never in the header.
  const reportLink = state.reportEnabled
    ? `<button type="button" class="report-entry report-link" data-report-entry="route" data-focus-key="rd:report">${esc(reportButtonLabel(lang))}</button>`
    : '';
  const stops = `<div class="rd-stops">${stopList}${routeTimetable(detail, lang)}${routeInfo(detail, dir, lang)}${reportLink}</div>`;
  return `<div class="rd-panel dir-${dir.direction}" data-route-id="${esc(detail.routeId)}" data-direction="${dir.direction}">
  <header class="rd-head">
    ${renderRouteBackButton(lang)}
    ${badge}
    <div class="rd-titles"><h2 id="rd-title" tabindex="-1">${rname}${esc(title)}</h2><p class="rd-sub"${state.arrivalPhase === 'loading' ? ' role="status"' : ''}>${esc(subtitle)}</p></div>
    <div class="rd-actions"><div class="rd-dirs" role="group" aria-label="${esc(tr(lang, '選擇行駛方向', 'Choose travel direction'))}">${directionButton(other, lang)}</div></div>
  </header>
  ${notice}${alertsBlock}
  ${dir.available ? pinnedCard(dir, state, arrivals, now, lang, !!stale, detail.routeId) : noSequence(other, lang)}
  <h3 class="rd-stops-head">${esc(dir.available ? tr(lang, `站序（${listed.length} 站）`, `Stop sequence (${listed.length} stop${listed.length === 1 ? '' : 's'})`) : tr(lang, '站序', 'Stop sequence'))}${arrivalsCaption}</h3>
  ${stops}
  <p class="rd-truth"><span class="rd-note approx scope compact-scope rd-truth-combined">${esc(tr(lang, '部分路段為示意；站序／跨市可能不完整。', 'Some segments are approximate; stop sequences may be incomplete.'))}</span><span class="rd-note approx rd-truth-approx">${esc(geometryCompactNote(lang))}</span><span class="rd-note scope rd-truth-scope">${esc(routeSequenceScopeNote(lang))}</span></p>
  ${detentActions(lang)}
</div>`;
}

/**
 * Route content rendered inside the existing bottom sheet (never a dialog).
 * New call shape: renderRouteSheetHtml(detail, state, arrivals, lang). The old
 * (detail, direction, lang, selection) shape remains accepted for existing callers/tests.
 */
export function renderRouteSheetHtml(
  detail: RouteDetail,
  stateOrDirection: RouteSheetState | Direction,
  arrivalsOrLang: RouteSheetArrivals | Lang | null = null,
  langOrSelection: Lang | RouteSheetSelection = DEFAULT_LANG,
): string {
  if (typeof stateOrDirection === 'number') {
    const lang = typeof arrivalsOrLang === 'string' ? arrivalsOrLang : DEFAULT_LANG;
    const selection = (typeof langOrSelection === 'object' ? langOrSelection : {}) as RouteSheetSelection;
    return render(detail, { ...selection, direction: stateOrDirection }, null, lang);
  }
  const lang = typeof langOrSelection === 'string' ? langOrSelection : DEFAULT_LANG;
  const arrivals = arrivalsOrLang && typeof arrivalsOrLang === 'object' ? arrivalsOrLang : null;
  return render(detail, stateOrDirection, arrivals, lang);
}

/** Backwards-compatible name for tests and callers from the old modal era; it now renders sheet content. */
export const renderRouteDetailHtml = renderRouteSheetHtml;

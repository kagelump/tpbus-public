// features/plan/view: the journey planner sheet's DOM (D7: the only file here that touches it). `planSheetHtml` is pure (state → HTML,
// tested in Node); `PlanSheetView` puts it in #plan-sheet and turns taps into the screen's actions.
//
// Trip setup (design of 2026-12-11): the head is a 從 / 到 box with a swap button and one 出發時間 chip; the leave-at panel opens inside
// the sheet; setup problems (no start, same place, nowhere to go) replace the options while the box stays usable.
import { tr, type Lang } from '../../core/i18n';
import { esc } from '../../ui/cards';
import type { PlanView } from './controller';
import type { MetroGap } from '../../core/city-gaps';
import { taipeiClock } from '../../core/intercity-schedule';
import { unsure } from '../../core/planner/router';
import {
  clampLeaveAt,
  dayChip,
  defaultLeaveAt,
  LEAVE_AT_DAYS,
  leaveAtFrom,
  leaveAtParts,
  leaveAtText,
  mapsWalkUrl,
  otherTimeZone,
  type FirstOption,
  type MapsTarget,
  type MapsWalk,
  type OptionRow,
  type PlanStep,
  rideColour,
  rideNames,
  farYouEnd,
  taipeiMidnight,
} from './model';
import { mascotSvg } from '../../ui/mascot';
import { tierMark } from '../../ui/icons';
import { lastTag } from '../../ui/last-tag';
import { exitRingHtml, ICON, othersText, paletteColor, rideCompactHtml, routeChipHtml, walkMarkHtml, whenHtml } from './ride-view';

/** With no way to be there by a time this close, the time is what is short; later, it is what runs. */
const TOO_SOON_MS = 2 * 3600_000;
/** Every way there arrives longer than this before the time: a later one could not be counted on. */
const LONG_BEFORE_MS = 3600_000;

/** The time panel's draft: null = 現在出發; `arrive`: the time is when to be there by. */
interface TimeDraft {
  departAt: number | null;
  arrive?: boolean;
  /** The rider set the time: it stays when they change what it is for. */
  set?: boolean;
}

/** Sheet-local state the session does not hold: the leave-at panel while it is open. */
export interface PlanSheetUi {
  /** The time panel is open, with its draft. */
  timePanel: TimeDraft | null;
  /** Where "Open in Maps" goes, and whether the app is known (web: "a maps app"). */
  maps: { target: MapsTarget; named: boolean };
  /** The trusted current time, for the day chips. */
  now: number;
}

/** The headline, with one place to break: before "＋候車" / "+ wait" or after "07:52 出發 ·", as large text does not fit both on a line. */
const durationHtml = (text: string): string => {
  const [, start, end] = /^(.*?)(＋.*|\s\+.*)$/.exec(text) ?? /^(.*? ·)(\s.*)$/.exec(text) ?? [];
  return end
    ? `<b class="pl-dur is-open"><span>${esc(start!)}</span>${end.startsWith(' ') ? ' ' : '<wbr>'}<span>${esc(end.trim())}</span></b>`
    : `<b class="pl-dur">${esc(text)}</b>`;
};

/**
 * An option row: line 1 the duration and label, line 2 the arrival and fare (each phrase kept whole, so nothing breaks mid-phrase), then
 * the trip as walk marks and rides (design 2026-12-11).
 */
function optionHtml(r: OptionRow, selected: boolean, lang: Lang): string {
  // The first ride's other buses, in words; the steps name them. A later ride's are in the steps alone.
  const first = r.seq.find(i => i.kind === 'ride')?.ride;
  const others = first ? othersText(first, 1, lang) : '';
  const seq = r.seq
    .map(i =>
      i.kind === 'walk'
        ? walkMarkHtml(i.min, lang, 'compact')
        : // The day's last bus, also for a later ride: known before pressing Start.
          (i.ride.last
            ? `<span class="pl-with-last">${rideCompactHtml(i.ride, lang)}${lastTag(true, lang)}</span>`
            : rideCompactHtml(i.ride, lang)) + (i.ride === first && others ? `<span class="pl-others">${esc(others)}</span>` : ''),
    )
    .join('<span class="pl-then" aria-hidden="true">›</span>');
  // A listed bus the rider may miss: said in words before the tap (its row names it too), for the next one can be hours later.
  const when = first?.when;
  const label =
    when?.kind === 'sched' && when.tight
      ? `<span class="pl-label is-tight">${tr(lang, '可能趕不上', 'Might miss it')}</span>`
      : [
          r.best ? `<span class="pl-label is-best">${tr(lang, '建議', 'Best')}</span>` : '',
          r.labelText && `<span class="pl-label">${esc(r.labelText)}</span>`,
        ].join('');
  return `<li><button type="button" class="pl-option" data-key="${esc(r.key)}" aria-pressed="${selected}" aria-label="${esc(r.aria)}">
<span class="pl-top" aria-hidden="true">${durationHtml(r.durationText)}${label && `<span class="pl-labels">${label}</span>`}</span><span class="pl-sub" aria-hidden="true">${r.arriveText ? `<span class="pl-arrive">${esc(r.arriveText)}</span>` : ''}${
    r.unknownText ? `<span class="pl-unknown">${esc(r.unknownText)}</span>` : ''
  }${r.fareText ? `<span class="pl-fare">${esc(r.fareText)}</span>` : ''}</span>
<span class="pl-seq" aria-hidden="true">${seq}</span>${r.closingText ? `<span class="pl-closing" aria-hidden="true">${esc(r.closingText)}</span>` : ''}</button></li>`;
}

/** Where "Open in Maps" goes: Apple Maps on the iOS app and Apple devices' browsers, else Google Maps; named only in the app. */
export function mapsTarget(platform: string, userAgent: string): PlanSheetUi['maps'] {
  const apple = platform === 'ios' || /iPhone|iPad|Macintosh/.test(userAgent);
  return { target: apple ? 'apple' : 'google', named: platform !== 'web' };
}

/** "Open in Maps": a real link (long-press and copy work on the web), always a tap, never automatic. */
export function mapsLinkHtml(w: MapsWalk, ui: PlanSheetUi, lang: Lang, primary = false): string {
  const app = !ui.maps.named ? null : ui.maps.target === 'apple' ? ['Apple 地圖', 'Apple Maps'] : ['Google 地圖', 'Google Maps'];
  // Said before the tap: it leaves the app.
  const text = primary
    ? tr(lang, '步行路線', 'Walking route')
    : app
      ? tr(lang, `在 ${app[0]}開啟 ↗`, `Open in ${app[1]} ↗`)
      : tr(lang, '在地圖開啟 ↗', 'Open in Maps ↗');
  const from = w.fromName || tr(lang, '你的位置', 'your location');
  const label = app
    ? tr(
        lang,
        `在 ${app[0]}開啟從 ${from} 到 ${w.toName} 的步行路線，會離開搭巴啦`,
        `Opens walking directions from ${from} to ${w.toName} in ${app[1]}. Leaves Dabala.`,
      )
    : tr(
        lang,
        `在地圖 App 開啟從 ${from} 到 ${w.toName} 的步行路線，會離開搭巴啦`,
        `Opens walking directions from ${from} to ${w.toName} in a maps app. Leaves Dabala.`,
      );
  return `<a class="${primary ? 'pl-maps is-primary' : 'pl-maps'}" href="${esc(mapsWalkUrl(w, ui.maps.target))}" target="_blank" rel="noopener" aria-label="${esc(label)}">${esc(text)}</a>`;
}

/** Routes a ride's row names; the others open on a tap. */
const STEP_ROUTES = 3;

/** Under a ride's row: "or 4 other routes", which opens their names. (Its row says them all to a screen reader.) */
function othersHtml(s: Extract<PlanStep, { kind: 'ride' }>, i: number, lang: Lang): string {
  const text = othersText(s.ride, STEP_ROUTES, lang);
  return text
    ? `<details class="pl-others" data-others="${i}"><summary>${esc(text)}</summary><p>${s.ride.routes
        .slice(STEP_ROUTES)
        .map(esc)
        .join(tr(lang, '、', ', '))}</p></details>`
    : '';
}

function rideRowHtml(s: Extract<PlanStep, { kind: 'ride' }>, i: number, lang: Lang, inStation: string = ''): string {
  const rail = s.ride.rail;
  // A train: 往 terminus beside the disc (the direction is what the rider checks on the platform), and the exit ring by the station.
  const toward = rail
    ? `<span class="pl-toward">${esc(tr(lang, `往 ${rail.toward}`, `to ${rail.toward}`))}${
        rail.express ? `<small class="pl-express">${esc(tr(lang, '直達', 'Express'))}</small>` : ''
      }</span>`
    : '';
  const body = `<span class="pl-node" aria-hidden="true"></span><span class="pl-rbody" aria-hidden="true"><b class="pl-stop">${esc(
    s.fromStopName,
  )}${exitRingHtml(s.fromExit)}</b>${s.side ? `<span class="pl-side">${esc(s.side)}</span>` : ''}${s.note ? `<span class="pl-cwalk">${esc(s.note)}</span>` : ''}${inStation}<span class="pl-rline">${s.firstTrain ? `<b class="pl-mrt">${tr(lang, '捷運', 'MRT')}</b>` : ''}${routeChipHtml(s.ride, STEP_ROUTES)}${toward}${
    s.ride.when ? whenHtml(s.ride.when, lang, 'row') + lastTag(s.ride.last, lang) : ''
  }</span>${s.later ? `<span class="pl-later">${esc(s.later)}</span>` : ''}${s.closing ? `<span class="pl-closing">${esc(s.closing)}</span>` : ''}</span><span class="pl-stops" aria-hidden="true">${esc(tr(lang, `${s.stops} 站`, `${s.stops} ${s.stops === 1 ? 'stop' : 'stops'}`))}`;
  const later =
    (s.later ? tr(lang, `${s.later.replace(' · ', '，')}。`, ` ${s.later.replace(' · ', ', ')}.`) : '') +
    (s.closing ? tr(lang, `${s.closing}。`, ` ${s.closing}`) : '');
  // A train's row opens nothing yet (the station sheet lives on the free map): not a button.
  if (rail)
    return `<div class="pl-ride is-rail"><span class="pl-sr">${esc(s.aria + later)}</span>${body}</span></div>${othersHtml(s, i, lang)}`;
  return `<button type="button" class="pl-ride" data-step="${i}" aria-label="${esc(s.aria + later + tr(lang, '查看路線', ' Open the route'))}">${body} ›</span></button>${othersHtml(s, i, lang)}`;
}

function walkRowHtml(min: number, aria: string, lang: Lang, maps: string, gates = false): string {
  return `<div class="pl-wrow"><span class="pl-sr">${esc(aria)}</span><span aria-hidden="true">${walkMarkHtml(min, lang, 'row', gates ? tr(lang, '（需出站再進站）', ', exit and re-enter the gates') : '')}</span>${maps}</div>`;
}

function stepHtml(s: PlanStep, i: number, lang: Lang, ui: PlanSheetUi, walkOnly: boolean): string {
  switch (s.kind) {
    case 'place':
      return `<li class="pl-step is-place is-${s.role}${s.you ? ' is-you' : ''}"${
        s.colour ? ` style="--pl-c:${esc(s.colour)}"` : s.colorIndex !== undefined ? ` style="--pl-c:${paletteColor(s.colorIndex)}"` : ''
      }><span class="pl-sr">${esc(s.aria)}</span><span class="pl-node" aria-hidden="true"></span><span class="pl-name" aria-hidden="true">${esc(
        s.name,
      )}${exitRingHtml(s.exit)}</span>${s.time ? `<span class="pl-at" aria-hidden="true">${esc(s.time)}</span>` : ''}</li>`;
    case 'walk':
      return `<li class="pl-step is-walk">${walkRowHtml(s.min, s.aria, lang, s.maps && !walkOnly ? mapsLinkHtml(s.maps, ui, lang) : '', s.gates)}</li>`;
    case 'ride': {
      const c = s.change;
      const style = `--pl-c:${esc(rideColour(s.ride, paletteColor))}`;
      if (!c) return `<li class="pl-step is-ride" style="${style}">${rideRowHtml(s, i, lang)}</li>`;
      // A change: the get-off stop, the walk to the next stop (another stop) or one two-colour node (the same stop), then the ride.
      // A change of MRT line inside a station is the same-stop block with the published walking minutes under the station's name.
      const from = `--pl-c0:${esc(c.fromColour || paletteColor(c.fromColor) || '')}`;
      const head = `<p class="pl-chead">${esc(tr(lang, '在這裡轉乘', 'Change here'))}</p>`;
      if (c.station)
        return `<li class="pl-step is-change is-same is-station" style="${style};${from}">${head}${rideRowHtml(
          s,
          i,
          lang,
          c.walk ? `<span class="pl-cwalk">${walkMarkHtml(c.walk.min, lang, 'row')}</span>` : '',
        )}</li>`;
      return `<li class="pl-step is-change${c.walk ? '' : ' is-same'}" style="${style};${from}">${head}${
        c.walk
          ? `<div class="pl-step is-place is-alight"><span class="pl-sr">${esc(c.alightAria ?? '')}</span><span class="pl-node" aria-hidden="true"></span><span class="pl-name" aria-hidden="true">${esc(c.alightName)}${exitRingHtml(c.alightExit)}</span></div>${walkRowHtml(
              c.walk.min,
              c.walk.aria,
              lang,
              '',
            )}`
          : ''
      }${rideRowHtml(s, i, lang)}</li>`;
    }
  }
}

/**
 * A plan's step timeline (the rail of places, walks and rides).
 */
export function planStepsHtml(steps: readonly PlanStep[], lang: Lang, ui: PlanSheetUi): string {
  const walkOnly = !steps.some(s => s.kind === 'ride');
  return `<ol class="pl-steps">${steps.map((s, i) => stepHtml(s, i, lang, ui, walkOnly)).join('')}</ol>`;
}

/** The selected option's steps. */
function detailHtml(v: PlanView, lang: Lang, ui: PlanSheetUi): string {
  if (!v.steps.length) return '';
  return `<section class="pl-detail-panel" aria-label="${tr(lang, '路線細節', 'Trip details')}">
${planStepsHtml(v.steps, lang, ui)}${v.fareSummary ? `<p class="pl-fare-line">${esc(v.fareSummary)}</p>` : ''}</section>`;
}

/**
 * The selected option's Start button (a walk-only trip: Open in Maps instead), pinned below the scrolling list so it is whole at every
 * detent. Empty while there are no options to follow.
 */
function actionHtml(v: PlanView, lang: Lang, ui: PlanSheetUi): string {
  // Only beside the options (bodyHtml): not while blocked or still planning.
  if (!v.steps.length || !v.rows.length || (v.status !== 'ready' && v.status !== 'live')) return '';
  const first = v.steps.find((s): s is Extract<PlanStep, { kind: 'ride' }> => s.kind === 'ride');
  const walkOnly = !first;
  let action = '';
  // Start is always accepted (a plan from elsewhere or for later is armed: its detail until the rider is in position).
  if (first) {
    const label = tr(lang, `開始，${first.aria}`, `Start. ${first.aria}`);
    action = `<button type="button" class="pl-start" data-step="${v.steps.indexOf(first)}" aria-label="${esc(label)}">${ICON.play}<span>${tr(
      lang,
      '開始',
      'Start',
    )}</span>${rideCompactHtml(first.ride, lang)}</button>`;
  } else if (walkOnly) {
    const walk = v.steps.find(s => s.kind === 'walk');
    if (walk?.kind === 'walk' && walk.maps) action = mapsLinkHtml(walk.maps, ui, lang, true);
  }
  return action ? `<div class="pl-foot">${action}</div>` : '';
}

function endRowHtml(end: 'from' | 'to', v: PlanView, lang: Lang): string {
  const t = end === 'from' ? v.trip.from : v.trip.to;
  const r = end === 'from' ? v.from : v.to;
  const word = end === 'from' ? tr(lang, '從', 'From') : tr(lang, '到', 'To');
  let name: string;
  let empty = false;
  if (r) name = r.name;
  else if (t?.kind === 'you')
    name = v.status === 'locating' ? tr(lang, '正在定位…', 'Finding your location…') : tr(lang, '你的位置', 'Your location');
  else if (t) name = t.name || tr(lang, '地圖上的位置', 'Point on map');
  else {
    empty = true;
    name = end === 'from' ? tr(lang, '選擇出發地', 'Choose a start') : tr(lang, '要去哪裡？', 'Where to?');
  }
  if (t?.kind === 'you' && v.problem && (v.problem === 'noLocation' || v.problem === 'locationDenied')) {
    empty = true;
    name = tr(lang, '選擇出發地', 'Choose a start');
  }
  const where = !empty && t && t.kind !== 'you' ? (t.where ?? '') : '';
  const said = where ? `${name}${tr(lang, '，', ', ')}${where}` : name;
  const icon = end === 'to' ? 'is-dest' : t?.kind === 'you' && !empty ? 'is-you' : 'is-start';
  const label =
    end === 'from'
      ? tr(lang, `出發地：${said}，按兩下更改`, `Start: ${said}. Double-tap to change`)
      : tr(lang, `目的地：${said}，按兩下更改`, `Destination: ${said}. Double-tap to change`);
  return `<button type="button" class="pl-end${empty ? ' is-empty' : ''}" data-end="${end}" aria-label="${esc(label)}"><span class="pl-end-icon ${icon}" aria-hidden="true"></span><span class="pl-end-word" aria-hidden="true">${word}</span><span class="pl-end-name">${esc(name)}${where ? `<small>${esc(where)}</small>` : ''}</span></button>`;
}

function liveNoteText(v: PlanView, lang: Lang): string {
  if (v.trip.arrive && v.rows.length) {
    const known = v.itineraries.filter(it => !unsure(it));
    if (!known.length) return tr(lang, '候車時間不明，不一定能準時到', 'The wait is unknown, so you might not get there in time');
    if (known.length < v.itineraries.length)
      return tr(lang, '候車時間不明的，不一定能準時到', 'Where the wait is unknown, you might not get there in time');
    const early = v.trip.departAt! - Math.max(...known.map(it => it.arriveAt));
    return early > LONG_BEFORE_MS
      ? tr(lang, '之後的班次不一定趕得上', 'Later trips might not get there in time')
      : tr(lang, '已預留等車最久的時間，所以可能提早到', 'Allows for the longest waits, so you may arrive early');
  }
  switch (v.liveNote) {
    case 'offline':
      return tr(lang, '離線中', 'Offline');
    case 'failed':
      return tr(lang, '沒有即時到站', 'No live arrivals');
    case 'updating':
      return tr(lang, '更新中…', 'Updating…');
    default:
      return '';
  }
}

function timePanelHtml({ departAt: draft, arrive }: TimeDraft, lang: Lang, ui: PlanSheetUi): string {
  const chosen = draft !== null;
  const name = arrive ? tr(lang, '抵達時間', 'Arrival time') : tr(lang, '出發時間', 'Departure time');
  const mode = (id: string, on: boolean, text: string) =>
    `<button type="button" role="radio" class="pl-seg-btn" data-mode="${id}" aria-checked="${on}">${text}</button>`;
  const parts = chosen ? leaveAtParts(draft, ui.now) : null;
  const days = chosen
    ? `<div class="pl-days" role="radiogroup" aria-label="${tr(lang, '日期', 'Day')}">${Array.from({ length: LEAVE_AT_DAYS }, (_, i) => {
        const d = dayChip(i, ui.now, lang);
        return `<button type="button" role="radio" class="pl-day" data-day="${i}" aria-checked="${parts!.dayOffset === i}" aria-label="${esc(d.label)}">${esc(d.text)}</button>`;
      }).join('')}</div>
<div class="pl-clock"><input type="time" class="pl-time-input" value="${parts!.hhmm}" aria-label="${name}"><button type="button" class="pl-step-btn" data-shift="-15">${tr(lang, '−15 分', '−15 min')}</button><button type="button" class="pl-step-btn" data-shift="15">${tr(lang, '＋15 分', '+15 min')}</button></div>`
    : '';
  return `<div class="pl-time-panel" role="group" aria-label="${name}">
<div class="pl-seg" role="radiogroup">${mode('now', !chosen, tr(lang, '現在出發', 'Leave now'))}${mode('at', chosen && !arrive, tr(lang, '出發時間', 'Leave at'))}${mode('by', chosen && !!arrive, tr(lang, '抵達時間', 'Arrive by'))}</div>
${days}</div>`;
}

function noticeHtml(v: PlanView, lang: Lang): string {
  const n = v.notice;
  const parts: string[] = [];
  if (n?.kind === 'lastFix')
    parts.push(
      `<p class="pl-notice">${esc(tr(lang, `用的是 ${n.at} 的位置，可能已經不準。`, `Using your location from ${n.at}; it may be out of date.`))}<button type="button" class="pl-link" data-act="locate">${tr(lang, '重新定位', 'Locate again')}</button></p>`,
    );
  else if (n?.kind === 'moved')
    parts.push(
      `<p class="pl-notice">${tr(lang, '你已經移動了，路線可能不同。', "You've moved; the routes may be different.")}<button type="button" class="pl-link" data-act="replan">${tr(lang, '重新規劃', 'Plan again')}</button></p>`,
    );
  else if (n?.kind === 'timePassed')
    parts.push(
      `<p class="pl-notice">${tr(lang, '指定的時間已過，改為現在出發。', 'The chosen time has passed; leaving now instead.')}</p>`,
    );
  if (v.optionGone)
    parts.push(
      `<p class="pl-notice">${tr(lang, '路線已更新，原本的選項現在不適用了。', "Routes updated; the option you had doesn't work now.")}</p>`,
    );
  return parts.join('');
}

/** A setup state: headline, one line, at most two buttons (design 2.8). */
function stateHtml(head: string, line: string, buttons: [string, string][], mascot = false): string {
  return `<div class="pl-state${mascot ? ' has-mascot' : ''}" role="status">${mascot ? mascotSvg('puzzled') : ''}<p class="pl-state-head">${esc(head)}</p>${line ? `<p class="pl-state-line">${esc(line)}</p>` : ''}${
    buttons.length
      ? `<p class="pl-state-actions">${buttons.map(([act, text]) => `<button type="button" class="pl-state-btn" data-act="${act}">${esc(text)}</button>`).join('')}</p>`
      : ''
  }</div>`;
}

/**
 * At night with no way to go: that, and the first departure that gets there. Its time is a timetable's: the clock mark, and in words for
 * screen readers.
 */
function firstHtml(f: FirstOption, leaveAt: boolean, lang: Lang, busOnly: boolean, metro: string): string {
  const route = rideNames(f.ride, lang);
  const spoken = tr(
    lang,
    `下一班合適的：${route}，依時刻表${f.day}約 ${f.clock}，在 ${f.stop} 上車${f.arrive && `，約 ${f.arrive} 到達`}`,
    `Next good one: ${route}, about ${f.clock}${f.day ? ` ${f.day}` : ''} by the timetable, board at ${f.stop}${f.arrive && `, arriving about ${f.arrive}`}`,
  );
  return `<div class="pl-state" role="status"><p class="pl-state-head">${
    busOnly
      ? tr(lang, '這個時間沒有合適的公車', 'No good bus there at this hour')
      : tr(lang, '這個時間沒有合適的班次', 'No good way there at this hour')
  }</p>${metro && `<p class="pl-state-line">${esc(metro)}</p>`}
<p class="sr-only">${esc(spoken)}</p>
<p class="pl-state-line pl-first" aria-hidden="true">${tr(lang, '下一班合適的', 'Next good one:')} ${routeChipHtml(f.ride, 1)} ${othersText(f.ride, 1, lang)} <b>${esc(
    tr(lang, `${f.day}約 ${f.clock}`, `~${f.clock}${f.day ? ` ${f.day}` : ''}`),
  )}${tierMark('scheduled')}</b></p>
<p class="pl-state-line" aria-hidden="true">${esc(tr(lang, `在 ${f.stop} 上車${f.arrive && `，約 ${f.arrive} 到達`}`, `Board at ${f.stop}${f.arrive && `, arriving\u00a0~${f.arrive}`}`))}</p>
<p class="pl-state-actions"><button type="button" class="pl-state-btn is-main" data-act="first">${tr(lang, '看這班路線', 'See this trip')}</button><button type="button" class="pl-state-btn" data-act="${leaveAt ? 'now' : 'time'}">${
    leaveAt ? tr(lang, '改回現在', 'Back to now') : tr(lang, '改出發時間', 'Change time')
  }</button></p></div>`;
}

/** The metros the app lacks, by city (core/city-gaps): what a plan there says above its options, and where there are none. */
const METRO_GAP_TEXT: Record<MetroGap, { plan: [string, string]; none: [string, string] }> = {
  khh: {
    plan: ['只查公車。高雄捷運和輕軌還沒加入搭巴啦！', "Buses only. Kaohsiung's MRT and light rail aren't in Dabala! yet."],
    none: ['高雄捷運可能還有車，搭巴啦！還查不到。', "The Kaohsiung MRT may still be running. Dabala! can't check it yet."],
  },
  txg: {
    plan: ['只查公車。台中捷運還沒加入搭巴啦！', "Buses only. Taichung's MRT isn't in Dabala! yet."],
    none: ['台中捷運可能還有車，搭巴啦！還查不到。', "The Taichung MRT may still be running. Dabala! can't check it yet."],
  },
};
/** No metro runs in the small hours: from 01:00 to 05:30 nothing says that one may. */
const METRO_DAY_MIN = [5 * 60 + 30, 25 * 60] as const;
const metroMayRun = (at: number): boolean => {
  const min = (at - taipeiMidnight(at)) / 60_000;
  return min >= METRO_DAY_MIN[0] || min < METRO_DAY_MIN[1] - 24 * 60;
};

/** Above the options: they may be the night's last ways there, and when to leave. '' while not known. */
function lastWayText(v: PlanView, lang: Lang): string {
  if (!v.lastStart) return '';
  const { at, now } = v.lastStart;
  const min = (at - taipeiMidnight(at)) / 60_000;
  const night = min >= 18 * 60 || min < 5 * 60;
  const day = night ? tr(lang, '今晚', 'tonight') : tr(lang, '今天', 'today');
  const clock = taipeiClock(at);
  return now
    ? tr(lang, `這可能是${day}最後的走法，請現在出發。`, `Maybe the last way there ${day}. Leave now.`)
    : tr(lang, `這可能是${day}最後的走法，請在 ${clock} 前出發。`, `Maybe the last way there ${day}. Leave by ${clock}.`);
}

/** Above the options: that only buses were looked at, but where one end has a metro the app knows, only which one is missing. */
const gapText = ({ metro, busOnly }: PlanView['gaps'], lang: Lang): string => {
  if (!metro) return '';
  const text = tr(lang, ...METRO_GAP_TEXT[metro].plan);
  return busOnly ? text : text.replace(/^只查公車。|^Buses only\. /, '');
};

/** Above the options, or the first departure of the morning. */
const holidayHtml = (v: PlanView, lang: Lang): string =>
  v.holiday === 'unsure'
    ? `<p class="pl-holiday">${tr(lang, '國定假日，部分公車可能減班或停駛。', 'Public holiday: some buses may run less often or not at all.')}</p>`
    : v.holiday === 'weekend'
      ? `<p class="pl-gap">${tr(lang, '國定假日，公車依假日班次規劃。', 'Public holiday: buses are planned on weekend times.')}</p>`
      : '';

function bodyHtml(v: PlanView, lang: Lang, ui: PlanSheetUi): string {
  if (v.status === 'blocked') {
    switch (v.problem) {
      case 'noLocation':
      case 'locationDenied':
        return stateHtml(
          tr(lang, '不知道你的位置', "We don't know where you are"),
          tr(lang, '選一個出發地，或開啟定位讓搭巴啦從你的位置規劃。', 'Choose a start, or turn on location to plan from where you are.'),
          [
            ['pick-from', tr(lang, '搜尋出發地', 'Search for a start')],
            v.problem === 'locationDenied'
              ? ['settings', tr(lang, '到系統設定開啟定位', 'Turn on location in Settings')]
              : ['locate', tr(lang, '開啟定位', 'Turn on location')],
          ],
        );
      case 'noOrigin':
        return stateHtml(tr(lang, '從哪裡出發？', 'Where from?'), '', [['pick-from', tr(lang, '搜尋出發地', 'Search for a start')]]);
      case 'noDestination':
        return stateHtml(tr(lang, '要去哪裡？', 'Where to?'), '', [['pick-to', tr(lang, '搜尋目的地', 'Search for a destination')]]);
      case 'same':
        return stateHtml(tr(lang, '出發地和目的地是同一個地方', 'Start and destination are the same place'), '', [
          ['pick-to', tr(lang, '更改目的地', 'Change destination')],
        ]);
    }
  }
  if (v.status === 'locating' || v.status === 'loading' || v.status === 'idle')
    return `<p class="pl-status" role="status">${v.status === 'locating' ? tr(lang, '正在定位…', 'Finding your location…') : tr(lang, '規劃路線中…', 'Planning…')}</p>`;
  if (!v.rows.length) {
    const why = v.plan?.empty;
    const leaveAt = v.trip.departAt !== null;
    const { busOnly, metro: lacks } = v.gaps;
    const m = v.withMetro && !busOnly;
    const metro = lacks && metroMayRun(v.trip.departAt ?? ui.now) ? tr(lang, ...METRO_GAP_TEXT[lacks].none) : '';
    /** A state's line, with the metro the app lacks before it. */
    const beside = (line: string) => (metro ? `${metro}${lang === 'en' ? ' ' : ''}${line}` : line);
    const far = farYouEnd(v.from, v.to);
    if (far && why === (far === 'from' ? 'noStopsNearOrigin' : 'noStopsNearDestination'))
      return stateHtml(
        tr(lang, '你的位置不在服務範圍內', 'Your location is outside the service area'),
        tr(
          lang,
          `搭巴啦規劃大台北地區的公車${m ? '和捷運' : ''}。選一個${far === 'from' ? '出發地' : '目的地'}，就能看到路線。`,
          `Dabala plans buses${m ? ' and the MRT' : ''} in the Taipei area. Choose a ${far === 'from' ? 'start' : 'destination'} to see routes.`,
        ),
        [
          far === 'from'
            ? ['pick-from', tr(lang, '更改出發地', 'Change start')]
            : ['pick-to', tr(lang, '更改目的地', 'Change destination')],
        ],
      );
    if (why === 'noStopsNearOrigin')
      return stateHtml(
        tr(lang, `出發地 1 公里內沒有公車站${m ? '或捷運站' : ''}`, `No bus stops${m ? ' or stations' : ''} within 1 km of the start`),
        '',
        [['pick-from', tr(lang, '更改出發地', 'Change start')]],
      );
    if (why === 'noStopsNearDestination')
      return stateHtml(
        tr(lang, `目的地 1 公里內沒有公車站${m ? '或捷運站' : ''}`, `No bus stops${m ? ' or stations' : ''} within 1 km of this place`),
        '',
        [['pick-to', tr(lang, '更改目的地', 'Change destination')]],
      );
    if (v.trip.arrive) {
      const by = leaveAtText(v.trip.departAt, ui.now, lang, true);
      const soon = v.trip.departAt! - ui.now < TOO_SOON_MS;
      return stateHtml(
        tr(lang, `${by.replace('抵達', '')}到不了`, `No way to ${by.replace('Arrive', 'arrive')}`),
        soon
          ? tr(lang, '時間太趕，現在出發也可能來不及。', 'Too soon: even leaving now may not get you there in time.')
          : beside(
              busOnly
                ? tr(lang, '那之前沒有合適的公車。', 'No suitable bus runs before then.')
                : tr(lang, '那之前沒有合適的班次。', 'Nothing suitable runs before then.'),
            ),
        [
          ['time', tr(lang, '改時間', 'Change time')],
          ['now', tr(lang, '現在出發', 'Leave now')],
        ],
        true,
      );
    }
    if (v.first) return holidayHtml(v, lang) + firstHtml(v.first, leaveAt, lang, busOnly, metro);
    return leaveAt
      ? stateHtml(
          m
            ? tr(lang, '這個時間找不到可搭的公車或捷運', 'No bus or train found at that time')
            : tr(lang, '這個時間找不到可搭的公車', 'No bus found at that time'),
          beside(tr(lang, '可能已過末班車或尚未發車。', 'Service may have ended or not started yet.')),
          [
            ['time', tr(lang, '改出發時間', 'Change time')],
            ['now', tr(lang, '改回現在', 'Back to now')],
          ],
          true,
        )
      : stateHtml(
          m
            ? tr(lang, '現在找不到可搭的路線', 'No route found right now')
            : tr(lang, '現在找不到可搭的公車路線', 'No bus route found right now'),
          m || busOnly
            ? beside(tr(lang, '可能已過末班車，或需要轉乘 3 次以上。', 'Service may have ended, or it takes 3+ changes.'))
            : tr(
                lang,
                '可能已過末班車，或需要轉乘 3 次以上（搭巴啦沒有捷運資料）。',
                'Service may have ended, or it takes 3+ changes (Dabala has no MRT data).',
              ),
          [['time', tr(lang, '改出發時間', 'Change time')]],
          true,
        );
  }
  const gap = gapText(v.gaps, lang);
  return `${holidayHtml(v, lang)}${gap && `<p class="pl-gap">${esc(gap)}</p>`}<ol class="pl-options" aria-label="${tr(lang, '路線選項', 'Route options')}">${v.rows
    .map(r => optionHtml(r, r.key === v.selectedKey, lang))
    .join('')}</ol>${
    v.hidden && !v.showAll
      ? `<button type="button" class="pl-more">${tr(lang, `另有 ${v.hidden} 個選項`, `${v.hidden} more ${v.hidden === 1 ? 'option' : 'options'}`)}</button>`
      : ''
  }${detailHtml(v, lang, ui)}`;
}

/** The sheet's HTML for a planner view. */
export function planSheetHtml(v: PlanView, lang: Lang, ui: PlanSheetUi): string {
  const destName = v.to?.name ?? (v.trip.to && v.trip.to.kind !== 'you' ? v.trip.to.name : '');
  const canSwap = !!v.trip.from && !!v.trip.to;
  const leaveAt = v.trip.departAt !== null;
  // The head (從 / 到, ✕, swap) stays put; the time chip, notices and options scroll; Start is pinned below them, or 完成 in its
  // place while the time is being set: Start would take the trip planned for the old time.
  return `<div class="pl-panel">
<h2 id="pl-title" class="pl-sr">${esc(destName ? tr(lang, `到 ${destName} 的路線`, `Routes to ${destName}`) : tr(lang, '規劃路線', 'Plan a trip'))}</h2>
<div class="pl-head"><div class="pl-ends">${endRowHtml('from', v, lang)}${endRowHtml('to', v, lang)}</div>
<div class="pl-head-btns"><button type="button" class="pl-close" aria-label="${tr(lang, '關閉路線規劃', 'Close route planning')}">✕</button><button type="button" class="pl-swap" aria-label="${tr(lang, '對調出發地和目的地', 'Swap start and destination')}"${canSwap ? '' : ' aria-disabled="true"'}>⇅</button></div></div>
<div class="pl-scroll">
<div class="pl-when"><button type="button" class="pl-time-chip${leaveAt ? ' is-set' : ''}" aria-expanded="${!!ui.timePanel}">${esc(leaveAtText(v.trip.departAt, ui.now, lang, !!v.trip.arrive))} ▾</button>${
    otherTimeZone(ui.now) ? `<span class="pl-tz">${tr(lang, '台北時間', 'Taipei time')}</span>` : ''
  }<span class="pl-live-note${v.trip.arrive ? ' is-arrive' : ''}" aria-live="polite">${esc(liveNoteText(v, lang))}</span></div>
${ui.timePanel ? timePanelHtml(ui.timePanel, lang, ui) : ''}
${noticeHtml(v, lang)}
<p class="pl-lastway" role="status">${esc(v.rows.length && (v.status === 'ready' || v.status === 'live') ? lastWayText(v, lang) : '')}</p>
${ui.timePanel ? `<div class="pl-stale" inert>${bodyHtml(v, lang, ui)}</div>` : bodyHtml(v, lang, ui)}
</div>${ui.timePanel ? `<div class="pl-foot"><button type="button" class="pl-time-done">${tr(lang, '完成', 'Done')}</button></div>` : actionHtml(v, lang, ui)}
</div>`;
}

export interface PlanSheetActions {
  select(key: string): void;
  close(): void;
  showAll(): void;
  /** Open a ride step's route at its boarding stop (a tapped ride). */
  openRide(step: Extract<PlanStep, { kind: 'ride' }>): void;
  /** Choose a trip end (the picker). */
  pick(end: 'from' | 'to'): void;
  swap(): void;
  /** Leave at this time, or with `arrive` be there by it; null: leave now. */
  setDepartAt(ms: number | null, arrive?: boolean): void;
  /** Ask for the rider's location (開啟定位 / 重新定位). */
  locate(): void;
  /** Open the OS settings for location. */
  settings(): void;
  /** Plan the same trip again (重新規劃). */
  replan(): void;
  /** Start: follow the shown option as the trip (`step`: its first ride), active now or armed until the rider is in position. */
  start(step: Extract<PlanStep, { kind: 'ride' }>): void;
}

/** How long the button there ignores taps when it takes the place of 完成 (Done). */
const START_AFTER_DONE_MS = 1000;
/** What stands in its place: Start, or a walk's Open in Maps. */
const FOLLOW = '.pl-foot :is(.pl-start, .pl-maps)';

export class PlanSheetView {
  private steps: PlanStep[] = [];
  private v: PlanView | null = null;
  private lang: Lang = 'zh-Hant';
  private timePanel: TimeDraft | null = null;
  /** Since 完成 (Done): when the button in its place counts again. Start comes there, and a second tap there must not start a trip. */
  private startFrom: number | null = null;
  /** A render was skipped while the time field had focus. */
  private held = false;
  constructor(
    private readonly el: HTMLElement,
    private readonly a: PlanSheetActions,
    private readonly env: { maps(): PlanSheetUi['maps']; now(): number },
  ) {
    el.addEventListener('click', e => this.onClick(e));
    // A render held while the rider edits the time field (rebuilding it would close the native picker) runs when they leave it. When a
    // press on another control takes the focus, it waits for that press's click: a button replaced between down and up gets no click.
    let pressed = false;
    const flush = () => {
      if (this.held) this.rerender();
    };
    el.addEventListener('mousedown', () => (pressed = true), true);
    const released = () => {
      if (!pressed) return;
      pressed = false;
      setTimeout(flush);
    };
    addEventListener('mouseup', released);
    addEventListener('dragend', released); // a dragged link (Open in Maps) gets no mouseup
    el.addEventListener('focusout', e => {
      if (!pressed && (e.target as HTMLElement).classList.contains('pl-time-input')) setTimeout(flush); // once the next control has the focus, to give it back
    });
    el.addEventListener('change', e => {
      const t = e.target as HTMLInputElement;
      if (!t.classList.contains('pl-time-input') || !this.timePanel || this.timePanel.departAt === null) return;
      const parts = leaveAtParts(this.timePanel.departAt, env.now());
      this.setDraft(leaveAtFrom(parts.dayOffset, t.value, env.now()));
    });
  }

  private onClick(e: Event) {
    const t = e.target as HTMLElement;
    const a = this.a;
    if (t.closest('.pl-close')) return a.close();
    if (t.closest('.pl-more')) return a.showAll();
    const end = t.closest<HTMLElement>('.pl-end');
    if (end?.dataset.end) return a.pick(end.dataset.end as 'from' | 'to');
    const swap = t.closest<HTMLElement>('.pl-swap');
    if (swap) {
      if (swap.getAttribute('aria-disabled') !== 'true') a.swap();
      return;
    }
    if (t.closest('.pl-time-chip')) return this.toggleTime();
    const seg = t.closest<HTMLElement>('.pl-seg-btn');
    if (seg && this.timePanel) {
      const now = this.env.now();
      const { mode } = seg.dataset;
      const arrive = mode === 'by';
      // A time the rider chose stays when it changes between leaving and arriving. A suggested arrival leaves time for the trip.
      const chosen = (this.timePanel.set ? this.timePanel.departAt : null) ?? this.v?.trip.departAt;
      const at = chosen ?? defaultLeaveAt(now) + (arrive ? 3600_000 : 0);
      this.timePanel = mode === 'now' ? { departAt: null } : { departAt: at, arrive, set: this.timePanel.set };
      this.rerender();
      return this.showClock();
    }
    const day = t.closest<HTMLElement>('.pl-day');
    if (day && this.timePanel?.departAt != null) {
      const now = this.env.now();
      return this.setDraft(leaveAtFrom(Number(day.dataset.day), leaveAtParts(this.timePanel.departAt, now).hhmm, now));
    }
    const shift = t.closest<HTMLElement>('.pl-step-btn');
    if (shift && this.timePanel?.departAt != null) return this.setDraft(this.timePanel.departAt + Number(shift.dataset.shift) * 60_000);
    if (t.closest('.pl-time-done')) {
      const draft = this.timePanel;
      this.timePanel = null;
      this.startFrom = performance.now() + START_AFTER_DONE_MS;
      a.setDepartAt(draft?.departAt ?? null, !!draft?.arrive);
      this.focus('.pl-time-chip');
      return;
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act) {
      if (act === 'pick-from') return a.pick('from');
      if (act === 'pick-to') return a.pick('to');
      if (act === 'locate') return a.locate();
      if (act === 'settings') return a.settings();
      if (act === 'replan') return a.replan();
      if (act === 'first') return a.setDepartAt(this.v?.first?.leaveAt ?? null);
      if (act === 'now') return a.setDepartAt(null);
      if (act === 'time') return this.toggleTime(true);
    }
    // The button in Done's place (Start, or a walk's Open in Maps). Each tap it ignores starts its second again.
    if (this.startFrom !== null && t.closest(FOLLOW)) {
      if (performance.now() < this.startFrom) {
        this.startFrom = performance.now() + START_AFTER_DONE_MS;
        return e.preventDefault();
      }
      this.startFrom = null;
    }
    const start = t.closest<HTMLElement>('.pl-start');
    if (start?.dataset.step) {
      const s = this.steps[Number(start.dataset.step)];
      if (s?.kind === 'ride') a.start(s);
      return;
    }
    const ride = t.closest<HTMLElement>('.pl-ride');
    if (ride?.dataset.step) {
      const s = this.steps[Number(ride.dataset.step)];
      if (s?.kind === 'ride') a.openRide(s);
      return;
    }
    const opt = t.closest<HTMLElement>('.pl-option');
    if (opt?.dataset.key) a.select(opt.dataset.key);
  }

  private toggleTime(open = !this.timePanel) {
    this.timePanel = open ? { departAt: this.v?.trip.departAt ?? null, arrive: !!this.v?.trip.arrive } : null;
    this.rerender();
    this.focus(open ? '.pl-seg-btn[aria-checked="true"]' : '.pl-time-chip');
  }

  /** At large text the panel is taller than the list's room: the time itself comes into sight. */
  private showClock() {
    const list = this.el.querySelector<HTMLElement>('.pl-scroll');
    const clock = this.el.querySelector<HTMLElement>('.pl-clock');
    if (!list || !clock) return;
    const below = clock.getBoundingClientRect().bottom + 8 - list.getBoundingClientRect().bottom;
    if (below > 0) list.scrollTop += below;
  }

  private setDraft(ms: number | null) {
    if (ms === null || !this.timePanel) return;
    this.timePanel = { ...this.timePanel, departAt: clampLeaveAt(ms, this.env.now()), set: true };
    this.rerender();
  }

  /** Whether the keyboard's or a screen reader's focus is in the plan. */
  get focused(): boolean {
    return this.el.contains(document.activeElement);
  }
  /** To the row of one end (從 / 到). */
  focusEnd(end: 'from' | 'to'): void {
    this.el.querySelector<HTMLElement>(`.pl-end[data-end="${end}"]`)?.focus({ preventScroll: true });
  }
  private focus(sel: string) {
    const maps = /^@maps:(\d+)$/.exec(sel);
    (maps ? this.el.querySelectorAll<HTMLElement>('.pl-maps')[Number(maps[1])] : this.el.querySelector<HTMLElement>(sel))?.focus();
  }

  private rerender() {
    if (this.v) this.render(this.v, this.lang);
  }

  render(v: PlanView, lang: Lang): void {
    this.v = v;
    this.lang = lang;
    const active = document.activeElement as HTMLElement | null;
    const inside = !!active && this.el.contains(active);
    if (inside && active.classList.contains('pl-time-input')) {
      this.held = true;
      return;
    }
    this.held = false;
    this.steps = v.steps;
    const restore = inside ? focusKeyOf(active, this.el) : null;
    // The live note and the "last way" line are live regions: keep their nodes so screen readers announce changes to them, not a new region
    // each render.
    const regions = ['.pl-live-note', '.pl-lastway'].map(q => [q, this.el.querySelector<HTMLElement>(q)] as const);
    const scroll = this.el.querySelector<HTMLElement>('.pl-scroll')?.scrollTop ?? 0;
    const reopen = openOthers(this.el);
    const started = !!this.el.querySelector(FOLLOW);
    this.el.innerHTML = planSheetHtml(v, lang, { timePanel: this.timePanel, maps: this.env.maps(), now: this.env.now() });
    for (const [q, kept] of regions) {
      const fresh = this.el.querySelector<HTMLElement>(q);
      if (!kept || !fresh) continue;
      if (kept.textContent !== fresh.textContent) kept.textContent = fresh.textContent;
      kept.className = fresh.className;
      fresh.replaceWith(kept);
    }
    // The rider's place in the list survives the live pass and a tap on an option.
    const panel = this.el.querySelector<HTMLElement>('.pl-scroll');
    // Opened first: a shorter list would not scroll as far.
    reopen();
    if (panel && scroll) panel.scrollTop = scroll;
    if (restore) this.focus(restore);
    // The new time's trips came in: their Start is as new under the finger as the first.
    if (this.startFrom !== null && !started && this.el.querySelector(FOLLOW)) this.startFrom = performance.now() + START_AFTER_DONE_MS;
  }

  /** Close the time panel without applying it (the sheet left). */
  reset(): void {
    this.timePanel = null;
  }

  set hidden(h: boolean) {
    this.el.hidden = h;
  }
}

/** Remembers which rides' other routes are open in `root`; the function it returns opens them again after a re-render. */
export function openOthers(root: HTMLElement): () => void {
  const was = [...root.querySelectorAll<HTMLElement>('details.pl-others[open]')].map(d => d.dataset.others);
  return () => {
    if (!was.length) return;
    for (const d of root.querySelectorAll<HTMLDetailsElement>('details.pl-others')) if (was.includes(d.dataset.others)) d.open = true;
  };
}

/** A selector that finds the same control after a re-render, so focus survives the live pass. */
function focusKeyOf(el: HTMLElement, root: HTMLElement): string | null {
  if (el.dataset.end) return `.pl-end[data-end="${el.dataset.end}"]`;
  if (el.dataset.key) return `.pl-option[data-key="${CSS.escape(el.dataset.key)}"]`;
  if (el.dataset.day) return `.pl-day[data-day="${el.dataset.day}"]`;
  if (el.dataset.shift) return `.pl-step-btn[data-shift="${el.dataset.shift}"]`;
  if (el.dataset.mode) return `.pl-seg-btn[data-mode="${el.dataset.mode}"]`;
  if (el.dataset.act) return `[data-act="${CSS.escape(el.dataset.act)}"]`;
  if (el.classList.contains('pl-start')) return '.pl-start';
  if (el.parentElement?.dataset.others) return `.pl-others[data-others="${el.parentElement.dataset.others}"] > summary`;
  if (el.dataset.step) return `.pl-ride[data-step="${el.dataset.step}"]`;
  // Maps links have no key of their own: the nth one (the same walk while the option is unchanged).
  if (el.classList.contains('pl-maps')) {
    const i = [...root.querySelectorAll('.pl-maps')].indexOf(el);
    return i >= 0 ? `@maps:${i}` : null;
  }
  for (const c of ['pl-swap', 'pl-close', 'pl-time-chip', 'pl-time-input', 'pl-time-done', 'pl-more'])
    if (el.classList.contains(c)) return `.${c}`;
  return null;
}

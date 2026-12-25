// features/trip/view: the active trip's DOM (Ryan's v2 design of 2026-12-11): a destination pill with ✕ over the map, and the sheet's
// "now". `tripSheetHtml` and `tripPillHtml` are pure (state → HTML, tested in Node); `TripSheetView` puts them in place and turns the
// ✕ into the screen's action.
import { tr, type Lang } from '../../core/i18n';
import { TOKENS } from '../../presentation/tokens';
import { esc } from '../../ui/cards';
import { tierMark } from '../../ui/icons';
import { lastTag } from '../../ui/last-tag';
import { rideSpoken, type PlanStep, type RideWhen } from '../plan/model';
import type { Direction } from '../../core/types';
import { ICON } from '../plan/ride-view';
import { openOthers, planStepsHtml, type PlanSheetUi } from '../plan/view';
import {
  ageText,
  departMessage,
  tripMessage,
  type Badge,
  type DepartView,
  type RouteAt,
  type RowView,
  type StripDot,
  type TrainView,
  type TripAlertView,
  type TripNow,
  type TripView,
} from './model';

/** The planned route's badge wears its line's colour on the map (the first palette slot, as the plan draws it). */
const badge = (b: Badge, size: '' | 'big' | 'small' = '', label = '') => {
  const cls = `tp-badge${b.main ? ' is-main' : ''}${size && ` is-${size}`}`;
  const style = b.main ? ` style="--tp-c:${TOKENS.palette[0]}"` : '';
  const o = b.open;
  // A route's number opens the route; the trip goes on, and its pill or Back returns to it.
  return o
    ? `<button type="button" class="${cls} is-open" data-route="${esc([o.routeId, o.direction, o.occurrence, o.aboard ? 'aboard' : ''].join('|'))}"${style} aria-describedby="${OPENS}"${label && ` aria-label="${esc(label)}"`}>${esc(b.label)}&nbsp;<span class="tp-chev" aria-hidden="true">›</span></button>`
    : `<span class="${cls}"${style}>${esc(b.label)}</span>`;
};
/** Says what a route's number does, from outside "now": that is read out whole whenever a time in it changes. */
const OPENS = 'tp-opens';
/** The same number after a redraw: on board its next stop moves on. */
const sameRoute = (a: string, b = '') => a === b || (a.endsWith('|aboard') && b.endsWith('|aboard'));
/** What a badge opens, from its element. */
const routeAt = (el: HTMLElement): RouteAt => {
  const [routeId, direction, occurrence, aboard] = el.dataset.route!.split('|');
  return {
    routeId: routeId!,
    direction: Number(direction) as Direction,
    occurrence: Number(occurrence),
    ...(aboard ? { aboard: true } : {}),
  };
};

/** A train's disc (round, the line's official colour) and its direction; `every` adds the timetable's frequency, grey. */
const disc = (t: TrainView, size: 'small' | 'big' = 'small') =>
  `<span class="tp-disc${t.pale ? ' is-pale' : ''}${size === 'big' ? ' is-big' : ''}" style="background:${esc(t.colour || '#183d33')}">${esc(t.line)}</span>`;
const express = (t: TrainView, lang: Lang) => (t.express ? `<small class="tp-express">${esc(tr(lang, '直達', 'Express'))}</small>` : '');
/** The disc, the direction and (unless `every` is false) the frequency or the last train; spoken as one, from a hidden label. */
const trainHtml = (t: TrainView, size: 'small' | 'big', lang: Lang, every = true) =>
  `<div class="tp-train is-${size}" role="group"><span class="sr-only">${esc(t.label)}</span><span class="tp-trainline" aria-hidden="true">${disc(
    t,
    size,
  )}<b class="tp-toward">${esc(t.toward)}${express(t, lang)}</b></span>${
    every
      ? `<span class="tp-every${t.last ? ` is-last is-${t.last}` : ''}" aria-hidden="true">${t.last ? '' : ICON.every}${esc(t.every)}</span>`
      : ''
  }</div>`;
const exitRing = (x: string | undefined) => (x ? `<span class="tp-exit" aria-hidden="true">${esc(x)}</span>` : '');

const LIVE_MARK = '<span class="tp-live" aria-hidden="true"></span>';

/** Words with times in them: the one the trip counts on in bold, with the arrival time the sheet gives. That, and the last one, stay whole. */
const withCounted = (text: string, c: RowView['counted'], lang: Lang) => {
  const html = esc(text).replace(/(?<= · ).+$/, t => `<span class="tp-whole">${t}</span>`);
  if (!c) return html;
  const arrive = `<span class="tp-whole">${esc(tr(lang, `（約 ${c.arrive} 到）`, `(arrive ~${c.arrive})`))}</span>`;
  return html.replace(c.at, t => `<b>${t}</b>${lang === 'en' ? ' ' : ''}${arrive}`);
};

function rowHtml(r: RowView, first: boolean, lang: Lang): string {
  const t = r.time;
  const live = t.kind === 'live' || t.kind === 'arriving';
  const was = t.kind === 'listed' && !!t.was;
  const unit = () => esc(r.timeText.replace(String('min' in t ? t.min : ''), '').trim());
  const num =
    t.kind === 'live'
      ? `<b>${t.min}</b><small>${unit()}</small>`
      : t.kind === 'old'
        ? `<span class="tp-num">${lang === 'en' ? `<b>~${t.min}</b> <small>min</small>` : `<small>約</small> <b>${t.min}</b> <small>分</small>`}</span><small class="tp-age">${esc(ageText(t, lang))}</small>`
        : `${t.kind === 'every' ? ICON.every : ''}<b>${esc(r.timeText)}${t.kind === 'listed' && !was ? tierMark('scheduled') : ''}</b>`;
  return `<li class="tp-row${first ? ' is-first' : ''}${t.kind === 'old' ? ' is-old' : ''}" aria-label="${esc(r.label)}">${badge(r.badge, first ? 'big' : '')}<span class="tp-when">${lastTag(r.last, lang)}<span class="tp-time${
    live ? '' : ' is-muted'
  }${was || t.kind === 'every' || t.kind === 'updating' || t.kind === 'none' ? ' is-every' : ''}" aria-hidden="true">${live ? LIVE_MARK : ''}${num}</span></span>${
    r.tight
      ? `<span class="tp-tight" aria-hidden="true">${ICON.run}<span>${esc(tr(lang, '可能趕不上', 'might miss it'))}</span>${r.next ? `<span class="tp-then">${withCounted(r.next, r.counted, lang)}</span>` : ''}</span>`
      : ''
  }${r.later ? `<span class="tp-later" aria-hidden="true">${withCounted(r.later, r.counted, lang)}</span>` : ''}${r.closing ? `<span class="tp-later is-closing" aria-hidden="true">${esc(r.closing)}</span>` : ''}</li>`;
}

const rowsHtml = (rows: readonly RowView[], lang: Lang) =>
  rows.length ? `<ol class="tp-rows">${rows.map((r, i) => rowHtml(r, i === 0, lang)).join('')}</ol>` : '';

const sideHtml = (s: string | undefined) => (s ? `<span class="tp-side">${esc(s)}</span>` : '');
/** The next bus's time stays whole. With the largest text, the short words: the row below names the bus and the next one. */
const departHtml = (d: DepartView | undefined) => {
  if (!d) return '';
  const full = esc(d.text).replace(/(?<= · ).+$/, t => `<span class="tp-whole">${t}</span>`);
  const text = d.short && d.short !== d.text ? `<span class="tp-full">${full}</span><span class="tp-brief">${esc(d.short)}</span>` : full;
  return `<p class="tp-depart${d.warn ? ' is-warn' : ''}"><b>${text}</b>${d.small ? `<small>${esc(d.small)}</small>` : ''}</p>`;
};
const noteHtml = (s: string | undefined) => (s ? `<p class="tp-note">${esc(s)}</p>` : '');

const PIN = '<span class="tp-pin" aria-hidden="true"></span>';
const WALKER = '<span class="tp-walk" aria-hidden="true">🚶</span>';

/** The stop strip; `colour`: a train's line (a bus's strip stays the app's green). */
function stripHtml(dots: readonly StripDot[], lang: Lang, colour?: string): string {
  if (!dots.length) return '';
  return `<ol class="tp-strip"${colour ? ` style="--tp-line:${esc(colour)}"` : ''} aria-hidden="true">${dots.map(d => `<li class="is-${d}"></li>`).join('')}</ol><span class="sr-only">${tr(
    lang,
    '路線進度',
    'Progress along the route',
  )}</span>`;
}

/** Plan again from here: the way on when the last train or bus is missed. */
const againHtml = (lang: Lang, back = false) =>
  `<button type="button" class="tp-now tp-again" data-act="again">${esc(back ? tr(lang, '規劃回去的路', 'Plan the way back') : tr(lang, '重新規劃', 'Plan again'))}</button>`;

const BELL = '<span class="tp-bell" aria-hidden="true">🔔</span>';
/** Whether an alert will come for this ride: the bell only when one is set. */
const alertHtml = (a: TripAlertView | null | undefined, lang: Lang) =>
  a?.text
    ? `<p class="tp-alert${a.on ? ' is-on' : ''}" tabindex="-1">${a.on ? BELL : ''}<span>${esc(a.text)}</span>${
        a.action
          ? `<button type="button" class="tp-now" data-act="alert" aria-label="${esc(tr(lang, '開啟下車提醒', 'Turn on get-off alert'))}">${esc(tr(lang, '開啟', 'Turn on'))}</button>`
          : ''
      }</p>`
    : '';

function nowHtml(n: TripNow, lang: Lang, alert?: TripAlertView | null): string {
  switch (n.kind) {
    case 'armed': {
      // Trip detail: the status line in place of the instruction (location off: it turns location on), "Start now" for a rider whose
      // location is poor, then the first stop as the wait stage shows it.
      const sub = n.countdown ?? n.distance;
      const status = n.action
        ? `<button type="button" class="tp-status is-action" data-act="${n.action}">${esc(n.status)}&nbsp;<span class="tp-chev" aria-hidden="true">›</span></button>`
        : `<p class="tp-status">${esc(n.status)}${sub ? `<span class="tp-count-down">${esc(sub)}</span>` : ''}${
            n.note ? `<span class="tp-note">${esc(n.note)}</span>` : ''
          }</p>`;
      // The first stop's own line only where the status does not name it already (or for its station exit).
      const stop = n.reason !== 'origin' || n.exit ? `<p class="tp-stop">${PIN}${esc(n.place)}${exitRing(n.exit)}</p>` : '';
      return `${n.leave ? `<p class="tp-leave">${esc(n.leave)}${n.note ? `<span class="tp-note">${esc(n.note)}</span>` : ''}</p>` : ''}<div class="tp-armed">${status}<button type="button" class="tp-now" data-act="now">${ICON.play}<span>${esc(
        tr(lang, '現在開始', 'Start now'),
      )}</span></button></div>${stop}${n.train ? trainHtml(n.train, 'small', lang) : rowsHtml(n.rows, lang)}`;
    }
    case 'walk':
      return `${departHtml(n.depart)}<div class="tp-head">${WALKER}<div><b class="tp-big">${esc(n.distance)}</b><span class="tp-mins">${esc(
        n.minutes,
      )}</span><span class="tp-place">${esc(n.place)}${exitRing(n.exit)}</span>${sideHtml(n.side)}</div></div>${noteHtml(n.note)}${
        n.train ? trainHtml(n.train, 'small', lang) : rowsHtml(n.rows, lang)
      }${alertHtml(alert, lang)}`;
    case 'wait':
      if (n.title) return `<b class="tp-title">${esc(n.title)}</b>`;
      // In the station: the direction is the big thing (what the rider checks on the platform); no number is large.
      return `${departHtml(n.depart)}<p class="tp-stop">${PIN}${esc(n.place)}${exitRing(n.exit)}${sideHtml(n.side)}</p>${noteHtml(n.note)}${n.train ? trainHtml(n.train, 'big', lang) : rowsHtml(n.rows, lang)}${alertHtml(alert, lang)}`;
    case 'ride':
    case 'getOff': {
      // What follows. A next train shows its direction (underground there is no fix to move the sheet to its platform, so this hint is
      // what the rider changes by); the walker only where the change means walking (between stations, or to a bus).
      const nt = n.next?.kind === 'bus' ? n.next.train : undefined;
      const next =
        n.next?.kind === 'bus' && nt
          ? `<span class="tp-next is-train" role="group"><span class="sr-only">${esc(
              tr(lang, `接著轉乘 捷運 ${nt.line} 線${nt.toward}`, `Then change to MRT ${nt.line} line ${nt.toward}`),
            )}</span><span class="tp-trainline" aria-hidden="true">→ ${n.next.inStation ? '' : WALKER}${disc(nt)}<b class="tp-ntoward">${esc(
              nt.toward,
            )}</b></span></span>`
          : n.next?.kind === 'bus'
            ? `<span class="tp-next">→ ${WALKER}${badge({ label: n.next.label, main: false, open: n.next.open }, 'small', tr(lang, `接著轉乘 ${n.next.label}`, `Then change to ${n.next.label}`))}</span>`
            : n.next?.kind === 'walk'
              ? `<span class="tp-next" aria-label="${esc(tr(lang, '接著步行', 'Then walk'))}">→ ${WALKER}</span>`
              : '';
      const top = `<div class="tp-ridehead">${n.train ? trainHtml(n.train, 'small', lang, false) : n.badge ? badge(n.badge) : ''}${next}</div>`;
      // The stops and minutes left, on one baseline.
      const main = n.title
        ? `<b class="tp-title${n.past ? ' is-past' : ''}">${esc(n.title)}</b>`
        : n.stops
          ? `<p class="tp-count"><span class="sr-only">${esc(n.spoken)}</span><b class="tp-big" aria-hidden="true">${esc(
              n.stops,
            )}</b><span class="tp-every" aria-hidden="true">${esc(n.minutes)}</span></p>`
          : '';
      if (n.past)
        return `${top}${main}<p class="tp-note is-past">${esc(n.past.note)}</p>${againHtml(lang, true)}${stripHtml(n.strip, lang)}`;
      return `${top}${main}<p class="tp-getoff">${alert?.on && !alert.text ? BELL : PIN}${esc(n.getOff)}${exitRing(n.exit)}</p>${alertHtml(alert, lang)}${stripHtml(
        n.strip,
        lang,
        n.train?.strip,
      )}`;
    }
    case 'missed':
      return `<div class="tp-missed"><b class="tp-title">${esc(n.title)}</b><p class="tp-stop">${PIN}${esc(n.place)}</p>${
        n.train ? trainHtml(n.train, 'small', lang, !!n.train.last) : n.badge ? badge(n.badge) : ''
      }${noteHtml(n.note)}</div>${againHtml(lang)}`;
    case 'finalWalk':
      return `<div class="tp-head">${WALKER}<div><b class="tp-big">${esc(n.distance)}</b><span class="tp-place">${esc(n.place)}</span></div></div>`;
    case 'arrived':
      return `<div class="tp-head"><span class="tp-flag" aria-hidden="true">⚑</span><div><b class="tp-big">${esc(n.title)}</b><span class="tp-place">${esc(n.place)} · ${esc(n.time)}</span></div></div>`;
  }
}

/** The plan's timeline under "now" until the first ride. */
function stepsHtml(v: TripView, lang: Lang, ui: PlanSheetUi | undefined): string {
  if (!v.steps.length || !ui) return '';
  // The first ride's times are already in "now" above (its rows or its train): not twice.
  const n = v.now;
  const shown = (n.kind === 'armed' || n.kind === 'walk' || n.kind === 'wait') && (n.rows.some(r => r.time.kind !== 'none') || !!n.train);
  const first = v.steps.findIndex(s => s.kind === 'ride');
  const steps = v.steps.map((step, i) => {
    if (i !== first || step.kind !== 'ride') return step;
    // Nor what comes after a bus that may have come and gone since the trip started.
    const { later: _later, closing, ...rest } = step;
    // Nor what "now" says of a last bus; once it has a live time, one is coming.
    const coming = 'rows' in n && n.rows.some(r => r.closing || r.time.kind === 'live' || r.time.kind === 'arriving');
    const s = { ...rest, ...(closing && !coming ? { closing } : {}) };
    const w = s.ride.when;
    let when: RideWhen | null;
    // Nor a live countdown from when the trip started: "now" has the live times, and once they stop coming nobody knows.
    if (shown || w?.kind === 'live') when = null;
    // Minutes from the trip's start go stale under way: the timetable's clock time does not.
    else if (w?.kind === 'sched') when = { kind: 'at', clock: w.clock, listed: true, ...(w.tight ? { tight: true } : {}) };
    else return s;
    const ride = { ...s.ride, when };
    // Said as shown: the words were written when the trip started.
    return { ...s, ride, aria: s.aria.replace(rideSpoken(s.ride, lang), () => rideSpoken(ride, lang)) };
  });
  return `<section class="tp-steps" aria-label="${esc(tr(lang, '行程', 'Your trip'))}"><h2 class="tp-steps-head">${esc(
    tr(lang, '行程', 'Your trip'),
  )}</h2>${planStepsHtml(steps, lang, ui)}</section>`;
}

/** On board, what a screen reader is told as it changes: the stops left or "get off", where, and a warning; null in the other stages. */
export function rideNews(v: TripView): string | null {
  const n = v.now;
  if (n.kind !== 'ride' && n.kind !== 'getOff') return null;
  return [n.title ?? n.stops?.replace('~', 'about '), n.past?.news ?? n.getOff, v.late].filter(Boolean).join(' · ');
}

/** The sheet's "now", and the trip's steps below it before the first ride. */
export function tripSheetHtml(v: TripView, lang: Lang, ui?: PlanSheetUi): string {
  // Only "now" is announced: the timeline below it is reading matter.
  // On board its minutes move all the time: TripSheetView says what counts there.
  const live = rideNews(v) === null ? ' role="status" aria-live="polite"' : '';
  return `<div class="tp-panel is-${v.now.kind}"><div class="tp-now-box"${live}>${nowHtml(v.now, lang, v.alert)}${
    v.late ? `<div class="tp-late"><span>${v.overdue ? '' : ICON.run}${esc(v.late)}</span>${againHtml(lang)}</div>` : ''
  }</div>${stepsHtml(v, lang, ui)}<span id="${OPENS}" hidden>${esc(tr(lang, '查看路線', 'Open the route'))}</span></div>`;
}

/** The destination pill: where to and about when, and ✕ to end. */
export function tripPillHtml(v: TripView, lang: Lang): string {
  return `<span class="tp-dest"><span class="tp-flag" aria-hidden="true">⚑</span><b>${esc(v.place)}</b>${
    v.arrive ? `<span class="tp-eta">${esc(v.arrive)}</span>` : ''
  }</span><button type="button" class="tp-end" aria-label="${esc(tr(lang, '結束行程', 'End trip'))}">✕</button>`;
}

/** Over a plan, the trip's warning would read as the plan's. */
const ofTrip = (msg: string, lang: Lang): string => tr(lang, `原行程：${msg}`, `Your trip: ${msg.charAt(0).toLowerCase()}${msg.slice(1)}`);

/** Over another screen, the pill is one button back to the trip: where to and when, or what the trip has to say now. */
export function tripAwayHtml(v: TripView, lang: Lang, overPlan = false, short = overPlan): string {
  const own = tripMessage(v, short);
  const depart = own ? null : departMessage(v);
  const msg = own ?? depart?.short;
  const said = msg && overPlan ? ofTrip(msg, lang) : msg;
  const label = msg
    ? overPlan
      ? tr(lang, `${said}。回到行程，${v.place}`, `${said}. Back to trip, ${v.place}`)
      : tr(lang, `回到行程：${v.place}，${msg}`, `Back to trip: ${v.place}, ${msg}`)
    : !v.arrive
      ? tr(lang, `回到行程：${v.place}`, `Back to trip: ${v.place}`)
      : tr(
          lang,
          `回到行程：${v.place}，${v.arrive.replace('~', '約 ')} 到`,
          `Back to trip: ${v.place}, arriving ${v.arrive.replace('~', 'about ')}`,
        );
  const bell = v.alert?.on ? tr(lang, '，下車提醒已開啟', ', get-off alert on') : '';
  return `<button type="button" class="tp-dest${msg && v.now.kind !== 'arrived' && depart?.warn !== false ? ' is-warn' : ''}" aria-label="${esc(label + bell)}"><span class="tp-flag" aria-hidden="true">${v.alert?.on ? '🔔' : '⚑'}</span>${
    said
      ? `<span class="tp-msg">${esc(said)}</span>`
      : `<b>${esc(v.place)}</b>${v.arrive ? `<span class="tp-eta">${esc(v.arrive)}</span>` : ''}`
  }<span class="tp-go" aria-hidden="true">›</span></button>`;
}

export class TripSheetView {
  private sheetHtml = '';
  private pillHtml = '';
  /** Plan again from here (the planner's screen sets it). */
  again: () => void = () => {};
  /** Back to the trip, from its pill over another screen (as above). */
  open: () => void = () => {};
  /** Says a message of the trip once, over another screen. */
  private readonly status: HTMLElement;
  constructor(
    private readonly sheet: HTMLElement,
    private readonly pill: HTMLElement,
    /** `location(denied)`: ask for location, or (not allowed) open the system settings. */
    a: { end(): void; startNow?(): void; location?(denied: boolean): void; alert?(): void; openRoute?(r: RouteAt): void },
    private readonly ui?: { maps(): PlanSheetUi['maps']; now(): number },
  ) {
    this.status = pill.ownerDocument.createElement('div');
    this.status.className = 'sr-only';
    this.status.setAttribute('role', 'status');
    pill.after(this.status);
    pill.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('.tp-end')) a.end();
      else if (this.isAway && (e.target as HTMLElement).closest('.tp-dest')) this.open();
    });
    sheet.addEventListener('click', e => {
      const at = (e.target as HTMLElement).closest<HTMLElement>('[data-route]');
      const row = (e.target as HTMLElement).closest<HTMLElement>('.pl-ride[data-step]');
      this.opened = { route: at?.dataset.route, step: row?.dataset.step };
      if (at) return a.openRoute?.(routeAt(at));
      const ride = row && this.steps[Number(row.dataset.step)];
      if (ride?.kind === 'ride') return a.openRoute?.({ routeId: ride.routeId, direction: ride.direction, occurrence: ride.boarding });
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'again') this.again();
      else if (act === 'now') a.startNow?.();
      else if (act === 'alert') a.alert?.();
      else if (act === 'locate' || act === 'settings') a.location?.(act === 'settings');
    });
  }
  render(v: TripView | null, lang: Lang): void {
    if (!v) {
      this.sheet.innerHTML = this.sheetHtml = '';
      this.pill.innerHTML = this.pillHtml = '';
      return;
    }
    // Only what changed: most fixes change nothing shown, and rebuilding would drop a screen reader's focus on ✕.
    const ui = this.ui && { timePanel: null, maps: this.ui.maps(), now: this.ui.now() };
    const sheet = tripSheetHtml(v, lang, ui),
      pill = tripPillHtml(v, lang);
    if (sheet !== this.sheetHtml) {
      // From "you might miss it" to "it has left": the same button, for a keyboard or a screen reader on it.
      const again = this.sheet.contains(document.activeElement) && document.activeElement?.matches('[data-act="again"]');
      const alert = this.sheet.contains(document.activeElement) && document.activeElement?.matches('[data-act="alert"], .tp-alert');
      // A route's number or row, for a keyboard: the times beside it change under it.
      const on = this.sheet.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : {};
      const reopen = openOthers(this.sheet);
      this.steps = v.steps;
      this.sheet.innerHTML = this.sheetHtml = sheet;
      reopen();
      this.numberOf({ route: on.route, step: on.step })?.focus({ preventScroll: true });
      if (again) this.sheet.querySelector<HTMLElement>('[data-act="again"]')?.focus({ preventScroll: true });
      // "Turn on" worked: its line says so.
      if (alert)
        (this.sheet.querySelector<HTMLElement>('[data-act="alert"]') ?? this.sheet.querySelector<HTMLElement>('.tp-alert'))?.focus({
          preventScroll: true,
        });
    }
    if (pill !== this.pillHtml) this.pill.innerHTML = this.pillHtml = pill;
    // On board, a new word on the alert is said once, not again at every stop.
    // Before it, that it is time to go or too late: the sheet's own box is made anew each time, which screen readers often pass over.
    const depart = departMessage(v);
    const news = rideNews(v) ?? (depart?.warn ? depart.short! : ''),
      alert = v.alert?.text ?? '';
    const fresh = alert && alert !== this.alertSaid ? alert : '';
    if (news !== this.news || (news && fresh)) this.status.textContent = [news, news && fresh].filter(Boolean).join(' · ');
    this.news = news;
    this.alertSaid = alert;
  }
  /** The pill alone, over another screen (null: the trip is over). `focus`: a keyboard or a screen reader was in the trip. `overPlan`: that screen is a plan. */
  away(v: TripView | null, lang: Lang, focus = false, overPlan = false): void {
    const first = !this.isAway;
    this.isAway = !!v;
    this.pill.classList.toggle('is-away', !!v);
    this.pill.hidden = !v;
    const short = overPlan || document.documentElement.dataset.text === 'xl';
    const html = v ? tripAwayHtml(v, lang, overPlan, short) : '';
    if (html !== this.pillHtml) {
      const had = this.pill.contains(document.activeElement);
      this.pill.innerHTML = this.pillHtml = html;
      if (had) this.pill.querySelector('button')?.focus({ preventScroll: true });
    }
    // The button's own name has what it said when it came up.
    // A time to leave by moves with every step: only that it is time to go, or too late, is said.
    const depart = v && departMessage(v);
    const news = (v && (tripMessage(v, short) ?? (depart?.warn ? depart.short : null))) ?? '';
    const msg = news && overPlan ? ofTrip(news, lang) : news;
    if (first) this.said = msg;
    else if (msg !== this.said) this.status.textContent = this.said = msg;
    // Once the screen under it is up.
    if (focus)
      setTimeout(() => {
        this.place();
        if (this.isAway) (this.covering ?? this.pill).querySelector<HTMLElement>('#handle, button')?.focus({ preventScroll: true });
      });
  }
  /** The focus was in the plan over the trip: its way on is the button that led there, else ✕. */
  focus(): void {
    (this.sheet.querySelector<HTMLElement>('[data-act="again"]') ?? this.pill.querySelector<HTMLElement>('.tp-end'))?.focus({
      preventScroll: true,
    });
  }
  /** The sheet that leaves less of the pill in view than a tap target: the pill is gone, and a focus on it goes to the sheet. */
  private covering: HTMLElement | null = null;
  private place = (): void => {};
  /** `sheet` covers the pill as it grows; `bar`, the reminder's, moves the pill without changing its size. */
  keepClearOf(sheet: HTMLElement, bar: HTMLElement | null): void {
    this.place = () => {
      const p = this.isAway && this.pill.firstElementChild?.getBoundingClientRect();
      const r = sheet.getBoundingClientRect();
      const covered = !!p && p.height > 0 && r.height > 0 && r.left < p.right && r.right > p.left && r.top - p.top < 44;
      const had = covered && this.pill.contains(document.activeElement);
      this.covering = covered ? sheet : null;
      this.pill.classList.toggle('is-covered', covered);
      if (had) sheet.querySelector<HTMLElement>('#handle, button')?.focus({ preventScroll: true });
    };
    const sizes = new ResizeObserver(() => this.place());
    for (const el of [this.pill, sheet, bar]) if (el) sizes.observe(el);
  }
  private isAway = false;
  /** The route's number or row last opened: where Back's focus goes. */
  private opened: { route?: string; step?: string } = {};
  private numberOf({ route, step }: { route?: string; step?: string }): HTMLElement | undefined {
    if (!route && !step) return undefined;
    return [...this.sheet.querySelectorAll<HTMLElement>('[data-route], .pl-ride[data-step]')].find(el =>
      route ? sameRoute(route, el.dataset.route) : el.dataset.step === step,
    );
  }
  /** The steps the sheet shows, for a tap on a ride. */
  private steps: readonly PlanStep[] = [];
  /** What a screen reader was last told on board, and the alert's last words. */
  private news = '';
  private alertSaid = '';
  private said = '';
  /** Whether the keyboard's or a screen reader's focus is in the trip. */
  get focused(): boolean {
    const el = document.activeElement;
    return this.sheet.contains(el) || this.pill.contains(el);
  }
  set hidden(h: boolean) {
    const back = !h && this.isAway && this.pill.contains(document.activeElement);
    this.isAway = false;
    this.pill.classList.remove('is-away');
    this.status.textContent = this.news = '';
    const { opened } = this;
    if (!h) this.opened = {};
    if (back) setTimeout(() => (this.numberOf(opened) ?? this.pill.querySelector<HTMLElement>('.tp-end'))?.focus({ preventScroll: true }));
    this.sheet.hidden = h;
    this.pill.hidden = h;
    // The pill takes the search bar's place while the trip shows.
    document.body.classList.toggle('is-trip', !h);
  }
}

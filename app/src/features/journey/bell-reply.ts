// The bell's reply under the tapped stop: the reason in the rider's words (core/bell-reply) and the one button that takes the next step
// (Use a GPS alert, Open Settings, Retry, or Notify me here after a service choice). Loaded by features/journey/reminder-ui once a bell
// shows, so it and its words stay out of the launch bundle. Pure markup: reminder-ui places it and handles the buttons.
import './bell-reply.css';
import {
  alertHowText,
  backText,
  bellReply,
  bellReplyRetries,
  bellReplyText,
  gpsOfferText,
  SETTINGS_HEAD,
  SETTINGS_REPLIES,
} from '../../core/bell-reply';
import { formatTaipeiDate, tr, type Lang } from '../../core/i18n';
import { stopKey, type JourneyProblem } from '../../core/journey-controller';
import type { RideServiceResult } from '../../core/ride-reminder';
import type { JourneyRuntime, RouteTarget } from '../../services/journey';
import { esc } from '../../ui/cards';
import { serviceSelectionMarkup } from '../../ui/ride-service-select';

/** The id of a stop's reason line: the bell's `aria-describedby` after a refused tap, or before one when it can never work. */
export const replyId = (occurrence: number) => `rr-why-${occurrence}`;

// Not a live region itself: features/journey/reminder-ui announces a new reply once it is painted.
// A Settings refusal's headline is bold and its steps are not (same text, so what is said is unchanged).
const reasonLine = (occurrence: number, text: string) => {
  const head = [SETTINGS_HEAD.zh, SETTINGS_HEAD.en].find(h => text.startsWith(h));
  const body = head ? `<b>${esc(head)}</b>${esc(text.slice(head.length))}` : esc(text);
  return `<p id="${replyId(occurrence)}" class="rr-why${head ? ' rr-steps' : ''}">${body}</p>`;
};

/** The line under a bell that can never work for its stop (no usable location), shown in place of the bell's caption. */
export const neverMarkup = (occurrence: number, lang: Lang) =>
  `<span class="rr-problem">${reasonLine(occurrence, bellReplyText('no-location', lang))}</span>`;

/** How old the stop-order evidence is when it did not come live. */
function serviceNote(service: RideServiceResult | undefined, lang: Lang): string {
  if (!service || 'reason' in service || service.evidence.tier === 'live') return '';
  const date = formatTaipeiDate(service.evidence.fetchedAt, lang);
  return date
    ? `<p class="rr-note">${esc(tr(lang, `班次站序依 ${date} 的官方資料`, `Stop order from official data as of ${date}`))}</p>`
    : '';
}

const button = (action: string, zh: string, en: string, lang: Lang, disabled = false) =>
  `<button type="button" data-ride-action="${action}" data-focus-key="rr:${action}"${disabled ? ' disabled' : ''}>${tr(lang, zh, en)}</button>`;

/**
 * What the rider must see or decide for this stop, with its one button. `never`: the stop has no usable location, whatever the plan said.
 * `platform` picks the Settings switches a refused permission names (core/bell-reply). Empty for no problem.
 */
export function replyMarkup(problem: JourneyProblem, lang: Lang, never = false, platform?: string): string {
  if (problem.checking)
    return `<span class="rr-problem" role="status">${tr(lang, '正在確認路線和停靠站…', 'Checking route and stop data…')}</span>`;
  const { occurrence } = problem;
  const parts: string[] = [];
  const verdict = problem.plan?.verdict;
  const note = serviceNote(verdict, lang);
  if (problem.selection) {
    parts.push(
      serviceSelectionMarkup(
        problem.selection.choices.map(choice => ({ value: choice.option.pathId, name: choice.name })),
        problem.selection.skipped,
        problem.selection.untracked,
        problem.selection.chosen,
        lang,
      ),
    );
    if (note) parts.push(note);
    parts.push(button('confirm', '在此站通知我', 'Notify me here', lang, !problem.draft));
    return `<span class="rr-problem">${parts.join('')}</span>`;
  }
  const reply = never ? 'no-location' : bellReply(problem);
  const gps = !never && problem.draft?.mode === 'proximity';
  const why = bellReplyText(reply, lang, platform);
  if (gps || !problem.draft) parts.push(reasonLine(occurrence, gps ? gpsOfferText(lang) : why));
  if (gps)
    parts.push(
      `<p id="${replyId(occurrence)}-more" class="rr-note">${esc(why)}${tr(lang, '請先確認您搭乘的車會停靠此站，', ' First check that your bus stops here, ')}<b>${tr(lang, '再點「使用 GPS 提醒」開啟。', 'then tap Use a GPS alert to turn it on.')}</b></p>`,
    );
  if (note) parts.push(note);
  if (gps) parts.push(button('confirm', '使用 GPS 提醒', 'Use a GPS alert', lang));
  else if (problem.draft) parts.push(button('confirm', '在此站通知我', 'Notify me here', lang));
  if (!never && SETTINGS_REPLIES.includes(reply!)) parts.push(button('settings', '開啟設定', 'Open Settings', lang));
  if (!never && bellReplyRetries(reply)) parts.push(button('retry', '重試', 'Retry', lang));
  return `<span class="rr-problem">${parts.join('')}</span>`;
}

/**
 * Flash the reason line in `inline`, a reply a tap just brought into view (`rr-said` in bell-reply.css): a second refused tap shows
 * the same words, and without this nothing on screen would answer it. Restarted by dropping the class and reading layout first.
 */
export function flash(inline: HTMLElement) {
  const why = inline.querySelector<HTMLElement>('.rr-why');
  if (!why) return;
  why.classList.remove('rr-said');
  void why.offsetWidth;
  why.classList.add('rr-said');
}

/** What the alert's bar says just after the bell goes on (features/journey/reminder-ui). */
export const howText = alertHowText;

/**
 * The get-off stop's row while its alert is on, `li`: the rider's own ride by the alert's count (`left`, when it has one), and the feed's
 * times named as the next bus's, which is mostly another bus. The pinned card at peek gets only that name: the bar above has the count. Returns the row's spoken name `base` with that name in
 * it. `left` null: the alert is not on this row, and what an earlier call added goes.
 */
export function rideRow(li: HTMLElement, left: number | undefined | null, lang: Lang, base = ''): string {
  const put = (cls: string, text: string, at: Element | null, where: InsertPosition) => {
    let el = (where === 'afterbegin' ? at : at?.parentElement)?.querySelector<HTMLElement>(`:scope > .${cls}`);
    if (!text || !at) return el?.remove();
    if (!el) {
      el = document.createElement('span');
      el.className = cls;
      at.insertAdjacentElement(where, el);
    }
    if (el.textContent !== text) el.textContent = text;
  };
  const on = left !== null;
  const next = tr(lang, '下一班', 'Next bus');
  const time = li.querySelector('.rd-eta:is(.minutes, .arriving)');
  put('rr-next', on ? next : '', time, 'beforebegin');
  if (!time) li.querySelector('.rd-trail > .rr-next, .rd-pin > .rr-next')?.remove();
  const line = li.querySelector('.rd-nb, [data-next-bus]');
  const words = [...(line?.childNodes ?? [])].find(n => n.nodeType === Node.TEXT_NODE)?.textContent ?? '';
  // "Bus at the stop" (ui/route-detail `nextBusLineHtml`) names its bus already.
  put('rr-next', on && words && !words.startsWith('Bus ') ? next : '', line, 'afterbegin');
  put(
    'rr-ride',
    left ? rideText(left, lang) : '',
    li.querySelector('.rd-stop .rr-bell-mark') ?? li.querySelector('.rd-stop .rd-name'),
    'afterend',
  );
  const eta = time?.firstChild?.textContent;
  if (!on || !eta) return base;
  const sep = tr(lang, '，', ', ');
  return base.replace(`${sep}${eta}`, `${sep}${next} ${eta}`);
}

/** The rider's own ride, in stops: the alert's count, always rough. */
export const rideText = (left: number, lang: Lang) =>
  tr(lang, `您的車：約 ${left} 站`, `Your ride: ~${left} ${left === 1 ? 'stop' : 'stops'}`);

/** How long after the alert came on by itself a tap on its bell is still the refusal's "tap the bell again". */
const FOLLOWED_MS = 10_000;
/** Turning the alert on for longer than this is said to a screen reader too. */
const SLOW_MS = 2_000;
/** With nothing starting and no answer for this long, the bell is the rider's again. */
const LIMIT_MS = 15_000;

/**
 * One refusal whose Open Settings the rider tapped, until the next bell tap. Back in the app the bell is tapped again for them, so a
 * permission they just turned on starts the alert they asked for without a second trip to the stop (a refusal still standing shows its
 * reply again). The refusal's words go at once, for a line that says the alert is being turned on, then that it is on: they ask for a
 * tap, and that tap would turn the alert off. features/journey/reminder-ui draws `markup` in place of the refusal and passes the taps on.
 */
export class SettingsReturn {
  private away: 'not yet' | 'yes' | 'been' = 'not yet';
  private turning = false;
  /** Until when a tap on the bell of the alert just turned on is answered, not taken for "off"; 0 once one was. */
  private until = 0;
  private tapped = false;
  private done = () => {};

  constructor(
    private readonly problem: JourneyProblem,
    private readonly journey: JourneyRuntime,
    private readonly page: {
      view: () => (RouteTarget & { scope: HTMLElement }) | undefined;
      language: () => Lang;
      paint: () => void;
      announce?: (text: string) => void;
    },
  ) {}

  /** The app went to the background. A visible event before that (iOS may send one as Settings opens) is not the return. */
  hidden() {
    if (this.away === 'not yet') this.away = 'yes';
  }

  /** The app is in front again: re-read the session, and the first time tap the bell, only for the reply still showing. */
  async visible() {
    const { problem, journey } = this;
    // The same problem object: a repaint keeps it, a new tap or another stop's reply replaces it.
    const showing = () => journey.state.get().problem === problem;
    const back = this.away === 'yes' && showing();
    if (this.away === 'yes') this.away = 'been';
    if (!back) return journey.session.reconcile();
    this.turning = true;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.focusKey === 'rr:settings';
    this.page.paint();
    // Open Settings had the focus and is gone: the bell takes it.
    if (focused) this.row()?.querySelector<HTMLElement>('.rr-bell')?.focus({ preventScroll: true });
    // The journey's state says how it ends, not the start's answer: native publishes the new status right after it answers, and that
    // read replaces the answer's own, so the alert can come on a moment after the start has settled.
    const stop = journey.state.subscribe(() => this.settle());
    const slow = setTimeout(() => this.page.announce?.(backText(this.page.language(), true, false)), SLOW_MS);
    const over = () => {
      // A start still running keeps its bell busy anyway.
      if (journey.state.get().starting) limit = setTimeout(over, LIMIT_MS);
      else this.finish();
    };
    let limit = setTimeout(over, LIMIT_MS);
    this.done = () => {
      stop();
      clearTimeout(slow);
      clearTimeout(limit);
    };
    await journey.session.reconcile();
    if (!this.turning) return;
    const ask = showing() && !this.on();
    if (ask) await journey.bell(problem.occurrence);
    // Nothing is starting: the alert was on already, the rider moved on, or the tap was dropped.
    if (this.turning && (!ask || (!journey.state.get().starting && (showing() || !this.inView())))) this.finish();
    else this.settle();
  }

  /** The alert is on, or the start was refused (a new problem): the return is over. */
  private settle() {
    const now = this.journey.state.get().problem;
    if (this.turning && (this.on() || (now && now !== this.problem))) this.finish();
  }

  private finish() {
    this.done();
    this.turning = false;
    if (this.on()) {
      this.until = Date.now() + FOLLOWED_MS;
      this.say();
    } else this.page.paint();
  }

  /** The line for a stop, or undefined when this has nothing to say there. `on`: its alert is on. */
  markup(key: string, on: boolean, lang: Lang): string | undefined {
    const { problem, turning, until, tapped } = this;
    if (problem.key !== key || !(turning || (on && (until || tapped)))) return;
    return `<span class="rr-problem rr-back">${reasonLine(problem.occurrence, backText(lang, !on, tapped))}</span>`;
  }

  /** A tap on a bell. True when it is answered here: the alert is on, and a second tap turns it off. Else this return is over. */
  tap(occurrence: number): boolean {
    if (occurrence !== this.problem.occurrence || !(this.turning || (Date.now() < this.until && this.on()))) {
      this.done();
      this.turning = false;
      return false;
    }
    if (this.turning) return true;
    this.until = 0;
    this.tapped = true;
    this.say();
    return true;
  }

  private inView() {
    const view = this.page.view(),
      { key, occurrence } = this.problem;
    return !!view && stopKey({ routeId: view.detail.routeId, direction: view.direction, lang: this.page.language() }, occurrence) === key;
  }

  /** Whether the alert is on for this stop, on the route in view. */
  private on() {
    const view = this.page.view();
    return this.inView() && this.journey.destination(view!.detail, view!.direction) === this.problem.occurrence;
  }

  private row() {
    return this.page.view()?.scope.querySelector<HTMLElement>(`.rd-li[data-occurrence="${this.problem.occurrence}"]`);
  }

  /** Draw the line, flash it and say it. */
  private say() {
    this.page.paint();
    const line = this.row()?.querySelector<HTMLElement>('.rr-back');
    if (!line) return;
    flash(line);
    this.page.announce?.('');
    setTimeout(() => this.page.announce?.(line.textContent ?? ''), 50);
  }
}

import { tr, type Lang } from '../../core/i18n';
import { freshJourneyProgress, journeyView, reminderActive, rideStopsLeft, stopsLeft } from '../../core/journey';
import type { JourneyProblem, JourneyState } from '../../core/journey-controller';
import { stopKey } from '../../core/journey-controller';
import { rideDisplayedOccurrence, validRideStopLocation } from '../../core/ride-reminder';
import type { EncodedPattern } from '../../core/geometry/roadshapes';
import type { RouteDetail } from '../../core/route-detail';
import type { Direction } from '../../core/types';
import type { JourneyRuntime, RouteTarget } from '../../services/journey';
import { esc } from '../../ui/cards';
import { setButtonName } from '../../ui/button-name';
import { bellIcon, journeyBarMarkup } from '../../ui/journey-bar';
import { journeyBar, journeyBell, onJourneyVariantChange } from '../../ui/journey-variants';

/** The bell's reply (features/journey/bell-reply): loaded once a bell shows, out of the launch bundle. */
type Reply = typeof import('./bell-reply');

// Journey mode (design review v2): a bell in the route list turns the get-off alert on and off, problems show inline under the
// stop, and a journey bar on every screen shows the ride with an End button. The native runtime owns the session; this module only
// presents its status and sends explicit operations. There is no dialog.
//
// Refactor step 5.1 split it: what the bell would start is core/plan-reminder (pure), the page's mirror of the native session and the
// operations are services/reminder-session (`ReminderSession`), and the service orders are services/ride-service-orders. Step 5.3 moved
// it here from ui/ride-reminder.ts and gave the journey an owner: the bell's start flow (the preflight, the stop starting, the problem
// under it) and the reminder's lifecycle are core/journey-controller's state, run by services/journey (`JourneyRuntime`). This class
// keeps the DOM (the journey bar, the route list's bells, captions and problems) and the page's visibility events, and draws `state`.

/** `value` is the native snapshot index; the label shows the displayed position (a journey window starts mid-route). */
interface RouteView {
  scope: HTMLElement;
  detail: RouteDetail;
  direction: Direction;
  selected: number | null;
  /** Whether the selected row is expanded (its actions are showing). */
  expanded?: boolean;
  /** The stop the route was opened from ("Your stop"): where the rider boards, so never offered as the get-off stop. */
  context?: number | null;
  patterns?: Record<string, EncodedPattern>;
}

/** A row in view to hold still across a repaint: the selected row when it is visible, else the first visible row. */
function scrollAnchor(scroller: HTMLElement, list: Element): HTMLElement | undefined {
  const box = scroller.getBoundingClientRect();
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > .rd-li')];
  const visible = (row: HTMLElement) => {
    const rect = row.getBoundingClientRect();
    return rect.bottom > box.top && rect.top < box.bottom;
  };
  return rows.find(row => row.classList.contains('sel') && visible(row)) ?? rows.find(visible);
}

/** How long the bar says when and how the alert comes, once it goes on. */
const HOW_MS = 30_000;

/** The route view without its DOM and selection: what the journey's start flow knows of it. */
const routeTarget = ({ detail, direction, context, patterns }: RouteView): RouteTarget => ({ detail, direction, context, patterns });

export interface JourneyHost {
  bar: HTMLElement;
  language: () => Lang;
  /** The journey bar appeared, went, or changed size or side: re-run the layout that keeps clear of it. */
  layout: () => void;
  /** Move the route list from code (`move`), so the app takes it for its own scroll, not the rider's, and keeps the new offset. */
  scrollList?: (move: () => void) => void;
  /** Say `text` in the app's live region (a new reply under a stop). */
  announce?: (text: string) => void;
  simulated?: boolean;
}

export class RideReminderUi {
  private currentView: RouteView | undefined;
  private barHeight = -1;
  private barSide = '';
  private reply: Reply | undefined;
  private replyLoading = false;
  /** The reply module failed to load: no more loads at each paint, only the one scheduled retry and the rider's Retry. */
  private replyFailed = false;
  /** The problem last brought into view and said: a rebuilt sheet showing the same one again does neither. Each tap makes a new one. */
  private replied: JourneyProblem | null = null;
  private repliedWords = '';
  private replyRetried = false;
  /** The refusal whose Open Settings the rider tapped, and what follows once they are back. */
  private back: InstanceType<Reply['SettingsReturn']> | undefined;

  /** The alert that just went on, and until when the bar says how it comes. Null before the first read: an alert found then is not new. */
  private how: { key: string; until: number } | null = null;

  constructor(
    private readonly journey: JourneyRuntime,
    private readonly host: JourneyHost,
  ) {
    journey.state.subscribe((value, prev) => this.changed(value, prev));
    host.bar.addEventListener('click', event => {
      const action = (event.target as HTMLElement).closest<HTMLElement>('[data-journey]')?.dataset.journey;
      if (action) void this.barAction(action);
    });
    onJourneyVariantChange(() => {
      this.paint();
    });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.syncBarLayout()).observe(host.bar);
  }

  private get language() {
    return this.host.language();
  }
  private get session() {
    return this.journey.session;
  }
  private get state() {
    return this.journey.state.get();
  }

  async connect() {
    if (!(await this.session.connect())) return;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void (this.back ? this.back.visible() : this.session.reconcile());
      else {
        this.session.pageHidden(); // the last moment the app watched the bus
        this.back?.hidden();
      }
    });
    addEventListener('pageshow', () => {
      void this.session.reconcile();
    });
    addEventListener('pagehide', () => this.session.pageHidden());
    await this.session.reconcile();
    this.how = { key: this.alertKey(), until: 0 };
    this.paint();
  }

  /** The alert that is on, by its session and stop; '' for none. */
  private alertKey() {
    const r = this.state.reminder;
    return r && reminderActive(r.status) ? `${r.sessionId}:${r.revision}` : '';
  }

  /** When and how the alert comes; not with one stop left, where "one stop before" is now or, on a long leg, said otherwise by the bar, nor once its early step has come. */
  private howText() {
    const status = this.state.reminder?.status;
    if (
      !status ||
      status.getReady ||
      (status.mode !== 'proximity' && status.remainingStops && stopsLeft(status, this.state.reminder?.snapshot) === 1)
    )
      return undefined;
    return this.reply?.howText(this.language, status.mode === 'proximity', this.session.alertPlan);
  }

  /** The bell just went on (or moved to another stop): say when and how the alert comes, for a while. */
  private noteAlertOn() {
    const key = this.alertKey();
    if (!this.how || key === this.how.key) return;
    this.how = { key, until: key && !this.host.simulated ? Date.now() + HOW_MS : 0 };
    // A trip says it of its own alert.
    if (!this.how.until || this.state.reminder?.sessionId === this.state.owned) return;
    setTimeout(() => this.paintBar(), HOW_MS + 50);
    const text = this.howText();
    if (!text || this.back) return;
    this.host.announce?.(''); // so the same words are said again for the next alert
    setTimeout(() => this.host.announce?.(text), 50);
  }

  route(view: RouteView) {
    this.currentView = view;
    this.journey.view(routeTarget(view)); // repaints the route list
  }

  refreshLanguage() {
    this.journey.language(); // repaints the route list
    this.paintBar(); // the bar's text and label are in the language too, and its state did not change
  }

  /** The displayed occurrence of the active destination on this route view. */
  destination(detail: RouteDetail, direction: Direction): number | undefined {
    return this.journey.destination(detail, direction);
  }

  /** Draw what a change of the journey's state touches. */
  private changed(value: JourneyState, prev: JourneyState) {
    const keys = (Object.keys(value) as (keyof JourneyState)[]).filter(k => value[k] !== prev[k]);
    if (value.leftUntil !== undefined && prev.leftUntil === undefined) {
      const stop = value.reminder!.status.destinationName;
      this.host.announce?.(''); // so the same stop on a later ride is said again
      setTimeout(() => this.host.announce?.(tr(this.language, `已離開${stop}`, `You’ve left ${stop}`)), 50);
    }
    if (value.reminder !== prev.reminder) this.noteAlertOn();
    // Only the estimate aged (a tick) while the page is hidden: showing it again re-reads the session, which repaints.
    if (document.hidden && keys.every(k => k === 'position')) return;
    // The route view and the start flow change only the route list.
    if (keys.every(k => k === 'view' || k === 'problem' || k === 'starting')) this.paintRoute();
    else this.paint();
  }

  private paint() {
    this.paintBar();
    this.paintRoute();
  }

  /** The journey bar: the current ride on every screen, or the Undo after End. */
  private paintBar() {
    const bar = this.host.bar,
      lang = this.language,
      now = Date.now();
    this.session.expireUndo(now);
    const { reminder, dismissed, leftUntil, owned, busy } = this.state;
    // A trip's alert shows on the trip and its pill, not here.
    // Nor the one it is replacing, for the moment that takes.
    const trips = !!reminder && !!owned && (reminder.sessionId === owned || busy);
    const undo = trips ? undefined : this.session.undo;
    if (reminder?.plate && !document.hidden) this.session.holdPlate(now);
    const view =
      !reminder || trips || reminder.sessionId === dismissed
        ? null
        : journeyView(reminder.status, reminder.snapshot, now, lang, reminder.plate, leftUntil !== undefined, this.session.alertPlan);
    const how = view?.active && this.how && now < this.how.until && this.how.key === this.alertKey() ? this.howText() : undefined;
    const markup = undo
      ? `<p class="jb-undo-text" role="status">${tr(lang, '已關閉到站通知', 'Alert turned off')}</p><button type="button" class="jb-undo" data-journey="undo" data-focus-key="jb:undo">${tr(lang, '復原', 'Undo')}</button>`
      : view
        ? journeyBarMarkup(view, lang, how)
        : '';
    bar.classList.toggle('is-undo', !!undo);
    bar.classList.toggle('is-final', !!view && !view.active && !undo);
    bar.setAttribute('aria-label', tr(lang, '目前行程', 'Current journey'));
    if (bar.dataset.markup !== markup) {
      const key = (document.activeElement as HTMLElement | null)?.dataset.focusKey;
      const restore = !!key && bar.contains(document.activeElement);
      bar.innerHTML = markup;
      bar.dataset.markup = markup;
      bar.hidden = !markup;
      if (restore) [...bar.querySelectorAll<HTMLElement>('[data-focus-key]')].find(el => el.dataset.focusKey === key)?.focus();
    }
    this.syncBarLayout();
  }

  /** Publish the bar's side and height as CSS variables, and re-run the app's layout when they change. */
  private syncBarLayout() {
    const bar = this.host.bar;
    const side = bar.hidden ? '' : journeyBar();
    const height = bar.hidden ? 0 : Math.ceil(bar.getBoundingClientRect().height) + 8;
    document.body.classList.toggle('jb-top', side === 'top');
    document.body.classList.toggle('jb-bottom', side === 'bottom');
    if (height === this.barHeight && side === this.barSide) return;
    this.barHeight = height;
    this.barSide = side;
    const root = document.documentElement.style;
    root.setProperty('--jt', side === 'top' ? `${height}px` : '0px');
    root.setProperty('--jb', side === 'bottom' ? `${height}px` : '0px');
    this.host.layout();
  }

  private async barAction(action: string) {
    if (action === 'open') this.session.openJourney();
    if (action === 'end') await this.end(true);
    if (action === 'undo') await this.journey.undo();
    if (action === 'dismiss') this.journey.dismiss();
  }

  private paintRoute() {
    if (!this.session.ready || !this.currentView) return;
    const { scope, detail, direction, selected, context, expanded } = this.currentView;
    const panel = scope.querySelector<HTMLElement>('.rd-panel');
    const stopList = panel?.querySelector('.rd-stop-list');
    if (!panel || !stopList || panel.dataset.routeId !== detail.routeId || Number(panel.dataset.direction) !== direction) return;
    // WebKit has no scroll anchoring: a bell or note appearing above the viewport, or "Passed" tags growing rows above it, would push
    // the stop the rider is looking at down the list. Keep a visible row (the selected one when visible) where it was. Where the browser
    // already anchors (Chromium, Android) the row doesn't move and nothing is corrected.
    const scroller = stopList.closest<HTMLElement>('.rd-stops');
    const anchor = scroller && scroller.scrollTop > 0 ? scrollAnchor(scroller, stopList) : undefined;
    const anchorTop = anchor?.getBoundingClientRect().top ?? 0;
    const lang = this.language;
    const related = this.destination(detail, direction);
    const placement = journeyBell();
    const view = this.currentView;
    const stops = detail.directions[direction].stops;
    // Never the first stop, points the bus only drives past aside: no stop comes before it to alert from.
    const first = stops.find(s => !s.passBy)?.occurrence ?? 0;
    const bellable = (occurrence: number) => occurrence > first && occurrence !== context;
    // The row variant prepares the selected stop when its row opens, so its bell starts in one tap.
    const { reminder, starting, problem: shownProblem, busy: operating } = this.state;
    // No reply on screen: the next one, even the same words, is new.
    if (!shownProblem) this.replied = null;
    if (placement === 'row' && selected !== null && expanded !== false && bellable(selected) && selected !== related && !operating) {
      void this.journey.prefetch(routeTarget(view), selected).catch(() => {});
    }

    const status = reminder?.status,
      snapshot = reminder?.snapshot;
    const fresh = status && related !== undefined && freshJourneyProgress(status, Date.now());
    const shown = (index: number | undefined) => (index === undefined || !snapshot ? undefined : rideDisplayedOccurrence(snapshot, index));
    const next = fresh ? shown(status.nextOccurrence) : undefined;
    const passed = fresh ? shown(status.lastPassedOccurrence) : undefined;
    const routeKey = { routeId: detail.routeId, direction, lang };

    const reply = this.reply;
    let reveal: HTMLElement | undefined;
    let announce = '';
    for (const li of stopList.querySelectorAll<HTMLElement>(':scope > .rd-li[data-occurrence]')) {
      const occurrence = Number(li.dataset.occurrence);
      const stop = stops.find(s => s.occurrence === occurrence);
      const row = li.querySelector<HTMLButtonElement>(':scope > .rd-stop');
      if (!stop || !row) continue;
      const on = occurrence === related;
      const key = stopKey(routeKey, occurrence);
      // Back from Open Settings: the alert is being turned on, or is on, in place of the refusal and the caption.
      const back = this.back?.markup(key, on, lang);
      const busy = starting === key || (!!back && !on);
      const actions = li.querySelector<HTMLElement>('.rd-expand-actions');
      const showBell = bellable(occurrence) && (placement === 'list' || (occurrence === selected && !!actions));
      if ((showBell || on) && !reply && !this.replyFailed) this.loadReply();
      const mine = !back && shownProblem?.occurrence === occurrence && shownProblem.key === key ? shownProblem : undefined;
      // A refused tap, or a stop no alert can ever work for: the bell is dimmed and struck, and names the reason line under the stop
      // (not while Retry checks again: that line is not drawn then).
      const never = !!reply && !validRideStopLocation(detail, direction, occurrence);
      const refused = !on && !mine?.checking && ((never && !mine?.selection) || (!!reply && !!mine && !mine.selection && !mine.draft));
      // Only a GPS alert can work here: the reply under the stop leads with that way on, so the bell is not struck.
      const offer = !on && !never && !!reply && !!mine && !mine.checking && !mine.selection && mine.draft?.mode === 'proximity';
      const caption =
        showBell && !refused && !offer && !back && (placement === 'row' || on || busy)
          ? `<small class="rr-caption">${
              this.host.simulated
                ? tr(lang, '模擬模式：沒有背景追蹤或通知。', 'Simulation: background tracking and alerts are unavailable.')
                : tr(
                    lang,
                    '到站前提醒您下車，螢幕鎖定時也有效。需要通知權限：追蹤中斷時也會告訴您。',
                    'Alerts you before this stop, even with the screen locked. Uses notifications, so it can also tell you if tracking stops.',
                  )
            }</small>`
          : '';
      const bell = showBell
        ? `<button type="button" class="rr-bell${refused ? ' rr-off' : ''}" data-ride-action="bell" data-occurrence="${occurrence}" data-focus-key="rr:bell:${occurrence}" aria-pressed="${on}"${refused || offer ? ` aria-describedby="${reply!.replyId(occurrence)}${offer ? ` ${reply!.replyId(occurrence)}-more` : ''}"` : ''}${busy ? ' aria-disabled="true" aria-busy="true"' : never && !on ? ' aria-disabled="true"' : ''}><span class="sr-only">${esc(
            tr(lang, `到站前通知我 · ${stop.name}`, `Notify me before this stop · ${stop.name}`),
          )}</span>${bellIcon(on)}</button>`
        : '';
      // Without the reply module (its load failed) a problem still answers the tap: a short line from this bundle and Retry.
      const problem = back
        ? back
        : !reply
          ? this.replyFailed && mine && !mine.checking
            ? `<span class="rr-problem"><p class="rr-why">${tr(lang, '無法開始到站通知。', 'The alert couldn’t start.')}</p>${
                mine.draft
                  ? `<button type="button" data-ride-action="confirm" data-focus-key="rr:confirm">${tr(lang, '在此站通知我', 'Notify me here')}</button>`
                  : ''
              }<button type="button" data-ride-action="retry" data-focus-key="rr:retry">${tr(lang, '重試', 'Retry')}</button></span>`
            : ''
          : mine
            ? reply.replyMarkup(mine, lang, never, document.documentElement.dataset.platform) // ios, android, web (app/bootstrap)
            : never && showBell
              ? reply.neverMarkup(occurrence, lang)
              : '';
      // Row variant: the bell joins the row's actions, the caption and any problem follow them. List variant: the bell sits at the
      // row's right edge, and the caption and problem go under the row.
      const host = placement === 'row' ? actions : li;
      li.classList.toggle('rr-has-bell', placement === 'list' && !!bell);
      const hadBell = !!li.querySelector('.rr-bell');
      this.place(li, '.rr-bell-slot', placement === 'row' ? actions : li, bell, 'rr-bell-slot');
      // The selected row's bell, just shown: in view, so a short panel never leaves it under the list's edge.
      // After the frame: the route list restores its saved offset as it repaints.
      if (bell && !hadBell && li.classList.contains('sel'))
        requestAnimationFrame(() => {
          const b = li.querySelector('.rr-bell'),
            list = li.closest('.rd-stops');
          const hidden = b && list ? b.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom : 0;
          if (!list || hidden <= 0) return;
          const move = () => void (list.scrollTop += hidden + 4);
          if (this.host.scrollList) this.host.scrollList(move);
          else move();
        });
      // Unchanged markup returns nothing from place; the reply below still asks whether this is a new tap.
      const inline =
        this.place(li, '.rr-inline', host, `${caption}${problem}`, 'rr-inline') ??
        host?.querySelector<HTMLElement>(':scope > .rr-inline') ??
        undefined;
      // The reply belongs where the tap was: bring a new one into view under its stop, and say it. Only a new reply: a sheet rebuilt
      // (a star, Back, another row) shows the same one again without moving the list or saying it twice.
      const was = this.replied;
      // Picking a service in the reply rebuilds the problem: that is the same reply, not a new one.
      const choosing =
        !!was &&
        !!mine &&
        mine !== was &&
        was.key === mine.key &&
        was.occurrence === mine.occurrence &&
        !!was.selection &&
        mine.selection?.chosen !== undefined &&
        mine.selection.chosen !== was.selection.chosen;
      // A GPS offer is not on yet: what to check and tap is said with it.
      const words = [...(inline?.querySelectorAll(offer ? '.rr-why, .rr-why + .rr-note' : '.rr-why') ?? [])]
        .map(e => e.textContent)
        .join(tr(lang, '。', '. '));
      if (inline && mine && choosing) {
        this.replied = mine;
        this.repliedWords = words;
      }
      // A new reply, or the same one in new words (the full reply arriving after the short one): bring it in and say it.
      else if (inline && mine && (mine !== was || words !== this.repliedWords)) {
        this.replied = mine;
        this.repliedWords = words;
        reveal = inline;
        announce = words;
      }

      // A small filled bell marks the get-off stop when its own bell isn't showing; "Next stop" and "Passed" follow fresh progress.
      const mark = on
        ? showBell
          ? ''
          : `${bellIcon(true)}<span class="sr-only">${tr(lang, '下車站', 'Get-off stop')}</span>`
        : next === occurrence
          ? tr(lang, '下一站', 'Next stop')
          : passed !== undefined && occurrence <= passed
            ? tr(lang, '已通過', 'Passed')
            : '';
      let tag = row.querySelector<HTMLElement>('.rr-mark');
      if (mark && !tag) {
        tag = document.createElement('span');
        row.querySelector('.rd-name')?.after(tag);
      }
      if (tag) {
        tag.className = on ? 'rr-mark rr-bell-mark' : 'rd-tag rr-mark';
        if (tag.innerHTML !== mark) tag.innerHTML = mark;
        if (!mark) tag.remove();
      }
      // The row's name is hidden text inside it (ui/route-detail, ui/button-name): the ride's words are added there, so the name
      // still says what the row shows ("Next stop", "Passed").
      const base = row.dataset.rideBaseLabel ?? row.querySelector(':scope > .sr-only')?.textContent ?? '';
      row.dataset.rideBaseLabel = base;
      const left = on && status ? rideStopsLeft(status, snapshot, Date.now()) : undefined;
      const said = on || li.classList.contains('rr-destination') ? (reply?.rideRow(li, on ? left : null, lang, base) ?? base) : base;
      const spoken = on
        ? [tr(lang, '下車站，已開啟到站通知', 'get-off stop, alert on'), left && reply?.rideText(left, lang)]
            .filter(Boolean)
            .join(tr(lang, '，', ', '))
        : mark;
      setButtonName(row, spoken ? `${said}${tr(lang, '，', ', ')}${spoken}` : base);
      li.classList.toggle('rr-destination', on);
    }
    // At peek the pinned card stands for the selected row.
    const pin = panel.querySelector<HTMLElement>('.rd-pin');
    if (pin) reply?.rideRow(pin, related !== undefined && Number(pin.dataset.occurrence) === related ? undefined : null, lang);
    const shift = anchor?.isConnected ? anchor.getBoundingClientRect().top - anchorTop : 0;
    if (shift) scroller!.scrollTop += shift;
    const revealed = reveal;
    // After the frame: the route list restores its saved offset as it repaints.
    if (revealed)
      requestAnimationFrame(() => {
        if (!revealed.isConnected) return;
        this.reply?.flash(revealed); // in view: a second refused tap shows the same words, the flash answers it
        const move = () => revealed.scrollIntoView?.({ block: 'nearest' });
        if (this.host.scrollList) this.host.scrollList(move);
        else move();
      });
    // The reason line is not a live region (it is drawn afresh with the reply): the app's own region says it once it is painted.
    // Emptied first, so the same reply after a Retry is said again.
    if (announce) this.host.announce?.('');
    if (announce) setTimeout(() => this.host.announce?.(announce), 50);
  }

  /**
   * Load the bell's reply once a bell shows; repaint the list when it is in. A failed load repaints (a problem then shows the short
   * fallback with Retry) and tries once more a little later; after that only the rider's Retry loads it again.
   */
  private loadReply() {
    if (this.replyLoading || this.reply) return;
    this.replyLoading = true;
    import('./bell-reply').then(
      module => {
        this.reply = module;
        this.replyFailed = this.replyLoading = false;
        this.paint();
      },
      () => {
        this.replyLoading = false;
        this.replyFailed = true;
        this.paintRoute();
        if (this.replyRetried) return;
        this.replyRetried = true;
        setTimeout(() => this.loadReply(), 2000);
      },
    );
  }

  /**
   * Keep one element of `cls` with `markup` in `parent` (removing it from elsewhere in the row), restoring focus inside it. Returns the
   * element when its markup changed.
   */
  private place(li: HTMLElement, selector: string, parent: HTMLElement | null, markup: string, cls: string): HTMLElement | undefined {
    for (const el of li.querySelectorAll<HTMLElement>(selector)) if (el.parentElement !== parent || !markup) el.remove();
    if (!parent || !markup) return;
    let el = parent.querySelector<HTMLElement>(`:scope > ${selector}`);
    if (!el) {
      el = document.createElement('div');
      el.className = cls;
      el.addEventListener('click', event => this.routeAction(event));
      el.addEventListener('change', event => {
        const select = event.target as HTMLSelectElement;
        if (select.name === 'service') this.journey.chooseService(select.value);
      });
      parent.append(el);
    }
    if (el.dataset.markup !== markup) {
      const key = (document.activeElement as HTMLElement | null)?.dataset.focusKey;
      const restore = !!key && el.contains(document.activeElement);
      el.innerHTML = markup;
      el.dataset.markup = markup;
      if (restore) [...el.querySelectorAll<HTMLElement>('[data-focus-key]')].find(e => e.dataset.focusKey === key)?.focus();
      return el;
    }
  }

  private routeAction(event: Event) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-ride-action]');
    const action = button?.dataset.rideAction;
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || !this.currentView) return;
    event.stopPropagation();
    const problem = this.state.problem;
    if (action === 'bell') {
      const occurrence = Number(button.dataset.occurrence);
      if (this.back?.tap(occurrence)) return;
      this.back = undefined;
      void this.journey.bell(occurrence);
    }
    if (action === 'confirm') void this.journey.confirm();
    if (action === 'settings' && problem?.reason) {
      this.back = new this.reply!.SettingsReturn(problem, this.journey, {
        view: () => this.currentView,
        language: this.host.language,
        paint: () => this.paintRoute(),
        announce: this.host.announce,
      });
      this.journey.openSettings(problem.reason);
    }
    if (action === 'retry') this.loadReply();
    if (action === 'retry' && problem) void this.journey.bell(problem.occurrence, true);
  }

  /** End the journey (the bar's End); Undo restarts it for a few seconds, and focus moves to Undo. */
  private async end(fromBar = false) {
    if ((await this.journey.end()) && fromBar) this.host.bar.querySelector<HTMLElement>('[data-focus-key="jb:undo"]')?.focus();
  }
}

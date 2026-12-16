import { formatTaipeiDate, tr, type Lang } from '../../core/i18n';
import { freshJourneyProgress, journeyView } from '../../core/journey';
import type { JourneyProblem, JourneyState } from '../../core/journey-controller';
import { stopKey } from '../../core/journey-controller';
import { rideDisplayedOccurrence, type RideReason, type RideServiceResult } from '../../core/ride-reminder';
import type { EncodedPattern } from '../../core/geometry/roadshapes';
import type { RouteDetail } from '../../core/route-detail';
import type { Direction } from '../../core/types';
import type { JourneyRuntime, RouteTarget } from '../../services/journey';
import { esc } from '../../ui/cards';
import { setButtonName } from '../../ui/button-name';
import { bellIcon, journeyBarMarkup } from '../../ui/journey-bar';
import { journeyBar, journeyBell, onJourneyVariantChange } from '../../ui/journey-variants';
import { serviceSelectionMarkup } from '../../ui/ride-service-select';

// Journey mode (design review v2): a bell in the route list turns the get-off alert on and off, problems show inline under the
// stop, and a journey bar on every screen shows the ride with an End button. The native runtime owns the session; this module only
// presents its status and sends explicit operations. There is no dialog.
//
// Refactor step 5.1 split it: what the bell would start is core/plan-reminder (pure), the page's mirror of the native session and the
// operations are services/reminder-session (`ReminderSession`), and the service orders are services/ride-service-orders. Step 5.3 moved
// it here from ui/ride-reminder.ts and gave the journey an owner: the bell's start flow (the preflight, the stop starting, the problem
// under it) and the reminder's lifecycle are core/journey-controller's state, run by services/journey (`JourneyRuntime`). This class
// keeps the DOM (the journey bar, the route list's bells, captions and problems) and the page's visibility events, and draws `state`.

const SETTINGS_REASONS: RideReason[] = ['permission-location', 'permission-precise', 'permission-notification', 'location-disabled'];

function reasonText(reason: RideReason, lang: Lang): string {
  switch (reason) {
    case 'permission-location':
      return tr(lang, '請在設定中允許此 App 使用位置。', 'Allow location for this app in Settings.');
    case 'permission-precise':
      return tr(lang, '請在設定中開啟精確位置。', 'Enable precise location in Settings.');
    case 'location-disabled':
      return tr(lang, '請在裝置設定中啟用定位服務。', 'Enable location services in device settings.');
    case 'permission-notification':
      return tr(
        lang,
        '請在設定中允許此 App 的通知，才能提醒您下車，並在追蹤中斷時告訴您。',
        'Allow notifications for this app in Settings, so it can alert you and tell you if tracking stops.',
      );
    case 'destination-passed':
    case 'invalid-destination':
      return tr(lang, '請在確認目前位置後，選擇前方的站點。', 'Confirm your current position and choose a stop ahead.');
    case 'session-conflict':
      return tr(lang, '通知已變更，請再試一次。', 'The alert changed. Try again.');
    case 'ambiguous-branch':
      return tr(lang, '無法確認所有行駛班次都會停靠這一站。', 'We couldn’t confirm that every service on this route stops here.');
    case 'service-unavailable':
      return tr(lang, '目前無法取得官方班次站序，請稍後再試。', 'Official service stop data is unavailable right now. Try again later.');
    case 'service-incomplete':
      return tr(
        lang,
        '官方資料未提供這條路線所有班次的站序。',
        'Official data does not list the stop order for every service on this route.',
      );
    case 'service-mismatch':
      return tr(
        lang,
        '官方班次站序與顯示的站序不一致，無法確認停靠順序。',
        'Official service stop data doesn’t match the stops shown, so the stop order can’t be confirmed.',
      );
    case 'ambiguous-proximity':
    case 'early-pass':
      return tr(
        lang,
        '路線可能提前經過這個地點，無法判斷正確的提醒時機。',
        'The route may pass this location earlier in the trip. A timely alert can’t be determined.',
      );
    case 'missing-stops':
      return tr(lang, '這個方向缺少可用的站位資料。', 'This direction has missing stop locations.');
    case 'unsupported-geometry':
    case 'stop-alignment':
    case 'unsupported-snapshot':
      return tr(
        lang,
        '這個方向缺少明確站序或可靠的路線資料。',
        'This direction needs an unambiguous stop order and complete route geometry.',
      );
    case 'session-interrupted':
      return tr(lang, '系統已中斷背景追蹤。', 'The system interrupted background tracking.');
    case 'notification-failed':
    case 'submission-unknown':
      return tr(lang, '無法確認系統已發出通知。請留意站名。', 'The app could not confirm the alert was delivered. Check the stop name.');
    default:
      return tr(lang, '目前無法開始或維持到站通知。', 'The app could not start or keep the alert running.');
  }
}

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

/** The route view without its DOM and selection: what the journey's start flow knows of it. */
const routeTarget = ({ detail, direction, context, patterns }: RouteView): RouteTarget => ({ detail, direction, context, patterns });

export interface JourneyHost {
  bar: HTMLElement;
  language: () => Lang;
  /** The journey bar appeared, went, or changed size or side: re-run the layout that keeps clear of it. */
  layout: () => void;
  simulated?: boolean;
}

export class RideReminderUi {
  private currentView: RouteView | undefined;
  private barHeight = -1;
  private barSide = '';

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
      if (!document.hidden) void this.session.reconcile();
      else this.session.pageHidden(); // the last moment the app watched the bus
    });
    addEventListener('pageshow', () => {
      void this.session.reconcile();
    });
    addEventListener('pagehide', () => this.session.pageHidden());
    await this.session.reconcile();
    this.paint();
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
    const undo = this.session.undo;
    const { reminder, dismissed } = this.state;
    if (reminder?.plate && !document.hidden) this.session.holdPlate(now);
    const view =
      !reminder || reminder.sessionId === dismissed ? null : journeyView(reminder.status, reminder.snapshot, now, lang, reminder.plate);
    const markup = undo
      ? `<p class="jb-undo-text" role="status">${tr(lang, '已關閉到站通知', 'Alert turned off')}</p><button type="button" class="jb-undo" data-journey="undo" data-focus-key="jb:undo">${tr(lang, '復原', 'Undo')}</button>`
      : view
        ? journeyBarMarkup(view, lang)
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
    const bellable = (occurrence: number) => occurrence > 0 && occurrence !== context;
    // The row variant prepares the selected stop when its row opens, so its bell starts in one tap.
    const { reminder, starting, problem: shownProblem, busy: operating } = this.state;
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

    for (const li of stopList.querySelectorAll<HTMLElement>(':scope > .rd-li[data-occurrence]')) {
      const occurrence = Number(li.dataset.occurrence);
      const stop = stops.find(s => s.occurrence === occurrence);
      const row = li.querySelector<HTMLButtonElement>(':scope > .rd-stop');
      if (!stop || !row) continue;
      const on = occurrence === related;
      const key = stopKey(routeKey, occurrence);
      const busy = starting === key;
      const actions = li.querySelector<HTMLElement>('.rd-expand-actions');
      const showBell = bellable(occurrence) && (placement === 'list' || (occurrence === selected && !!actions));
      const caption =
        showBell && (placement === 'row' || on || busy)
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
        ? `<button type="button" class="rr-bell" data-ride-action="bell" data-occurrence="${occurrence}" data-focus-key="rr:bell:${occurrence}" aria-pressed="${on}"${busy ? ' aria-disabled="true" aria-busy="true"' : ''}><span class="sr-only">${esc(
            tr(lang, `到站前通知我 · ${stop.name}`, `Notify me before this stop · ${stop.name}`),
          )}</span>${bellIcon(on)}</button>`
        : '';
      const problem = shownProblem?.occurrence === occurrence && shownProblem.key === key ? this.problemMarkup(shownProblem) : '';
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
          if (list && hidden > 0) list.scrollTop += hidden + 4;
        });
      this.place(li, '.rr-inline', host, `${caption}${problem}`, 'rr-inline');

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
      const spoken = on ? tr(lang, '下車站，已開啟到站通知', 'get-off stop, alert on') : mark;
      setButtonName(row, spoken ? `${base}${tr(lang, '，', ', ')}${spoken}` : base);
      li.classList.toggle('rr-destination', on);
    }
    const shift = anchor?.isConnected ? anchor.getBoundingClientRect().top - anchorTop : 0;
    if (shift) scroller!.scrollTop += shift;
  }

  /** Keep one element of `cls` with `markup` in `parent` (removing it from elsewhere in the row), restoring focus inside it. */
  private place(li: HTMLElement, selector: string, parent: HTMLElement | null, markup: string, cls: string) {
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
    }
  }

  /** What the rider must see or decide for this stop, with its one button. */
  private problemMarkup(problem: JourneyProblem): string {
    const lang = this.language;
    if (problem.checking)
      return `<span class="rr-problem" role="status">${tr(lang, '正在確認路線和停靠站…', 'Checking route and stop data…')}</span>`;
    const parts: string[] = [];
    const note = this.serviceNote(problem.plan?.verdict, lang);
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
      parts.push(
        `<button type="button" data-ride-action="confirm" data-focus-key="rr:confirm"${problem.draft ? '' : ' disabled'}>${tr(lang, '在此站通知我', 'Notify me here')}</button>`,
      );
    } else if (problem.draft) {
      if (problem.draft.mode === 'proximity')
        parts.push(
          `<p>${tr(lang, '這條路線無法依站序追蹤。接近此地點時可用 GPS 通知您。請先確認您搭乘的車會停靠此站。', 'This route can’t be tracked stop by stop. A GPS alert can tell you when you are near this location. First check that your bus stops here.')}</p>`,
        );
      if (note) parts.push(note);
      parts.push(
        `<button type="button" data-ride-action="confirm" data-focus-key="rr:confirm">${
          problem.draft.mode === 'proximity' ? tr(lang, '使用 GPS 地點通知', 'Use a GPS alert') : tr(lang, '在此站通知我', 'Notify me here')
        }</button>`,
      );
    } else if (problem.reason) {
      parts.push(`<p role="status">${esc(reasonText(problem.reason, lang))}</p>`);
      if (SETTINGS_REASONS.includes(problem.reason))
        parts.push(
          `<button type="button" data-ride-action="settings" data-focus-key="rr:settings">${tr(lang, '開啟設定', 'Open Settings')}</button>`,
        );
      if (problem.reason === 'service-unavailable')
        parts.push(`<button type="button" data-ride-action="retry" data-focus-key="rr:retry">${tr(lang, '重試', 'Retry')}</button>`);
    }
    return parts.length ? `<span class="rr-problem">${parts.join('')}</span>` : '';
  }

  /** How old the stop-order evidence is when it did not come live. */
  private serviceNote(service: RideServiceResult | undefined, lang: Lang): string {
    if (!service || 'reason' in service || service.evidence.tier === 'live') return '';
    const date = formatTaipeiDate(service.evidence.fetchedAt, lang);
    return date
      ? `<p class="rr-note">${esc(tr(lang, `班次站序依 ${date} 的官方資料`, `Stop order from official data as of ${date}`))}</p>`
      : '';
  }

  private routeAction(event: Event) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-ride-action]');
    const action = button?.dataset.rideAction;
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || !this.currentView) return;
    event.stopPropagation();
    const problem = this.state.problem;
    if (action === 'bell') void this.journey.bell(Number(button.dataset.occurrence));
    if (action === 'confirm') void this.journey.confirm();
    if (action === 'settings' && problem?.reason) this.journey.openSettings(problem.reason);
    if (action === 'retry' && problem) void this.journey.bell(problem.occurrence, true);
  }

  /** End the journey (the bar's End); Undo restarts it for a few seconds, and focus moves to Undo. */
  private async end(fromBar = false) {
    if ((await this.journey.end()) && fromBar) this.host.bar.querySelector<HTMLElement>('[data-focus-key="jb:undo"]')?.focus();
  }
}

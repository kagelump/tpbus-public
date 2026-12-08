import { Capacitor, registerPlugin } from '@capacitor/core';
import { FRESHNESS } from '../core/freshness';
import { formatTaipeiDate, tr, type Lang } from '../core/i18n';
import { freshJourneyProgress, journeyView, reminderActive as active } from '../core/journey';
import type { Batch, SourceId } from '../core/prediction/types';
import {
  planReminder,
  reminderNeeds,
  reminderOutcome,
  reminderPatternKey,
  reminderSessionConfig,
  type ReminderProblem,
} from '../core/plan-reminder';
import {
  rideDestinationChangeAllowed,
  rideDisplayedOccurrence,
  rideSnapshotIndex,
  type RideDestinationResult,
  type RideReason,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideServiceResult,
} from '../core/ride-reminder';
import type { EncodedPattern, RoadBundle } from '../core/geometry/roadshapes';
import type { RouteDetail } from '../core/route-detail';
import type { Direction } from '../core/types';
import type { Clock, SyncKv } from '../ports';
import { liveClock } from '../platform/clock';
import { liveSyncKv } from '../platform/kv';
import { ReminderSession } from '../services/reminder-session';
import { esc } from './cards';
import { bellIcon, journeyBarMarkup } from './journey-bar';
import { journeyAlert, journeyBar, journeyBell, onJourneyVariantChange } from './journey-variants';
import { serviceSelectionMarkup } from './ride-service-select';

// Journey mode (design review v2): a bell in the route list turns the get-off alert on and off, problems show inline under the
// stop, and a journey bar on every screen shows the ride with an End button. The native runtime owns the session; this module only
// presents its status and sends explicit operations. There is no dialog.
//
// Refactor step 5.1 split it: what the bell would start is core/plan-reminder (pure), the page's mirror of the native session and the
// operations are services/reminder-session (`ReminderSession`), and the service orders are services/ride-service-orders. This class keeps
// the DOM (the journey bar, the route list's bells, captions and problems, the page's visibility events) and the bell's preflight state.

/** Progress the rider can trust right now (core/journey's 15-second rule). */
export const freshRideProgress = freshJourneyProgress;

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

/** The preflight of one destination: what the bell would send, or why it needs the rider. */
interface Preflight {
  view: RouteView;
  occurrence: number;
  result: RideDestinationResult;
  verdict?: RideServiceResult;
}

/** Something the rider must see or decide before the alert can start (core/plan-reminder `reminderOutcome`), shown under that stop's row. */
interface Problem extends ReminderProblem {
  key: string;
  occurrence: number;
  plan?: Preflight;
  checking?: boolean;
}

const preflightKey = (view: RouteView, occurrence: number, lang: Lang) => `${view.detail.routeId}:${view.direction}:${occurrence}:${lang}`;

export interface JourneyHost {
  bar: HTMLElement;
  language: () => Lang;
  /** The active destination changed (the route overlay marks it). */
  changed: () => void;
  /** The journey bar appeared, went, or changed size or side: re-run the layout that keeps clear of it. */
  layout: () => void;
  /** Show the route at the get-off stop (`occurrence` is the displayed occurrence). */
  openJourney: (routeId: string, direction: Direction, occurrence: number) => void;
  /** The rider's latest location fix, for the boarding-stop clue. */
  riderFix: () => { lat: number; lon: number; at: number; accuracy?: number | null } | null;
  /** One city's road shapes (services/geo-bundles `cityShapes`), when the route view has not handed in the pattern's road. */
  cityShapes: (source: string) => Promise<RoadBundle | null>;
  /** Official service stop orders for one displayed direction (services/ride-service-orders `resolve`). */
  serviceOrders: (detail: RouteDetail, direction: Direction) => Promise<RideServiceResult>;
  simulated?: boolean;
}

export class RideReminderUi {
  /** The native session as the page last read it, and the operations on it. */
  private readonly session: ReminderSession;
  private currentView: RouteView | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The preflight of a stop, started when its bell shows so a tap starts at once. */
  private prepared?: { key: string; plan: Promise<Preflight> };
  /** The stop whose bell is starting (preflight or native start). */
  private starting?: string;
  private problem?: Problem;
  /** A final state (alerted, missed, failed) the rider closed. */
  private dismissed?: string;
  private barHeight = -1;
  private barSide = '';

  /** `ports`: the session's clock and the plate's storage (the live ones by default). */
  constructor(
    private readonly bridge: RideReminderBridge,
    private readonly host: JourneyHost,
    ports: { clock: Clock; kv: SyncKv } = { clock: liveClock, kv: liveSyncKv },
  ) {
    this.session = new ReminderSession({
      bridge,
      clock: ports.clock,
      kv: ports.kv,
      simulated: host.simulated,
      changed: () => {
        this.paint();
        this.host.changed();
      },
      open: (routeId, direction, occurrence) => this.host.openJourney(routeId, direction, occurrence),
    });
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

  async connect() {
    if (!(await this.session.connect())) return;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void this.session.reconcile();
      else {
        clearTimeout(this.timer);
        this.session.pageHidden(); // the last moment the app watched the bus
      }
    });
    addEventListener('pageshow', () => {
      void this.session.reconcile();
    });
    addEventListener('pagehide', () => this.session.pageHidden());
    await this.session.reconcile();
    this.paint();
  }

  route(view: RouteView) {
    if (this.problem && (!this.currentView || preflightKey(view, this.problem.occurrence, this.language) !== this.problem.key))
      this.problem = undefined;
    this.currentView = view;
    this.paintRoute();
  }

  refreshLanguage() {
    this.problem = undefined;
    this.paint();
  }

  /** The displayed occurrence of the active destination on this route view. */
  destination(detail: RouteDetail, direction: Direction): number | undefined {
    return this.session.destination(detail, direction);
  }

  private get status() {
    return this.session.status;
  }
  private get snapshot() {
    return this.session.snapshot;
  }
  private get busy() {
    return this.session.busy;
  }

  private paint() {
    this.paintBar();
    this.paintRoute();
    clearTimeout(this.timer);
    if (document.hidden) return;
    const now = Date.now();
    const deadlines = [
      this.status && active(this.status) && freshRideProgress(this.status, now)
        ? this.status.lastFixAtMs! + FRESHNESS.estimate.display.reminderMs + 1
        : undefined,
      this.session.undo?.until,
    ].filter((t): t is number => t !== undefined);
    if (deadlines.length) this.timer = setTimeout(() => this.paint(), Math.max(1, Math.min(...deadlines) - now));
  }

  /** The journey bar: the current ride on every screen, or the Undo after End. */
  private paintBar() {
    const bar = this.host.bar,
      lang = this.language,
      now = Date.now();
    this.session.expireUndo(now);
    const undo = this.session.undo;
    if (this.session.vehicle && !document.hidden) this.session.holdPlate(now);
    const view = this.status?.sessionId === this.dismissed ? null : journeyView(this.status, this.snapshot, now, lang, this.session.plate);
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

  /** One of the rider's location fixes, for finding which bus they are on. */
  riderSample(fix: { lat: number; lon: number; at: number; accuracy?: number | null }) {
    this.session.riderSample(fix);
  }

  /** The city whose live bus feed the plate needs polled now: while the rider rides and no bus is named yet; otherwise null. */
  vehicleFeed(now = Date.now()): SourceId | null {
    return this.session.vehicleFeed(now);
  }

  /** One poll of a city's live bus feed (the plate's own poll, or the map's when buses are on). */
  vehicleReports(batch: Batch) {
    if (this.session.vehicleReports(batch)) this.paintBar();
  }

  private async barAction(action: string) {
    if (action === 'open') this.openJourney();
    if (action === 'end') await this.end(true);
    if (action === 'undo') await this.undoEnd();
    if (action === 'dismiss') {
      this.dismissed = this.status?.sessionId;
      this.paint();
    }
  }

  /** The route at the get-off stop. */
  private openJourney() {
    this.session.openJourney();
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
    if (placement === 'row' && selected !== null && expanded !== false && bellable(selected) && selected !== related && !this.busy)
      void this.prepare(view, selected).catch(() => {});

    const fresh = this.status && related !== undefined && freshRideProgress(this.status, Date.now());
    const shown = (index: number | undefined) =>
      index === undefined || !this.snapshot ? undefined : rideDisplayedOccurrence(this.snapshot, index);
    const next = fresh ? shown(this.status!.nextOccurrence) : undefined;
    const passed = fresh ? shown(this.status!.lastPassedOccurrence) : undefined;

    for (const li of stopList.querySelectorAll<HTMLElement>(':scope > .rd-li[data-occurrence]')) {
      const occurrence = Number(li.dataset.occurrence);
      const stop = stops.find(s => s.occurrence === occurrence);
      const row = li.querySelector<HTMLButtonElement>(':scope > .rd-stop');
      if (!stop || !row) continue;
      const on = occurrence === related;
      const key = preflightKey(view, occurrence, lang);
      const busy = this.starting === key;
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
      const problem = this.problem?.occurrence === occurrence && this.problem.key === key ? this.problemMarkup(this.problem) : '';
      // Row variant: the bell joins the row's actions, the caption and any problem follow them. List variant: the bell sits at the
      // row's right edge, and the caption and problem go under the row.
      const host = placement === 'row' ? actions : li;
      li.classList.toggle('rr-has-bell', placement === 'list' && !!bell);
      this.place(li, '.rr-bell-slot', placement === 'row' ? actions : li, bell, 'rr-bell-slot');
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
      const base = row.dataset.rideBaseLabel ?? row.getAttribute('aria-label') ?? '';
      row.dataset.rideBaseLabel = base;
      const spoken = on ? tr(lang, '下車站，已開啟到站通知', 'get-off stop, alert on') : mark;
      const aria = spoken ? `${base}, ${spoken}` : base;
      if (row.getAttribute('aria-label') !== aria) row.setAttribute('aria-label', aria);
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
        if (select.name === 'service') this.chooseService(select.value);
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
  private problemMarkup(problem: Problem): string {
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
    if (action === 'bell') void this.bell(this.currentView, Number(button.dataset.occurrence));
    if (action === 'confirm') void this.confirm();
    if (action === 'settings' && this.problem?.reason) void this.bridge.openSettings({ reason: this.problem.reason }).catch(() => {});
    if (action === 'retry' && this.problem) void this.bell(this.currentView, this.problem.occurrence, true);
  }

  /** A bell tap: off turns the alert on here (moving it from another stop); on turns it off. */
  private async bell(view: RouteView, occurrence: number, retry = false) {
    if (!Number.isFinite(occurrence) || this.busy || this.starting) return;
    const related = this.destination(view.detail, view.direction);
    if (occurrence === related) {
      await this.end();
      return;
    }
    // The same ride, a stop it may move to: change the destination in place.
    if (related !== undefined && this.status && this.snapshot) {
      const index = rideSnapshotIndex(this.snapshot, occurrence);
      if (rideDestinationChangeAllowed(this.snapshot, index)) {
        await this.session.updateDestination(index);
        return;
      }
    }
    const lang = this.language;
    const key = preflightKey(view, occurrence, lang);
    this.starting = key;
    if (retry && this.problem) this.problem = { ...this.problem, checking: true };
    this.paintRoute();
    try {
      const plan = await this.prepare(view, occurrence, retry);
      const current = this.currentView;
      // The rider moved on while the stop data loaded: a later tap starts again.
      if (!current || preflightKey(current, occurrence, this.language) !== key) return;
      const outcome = reminderOutcome(plan, occurrence);
      if ('start' in outcome) {
        this.problem = undefined;
        await this.start(plan, outcome.start);
        return;
      }
      this.problem = { key, occurrence, plan, ...outcome.problem };
    } catch {
      this.problem = { key, occurrence, reason: 'start-failed' };
    } finally {
      if (this.starting === key) this.starting = undefined;
      this.paintRoute();
    }
  }

  /** The rider confirmed the draft shown under the stop (a location alert, older stop order, or a chosen service). */
  private async confirm() {
    const problem = this.problem;
    if (!problem?.plan || !problem.draft || this.busy) return;
    this.problem = undefined;
    await this.start(problem.plan, problem.draft, problem.selection ? problem.draft.stops.length - 1 : undefined);
  }

  /** The rider picked a service: its window snapshot becomes the draft. */
  private chooseService(pathId: string) {
    const problem = this.problem;
    if (!problem?.selection) return;
    const choice = problem.selection.choices.find(candidate => candidate.option.pathId === pathId);
    problem.selection.chosen = choice?.option.pathId;
    problem.draft = choice?.snapshot;
    this.paintRoute();
  }

  /** Start (or replace) the native session for `route`. `index` overrides the destination's snapshot index (a chosen service window). */
  private async start(plan: Preflight, route: RideRouteSnapshot, index?: number) {
    const lang = this.language;
    const key = preflightKey(plan.view, plan.occurrence, lang);
    const previous = this.status && active(this.status) ? this.status : undefined;
    const config = reminderSessionConfig({
      route,
      occurrence: plan.occurrence,
      index,
      detail: plan.view.detail,
      direction: plan.view.direction,
      context: plan.view.context,
      riderFix: this.host.riderFix(),
      now: Date.now(),
      sessionId: crypto.randomUUID(),
      language: lang,
      replaceSessionId: previous?.sessionId,
      alertVia: journeyAlert() === 'notification' ? 'notification' : undefined,
    });
    this.prepared = undefined;
    this.starting = key;
    this.paintRoute();
    try {
      const result = await this.session.start(config);
      if (result && 'reason' in result) this.problem = { key, occurrence: plan.occurrence, plan, reason: result.reason };
    } finally {
      if (this.starting === key) this.starting = undefined;
      this.dismissed = undefined;
      this.paint();
    }
  }

  /** End the journey (the bar's End or the filled bell); Undo restarts it for a few seconds. From the bar, focus moves to Undo. */
  private async end(fromBar = false) {
    if (await this.session.end()) {
      this.paint();
      if (fromBar) this.host.bar.querySelector<HTMLElement>('[data-focus-key="jb:undo"]')?.focus();
    }
  }

  private async undoEnd() {
    // The same route and stop, with no boarding clue and nothing to replace (End stopped it).
    const ran = await this.session.undoEnd(undo =>
      reminderSessionConfig({
        route: undo.route,
        occurrence: rideDisplayedOccurrence(undo.route, undo.destination),
        index: undo.destination,
        riderFix: null,
        now: Date.now(),
        sessionId: crypto.randomUUID(),
        language: this.language,
        alertVia: journeyAlert() === 'notification' ? 'notification' : undefined,
      }),
    );
    if (ran) this.paint();
  }

  /** One preflight per stop and language. A service-data failure is not kept, so Retry and a later tap check again. */
  private prepare(view: RouteView, occurrence: number, fresh = false): Promise<Preflight> {
    const key = preflightKey(view, occurrence, this.language);
    if (!fresh && this.prepared?.key === key) return this.prepared.plan;
    const plan = this.preflight(view, occurrence);
    const entry = { key, plan };
    this.prepared = entry;
    plan.then(
      result => {
        if (this.prepared === entry && result.verdict && 'reason' in result.verdict) this.prepared = undefined;
      },
      () => {
        if (this.prepared === entry) this.prepared = undefined;
      },
    );
    return plan;
  }

  private async preflight(view: RouteView, occurrence: number): Promise<Preflight> {
    let verdict: RideServiceResult | undefined;
    let loadedPatterns: Record<string, EncodedPattern> | undefined;
    const patternKey = reminderPatternKey(view.detail, view.direction);
    const needs = reminderNeeds(view.detail, view.direction, view.patterns, !!this.host.simulated);
    if (needs.orders || needs.road) {
      [verdict, loadedPatterns] = await Promise.all([
        needs.orders ? this.host.serviceOrders(view.detail, view.direction) : undefined,
        needs.road ? this.host.cityShapes(needs.road).then(bundle => bundle?.patterns) : undefined,
      ]);
    }
    const current = this.currentView;
    const patterns = current?.patterns?.[patternKey] ? current.patterns : view.patterns?.[patternKey] ? view.patterns : loadedPatterns;
    const plan = planReminder(view.detail, view.direction, occurrence, { verdict, patterns }, this.session.caps, this.language);
    const { result } = plan;
    if ((import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') && (plan.tracking !== 'available' || !('snapshot' in result))) {
      console.debug('[tpbus] ride reminder preflight', view.detail.routeId, view.direction, occurrence, {
        tracking: plan.tracking,
        selected: 'reason' in result ? result.reason : 'select' in result ? `select:${result.select.length}` : result.snapshot.mode,
        journey: plan.journey,
        service: verdict && ('reason' in verdict ? verdict.reason : verdict.evidence),
      });
    }
    return { view, occurrence, result, verdict };
  }
}

/** Every native build with the plugin offers the reminder; `connect` still requires the bridge's capabilities. */
export function nativeRideReminder(): RideReminderBridge | undefined {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('RideReminder')
    ? registerPlugin<RideReminderBridge>('RideReminder')
    : undefined;
}

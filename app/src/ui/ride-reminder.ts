import { Capacitor, registerPlugin } from '@capacitor/core';
import { formatTaipeiDate, tr, type Lang } from '../core/i18n';
import { freshJourneyProgress, inferredBoarding, journeyView } from '../core/journey';
import { journeyPlate, JourneyVehicleMatcher, restoredPlate, type SavedJourneyPlate } from '../core/journey-vehicle';
import type { Batch, SourceId } from '../core/prediction/types';
import {
  buildAdaptiveRideSnapshot,
  buildRideRoadSnapshot,
  getRideCapabilities,
  needsRideServiceOrder,
  rideDestinationChangeAllowed,
  rideDisplayedOccurrence,
  rideSnapshotForDestination,
  rideSnapshotIndex,
  rideStartsDirectly,
  validRideDestination,
  validRideDisplayedDestination,
  type RideDestinationResult,
  type RideOperationResult,
  type RideReason,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideServiceChoice,
  type RideServiceResult,
  type RideSessionConfig,
  type RideStatus,
} from '../core/ride-reminder';
import type { EncodedPattern, RoadBundle } from '../core/geometry/roadshapes';
import type { RouteDetail } from '../core/route-detail';
import type { Direction } from '../core/types';
import { esc } from './cards';
import { bellIcon, journeyBarMarkup } from './journey-bar';
import { journeyAlert, journeyBar, journeyBell, onJourneyVariantChange } from './journey-variants';
import { resolveRideServiceOrders } from './ride-service-orders';
import { serviceSelectionMarkup } from './ride-service-select';
import { SimulatedRideReminder } from '../core/ride-reminder-sim';

// Journey mode (#343, design review v2): a bell in the route list turns the get-off alert on and off, problems show inline under the
// stop, and a journey bar on every screen shows the ride with an End button. The native runtime owns the session; this module only
// presents its status and sends explicit operations. There is no dialog.

const active = (status: RideStatus | null) =>
  status !== null && ['acquiring', 'tracking', 'approaching', 'uncertain'].includes(status.state);

/** Progress the rider can trust right now (core/journey's 15-second rule). */
export const freshRideProgress = freshJourneyProgress;

const SETTINGS_REASONS: RideReason[] = ['permission-location', 'permission-precise', 'permission-notification', 'location-disabled'];
/** How long End can be undone. */
const UNDO_MS = 6000;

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

/** Something the rider must see or decide before the alert can start, shown under that stop's row. */
interface Problem {
  key: string;
  occurrence: number;
  plan?: Preflight;
  reason?: RideReason;
  /** A snapshot that can start once the rider confirms (a location alert, or stop order from older official data). */
  draft?: RideRouteSnapshot;
  /** Services to choose from before a draft exists. */
  selection?: { choices: RideServiceChoice[]; skipped: string[]; untracked: string[]; chosen?: string };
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
  simulated?: boolean;
}

/** The plate kept across a reload or relaunch of the app (core/journey-vehicle `restoredPlate`). */
const PLATE_KEY = 'tpbus.journeyPlate.v1';
/** How often the held time is written while the plate shows. */
const PLATE_HELD_WRITE_MS = 15_000;

function readSavedPlate(): unknown {
  try {
    const raw = localStorage.getItem(PLATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeSavedPlate(plate: SavedJourneyPlate | null) {
  try {
    if (plate) localStorage.setItem(PLATE_KEY, JSON.stringify(plate));
    else localStorage.removeItem(PLATE_KEY);
  } catch {
    /* storage unavailable: the plate is only lost on the next reload */
  }
}

export class RideReminderUi {
  private ready = false;
  private stopSequence = false;
  private proximity = false;
  private status: RideStatus | null = null;
  private snapshot: RideRouteSnapshot | undefined;
  private currentView: RouteView | undefined;
  private busy = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pendingOpen?: string;
  private reconciliations = Promise.resolve();
  /** The preflight of a stop, started when its bell shows so a tap starts at once (#343). */
  private prepared?: { key: string; plan: Promise<Preflight> };
  /** The stop whose bell is starting (preflight or native start). */
  private starting?: string;
  private problem?: Problem;
  /** After End: what Undo restarts, until when. */
  private undo?: { route: RideRouteSnapshot; destination: number; until: number };
  /** A final state (alerted, missed, failed) the rider closed. */
  private dismissed?: string;
  private barHeight = -1;
  private barSide = '';
  /** Which bus the rider is on (core/journey-vehicle), for the bar's plate. One per session: a destination change is the same bus. */
  private vehicleMatch?: { sessionId: string; matcher: JourneyVehicleMatcher };
  /** When the named plate's held time was last written (`holdPlate`). */
  private plateWrittenAt = 0;

  constructor(
    private readonly bridge: RideReminderBridge,
    private readonly host: JourneyHost,
  ) {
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
    const capabilities = await getRideCapabilities(this.bridge);
    if (!capabilities) return;
    this.stopSequence = capabilities.stopSequence === true;
    this.proximity = capabilities.proximity === true;
    this.ready = true;
    await this.bridge.addListener('statusChanged', status => {
      void this.receive(status);
    });
    await this.bridge.addListener('sessionOpened', () => {
      // The native event wakes the UI; the same one-shot slot serves both warm and cold launches.
      void this.reconcile();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void this.reconcile();
      else {
        clearTimeout(this.timer);
        this.holdPlate(Date.now(), true); // the last moment the app watched the bus
      }
    });
    addEventListener('pageshow', () => {
      void this.reconcile();
    });
    addEventListener('pagehide', () => this.holdPlate(Date.now(), true));
    await this.reconcile();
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
    return this.matches(detail, direction) && this.status && this.snapshot
      ? rideDisplayedOccurrence(this.snapshot, this.status.destinationOccurrence)
      : undefined;
  }

  private matches(detail: RouteDetail, direction: Direction): boolean {
    const route = this.snapshot;
    const stops = detail.directions[direction].stops;
    const first = route?.journey?.firstOccurrence ?? 0;
    return (
      active(this.status) &&
      route?.routeId === detail.routeId &&
      route.direction === direction &&
      (route.prefixBounded || route.journey ? first + route.stops.length <= stops.length : route.stops.length === stops.length) &&
      route.stops.every((stop, k) => stop.stopId === stops[k + first]?.stopId)
    );
  }

  private reconcile() {
    this.reconciliations = this.reconciliations.then(async () => {
      try {
        const opened = await this.bridge.getOpenedSession();
        if (opened?.sessionId) this.pendingOpen = opened.sessionId;
        do {
          const generation = ++this.generation;
          const status = await this.bridge.getStatus();
          if (generation === this.generation) await this.receive(status, generation);
          if (generation === this.generation) {
            // Only a current native read can resolve a tap. A delayed event may refer to a replaced session.
            const requested = this.pendingOpen;
            this.pendingOpen = undefined;
            if (requested && requested === status?.sessionId && requested === this.status?.sessionId) this.openJourney();
            break;
          }
        } while (this.pendingOpen);
      } catch {
        // Keep an unread tap for the next reconciliation. A transport error cannot cancel a native ride.
      }
    });
    return this.reconciliations;
  }

  private async receive(status: RideStatus | null, generation = ++this.generation) {
    const previous = this.status;
    let snapshot = previous?.sessionId === status?.sessionId ? this.snapshot : undefined;
    if (status?.sessionId && !snapshot) {
      try {
        const route = await this.bridge.getRouteSnapshot({ sessionId: status.sessionId });
        if (route?.version === 1) snapshot = route;
      } catch {
        /* Status remains useful before the snapshot is available. */
      }
    }
    if (generation !== this.generation) return;
    if (
      previous &&
      status?.sessionId === previous.sessionId &&
      (status.destinationRevision < previous.destinationRevision || (!active(previous) && active(status)))
    )
      return;
    this.status = status?.sessionId ? status : null;
    this.snapshot = snapshot;
    if (active(this.status)) this.undo = undefined;
    const ride = this.status;
    if (!ride || !active(ride) || ride.mode === 'proximity' || this.host.simulated) {
      // A ride that ended, or none: its plate is not kept. (No status at all yet is not an ending: a relaunch reads it first.)
      if (this.vehicleMatch || ride) writeSavedPlate(null);
      this.vehicleMatch = undefined;
    } else if (this.vehicleMatch?.sessionId !== ride.sessionId) {
      const matcher = new JourneyVehicleMatcher(ride.routeId, ride.direction);
      // The plate this ride had before the app reloaded or relaunched; another ride's is dropped.
      const saved = restoredPlate(readSavedPlate(), ride.sessionId, Date.now());
      if (saved) matcher.restore(saved.vehicle, saved.shown);
      else writeSavedPlate(null);
      this.vehicleMatch = { sessionId: ride.sessionId, matcher };
      this.plateWrittenAt = 0;
    }
    this.paint();
    this.host.changed();
  }

  private paint() {
    this.paintBar();
    this.paintRoute();
    clearTimeout(this.timer);
    if (document.hidden) return;
    const now = Date.now();
    const deadlines = [
      this.status && active(this.status) && freshRideProgress(this.status, now) ? this.status.lastFixAtMs! + 15_001 : undefined,
      this.undo?.until,
    ].filter((t): t is number => t !== undefined);
    if (deadlines.length) this.timer = setTimeout(() => this.paint(), Math.max(1, Math.min(...deadlines) - now));
  }

  /** The journey bar: the current ride on every screen, or the Undo after End. */
  private paintBar() {
    const bar = this.host.bar,
      lang = this.language,
      now = Date.now();
    if (this.undo && this.undo.until <= now) this.undo = undefined;
    const vehicle = this.vehicleMatch?.sessionId === this.status?.sessionId ? this.vehicleMatch?.matcher.vehicle : null;
    if (vehicle && !document.hidden) this.holdPlate(now);
    const view =
      this.status?.sessionId === this.dismissed
        ? null
        : journeyView(this.status, this.snapshot, now, lang, vehicle ? journeyPlate(vehicle) : undefined);
    const markup = this.undo
      ? `<p class="jb-undo-text" role="status">${tr(lang, '已關閉到站通知', 'Alert turned off')}</p><button type="button" class="jb-undo" data-journey="undo" data-focus-key="jb:undo">${tr(lang, '復原', 'Undo')}</button>`
      : view
        ? journeyBarMarkup(view, lang)
        : '';
    bar.classList.toggle('is-undo', !!this.undo);
    bar.classList.toggle('is-final', !!view && !view.active && !this.undo);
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
    this.vehicleMatch?.matcher.rider(fix);
  }

  /** The city whose live bus feed the plate needs polled now: while the rider rides and no bus is named yet; otherwise null. */
  vehicleFeed(now = Date.now()): SourceId | null {
    const match = this.vehicleMatch;
    if (!match || !match.matcher.wantsReports(now)) return null;
    const source = match.matcher.routeId.split(':', 1)[0];
    return source === 'tpe' || source === 'ntpc' ? source : null;
  }

  /** One poll of a city's live bus feed (the plate's own poll, or the map's when buses are on). */
  vehicleReports(batch: Batch) {
    const match = this.vehicleMatch;
    if (!match?.matcher.batch(batch)) return;
    if (match.matcher.vehicle) this.holdPlate(Date.now(), true);
    else writeSavedPlate(null); // dropped: the rider got off, or it was the wrong bus
    this.paintBar();
  }

  /**
   * Keep the named plate for a reload or relaunch of the app, stamped with when the app last held it while running (core/journey-vehicle
   * `restoredPlate` decides from that gap whether it shows again at once). Written at most every PLATE_HELD_WRITE_MS unless `force`.
   */
  private holdPlate(now: number, force = false) {
    const match = this.vehicleMatch,
      vehicle = match?.matcher.vehicle;
    if (!match || !vehicle || (!force && now - this.plateWrittenAt < PLATE_HELD_WRITE_MS)) return;
    this.plateWrittenAt = now;
    writeSavedPlate({ sessionId: match.sessionId, vehicle, heldAt: now });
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
    const status = this.status,
      snapshot = this.snapshot;
    if (!status || !snapshot) return;
    this.host.openJourney(status.routeId, status.direction, rideDisplayedOccurrence(snapshot, status.destinationOccurrence));
  }

  private paintRoute() {
    if (!this.ready || !this.currentView) return;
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
        await this.operate(() =>
          this.bridge.updateDestination({
            sessionId: this.status!.sessionId,
            destinationRevision: this.status!.destinationRevision,
            occurrence: index,
          }),
        );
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
      const result = plan.result;
      if (rideStartsDirectly(result, occurrence, false, plan.verdict)) {
        this.problem = undefined;
        await this.start(plan, result.snapshot);
        return;
      }
      const outcome: RideDestinationResult = plan.result;
      const problem: Problem = {
        key,
        occurrence,
        plan,
        reason: 'reason' in outcome ? outcome.reason : undefined,
        draft: 'snapshot' in outcome && validRideDisplayedDestination(outcome.snapshot, occurrence) ? outcome.snapshot : undefined,
        selection: 'select' in outcome ? { choices: outcome.select, skipped: outcome.skipped, untracked: outcome.untracked } : undefined,
      };
      if (!problem.reason && !problem.draft && !problem.selection) problem.reason = 'invalid-destination';
      this.problem = problem;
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
    const destination = index ?? rideSnapshotIndex(route, plan.occurrence);
    const previous = this.status && active(this.status) ? this.status : undefined;
    // The rider's clue: standing at the stop the route was opened from means the ride starts there.
    const context = plan.view.context;
    const contextStop =
      context == null ? undefined : plan.view.detail.directions[plan.view.direction].stops.find(s => s.occurrence === context);
    const boardingShown = inferredBoarding(
      contextStop?.location ? { occurrence: context!, lat: contextStop.location.lat, lon: contextStop.location.lon } : null,
      plan.occurrence,
      this.host.riderFix(),
      Date.now(),
    );
    const boarding = boardingShown === undefined || route.mode === 'proximity' ? undefined : rideSnapshotIndex(route, boardingShown);
    const config: RideSessionConfig = {
      sessionId: crypto.randomUUID(),
      route,
      destinationOccurrence: destination,
      expiresAtMs: Date.now() + 3 * 60 * 60_000,
      language: lang,
      ...(boarding !== undefined && boarding >= 0 && validRideDestination(route, destination, boarding)
        ? { boardingOccurrence: boarding }
        : {}),
      ...(previous ? { replaceSessionId: previous.sessionId } : {}),
      ...(journeyAlert() === 'notification' ? { alertVia: 'notification' as const } : {}),
    };
    this.prepared = undefined;
    this.starting = key;
    this.paintRoute();
    try {
      const result = await this.operate(() => this.bridge.start(config));
      if (result && 'reason' in result) this.problem = { key, occurrence: plan.occurrence, plan, reason: result.reason };
    } finally {
      if (this.starting === key) this.starting = undefined;
      this.dismissed = undefined;
      this.paint();
    }
  }

  /** Run one native operation and take its status; returns the result so a failure can be shown where it was asked. */
  private async operate(run: () => Promise<RideOperationResult>): Promise<RideOperationResult | undefined> {
    this.busy = true;
    let result: RideOperationResult;
    try {
      result = await run();
    } catch {
      result = { reason: 'start-failed' };
    } finally {
      this.busy = false;
    }
    if ('status' in result) await this.receive(result.status);
    return result;
  }

  /** End the journey (the bar's End or the filled bell); Undo restarts it for a few seconds. From the bar, focus moves to Undo. */
  private async end(fromBar = false) {
    const status = this.status,
      route = this.snapshot;
    if (!status || !active(status) || this.busy) return;
    const result = await this.operate(() => this.bridge.stop({ sessionId: status.sessionId }));
    if (result && 'status' in result && route) {
      this.undo = { route, destination: status.destinationOccurrence, until: Date.now() + UNDO_MS };
      this.paint();
      if (fromBar) this.host.bar.querySelector<HTMLElement>('[data-focus-key="jb:undo"]')?.focus();
    }
  }

  private async undoEnd() {
    const undo = this.undo;
    if (!undo || this.busy) return;
    this.undo = undefined;
    await this.operate(() =>
      this.bridge.start({
        sessionId: crypto.randomUUID(),
        route: undo.route,
        destinationOccurrence: undo.destination,
        expiresAtMs: Date.now() + 3 * 60 * 60_000,
        language: this.language,
        ...(journeyAlert() === 'notification' ? { alertVia: 'notification' as const } : {}),
      }),
    );
    this.paint();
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
    const patternKey = `${view.detail.routeId}:${view.direction}`;
    const source = view.detail.routeId.split(':')[0];
    const needsOrders = !this.host.simulated && needsRideServiceOrder(view.detail) && !view.detail.directions[view.direction].duplicateSeq;
    const needsRoad = !this.host.simulated && !view.patterns?.[patternKey] && (source === 'tpe' || source === 'ntpc');
    if (needsOrders || needsRoad) {
      [verdict, loadedPatterns] = await Promise.all([
        needsOrders ? resolveRideServiceOrders(view.detail, view.direction) : undefined,
        needsRoad ? this.host.cityShapes(source).then(bundle => bundle?.patterns) : undefined,
      ]);
    }
    const current = this.currentView;
    const patterns = current?.patterns?.[patternKey] ? current.patterns : view.patterns?.[patternKey] ? view.patterns : loadedPatterns;
    const tracking = buildAdaptiveRideSnapshot(view.detail, view.direction, patterns, this.language, {
      stopSequence: this.stopSequence,
      verdict,
    });
    // The full displayed road: journey windows slice it and the location alert checks earlier passes against it.
    const road =
      'reason' in tracking || !validRideDestination(tracking.snapshot, occurrence)
        ? buildRideRoadSnapshot(view.detail, view.direction, patterns, this.language)
        : undefined;
    let journey: string | undefined;
    const result = rideSnapshotForDestination(view.detail, view.direction, occurrence, tracking, {
      verdict,
      proximity: this.proximity,
      displayedRoad: road && 'snapshot' in road ? road.snapshot : undefined,
      stopSequence: this.stopSequence,
      language: this.language,
      onJourney: resolved => (journey = resolved.kind === 'blocked' ? `blocked:${resolved.detail}` : resolved.kind),
    });
    if ((import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') && ('reason' in tracking || !('snapshot' in result))) {
      console.debug('[tpbus] ride reminder preflight', view.detail.routeId, view.direction, occurrence, {
        tracking: 'reason' in tracking ? tracking.reason : 'available',
        selected: 'reason' in result ? result.reason : 'select' in result ? `select:${result.select.length}` : result.snapshot.mode,
        journey,
        service: verdict && ('reason' in verdict ? verdict.reason : verdict.evidence),
      });
    }
    return { view, occurrence, result, verdict };
  }
}

/** Every native build with the plugin offers the reminder; `connect` still requires the bridge's capabilities (#343). */
export function nativeRideReminder(): RideReminderBridge | undefined {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('RideReminder')
    ? registerPlugin<RideReminderBridge>('RideReminder')
    : undefined;
}

/**
 * Browser integration tests can supply a simulated bridge in Vite's development server: their own (`__tpbusRideReminderFixture`), or with
 * `?ridesim` the simulated runtime on the reference matcher, exposed as `__tpbusRideSim` so a flow can feed it fixes (#390).
 */
export function fixtureRideReminder(): RideReminderBridge | undefined {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(location.search);
  if (!params.has('fixture')) return;
  const page = window as Window & { __tpbusRideReminderFixture?: RideReminderBridge; __tpbusRideSim?: SimulatedRideReminder };
  if (params.has('ridesim')) return (page.__tpbusRideSim ??= new SimulatedRideReminder());
  return page.__tpbusRideReminderFixture;
}

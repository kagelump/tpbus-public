// features/trip/alert: a started trip sets the app's own get-off alert for its bus rides (services/journey), so it reaches a locked
// phone. It is set once the rider is at the boarding stop (or already on board) with the app open: neither phone takes a start from a
// hidden app. The trip owns that session: the journey bar stays away, the trip says whether an alert will come, ending the trip or getting
// off ends it, and the alert's count of the stops is the trip's. A train has none: there is no position underground. No DOM.
//
// Nothing is asked twice: a refused permission, or an alert the rider turned off, stays so until "Turn on".
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import { freshJourneyProgress, reminderActive } from '../../core/journey';
import type { StopPlan } from '../../core/journey-controller';
import {
  rideDisplayedOccurrence,
  rideSnapshotIndex,
  validRideDisplayedDestination,
  type RideReason,
  type RideRouteSnapshot,
} from '../../core/ride-reminder';
import { buildRouteDetail, type RouteDetail } from '../../core/route-detail';
import type { StaticIndex } from '../../core/types';
import type { TransitNetwork } from '../../core/planner/network';
import type { RideLeg } from '../../core/planner/router';
import { currentBus, noStopsIn, stopsLeft, TRIP, tripBoarded, type TripState } from '../../core/trip/trip';
import type { Presence } from '../../ports';
import type { JourneyRuntime } from '../../services/journey';
import type { TripController } from './controller';
import type { TripAlertView } from './model';

export interface TripAlertDeps {
  /** The get-off alert's runtime; undefined where there is none (the browser). */
  journey(): JourneyRuntime | undefined;
  trip(): TripState | null;
  network(): TransitNetwork;
  detail(routeId: string): RouteDetail | null;
  /** The app is on screen. */
  visible(): boolean;
  now(): number;
  /** The words or the count changed: the trip shows itself again. */
  changed(): void;
}

/** The key of a trip's start in the journey: no stop of a route view has it. */
const KEY = 'trip';
/** While waiting, the alert follows the trip to another bus of the same ride at most this often. */
export const MOVE_MS = 60_000;
/** A start that failed for no lasting reason is tried again this much later, this many times. */
export const RETRY_MS = 20_000;
const RETRIES = 3;
/** On board once this far past the boarding stop: a rider waiting a little beyond its pole has "passed" it (as the phones' own cards). */
const BOARDED_M = 60;

type Phase = 'idle' | 'starting' | 'on' | 'done' | 'refused' | 'none' | 'off' | 'lost';
/** The alert of one ride: from a stop to a stop, on whichever route the trip takes there. */
interface Held {
  ride: string;
  route: string;
  phase: Phase;
  sessionId?: string;
  /** The journey has shown that session: a read of the phone that began before the start may still hold the one before it. */
  shown?: boolean;
  /** The get-off stop. */
  to: { lat: number; lon: number };
  at: number;
  failures: number;
}

const rideOf = (l: RideLeg) => `${l.from.locationId}>${l.to.locationId}`;
const routeOf = (l: RideLeg) => `${l.routeId}:${l.direction}:${l.alighting}`;
const REFUSALS: readonly RideReason[] = ['permission-notification', 'permission-location', 'permission-precise', 'location-disabled'];
/** Lasting: this stop on this route can have no alert. */
const NEVER: readonly RideReason[] = ['unsupported-snapshot', 'invalid-destination', 'destination-passed'];

/** What a trip starts with: followed stop by stop, else by GPS. Unlike the bell it asks nothing, so a choice between services gives none. */
export function tripAlertRoute(plan: StopPlan): RideRouteSnapshot | null {
  const r = plan.result;
  return 'snapshot' in r && validRideDisplayedDestination(r.snapshot, plan.occurrence) ? r.snapshot : null;
}

export class TripAlert {
  private held: Held | null = null;
  private run = 0;
  /** Why the phone would not set one, for the rest of the trip or until "Turn on". */
  private refusal: RideReason | undefined;
  /** "Turn on" went to Settings: try again once the app is back. */
  private asked = false;
  private unsub: (() => void) | undefined;
  private seen = '';
  /** The alert of a ride the trip thinks is over: kept while the rider is not at its stop (a crawling bus can look like a walk). */
  private trail: { id: string; to: { lat: number; lon: number } } | undefined;

  constructor(private readonly d: TripAlertDeps) {}

  /** The trip changed, the app came back, or time passed. */
  sync(): void {
    const journey = this.d.journey();
    const s = this.d.trip();
    if (!s) this.refusal = undefined;
    const leg = s && currentBus(s);
    const at = s && leg?.kind === 'bus' && (s.stage === 'wait' || s.stage === 'ride' || s.stage === 'getOff') ? leg : null;
    if (this.held && (!at || this.held.ride !== rideOf(at))) this.release();
    const { trail } = this;
    if (
      trail &&
      journey &&
      (!s || s.stage === 'arrived' || (s.last && distM(s.last.lat, s.last.lon, trail.to.lat, trail.to.lon) <= TRIP.getOffM))
    ) {
      this.trail = undefined;
      void this.stop(journey, trail.id);
    }
    if (!journey?.session.ready || !at || !s) return;
    this.unsub ??= journey.state.subscribe(() => this.follows());
    if (!this.held) {
      const phase = this.refusal ? 'refused' : 'idle';
      this.held = { ride: rideOf(at), route: '', phase, to: { lat: at.to.lat, lon: at.to.lon }, at: -Infinity, failures: 0 };
      if (this.refusal) queueMicrotask(() => this.tell()); // the trip is being shown now
    }
    const h = this.held;
    if (!this.d.visible() || h.phase === 'starting' || h.phase === 'done' || h.phase === 'off' || h.phase === 'refused') return;
    const since = this.d.now() - h.at;
    if (h.phase === 'idle') {
      // One stop to go: too late to begin.
      if (s.stage !== 'getOff' && since >= (h.failures ? RETRY_MS : 0)) void this.start(journey, h, at);
      return;
    }
    // The trip took another bus of the ride: at once when the rider is known to be on it.
    if (
      h.route !== routeOf(at) &&
      (s.stage === 'wait' ? since >= MOVE_MS : s.stage === 'ride' && s.onBus?.routeId != null && since >= RETRY_MS)
    )
      void this.start(journey, h, at);
  }

  /** The app is on screen again. */
  resumed(): void {
    if (this.asked) {
      this.asked = false;
      this.refusal = undefined;
      if (this.held?.phase === 'refused') this.again(this.held);
    }
    this.sync();
  }

  /** "Turn on": set it again, or open the settings that refuse it. */
  turnOn(): void {
    const h = this.held;
    if (h?.phase === 'refused' && this.refusal) {
      this.asked = true;
      this.d.journey()?.openSettings(this.refusal);
    } else if (h?.phase === 'off') {
      this.again(h);
      this.sync();
    }
  }

  /** The alert is the trip's: a tap on its notification belongs to the trip. */
  get owns(): boolean {
    return !!(this.held?.sessionId ?? this.trail);
  }

  private again(h: Held): void {
    h.phase = 'idle';
    h.failures = 0;
    h.at = -Infinity;
  }

  private async start(journey: JourneyRuntime, h: Held, leg: RideLeg): Promise<void> {
    const run = ++this.run;
    const was = h.sessionId,
      route0 = h.route;
    h.phase = 'starting';
    h.route = routeOf(leg);
    h.at = this.d.now();
    /** The ride's earlier alert, for the bus it was set on, still runs. */
    const kept = () => {
      if (!was || !this.active(journey, was)) return false;
      h.phase = 'on';
      h.route = route0;
      return true;
    };
    await null; // the trip is being shown now
    if (run !== this.run) return;
    const detail = this.d.detail(leg.routeId);
    if (detail?.directions[leg.direction].stops[leg.alighting]?.locationId !== leg.to.locationId) return this.nothing(journey, h, 'none');
    let plan: StopPlan;
    try {
      plan = await journey.prepare({ detail, direction: leg.direction, context: leg.boarding }, leg.alighting);
    } catch {
      if (run === this.run && !kept()) this.failed(h);
      return;
    }
    if (run !== this.run) return;
    const route = tripAlertRoute(plan);
    if (!route) return this.nothing(journey, h, 'none');
    // Hidden meanwhile, or another start or stop is on its way: at the next chance.
    if (!this.d.visible() || journey.state.get().busy) {
      if (!kept()) h.phase = 'idle';
      h.at = -Infinity;
      return;
    }
    const [refused] = (await Promise.all(
      journey.dispatch({ type: 'tripStart', plan: { ...plan, key: KEY, context: leg.boarding }, route }),
    )) as [{ reason: RideReason } | undefined];
    const reason = refused?.reason,
      { owned } = journey.state.get();
    if (run !== this.run) {
      // The trip ended, or the rider got off, while it started.
      if (!reason && owned !== was) await this.stop(journey, owned);
      return;
    }
    if (!reason) {
      h.sessionId = owned;
      h.shown = false;
      h.failures = 0;
      h.phase = 'on';
      this.trail = undefined; // replaced
      return this.follows();
    }
    if (REFUSALS.includes(reason)) {
      this.refusal = reason;
      return this.nothing(journey, h, 'refused');
    }
    if (NEVER.includes(reason)) return this.nothing(journey, h, 'none');
    if (!kept()) this.failed(h);
  }

  private failed(h: Held): void {
    h.phase = ++h.failures < RETRIES ? 'idle' : 'lost';
    this.tell();
  }

  /** No alert for this bus: nor the one of the bus before it. */
  private nothing(journey: JourneyRuntime, h: Held, phase: Phase): void {
    const id = h.sessionId;
    h.sessionId = undefined;
    h.phase = phase;
    if (id) void this.stop(journey, id);
    this.tell();
  }

  private active(journey: JourneyRuntime, id: string): boolean {
    const r = journey.state.get().reminder;
    return r?.sessionId === id && reminderActive(r.status);
  }

  /** The journey changed: what became of the trip's alert, and where the bus is. */
  private follows(): void {
    const h = this.held,
      journey = this.d.journey();
    if (!h?.sessionId || !journey || h.phase === 'starting') return;
    const r = journey.state.get().reminder;
    const status = r?.status;
    if (r?.sessionId === h.sessionId) h.shown = true;
    if (!h.shown) return this.tell();
    if (r?.sessionId !== h.sessionId) {
      // Another alert took its place (the rider's own, on a route page), or the phone lost it.
      this.drop(journey, h, r ? 'off' : 'lost');
    } else if (r.snapshot && rideDisplayedOccurrence(r.snapshot, r.status.destinationOccurrence) !== Number(h.route.split(':').at(-1))) {
      this.drop(journey, h, 'off'); // moved to another stop on the route page: the rider's own now
    } else if (status?.state === 'alerted') h.phase = 'done';
    else if (status?.state === 'cancelled') this.drop(journey, h, 'off');
    else if (!this.active(journey, h.sessionId)) {
      // Still the trip's, so no bar comes up for it; the phone's own notice stays, for a rider who has not looked yet.
      const refused = !!status?.reason && REFUSALS.includes(status.reason);
      if (refused) this.refusal = status!.reason;
      h.sessionId = undefined;
      h.phase = refused ? 'refused' : 'lost';
    }
    this.tell();
  }

  private drop(journey: JourneyRuntime, h: Held, phase: Phase): void {
    h.sessionId = undefined;
    h.phase = phase;
    void journey.dispatch({ type: 'own' });
  }

  /** Show the trip again when what it says of the alert, or the count, is new. */
  private tell(): void {
    const status = this.owns ? this.d.journey()?.state.get().reminder?.status : undefined;
    const now = `${this.held?.ride}:${this.held?.phase}:${this.refusal}:${status?.lastPassedOccurrence}:${status?.state}:${status?.confidence}`;
    if (now === this.seen) return;
    this.seen = now;
    this.d.changed();
  }

  /** The ride is over, or the trip: `sync` ends its alert once the rider is at the stop, or at the trip's end. */
  private release(): void {
    this.run++;
    const h = this.held;
    this.held = null;
    this.asked = false;
    if (h?.sessionId) this.trail = { id: h.sessionId, to: h.to };
  }

  /** End a session of the trip's, with no Undo and no card. */
  private async stop(journey: JourneyRuntime, id: string | undefined): Promise<void> {
    if (!id) return;
    if (this.active(journey, id)) {
      await Promise.all(journey.dispatch({ type: 'end' }));
      journey.session.expireUndo(Infinity);
    }
    const { reminder, owned } = journey.state.get();
    // Still running: the phone did not end it. Its bar comes back, to end it there.
    if (reminder?.sessionId === id && !reminderActive(reminder.status)) void journey.dispatch({ type: 'dismiss' });
    if (owned === id) void journey.dispatch({ type: 'own' });
  }

  /** The displayed occurrence of the stop the alert has the bus past, while it is sure of it and the rider has left the boarding stop. */
  private place(s: TripState): { passed: number | null; alerted: boolean } | null {
    const h = this.held,
      leg = currentBus(s);
    const r = h?.sessionId ? this.d.journey()?.state.get().reminder : null;
    if (!h || h.phase === 'starting' || !r?.snapshot || r.sessionId !== h.sessionId || leg?.kind !== 'bus') return null;
    if (h.ride !== rideOf(leg) || h.route !== routeOf(leg) || !(s.stage === 'wait' || s.stage === 'ride' || s.stage === 'getOff'))
      return null;
    const { status, snapshot } = r;
    const alerted = status.state === 'alerted';
    let passed: number | null = null;
    if (freshJourneyProgress(status, this.d.now()) && status.lastPassedOccurrence !== undefined) {
      passed = rideDisplayedOccurrence(snapshot, status.lastPassedOccurrence);
      if (passed < leg.boarding || (passed === leg.boarding && beyond(snapshot, status, leg.boarding) <= BOARDED_M)) passed = null;
    }
    return { passed, alerted };
  }

  /** The alert's place on the route is the trip's: one count on every screen, and on board once it moves off. */
  follow(s: TripState): TripState {
    const at = this.place(s),
      leg = currentBus(s);
    if (!at || !leg || (at.passed === null && !at.alerted)) return s;
    const { routeId, direction, boarding, alighting } = leg;
    let n = s.onBus?.routeId == null ? tripBoarded(s, { routeId, direction, boarding, alighting, vehicle: null }) : s;
    if (at.passed !== null) {
      n = { ...n, reached: Math.min(alighting, at.passed) };
      const left = stopsLeft(n, noStopsIn(this.d.network()));
      if (left !== null) n = { ...n, stage: left <= 1 ? 'getOff' : 'ride' };
    }
    return at.alerted ? { ...n, stage: 'getOff' } : n;
  }

  /** The stops left by the alert's own count, or null while it is not sure. */
  stops(s: TripState): number | null {
    return (this.place(s)?.passed ?? null) === null ? null : stopsLeft(s, noStopsIn(this.d.network()));
  }

  /** What the trip says of its alert now, or nothing while it is being set. */
  view(s: TripState, lang: Lang): TripAlertView | null {
    if (!(s.stage === 'wait' || s.stage === 'ride' || s.stage === 'getOff')) return null;
    const leg = currentBus(s);
    if (!leg) return null;
    if (leg.kind === 'rail')
      return { on: false, text: tr(lang, '捷運上不會通知，請留意站名', 'No alert on the MRT. Watch the station names.') };
    if (!this.d.journey()?.session.ready)
      return { on: false, text: tr(lang, '未開啟通知，不會提醒', 'Notifications are off, so no alert') };
    const h = this.held;
    if (!h || h.ride !== rideOf(leg)) return null;
    switch (h.phase) {
      case 'on':
        return { on: true, text: tr(lang, '快到站時會通知您', 'We’ll alert you before your stop') };
      case 'done':
        return { on: true, text: '' };
      case 'refused':
        return { on: false, text: refusalText(this.refusal, lang), action: true };
      case 'none':
        return { on: false, text: tr(lang, '這班車無法通知，請留意站名', 'No alert on this bus. Watch the stop names.') };
      case 'off':
        return { on: false, text: tr(lang, '已關閉下車提醒', 'Alert turned off'), action: true };
      case 'lost':
        return { on: false, text: tr(lang, '通知已中斷，請留意站名', 'The alert stopped. Watch the stop names.') };
      default:
        // Moving to another bus of the ride: the one before still stands.
        return h.sessionId ? { on: true, text: tr(lang, '快到站時會通知您', 'We’ll alert you before your stop') } : null;
    }
  }
}

function refusalText(reason: RideReason | undefined, lang: Lang): string {
  if (reason === 'permission-precise') return tr(lang, '未開啟精確位置，不會提醒', 'Precise location is off, so no alert');
  if (reason === 'permission-location' || reason === 'location-disabled')
    return tr(lang, '未開啟定位，不會提醒', 'Location is off, so no alert');
  return tr(lang, '未開啟通知，不會提醒', 'Notifications are off, so no alert');
}

/** Metres the bus is past displayed stop `occurrence`, where the route has distances; else 0. */
function beyond(
  route: RideRouteSnapshot,
  status: { destinationOccurrence: number; remainingDistanceM?: number },
  occurrence: number,
): number {
  const end = route.stops[status.destinationOccurrence]?.distanceM,
    from = route.stops[rideSnapshotIndex(route, occurrence)]?.distanceM;
  if (end === undefined || from === undefined || status.remainingDistanceM === undefined) return 0;
  return end - status.remainingDistanceM - from;
}

/** Join the trip and its alert: each change of the trip, and each return to the app, lets the alert follow. */
export function wireTripAlert(
  trip: TripController,
  d: { journey(): JourneyRuntime | undefined; network(): TransitNetwork; index(): StaticIndex; presence: Presence },
): TripAlert {
  const alert = new TripAlert({
    ...d,
    trip: () => trip.trip,
    detail: id => buildRouteDetail(d.index(), id, trip.lang),
    visible: () => !d.presence.hidden(),
    now: () => Date.now(),
    changed: () => trip.alertChanged(),
  });
  trip.alert = alert;
  trip.view.subscribe(() => alert.sync());
  d.presence.subscribe(e => {
    if (e === 'visible') alert.resumed();
  });
  return alert;
}

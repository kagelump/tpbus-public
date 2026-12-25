// features/trip/alert: a started trip sets the app's own get-off alert for its bus rides (services/journey), so it reaches a locked
// phone. It is set once the rider is at the boarding stop (or already on board) with the app open: neither phone takes a start from a
// hidden app. The trip owns that session: the journey bar stays away, the trip says whether an alert will come, ending the trip or getting
// off ends it, and the alert's count of the stops is the trip's. A train has none: there is no position underground. No DOM.
//
// Nothing is asked twice: a refused permission, or an alert the rider turned off, stays so until "Turn on". And the phone's own question
// never comes unasked: until an alert has been set once on this phone, the trip asks first, from its start, and sets none before the tap.
import { distM } from '../../core/geo';
import { tr, type Lang } from '../../core/i18n';
import { gpsOn, minutes } from '../../core/journey';
import { FINAL_CARD_MS, type JourneyReminder, type StopPlan } from '../../core/journey-controller';
import type { RideReason, RideRouteSnapshot } from '../../core/ride-reminder';
import { buildRouteDetail, type RouteDetail } from '../../core/route-detail';
import type { StaticIndex } from '../../core/types';
import type { TransitNetwork } from '../../core/planner/network';
import type { RideLeg } from '../../core/planner/router';
import { currentBus, maybePast, noStopsIn, patternOf, stopsLeft, TRIP, tripBoarded, type TripState } from '../../core/trip/trip';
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

/** While waiting, the alert follows the trip to another bus of the same ride at most this often. */
export const MOVE_MS = 60_000;
/** A ride with no alert is tried again (stop data that did not load): soon for the first times, then less often. */
export const RETRY_MS = 20_000;
export const RETRY_SLOW_MS = 60_000;
const QUICK_RETRIES = 3;
/** On board once this far past the boarding stop: a rider waiting a little beyond its pole has "passed" it (as the phones' own cards). */
const BOARDED_M = 60;
/** Seconds at a bus's speed that make a ride. */
const DRIVEN_S = 10;
/** How often a session of the trip's is asked to end before its journey bar comes back, to end it there. */
const END_TRIES = 3;

type Phase = 'idle' | 'starting' | 'on' | 'done' | 'refused' | 'none' | 'off' | 'lost';
/** The alert of one ride: from a stop to a stop, on whichever route the trip takes there. */
interface Held {
  ride: string;
  /** The bus it is set on, and that bus's occurrence of the get-off stop. */
  route: string;
  alighting: number;
  phase: Phase;
  sessionId?: string;
  /** The journey has shown that session: a read of the phone that began before the start may still hold the one before it. */
  shown?: boolean;
  /** The get-off stop. */
  to: { lat: number; lon: number };
  at: number;
  failures: number;
  /** The phone said that this stop can have none. */
  never?: true;
  /** "Turn on" was tapped: what it said, until there is an answer. */
  said?: Phase;
  why?: RideReason;
  /** The alert has seen the rider go at a bus's speed, not a walk along the road (`from`: where it last measured, metres and time). */
  driven?: true;
  from?: { m: number; at: number };
}

const rideOf = (l: RideLeg) => `${l.from.locationId}>${l.to.locationId}`;
const routeOf = (l: RideLeg) => `${l.routeId}:${l.direction}:${l.alighting}`;
const REFUSALS: readonly RideReason[] = ['permission-notification', 'permission-location', 'permission-precise', 'location-disabled'];
/** Lasting: this stop on this route can have no alert. */
const NEVER: readonly RideReason[] = ['unsupported-snapshot', 'invalid-destination', 'destination-passed'];
const onRide = (s: TripState) => s.stage === 'wait' || s.stage === 'ride' || s.stage === 'getOff';

/** What a trip starts with: followed stop by stop, else by GPS. Unlike the bell it asks nothing, so a choice between services gives none. */
export function tripAlertRoute(plan: StopPlan): RideRouteSnapshot | null {
  const r = plan.result;
  return 'snapshot' in r ? r.snapshot : null;
}

export class TripAlert {
  private held: Held | null = null;
  private run = 0;
  /** Why the phone would not set one, for the rest of the trip or until "Turn on". */
  private refusal: RideReason | undefined;
  /** The rider tapped "Turn on" where the trip asked first: the phone may ask now, for the rest of the trip. */
  private agreed = false;
  /** "Turn on" went to Settings: try again once the app is back. */
  private asked = false;
  private unsub: (() => void) | undefined;
  private seen = '';
  /** The session whose word that the stop is passed the trip has taken: once, as the trip knows better after that. */
  private pastOf: string | undefined;
  /** The alert that ran when the trip started ('': none), which the trip's replaces. One the rider sets after that is not touched. */
  private before: string | undefined;
  /** The alert of a ride the trip thinks is over: kept while the rider is not at its stop (a crawling bus can look like a walk). */
  private trail: { id: string; shown: boolean; alighting: number; to: { lat: number; lon: number } } | undefined;
  /** Sessions of the trip's to end, with how often it was tried: the phone may be busy, or not have told the page of one yet. */
  private readonly ending = new Map<string, number>();

  constructor(private readonly d: TripAlertDeps) {}

  /** The trip changed, the app came back, or time passed. */
  sync(): void {
    const journey = this.d.journey();
    const s = this.d.trip();
    const leg = s && currentBus(s);
    const at = leg?.kind === 'bus' && onRide(s!) ? leg : null;
    if (this.held && (!at || this.held.ride !== rideOf(at))) this.release();
    if (!s) {
      this.refusal = this.before = undefined;
      this.agreed = false;
    }
    if (!journey?.session.ready) return;
    if (s) this.before ??= this.running(journey) ?? '';
    const { trail } = this;
    if (trail && (!s || s.stage === 'arrived' || (s.last && distM(s.last.lat, s.last.lon, trail.to.lat, trail.to.lon) <= TRIP.getOffM))) {
      this.trail = undefined;
      this.end(journey, trail.id);
    }
    if (!at || !s) return;
    this.unsub ??= journey.state.subscribe(() => this.journeyChanged());
    if (!this.held) {
      const phase = this.refusal ? 'refused' : 'idle';
      this.held = { ride: rideOf(at), route: '', alighting: -1, phase, to: { lat: at.to.lat, lon: at.to.lon }, at: -Infinity, failures: 0 };
      queueMicrotask(() => this.tell()); // the trip is being shown now
    }
    const h = this.held;
    if (!this.d.visible() || h.phase === 'starting' || h.phase === 'done' || h.phase === 'off' || h.phase === 'refused') return;
    const since = this.d.now() - h.at;
    const retry = h.failures < QUICK_RETRIES ? RETRY_MS : RETRY_SLOW_MS;
    const other = h.route !== routeOf(at);
    if (h.phase === 'on' || h.phase === 'lost') {
      // The trip took another bus of the ride: at once when the rider is known to be on it.
      if (other && (s.stage === 'wait' ? since >= MOVE_MS : s.stage === 'ride' && s.onBus?.routeId != null && since >= retry))
        void this.start(journey, h, at);
      return;
    }
    if (this.asks()) return;
    // One stop to go: too late to begin.
    if (s.stage === 'getOff' || (h.never && !other)) return;
    if (h.phase === 'idle' || since >= retry) void this.start(journey, h, at);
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
    const asked = this.asks() && !this.refusal;
    this.agreed = true;
    if (asked) {
      this.sync();
      return this.tell();
    }
    if (h?.phase === 'refused' && this.refusal) {
      this.asked = true;
      h.why = this.refusal;
      this.d.journey()?.openSettings(this.refusal);
    } else if (h?.phase === 'off') {
      const journey = this.d.journey();
      this.before = (journey && this.running(journey)) ?? ''; // the rider's own gives way: they ask for the trip's
      this.again(h);
      this.sync();
    }
  }

  /** The phone may ask to allow notifications when an alert is set, and the rider has not said yet that they want one. */
  private asks(): boolean {
    return !this.agreed && this.d.journey()?.session.worked === false;
  }

  /** The alert is the trip's: a tap on its notification belongs to the trip. */
  get owns(): boolean {
    return !!(this.held?.sessionId ?? this.trail);
  }

  private again(h: Held): void {
    h.said = h.phase;
    h.phase = 'idle';
    h.failures = 0;
    h.at = -Infinity;
  }

  private async start(journey: JourneyRuntime, h: Held, leg: RideLeg): Promise<void> {
    const run = ++this.run;
    const was = { id: h.sessionId, route: h.route, alighting: h.alighting, phase: h.phase };
    h.phase = 'starting';
    h.route = routeOf(leg);
    h.alighting = leg.alighting;
    h.at = this.d.now();
    const { failures } = h;
    /** The ride's earlier alert, for the bus it was set on, still runs. */
    const kept = () => {
      if (!was.id || this.activeId(journey) !== was.id) return false;
      Object.assign(h, { phase: 'on', route: was.route, alighting: was.alighting, failures: h.failures + 1 });
      this.tell();
      return true;
    };
    await null; // the trip is being shown now
    if (run !== this.run) return;
    const detail = this.d.detail(leg.routeId);
    if (detail?.directions[leg.direction].stops[leg.alighting]?.locationId !== leg.to.locationId) {
      h.never = true;
      return this.nothing(journey, h, 'none');
    }
    let plan: StopPlan;
    try {
      // Read again at a retry: a road that did not load is kept as an answer, a stop order that did not is never kept.
      plan = await journey.prepare({ detail, direction: leg.direction, context: leg.boarding }, leg.alighting, h.failures > 0);
    } catch {
      if (run === this.run && !kept()) this.nothing(journey, h, 'none');
      return;
    }
    if (run !== this.run) return;
    const route = tripAlertRoute(plan);
    if (!route) {
      // Not for good when something did not load (the city's stop orders, the road): an alert that works is not given up for that.
      const passing =
        'reason' in plan.result && (plan.result.reason === 'unsupported-geometry' || (!!plan.verdict && 'reason' in plan.verdict));
      const r = journey.state.get().reminder;
      if ((passing || (r && journey.read.fresh(r.status, this.d.now()))) && kept()) return;
      if (!passing) h.never = true;
      return this.nothing(journey, h, 'none');
    }
    const { busy, starting } = journey.state.get();
    // Hidden meanwhile, or the rider's own tap on a bell (or an End) is on its way: at the next chance.
    if (!this.d.visible() || busy || starting) {
      if (!kept()) h.phase = 'idle';
      h.failures = failures;
      h.at = -Infinity;
      return;
    }
    // An alert the rider set since the trip began is theirs to keep.
    const running = this.activeId(journey);
    if (running && running !== was.id && running !== this.trail?.id && this.running(journey) !== this.before && !this.ending.has(running)) {
      h.sessionId = undefined;
      h.phase = 'off';
      return this.tell();
    }
    const answer = await this.launch(journey, { ...plan, context: leg.boarding }, route);
    const { reason, sessionId } = answer;
    if (run !== this.run) {
      // The trip ended, or the rider got off, while it started.
      if (sessionId) this.end(journey, sessionId);
      return;
    }
    if (!reason) {
      this.trail = undefined; // replaced
      Object.assign(h, { sessionId, shown: false, failures: 0, phase: 'on', driven: undefined, from: undefined, never: undefined });
      return this.follows();
    }
    if (REFUSALS.includes(reason)) {
      this.refusal = reason;
      return this.nothing(journey, h, 'refused');
    }
    if (NEVER.includes(reason)) h.never = true;
    else if (kept()) return;
    this.nothing(journey, h, 'none');
  }

  /** The native start, as the bell's (services/journey `reminder.start`), but a refusal is the trip's to say, not a route list's. */
  private async launch(
    journey: JourneyRuntime,
    plan: StopPlan,
    route: RideRouteSnapshot,
  ): Promise<{ reason?: RideReason; sessionId?: string }> {
    const before = journey.state.get().owned;
    let reason: RideReason | undefined, sessionId: string | undefined;
    try {
      const config = journey.config(plan, route);
      sessionId = config.sessionId;
      // The trip's from before its first status, so that no bar is drawn for it.
      void journey.dispatch({ type: 'own', sessionId, busy: true });
      journey.d.telemetry?.replacing(config.replaceSessionId);
      const result = await journey.session.start(config); // a refusal is counted there
      if (!result || !('status' in result)) reason = result?.reason ?? 'start-failed';
    } catch {
      reason = 'start-failed';
      journey.d.telemetry?.startFailed(reason);
    }
    void journey.dispatch({ type: 'own', sessionId: reason ? before : sessionId, busy: false });
    return reason ? { reason } : { sessionId };
  }

  /** No alert for this bus: nor the one of the bus before it. */
  private nothing(journey: JourneyRuntime, h: Held, phase: Phase): void {
    const id = h.sessionId;
    h.sessionId = undefined;
    h.phase = phase;
    h.failures++;
    if (id) this.end(journey, id);
    this.tell();
  }

  /** The alert that runs now, whoever set it. */
  private activeId(journey: JourneyRuntime): string | undefined {
    const r = journey.state.get().reminder;
    return r && journey.read.active(r.status) ? r.sessionId : undefined;
  }

  /** The same with its get-off stop: moved to another stop, it is another alert. */
  private running(journey: JourneyRuntime): string | undefined {
    const id = this.activeId(journey);
    return id && `${id}:${journey.state.get().reminder!.status.destinationOccurrence}`;
  }

  private journeyChanged(): void {
    const journey = this.d.journey();
    if (!journey) return;
    this.sweep(journey);
    const r = journey.state.get().reminder,
      { trail } = this;
    // Replaced, or moved to another stop on the route page: the rider's own now.
    if (trail && r?.sessionId === trail.id) trail.shown = true;
    if (trail?.shown && r && (r.sessionId !== trail.id || (r.snapshot && destinationOf(journey, r) !== trail.alighting))) {
      this.trail = undefined;
      if (journey.state.get().owned === trail.id) void journey.dispatch({ type: 'own' });
    }
    this.follows();
    // A lost alert's card gives its place to the rider's next one.
    const { owned } = journey.state.get(),
      gone = this.held?.phase === 'lost' || this.held?.phase === 'refused';
    if (gone && !this.held?.sessionId && owned && r && r.sessionId !== owned && !this.ending.has(owned))
      void journey.dispatch({ type: 'own' });
    // A start that waited for another operation.
    if (this.held?.phase === 'idle' && !journey.state.get().busy && !journey.state.get().starting) this.sync();
  }

  /** What became of the trip's alert, and where the bus is. */
  private follows(): void {
    const h = this.held,
      journey = this.d.journey();
    if (!h?.sessionId || !journey || h.phase === 'starting') return;
    const r = journey.state.get().reminder;
    if (r?.sessionId === h.sessionId) h.shown = true;
    if (!h.shown) return this.tell();
    const status = r?.status;
    if (r?.sessionId !== h.sessionId) {
      // Another alert took its place (the rider's own, on a route page), or the phone lost it.
      this.drop(journey, h, r ? 'off' : 'lost');
    } else if (r.snapshot && destinationOf(journey, r) !== h.alighting) {
      this.drop(journey, h, 'off'); // moved to another stop on the route page: the rider's own now
    } else if (status?.state === 'alerted') h.phase = 'done';
    else if (status?.state === 'cancelled') this.drop(journey, h, 'off');
    else if (this.activeId(journey) !== h.sessionId) {
      // Still the trip's, so no bar comes up for it; the phone's own notice stays, for a rider who has not looked yet.
      const refused = !!status?.reason && REFUSALS.includes(status.reason);
      if (refused) this.refusal = status!.reason;
      h.sessionId = undefined;
      h.phase = refused ? 'refused' : 'lost';
    } else this.measure(h, r);
    this.tell();
  }

  private drop(journey: JourneyRuntime, h: Held, phase: Phase): void {
    h.sessionId = undefined;
    h.phase = phase;
    void journey.dispatch({ type: 'own' });
  }

  /** Whether the alert has seen the rider go at a bus's speed for a while: one jump of the position is not that. */
  private measure(h: Held, r: JourneyReminder): void {
    const m = r.status.remainingDistanceM,
      at = r.status.lastFixAtMs;
    if (h.driven || m === undefined || at === undefined) return;
    const s = h.from ? (at - h.from.at) / 1000 : Infinity;
    if (s < DRIVEN_S) return;
    if (s <= TRIP.speedWindowMs / 1000 && (h.from!.m - m) / s >= TRIP.vehicleMps) h.driven = true;
    h.from = { m, at };
  }

  /** Show the trip again when what it says of the alert, or the count, is new. */
  private tell(): void {
    const h = this.held;
    const status = this.owns ? this.d.journey()?.state.get().reminder?.status : undefined;
    const { lastPassedOccurrence, state, confidence } = status ?? {};
    const now = [
      h?.ride,
      h?.phase,
      h?.driven,
      this.refusal,
      this.agreed,
      lastPassedOccurrence,
      state,
      status?.carriedPastAtMs,
      confidence,
      status && minutes(status),
    ].join();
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
    if (h?.sessionId) this.trail = { id: h.sessionId, shown: !!h.shown, alighting: h.alighting, to: h.to };
  }

  /** End a session of the trip's, with no Undo and no card: now, or once the phone can. */
  private end(journey: JourneyRuntime, id: string): void {
    this.ending.set(id, 0);
    this.sweep(journey);
  }

  private sweep(journey: JourneyRuntime): void {
    for (const [id, tries] of this.ending) {
      const { reminder, owned, busy } = journey.state.get();
      if (busy) return;
      if (reminder?.sessionId !== id) {
        // Replaced (the one that did is shown), or not shown yet.
        if (reminder && owned !== id) this.ending.delete(id);
        continue;
      }
      if (journey.read.active(reminder.status) && tries < END_TRIES) {
        this.ending.set(id, tries + 1);
        void Promise.all(journey.dispatch({ type: 'end' }));
        return;
      }
      this.ending.delete(id);
      journey.session.expireUndo(Infinity);
      if (!journey.read.active(reminder.status)) void journey.dispatch({ type: 'dismiss' });
      if (owned === id) void journey.dispatch({ type: 'own' });
    }
  }

  /** The displayed occurrence of the stop the alert has the bus past, while it is sure of it and the rider has left the boarding stop. */
  private place(s: TripState): { passed: number | null; alerted: boolean; past: { last: boolean } | null; fixAt: number } | null {
    const h = this.held,
      leg = currentBus(s),
      journey = this.d.journey();
    const r = h?.sessionId ? journey?.state.get().reminder : null;
    if (!h || !journey || h.phase === 'starting' || !r?.snapshot || r.sessionId !== h.sessionId || leg?.kind !== 'bus') return null;
    if (h.ride !== rideOf(leg) || h.route !== routeOf(leg) || !onRide(s)) return null;
    const { status, snapshot } = r;
    let passed: number | null = null;
    if (journey.read.fresh(status, this.d.now()) && status.lastPassedOccurrence !== undefined) {
      passed = journey.read.shown(snapshot, status.lastPassedOccurrence);
      if (
        passed < leg.boarding ||
        (passed === leg.boarding && beyond(snapshot, status, leg.boarding - journey.read.shown(snapshot, 0)) <= BOARDED_M)
      )
        passed = null;
      // Going along the road on foot, to the next stop at most, is not the ride.
      if (s.stage === 'wait' && !h.driven && passed !== null && passed <= leg.boarding + 1) passed = null;
    }
    const { carriedPastAtMs: at, carriedPastLast: last } = status;
    const past = at !== undefined && r.sessionId !== this.pastOf && this.d.now() - at <= FINAL_CARD_MS ? { last: !!last } : null;
    return { passed, alerted: status.state === 'alerted', past, fixAt: status.lastFixAtMs ?? 0 };
  }

  /**
   * The alert's place on the route is the trip's: one count on every screen, and on board once it moves off. `was`: the trip as last shown.
   * Without the alert's word the trip counts a stop itself, a little sooner than the alert does: once shown, that count stands while the
   * bus is about that stop, for the number never to go up again. The alert knows better after that.
   */
  follow(s: TripState, was: TripState | null = null): TripState {
    const at = this.place(s),
      leg = currentBus(s);
    // Seen past the stop: the alert's last word is from before it, unless it has just said so for sure itself.
    if (s.past && (s.past.sure || !at?.past)) return s;
    if (!at || !leg || (at.passed === null && !at.alerted)) return s;
    const { routeId, direction, boarding, alighting } = leg;
    // The stop only may be behind, by one position a while ago: the alert has seen the bus since, short of it.
    if (at.passed !== null && at.passed < alighting && maybePast(s, this.d.now()) === 'maybe' && at.fixAt > s.beyond!.fix.at)
      s = { ...s, beyond: null };
    // No vehicle: the bus feed may still name another bus of the ride (core/trip `tripBoarded`), and the alert then moves to it.
    let n = s.onBus?.routeId == null ? tripBoarded(s, { routeId, direction, boarding, alighting, vehicle: null }) : s;
    if (at.passed !== null) {
      const noStops = noStopsIn(this.d.network());
      const shown = was?.onBus?.routeId === routeId && was.bus === s.bus ? was.reached : null;
      const by = { ...n, reached: Math.min(alighting, at.passed) };
      const ahead = shown !== null && shown < alighting ? stopsLeft(by, noStops)! - stopsLeft({ ...n, reached: shown }, noStops)! : 0;
      n = ahead === 1 && this.about(s, leg, shown!) ? { ...n, reached: shown } : by;
      const left = stopsLeft(n, noStops);
      if (left !== null) n = { ...n, stage: left <= 1 ? 'getOff' : 'ride' };
    }
    if (at.past) {
      this.pastOf = this.held!.sessionId;
      return { ...n, stage: 'getOff', reached: alighting, past: { sure: true, ...(at.past.last ? { next: null } : {}) } };
    }
    return at.alerted ? { ...n, stage: 'getOff' } : n;
  }

  /** The rider's last position is about the stop at `pos` of their ride. */
  private about(s: TripState, leg: RideLeg, pos: number): boolean {
    const net = this.d.network();
    const at = net.patterns[patternOf(net, leg.routeId, leg.direction) ?? -1]?.stops[pos] ?? -1;
    return at >= 0 && !!s.last && distM(s.last.lat, s.last.lon, net.lat[at]!, net.lon[at]!) <= TRIP.passedM;
  }

  /** Milliseconds left by the pace the alert measures, as its notification says; null while it is not sure of its place, or has none yet. */
  left(s: TripState): number | null {
    if ((this.place(s)?.passed ?? null) === null) return null;
    const { status } = this.d.journey()!.state.get().reminder!;
    return minutes(status) === undefined ? null : status.estimatedSeconds! * 1000;
  }

  /** The stops left by the alert's own count, or null while it is not sure. */
  stops(s: TripState): number | null {
    return (this.place(s)?.passed ?? null) === null ? null : stopsLeft(s, noStopsIn(this.d.network()));
  }

  /** What the trip says of its alert now, or nothing while it is being set. */
  view(s: TripState, lang: Lang): TripAlertView | null {
    const leg = currentBus(s);
    if (!leg || !(onRide(s) || s.stage === 'walk')) return null;
    const session = this.d.journey()?.session;
    if (leg.kind === 'bus' && session?.ready && s.stage !== 'getOff' && !this.refusal) {
      if (this.asks())
        return {
          on: false,
          text: tr(lang, '要在下車前提醒您嗎？需要開啟通知', 'Want an alert before your stop? It needs notifications.'),
          action: true,
        };
      // An alert can only be set at the stop, with the app on screen: until then, what the rider still has to do.
      if (s.stage === 'walk' && !session.worked)
        return {
          on: false,
          text: tr(
            lang,
            '到站牌後請打開 App，才能設定提醒。手機可能會問您是否允許通知。',
            'When you reach the stop, open the app to set the alert. Your phone may ask to allow it.',
          ),
        };
    }
    if (s.stage === 'walk') return null;
    if (leg.kind === 'rail')
      return { on: false, text: tr(lang, '捷運上不會通知，請留意站名', 'No alert on the MRT. Watch the station names.') };
    if (!session?.ready) return { on: false, text: tr(lang, '未開啟通知，不會提醒', 'Notifications are off, so no alert') };
    const none = { on: false, text: tr(lang, '這班車無法通知，請留意站名', 'No alert on this bus. Watch the stop names.') };
    const h = this.held;
    if (!h || h.ride !== rideOf(leg)) return null;
    const waiting = h.phase === 'idle' || h.phase === 'starting';
    switch (waiting && !h.sessionId && !h.failures && h.said && s.stage !== 'getOff' ? h.said : h.phase) {
      case 'done':
        return { on: true, text: '' };
      case 'refused':
        return { on: false, text: refusalText(this.refusal ?? h.why, lang), action: true };
      case 'off':
        return { on: false, text: tr(lang, '已關閉下車提醒', 'Alert turned off'), action: true };
      case 'lost':
        return { on: false, text: tr(lang, '通知已中斷，請留意站名', 'The alert stopped. Watch the stop names.') };
      default:
        // Moving to another bus of the ride: the alert before still stands.
        if (h.sessionId) {
          const status = this.d.journey()!.state.get().reminder?.status;
          if (status?.sessionId === h.sessionId && status.getReady && gpsOn(status, this.d.now()))
            return { on: true, text: tr(lang, '快到了，到站前會再提醒', 'Almost there. We’ll alert you again before the stop') };
          return {
            on: true,
            text:
              this.d.journey()!.session.alertPlan.steps === 'once'
                ? tr(lang, '下車前會通知您一次', 'We’ll alert you once, before your stop')
                : tr(lang, '下車前會通知您', 'We’ll alert you before your stop'),
          };
        }
        // None could be set, or it is too late to; nothing is said while the first try runs.
        return h.phase === 'none' || h.failures || s.stage === 'getOff' ? none : null;
    }
  }
}

const destinationOf = (journey: JourneyRuntime, r: JourneyReminder) => journey.read.shown(r.snapshot!, r.status.destinationOccurrence);

function refusalText(reason: RideReason | undefined, lang: Lang): string {
  if (reason === 'permission-precise') return tr(lang, '未開啟精確位置，不會提醒', 'Precise location is off, so no alert');
  if (reason === 'permission-location' || reason === 'location-disabled')
    return tr(lang, '未開啟定位，不會提醒', 'Location is off, so no alert');
  return tr(lang, '未開啟通知，不會提醒', 'Notifications are off, so no alert');
}

/** Metres the bus is past the snapshot's stop `index`, where the route has distances; else 0. */
function beyond(route: RideRouteSnapshot, status: { destinationOccurrence: number; remainingDistanceM?: number }, index: number): number {
  const end = route.stops[status.destinationOccurrence]?.distanceM,
    from = route.stops[index]?.distanceM;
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

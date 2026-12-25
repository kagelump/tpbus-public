// services/journey: the Active Journey's runtime (refactor step 5.3; app/docs/architecture/active-journey.md, "services/journey"). It
// holds the journey's state (core/journey-controller's reducer) in a store, runs the reducer's effects over the ports and the page's
// mirror of the native reminder (services/reminder-session, which it builds), and ticks on its own Scheduler while the estimate or the
// Undo window has a deadline, never while idle. It also runs the bell's preflight: which evidence a stop needs, fetched once per stop and
// language through `Deps` (services/ride-service-orders, the road shapes) and planned by core/plan-reminder.
//
// No DOM: features/journey/reminder-ui.ts draws the bar and the route list's bells from `state` and calls the actions here; bootstrap.ts builds
// one per page. The follow view (features/follow) never reads or writes it (D1).
import { FRESHNESS } from '../core/freshness';
import type { LocationPresentationInput } from '../core/journey-position';
import { riderLocation } from '../core/rider-estimate';
import type { Lang } from '../core/i18n';
import {
  idleJourney,
  journeyDeadline,
  reduceJourney,
  stopKey,
  type CandidateKey,
  type CandidateWatch,
  type JourneyEffect,
  type JourneyEvent,
  type JourneyReminder,
  type JourneyState,
  type StopPlan,
} from '../core/journey-controller';
import { freshJourneyProgress, reminderActive } from '../core/journey';
import type { EncodedPattern, RoadBundle } from '../core/geometry/roadshapes';
import { planReminder, reminderNeeds, reminderPatternKey, reminderSessionConfig } from '../core/plan-reminder';
import type { Batch, SourceId } from '../core/prediction/types';
import {
  rideDisplayedOccurrence,
  type RideOperationResult,
  type RideReason,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideServiceResult,
  type RideSessionConfig,
  type RideStatus,
} from '../core/ride-reminder';
import type { RouteDetail } from '../core/route-detail';
import { store, type ReadStore } from '../core/store';
import type { Direction } from '../core/types';
import type { Cancel, Clock, Scheduler, SyncKv } from '../ports';
import type { RideLeftWatch } from '../core/ride-left';
import { ReminderSession } from './reminder-session';

/** A rider's location fix, as the boarding clue and the plate's matcher take it. */
export type RiderFix = { lat: number; lon: number; at: number; accuracy?: number | null };

/** The route view a bell is on, without its DOM: the route, the direction, the stop it was opened from and its road shapes. */
export interface RouteTarget {
  detail: RouteDetail;
  direction: Direction;
  /** The stop the route was opened from ("Your stop"): where the rider boards. */
  context?: number | null;
  patterns?: Record<string, EncodedPattern>;
}

export interface JourneyDeps {
  bridge: RideReminderBridge;
  clock: Clock;
  scheduler: Scheduler;
  /** Where the plate is kept (localStorage live). */
  kv: SyncKv;
  /** A simulated bridge: no plate, no evidence to fetch. */
  simulated?: boolean;
  language(): Lang;
  /** The rider's latest location fix, for the boarding-stop clue. */
  riderFix(): RiderFix | null;
  /** One city's road shapes (services/geo-bundles `cityShapes`), when the route view has not handed in the pattern's road. */
  cityShapes(source: string): Promise<RoadBundle | null>;
  /** Official service stop orders for one displayed direction (services/ride-service-orders `resolve`). */
  serviceOrders(detail: RouteDetail, direction: Direction): Promise<RideServiceResult>;
  /** A new session id (`crypto.randomUUID` live). */
  newId(): string;
  /** The debug review variant that alerts with a notification even while the Live Activity runs. */
  alertVia?(): 'notification' | undefined;
  /** The debug opt-in that keeps a trace of each ride on the device (`RideSessionConfig.trace`). */
  trace?(): boolean;
  /** Field telemetry of each ride (measurement/reminder-telemetry): what the native session did, and refused starts. */
  telemetry?: {
    observe(status: RideStatus | null): void;
    startFailed(reason: RideReason): void;
    replacing(sessionId: string | undefined): void;
  };
  /** The native session changed (after the state took it): the page updates what follows the destination. */
  changed?(): void;
  /** A notification tap for the current session: show the route at the get-off stop (`occurrence` is the displayed occurrence). */
  open(routeId: string, direction: Direction, occurrence: number): void;
  /** What the shared fleet and arrivals subscriptions must cover (the kernel records it; the page passes none yet). */
  demand?(candidates: CandidateKey[]): void;
  /** A blocked or partial preflight, for the debug log. */
  debug?(message: string, ...fields: unknown[]): void;
}

/** The session whose final state the rider closed (or that ended long ago), kept across starts: native hands an ended session back at each. */
export const DISMISSED_KEY = 'tpbus.journeyDismissed.v1';

/** How long a failed preflight holds back repaint-driven prefetches of the same stop. */
export const PREFLIGHT_BACKOFF_MS = 45_000;

export class JourneyRuntime {
  /** The page's mirror of the native session: `connect`, `reconcile` and the page's visibility (the UI calls them), the plate, Undo. */
  readonly session: ReminderSession;
  /**
   * How a trip's alert (features/trip/alert, loaded late) reads the native ride. From here, not by its own imports: those would cut this
   * code out of the entry chunk into one of its own, at the cost of the launch budget.
   */
  readonly read = { active: reminderActive, fresh: freshJourneyProgress, shown: rideDisplayedOccurrence };
  private readonly store;
  private target: RouteTarget | undefined;
  /** The preflight of a stop, started when its bell shows so a tap starts at once. */
  private prepared?: { key: string; plan: Promise<StopPlan> };
  /** The stop whose last preflight failed, and until when repaint-driven prefetches leave it alone (a tap or Retry still checks at once). */
  private failed?: { key: string; until: number };
  private cancelTick?: Cancel;
  /** After the alert, what watches the rider leave the stop. */
  private leaving?: { sessionId: string; watch: Promise<RideLeftWatch> };

  constructor(readonly d: JourneyDeps) {
    let dismissed: string | undefined;
    try {
      dismissed = d.kv.getItem(DISMISSED_KEY) || undefined;
    } catch {
      dismissed = undefined;
    }
    this.store = store<JourneyState>({ ...idleJourney(d.clock.now()), ...(dismissed ? { dismissed } : {}) });
    this.session = new ReminderSession({
      bridge: d.bridge,
      clock: d.clock,
      kv: d.kv,
      simulated: d.simulated,
      changed: () => {
        this.reminderChanged();
        this.d.changed?.();
      },
      open: d.open,
      observe: status => d.telemetry?.observe(status),
      startFailed: reason => d.telemetry?.startFailed(reason),
    });
  }

  /** The journey, read-only: the bar, the route list, a test or a later widget read it. */
  get state(): ReadStore<JourneyState> {
    return { get: this.store.get, subscribe: this.store.subscribe };
  }

  /**
   * The journey's input to the renderer's location presentation (core/rider-estimate `riderLocation`): `ridingConfident` while the
   * estimate is `high`, else the browsing mode the caller is in.
   */
  location(otherwise: 'browsing' | 'remoteFollow'): Pick<LocationPresentationInput, 'mode' | 'estimatedJourney'> {
    return riderLocation(this.store.get().position, otherwise);
  }

  /** Run one event through the reducer, then its effects; each effect's promise settles when its answer has been dispatched. */
  dispatch(e: JourneyEvent): Promise<unknown>[] {
    const before = this.store.get();
    const { state, effects } = reduceJourney(before, e, this.d.clock.now());
    if (state.dismissed !== before.dismissed) {
      this.keepDismissed(state.dismissed);
      const closed = state.reminder;
      // By itself only the alert's: a notification that no alert came is the rider's to close.
      const clear = closed?.status.state === 'alerted' || (e.type === 'dismiss' && closed && !reminderActive(closed.status));
      if (closed && clear && closed.sessionId === state.dismissed)
        void this.d.bridge.clearEnded?.({ sessionId: closed.sessionId }).catch(() => {}); // an older binary has no such call
    }
    this.store.set(state);
    this.arm();
    return effects.map(effect => this.run(effect));
  }

  private keepDismissed(id: string | undefined) {
    try {
      if (id) this.d.kv.setItem(DISMISSED_KEY, id);
      else this.d.kv.removeItem(DISMISSED_KEY);
    } catch {
      // Storage full or blocked: the card comes back at the next start, as before.
    }
  }

  private reminderChanged() {
    const s = this.session;
    void this.dispatch({ type: 'reminder', status: s.status, snapshot: s.snapshot, plate: s.plate });
  }

  /** Tick at the next deadline: the estimate going stale, or the Undo window closing. */
  private arm() {
    this.cancelTick?.();
    this.cancelTick = undefined;
    const now = this.d.clock.now();
    const deadlines = [journeyDeadline(this.store.get(), now, FRESHNESS.estimate.display), this.session.undo?.until].filter(
      (t): t is number => t !== undefined && t !== null,
    );
    if (!deadlines.length) return;
    this.cancelTick = this.d.scheduler.after(Math.max(1, Math.min(...deadlines) - now), () => {
      this.cancelTick = undefined;
      this.session.expireUndo(this.d.clock.now());
      void this.dispatch({ type: 'tick' });
    });
  }

  private async run(effect: JourneyEffect): Promise<unknown> {
    switch (effect.type) {
      case 'plan': {
        const target = this.target;
        if (!target) return this.dispatch({ type: 'planFailed', key: effect.key, occurrence: effect.occurrence });
        try {
          const plan = await this.prepare(target, effect.occurrence, effect.fresh);
          return this.dispatch({ type: 'planned', key: effect.key, occurrence: effect.occurrence, plan });
        } catch {
          return this.dispatch({ type: 'planFailed', key: effect.key, occurrence: effect.occurrence });
        }
      }
      case 'reminder.start': {
        const { plan, route, index, key } = effect;
        let result: RideOperationResult | undefined;
        try {
          const config = this.config(plan, route, index);
          this.prepared = undefined;
          this.d.telemetry?.replacing(config.replaceSessionId);
          result = await this.session.start(config); // a refusal is counted there
        } catch {
          result = { reason: 'start-failed' };
          this.d.telemetry?.startFailed(result.reason);
        }
        return this.dispatch({
          type: 'started',
          key,
          occurrence: plan.occurrence,
          plan,
          ...(result && 'reason' in result ? { reason: result.reason } : {}),
        });
      }
      case 'reminder.update':
        try {
          await this.session.updateDestination(effect.index);
        } finally {
          this.dispatch({ type: 'operated' });
        }
        return;
      case 'reminder.stop': {
        try {
          return await this.session.end();
        } finally {
          this.dispatch({ type: 'operated' });
        }
      }
      case 'reminder.undo': {
        try {
          // The same route and stop, with no boarding clue and nothing to replace (End stopped it).
          return await this.session.undoEnd(undo =>
            reminderSessionConfig({
              route: undo.route,
              occurrence: rideDisplayedOccurrence(undo.route, undo.destination),
              index: undo.destination,
              riderFix: null,
              now: this.d.clock.now(),
              sessionId: this.d.newId(),
              language: this.d.language(),
              alertVia: this.d.alertVia?.(),
              trace: this.d.trace?.(),
            }),
          );
        } finally {
          this.dispatch({ type: 'operated' });
        }
      }
      case 'demand':
        this.d.demand?.(effect.candidates);
        return;
    }
  }

  /** The session to ask the phone for, in place of the one that runs. A trip builds its own with it (features/trip/alert). */
  config(plan: StopPlan, route: RideRouteSnapshot, index?: number): RideSessionConfig {
    const previous = this.session.status;
    return reminderSessionConfig({
      route,
      occurrence: plan.occurrence,
      index,
      detail: plan.detail,
      direction: plan.direction,
      verdict: plan.verdict,
      context: plan.context,
      riderFix: this.d.riderFix(),
      now: this.d.clock.now(),
      sessionId: this.d.newId(),
      language: this.d.language(),
      replaceSessionId: reminderActive(previous) ? previous.sessionId : undefined,
      alertVia: this.d.alertVia?.(),
      trace: this.d.trace?.(),
    });
  }

  // ---- the actions the reminder UI calls

  /** The route view the rider is looking at (its bells and problems). */
  view(target: RouteTarget) {
    this.target = target;
    void this.dispatch({ type: 'view', view: { routeId: target.detail.routeId, direction: target.direction, lang: this.d.language() } });
  }

  /** The language changed. */
  language() {
    void this.dispatch({ type: 'language', lang: this.d.language() });
  }

  /** A bell tap on the current view: off turns the alert on here (moving it from another stop); on turns it off. `retry`: Retry. */
  async bell(occurrence: number, retry = false): Promise<void> {
    const target = this.target;
    const related = target ? this.destination(target.detail, target.direction) : undefined;
    await Promise.all(this.dispatch({ type: 'bell', occurrence, related, retry }));
  }

  /** The rider confirmed the draft shown under the stop (a location alert, older stop order, or a chosen service). */
  async confirm(): Promise<void> {
    await Promise.all(this.dispatch({ type: 'confirm' }));
  }

  /** The rider picked a service: its window snapshot becomes the draft. */
  chooseService(pathId: string) {
    void this.dispatch({ type: 'chooseService', pathId });
  }

  /** End the journey's reminder; true when it ended and Undo can restart it (`session.undo`). */
  async end(): Promise<boolean> {
    const [ended] = await Promise.all(this.dispatch({ type: 'end' }));
    return ended === true;
  }

  /** Restart the reminder End stopped; true when there was one to restart. */
  async undo(): Promise<boolean> {
    const [ran] = await Promise.all(this.dispatch({ type: 'undo' }));
    return ran === true;
  }

  /** Open the app's Settings for a problem the rider can fix there. */
  openSettings(reason: RideReason) {
    void this.d.bridge.openSettings({ reason }).catch(() => {});
  }

  /**
   * The routes that could take the rider to their destination (D9; core/journey-candidates), replacing the live ones. Only step 5.4's
   * scenario plans today (the kernel, and `?replay=journey` in dev builds); the app's start is the bell.
   */
  plan(candidates: CandidateWatch[]) {
    void this.dispatch({ type: 'candidates', list: candidates });
  }

  /** The rider (or the matcher) committed to one candidate: it is the trip, the others are retired. */
  commit(candidate: CandidateKey, evidence: 'user' | 'reminderMatch' | 'autoDetect' = 'user') {
    void this.dispatch({ type: 'commit', candidate, evidence });
  }

  /** The rider closed the bar's final state. */
  dismiss() {
    void this.dispatch({ type: 'dismiss' });
  }

  /** The displayed occurrence of the active destination on this route view. */
  destination(detail: RouteDetail, direction: Direction): number | undefined {
    return this.session.destination(detail, direction);
  }

  /** One of the rider's location fixes, for finding which bus they are on. */
  riderSample(fix: RiderFix) {
    this.session.riderSample(fix);
    const { reminder, dismissed, leftUntil } = this.store.get();
    if (reminder?.status.state !== 'alerted' || !reminder.snapshot || reminder.sessionId === dismissed || leftUntil !== undefined) return;
    void this.sampleAfterAlert(reminder, fix);
  }

  /** After the alert: has the rider clearly left the get-off stop? Loaded then, out of the launch bundle. */
  private async sampleAfterAlert(reminder: JourneyReminder, fix: RiderFix) {
    if (this.leaving?.sessionId !== reminder.sessionId) {
      const watch = import('../core/ride-left').then(m => new m.RideLeftWatch(reminder.status, reminder.snapshot!, reminder.endedAt!));
      this.leaving = { sessionId: reminder.sessionId, watch };
      watch.catch(() => (this.leaving = undefined)); // the next fix tries again
    }
    const watch = await this.leaving!.watch.catch(() => undefined);
    if (!watch?.fix(fix, this.d.clock.now()) || this.store.get().reminder?.sessionId !== reminder.sessionId) return;
    void this.dispatch({ type: 'left', riding: watch.riding });
  }

  /** The city whose live bus feed the plate needs polled now: while the rider rides and no bus is named yet; otherwise null. */
  vehicleFeed(now = this.d.clock.now()): SourceId | null {
    return this.session.vehicleFeed(now);
  }

  /** One poll of a city's live bus feed (the plate's own poll, or the map's when buses are on). */
  vehicleReports(batch: Batch) {
    if (this.session.vehicleReports(batch)) this.reminderChanged();
  }

  // ---- the bell's preflight

  /**
   * The repaint-driven prefetch (the row bell's open stop, called on every route-sheet paint): `prepare`, except that a stop whose
   * preflight failed within `PREFLIGHT_BACKOFF_MS` is not checked again, so a lasting service-data failure does not refetch per repaint.
   * A tap or Retry calls `prepare` and is never held back; another stop or language has its own key.
   */
  async prefetch(target: RouteTarget, occurrence: number): Promise<void> {
    const key = stopKey({ routeId: target.detail.routeId, direction: target.direction, lang: this.d.language() }, occurrence);
    if (this.failed?.key === key && this.d.clock.now() < this.failed.until) return;
    await this.prepare(target, occurrence);
  }

  /** One preflight per stop and language. A service-data failure is not kept as the prepared plan, so Retry and a later tap check again. */
  prepare(target: RouteTarget, occurrence: number, fresh = false): Promise<StopPlan> {
    const key = stopKey({ routeId: target.detail.routeId, direction: target.direction, lang: this.d.language() }, occurrence);
    if (!fresh && this.prepared?.key === key) return this.prepared.plan;
    const plan = this.preflight(target, occurrence, key);
    const entry = { key, plan };
    this.prepared = entry;
    const fail = () => {
      if (this.prepared === entry) this.prepared = undefined;
      this.failed = { key, until: this.d.clock.now() + PREFLIGHT_BACKOFF_MS };
    };
    plan.then(result => {
      if (result.verdict && 'reason' in result.verdict) fail();
      else if (this.failed?.key === key) this.failed = undefined;
    }, fail);
    return plan;
  }

  private async preflight(target: RouteTarget, occurrence: number, key: string): Promise<StopPlan> {
    const { detail, direction } = target;
    let verdict: RideServiceResult | undefined;
    let loadedPatterns: Record<string, EncodedPattern> | undefined;
    const patternKey = reminderPatternKey(detail, direction);
    const needs = reminderNeeds(detail, direction, target.patterns, !!this.d.simulated);
    if (needs.orders || needs.road) {
      [verdict, loadedPatterns] = await Promise.all([
        needs.orders ? this.d.serviceOrders(detail, direction) : undefined,
        needs.road ? this.d.cityShapes(needs.road).then(bundle => bundle?.patterns) : undefined,
      ]);
    }
    const current = this.target;
    const patterns = current?.patterns?.[patternKey] ? current.patterns : target.patterns?.[patternKey] ? target.patterns : loadedPatterns;
    const plan = planReminder(detail, direction, occurrence, { verdict, patterns }, this.session.caps, this.d.language());
    const { result } = plan;
    if (this.d.debug && (plan.tracking !== 'available' || !('snapshot' in result))) {
      this.d.debug('[tpbus] ride reminder preflight', detail.routeId, direction, occurrence, {
        tracking: plan.tracking,
        selected: 'reason' in result ? result.reason : 'select' in result ? `select:${result.select.length}` : result.snapshot.mode,
        journey: plan.journey,
        service: verdict && ('reason' in verdict ? verdict.reason : verdict.evidence),
      });
    }
    return { key, occurrence, detail, direction, context: target.context, result, verdict };
  }
}

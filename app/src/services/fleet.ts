// services/fleet: the page's one owner of live buses' mechanics (Phase 2 step 2.2a, docs/architecture/migration-plan.md): the bus
// predictor (made on first need by the build's PredictorFactory, then handed each new index and the road shapes; it loads its own models
// in `prepare`), the cities' GPS pollers, and the FleetView the map draws with its subscription. It sees the predictor only through the
// prediction contract (core/prediction/contract).
//
// What to poll is core/live-demand's to say (step 4.6): `setDemand` applies its fleet demand (the cities, the scope and the GPS poll
// period of its purpose), `syncJourney` its journey GPS (`FleetDeps.journey`), and `wantStopEvents` its A2 need. bootstrap.ts attaches the
// view to the map's bus layer and owns the road-shape set (route drawing shares it). The agreed `view` store and `health` are not here yet.
//
// The feeds, the poller and the bundle loaders are taken by shape (services/ imports only core/ and ports/). Nothing here logs a place.

import { RoadShapeProvider, type RoadBundle } from '../core/geometry/roadshapes';
import type { Batch } from '../core/prediction/types';
import type {
  BusPositionSource,
  DrawnPosition,
  FleetView,
  FleetViewOptions,
  NextBusOpts,
  NextBusResult,
  Predictor,
  PredictorFactory,
} from '../core/prediction/contract';
import type { PatternKey, SourceId, TimedArrivalEvidence, VehicleKey } from '../core/prediction/types';
import type { RouteShape } from '../core/geometry/route-shape';
import { busColorOf, type BusColors, type Livery } from '../core/buscolor';
import { GpsCadence, type PollCadence } from '../core/feed-cadence';
import { GPS_POLL_MS, type FleetDemand, type FleetScope, type GpsNeed } from '../core/live-demand';
import {
  A2_POLL_MS,
  emptyStopEventLog,
  ingestStopEvents,
  reportedPast,
  StopEventFeed,
  type StopEventBatch,
  type StopEventLog,
} from '../core/stop-events';
import type { Arrival, StaticIndex } from '../core/types';
import { busNearby, nearbyQuery } from '../core/bus-nearby';
import type { City, Clock } from '../ports';

/** A city's live bus positions, parsed against `idx`. */
export type FleetFeed = (idx: StaticIndex, signal: AbortSignal) => Promise<Batch>;

/** A started-and-stopped poll loop (data/busfeeds/poller's BusFeedPoller). */
export interface FleetPoller {
  start(): void;
  stop(): void;
}

/** The map's bus layer (backends/gl-js/bus-layer, by shape): it draws one View at a time. */
export interface FleetLayer {
  attach(view: FleetView, scope: FleetScope): void;
  detach(): void;
  /** Draw again (the buses moved). */
  wake(): void;
}

/** What the fleet loads itself (the predictor loads its own models, `Predictor.prepare`). */
export interface FleetLoaders {
  /** The operators' liveries. */
  busColors(): Promise<BusColors | null>;
  /**
   * Whether the vehicle registry lists a bus with a wheelchair lift or ramp (app/vehicle-equipment, its own chunk), loaded on the first
   * pick; `changed` is called when what it answers may have changed. Absent: no equipment is shown (offline fixtures, test builds).
   */
  liftRamp?(changed: () => void): Promise<(vehicle: VehicleKey) => boolean>;
}

export interface FleetDeps {
  /** The current static index. */
  index(): StaticIndex;
  /** The predictor's clock. */
  clock: Clock;
  /** The cities' bus feeds (a perf build's synthetic fleet replaces them). */
  feeds: Partial<Record<City, FleetFeed>>;
  /** A poll loop over `fetch`, every `periodMs`, or as its `cadence` says after each batch (a GPS feed: core/feed-cadence `GpsCadence`). */
  poller<T>(
    fetch: (signal: AbortSignal) => Promise<T>,
    onBatch: (b: T) => void,
    o: { periodMs: number; onError(e: unknown): void; cadence?: PollCadence<T> },
  ): FleetPoller;
  /** A city's live stop events (A2), parsed against `idx`. */
  events(city: City, idx: StaticIndex, signal: AbortSignal): Promise<StopEventBatch>;
  loaders: FleetLoaders;
  /** Makes the predictor (the build's implementation, src/app/predictor.ts). */
  predictor: PredictorFactory;
  /** Each GPS batch, after the predictor took it (the journey bar reads the vehicles). */
  onBatch(b: Batch): void;
  /** The predictor's buses changed (the subscription `watch` adds). */
  onChange(): void;
  /** A city's feed failed: its GPS for the map, its GPS for the journey bar, or its stop events. */
  onFeedError(city: City, e: unknown, feed: 'buses' | 'journey' | 'events'): void;
  /** New stop events changed the log (the next-bus pick may change). */
  onEvents(): void;
  /** The journey bar's GPS need (core/live-demand `journeyGps`), or null. */
  journey(): GpsNeed | null;
  /** The road shapes a predictor takes when it is created (the set loaded so far), or null. */
  initialShapes(): { bundle: RoadBundle; cities: readonly string[] } | null;
  /** Timing and coverage notes (bootstrap.ts's tlog). */
  log(msg: string, fields: Record<string, string | number>): void;
  /** The map's bus layer (null without a map). */
  layer(): FleetLayer | null;
  /** A View's options for a scope (the map gives the bounds and the cap of a `bbox`). */
  viewOptions(scope: FleetScope): FleetViewOptions;
  /** The road shapes `cities` need, loaded in the background (route drawing shares them). */
  needShapes(cities: readonly City[]): void;
  /** The demanded View is in place (the route's next-bus highlight follows). */
  onView(): void;
}

export class FleetService {
  private pr: Predictor | null = null;
  /** The map's GPS pollers, each with its period. */
  private readonly pollers = new Map<City, { poller: FleetPoller; periodMs: number }>();
  private unsub: (() => void) | null = null;
  private key: string | null = null;
  private current: FleetView | null = null;
  /** The live stop events (A2) of the route view's city, against the index they were parsed for. */
  private events = { log: emptyStopEventLog(), index: null as StaticIndex | null };
  private readonly eventFeed: StopEventFeed;
  private journey: { src: City; periodMs: number; poller: FleetPoller } | null = null;
  private colors: BusColors | null = null;
  private readonly liveries = new Map<string, Livery | null>();
  /** Each bus's newest reported vehicle kind (`BusFix.lowFloor`), for the next-bus pick's label. A few thousand plates at most. */
  private readonly lowFloor = new Map<VehicleKey, boolean>();
  /** `FleetLoaders.liftRamp`'s answer: undefined before it is asked for (or after its chunk failed to load), null while it loads. */
  private liftRamp?: ((vehicle: VehicleKey) => boolean) | null;

  constructor(private readonly deps: FleetDeps) {
    this.eventFeed = new StopEventFeed(src =>
      deps.poller(
        signal => {
          const idx = deps.index();
          return deps.events(src as City, idx, signal).then(batch => ({ batch, idx }));
        },
        ({ batch, idx }) => {
          if (idx !== deps.index()) return; // parsed against an index that has since been replaced: occurrences may differ
          const before = this.events.index === idx ? this.events.log : emptyStopEventLog();
          const log = ingestStopEvents(before, batch);
          if (log === this.events.log) return;
          this.events = { log, index: idx };
          deps.onEvents();
        },
        { periodMs: A2_POLL_MS, onError: e => deps.onFeedError(src as City, e, 'events') },
      ),
    );
  }

  /** The stop-event log, if it was parsed against the current index. */
  get stopEvents(): StopEventLog | null {
    return this.events.index === this.deps.index() ? this.events.log : null;
  }
  /**
   * Poll `city`'s stop events while a bus is near the route view's selected stop (`on`); they can only take a departed bus out of the
   * next-bus pick. The feed holds a minute after the last `on` (core/stop-events' StopEventFeed); null stops it.
   */
  wantStopEvents(city: City | null, on: boolean): void {
    this.eventFeed.want(city, on, this.deps.clock.now());
  }

  /**
   * The journey bar's plate (core/journey-vehicle): the GPS of the city `FleetDeps.journey` names (core/live-demand `journeyGps`), at its
   * period. A poller already running for the map's buses with the same or a shorter base period is shared instead (both follow the same
   * learned cadence, core/feed-cadence `GpsCadence`). bootstrap.ts calls this when the need
   * changes; every change to the map's pollers calls it too, so the choice follows them (a shared poller that stops hands over).
   */
  syncJourney(): void {
    const { deps } = this,
      need = deps.journey();
    const map = need && this.pollers.get(need.city);
    const want = need && this.hasFeed(need.city) && !(map && map.periodMs <= need.periodMs) ? need : null;
    if (this.journey && (this.journey.src !== want?.city || this.journey.periodMs !== want?.periodMs)) {
      this.journey.poller.stop();
      this.journey = null;
    }
    if (!want || this.journey) return;
    const feed = deps.feeds[want.city]!;
    const poller = deps.poller(
      signal => feed(deps.index(), signal),
      batch => {
        this.noteVehicles(batch);
        deps.onBatch(batch);
        this.syncJourney();
      },
      { periodMs: want.periodMs, onError: e => deps.onFeedError(want.city, e, 'journey'), cadence: new GpsCadence(want.periodMs) },
    );
    this.journey = { src: want.city, periodMs: want.periodMs, poller };
    poller.start();
  }

  /** Load the operators' liveries; the map redraws once they are in. */
  loadLiveries(): void {
    void this.deps.loaders.busColors().then(c => {
      this.colors = c;
      this.liveries.clear();
      this.deps.layer()?.wake();
    });
  }
  /** A route's livery ([body] or [body, stripe]), null until the table loads or for an operator it does not list. Memoised per route: it runs per bus per frame. */
  liveryOf(routeId: string): Livery | null {
    let c = this.liveries.get(routeId);
    if (c !== undefined) return c;
    const r = this.deps.index().routes[routeId];
    c = busColorOf(this.colors, r?.operator, r?.name);
    if (this.colors) this.liveries.set(routeId, c);
    return c;
  }

  /** The predictor, null until buses are first needed. */
  get predictor(): BusPositionSource | null {
    return this.pr;
  }
  /** Whether there is a predictor on the current index (a new index reaches it through `syncIndex`). */
  get ready(): boolean {
    return !!this.pr && this.pr.index === this.deps.index();
  }
  /** The route shape a pattern's `s` values refer to (null with no predictor yet). */
  shapeFor(pattern: PatternKey): RouteShape | null {
    return this.pr?.shapeFor(pattern) ?? null;
  }
  /**
   * The bus the estimate `eta` for stop occurrence `occurrence` of `pattern` most likely means, judged `delayMs` behind the source clock
   * (the timeline the map draws) and on the drawn positions. A bus its own stop events say already left the stop is not it; those are
   * judged on the city's source clock, and with no GPS heard from the city yet there is none, so the events give no opinion. Null with no
   * predictor on the current index.
   */
  nextBusToStop(q: {
    pattern: PatternKey;
    occurrence: number;
    eta: TimedArrivalEvidence | null;
    delayMs: number;
    horizonMs: number;
    drawn: (vehicle: VehicleKey) => DrawnPosition | null;
  }): NextBusResult | null {
    const pr = this.ready ? this.pr! : null;
    if (!pr) return null;
    const result = pr.nextBusToStop(q.pattern, q.occurrence, q.eta, pr.sourceNow() - q.delayMs, {
      horizonMs: q.horizonMs,
      drawn: q.drawn,
      reportedPast: this.reportedPastFor(pr, q.pattern, q.occurrence),
    });
    if (!result.next) return result;
    const vehicle = result.next.vehicle,
      lowFloor = this.lowFloor.get(vehicle),
      liftRamp = this.hasLiftRamp(vehicle);
    if (lowFloor === undefined && !liftRamp) return result;
    const next = { ...result.next, ...(lowFloor === undefined ? {} : { lowFloor }), ...(liftRamp ? { liftRamp } : {}) };
    // the candidate that is the pick gets the same copy, so `next` and its entry in `candidates` stay one object
    return { ...result, next, candidates: result.candidates.map(c => (c === result.next ? next : c)) };
  }
  /**
   * Whether the vehicle registry lists `vehicle` with a wheelchair lift or ramp: false until its chunk is in, which the first ask loads
   * (`onChange` once it is in, so the pick asks it; it then calls `onChange` itself when a city's list arrives).
   */
  private hasLiftRamp(vehicle: VehicleKey): boolean {
    const load = this.deps.loaders.liftRamp;
    if (load && this.liftRamp === undefined) {
      this.liftRamp = null;
      load(() => this.deps.onChange()).then(
        f => ((this.liftRamp = f), this.deps.onChange()),
        () => (this.liftRamp = undefined), // a failed chunk load (offline) is tried again by a later pick
      );
    }
    return !!this.liftRamp?.(vehicle);
  }
  /** What a GPS batch says about each bus itself (its vehicle kind); a report that does not say keeps the last one heard. */
  private noteVehicles(batch: Batch): void {
    for (const f of batch.fixes) if (f.lowFloor !== undefined) this.lowFloor.set(f.vehicle, f.lowFloor);
  }
  /**
   * Whether a fresh GPS report of the arrival row's route direction puts a bus just before its stop, right now on the city's source clock
   * (core/bus-nearby). A bus its own stop events say already left the stop does not count (they are polled only for the route view's
   * selected stop, so on the stop sheet this veto seldom has events to judge by). False with no predictor on the current index or
   * before any GPS of that city was heard; once its GPS stops (buses off), the report soon gets too old (FRESHNESS.busNearbyMs).
   */
  busNearStop(a: Pick<Arrival, 'routeId' | 'direction' | 'stopId'>): boolean {
    const pr = this.ready ? this.pr! : null;
    const q = pr && nearbyQuery(pr.index, a);
    if (!pr || !q) return false;
    const src = q.pattern.split(':', 1)[0] as SourceId;
    if (pr.clockStatus(src).offsetMs === null) return false; // no GPS heard from this city yet
    const now = pr.sourceNow(src);
    return busNearby(
      pr.nextBusToStop(q.pattern, q.occurrence, null, now, { reportedPast: this.reportedPastFor(pr, q.pattern, q.occurrence) }),
      now,
    );
  }
  /** The stop events' verdict that a bus already left stop occurrence `occurrence` of `pattern`, judged on the city's source clock; undefined
   *  with no events, or no GPS heard from the city yet (no clock to judge them on). */
  private reportedPastFor(pr: BusPositionSource, pattern: PatternKey, occurrence: number): NextBusOpts['reportedPast'] {
    const src = pattern.split(':', 1)[0] as SourceId,
      stopS = pr.shapeFor(pattern)?.stopS[occurrence],
      log = this.stopEvents;
    return log && stopS !== undefined && Number.isFinite(stopS) && pr.clockStatus(src).offsetMs !== null
      ? (vehicle: VehicleKey, gps: { t: number; s: number } | undefined) =>
          reportedPast(log, vehicle, pattern, occurrence, { now: pr.sourceNow(src), stopS, gps })
      : undefined;
  }
  /** The View the map draws (null while buses are off). */
  get view(): FleetView | null {
    return this.current;
  }
  /** Which view is attached: `route:<id>`, `stop:<id>`, `fleet`, or null. */
  get viewKey(): string | null {
    return this.key;
  }
  /** Whether `city`'s GPS feed is being polled. */
  polls(city: City): boolean {
    return this.pollers.has(city);
  }
  /** Whether `city` has a feed. */
  hasFeed(city: string): city is City {
    return city in this.deps.feeds;
  }

  /** The predictor, created on first need and kept on the current index. */
  ensurePredictor(): Predictor {
    const { deps } = this;
    if (!this.pr) {
      this.pr = deps.predictor.create({ clock: deps.clock, index: deps.index() });
      const shapes = deps.initialShapes();
      if (shapes) this.applyShapes(this.pr, shapes.bundle, shapes.cities);
    } else if (this.pr.index !== deps.index()) this.pr.setIndex(deps.index());
    return this.pr;
  }
  /** A new index: an existing predictor takes it even with buses off, so it stops pinning the old one. */
  syncIndex(): void {
    if (this.pr && this.pr.index !== this.deps.index()) this.pr.setIndex(this.deps.index());
  }
  /** Road-following shapes for the predictor, if there is one (one created later takes them through `initialShapes`). */
  setRoadShapes(bundle: RoadBundle, cities: readonly string[]): void {
    if (this.pr) this.applyShapes(this.pr, bundle, cities);
  }
  private applyShapes(pr: Predictor, bundle: RoadBundle, cities: readonly string[]) {
    pr.setShapes(idx => {
      const provider = new RoadShapeProvider(idx, bundle);
      this.deps.log('road shapes usable (live stop lists matching the bundle)', { cities: cities.join(','), ...provider.coverage() });
      return provider;
    });
  }

  /** `cities` are being shown: the predictor loads what it needs for them (its models, each once). */
  loadModels(cities: readonly City[]): void {
    this.pr?.prepare(cities);
  }

  /**
   * Show what `d` asks for (core/live-demand), or stop the buses (null). In the order startBuses ran it: keep only the ready cities'
   * pollers (with none ready, detach the view without stopping); the predictor, road shapes and models; a new View when the key
   * changed; the simulator's stop; `onView`; the subscription; the pollers; the journey's share-or-own choice (`syncJourney`, once, after
   * the pollers changed, also when no city is ready); a redraw. The caller checks there is a layer first.
   */
  setDemand(d: FleetDemand | null): void {
    if (!d) {
      this.eventFeed.stop();
      if (this.stop()) this.deps.layer()?.detach();
      return;
    }
    const layer = this.deps.layer()!;
    this.retain(d.ready);
    if (!d.ready.length) {
      if (this.key !== null) layer.detach();
      this.dropView();
      this.syncJourney();
      return;
    }
    this.ensurePredictor();
    // Road-following shapes load in the background, per city; until then (or if a city's cannot load, retried on the next stop) buses
    // match to plain stop-to-stop shapes.
    this.deps.needShapes(d.cities);
    this.loadModels(d.cities);
    if (this.key !== d.key) layer.attach(this.openView(d.key, this.deps.viewOptions(d.scope))!, d.scope);
    this.current?.focus(d.simulateFor ? { kind: 'stop', locationIds: d.simulateFor } : null);
    this.deps.onView();
    this.watch();
    this.restart(d.ready, d.periodMs);
    this.syncJourney(); // once, after both pollers changes: a journey poller is not started between them only to stop again
    layer.wake();
  }

  /** Stop the GPS pollers of cities not in `keep`. */
  retainPollers(keep: readonly City[]): void {
    this.retain(keep);
    this.syncJourney();
  }
  /** Poll each of `cities` every `periodMs` (core/live-demand GPS_POLL_MS), into the predictor; a city polled at another period restarts. */
  startPollers(cities: readonly City[], periodMs: number): void {
    this.restart(cities, periodMs);
    this.syncJourney();
  }
  private retain(keep: readonly City[]) {
    for (const [src, { poller }] of this.pollers) {
      if (!keep.includes(src)) {
        poller.stop();
        this.pollers.delete(src);
      }
    }
  }
  private restart(cities: readonly City[], periodMs: number) {
    const pr = this.ensurePredictor();
    for (const src of cities) {
      const running = this.pollers.get(src);
      if (running?.periodMs === periodMs) continue;
      running?.poller.stop();
      this.startPoller(src, pr, periodMs);
    }
  }
  private startPoller(src: City, pr: Predictor, periodMs: number) {
    const feed = this.deps.feeds[src]!;
    const bp = this.deps.poller(
      signal => feed(pr.index, signal),
      batch => {
        pr.ingest(batch);
        this.noteVehicles(batch);
        this.deps.onBatch(batch);
      },
      { periodMs, onError: e => this.deps.onFeedError(src, e, 'buses'), cadence: new GpsCadence(periodMs) },
    );
    this.pollers.set(src, { poller: bp, periodMs });
    bp.start();
  }
  /**
   * Fetch a route's buses before anything draws them (its entry motion is still running): the predictor, its subscription, the poller at
   * the route purpose's period.
   */
  prime(city: City): void {
    this.ensurePredictor();
    this.watch();
    this.startPollers([city], GPS_POLL_MS.route);
  }
  /** Subscribe `onChange` to the predictor, once. */
  watch(): void {
    if (!this.pr) return;
    this.unsub ??= this.pr.subscribe(() => this.deps.onChange());
  }

  /** A new View for `key` when it differs from the attached one (the caller attaches it), else null. */
  openView(key: string, opts: FleetViewOptions): FleetView | null {
    if (this.key === key) return null;
    this.current = this.ensurePredictor().view(opts);
    this.key = key;
    return this.current;
  }
  /** The caller detached the view without stopping the buses (no city ready, a route card's entry motion): the next `openView` makes a new one. */
  dropView(): void {
    this.key = null;
  }
  /**
   * Stop every GPS poller and the subscription and drop the view; true when a view was attached (the caller detaches it). Models stay.
   * The journey bar's GPS goes on (on its own poller if it shared one of the map's).
   */
  stop(): boolean {
    for (const { poller } of this.pollers.values()) poller.stop();
    this.pollers.clear();
    this.syncJourney();
    this.unsub?.();
    this.unsub = null;
    const attached = this.key !== null;
    this.key = null;
    this.current = null;
    return attached;
  }
}

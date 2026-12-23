// Shared presentation controller over TPBusRenderer (Contract §§2–9).
// Pure TypeScript: zero MapLibre, Capacitor, or DOM imports (enforced by ESLint).
import { sameData } from '../core/same-data';
import {
  CONTEXT_PARTS,
  mergeContext,
  type ContextPart,
  type ContextReplace,
  CameraStateTracker,
  FleetPathSync,
  currentTapCandidates,
  resolveRestorationCamera,
  type BasemapState,
  type BikeCountsState,
  type BikeStationsState,
  type MetroLayerState,
  type CameraAxes,
  type CameraCheckpoint,
  type CameraCommand,
  type FitConstraints,
  type FitTarget,
  type FleetState,
  type FramingWatch,
  type FramingWatchState,
  type GeoBounds,
  type HitTarget,
  type Insets,
  type InteractionPolicy,
  type LocationPresentation,
  type PathGeometrySource,
  type PathRef,
  type RenderProfile,
  type RendererCapabilities,
  type RendererDiagnostics,
  type RendererEvent,
  type RendererStatus,
  type RendererStyleConfig,
  type SceneSnapshot,
  type SceneTransaction,
  type SignalHead,
  type TPBusRenderer,
  type TapEvent,
  type TransitContext,
  type VehicleTrack,
  type Viewport,
} from '../renderer-api';
import type { Direction, Id } from '../core/types';
import type { VehicleKey } from '../core/prediction/types';

export interface ScenePresenterCallbacks {
  onStatus?: (status: RendererStatus) => void;
  onStopTap?: (placeId: Id, locationId: Id) => void;
  onStopChoose?: (options: readonly { placeId: Id; locationId: Id; screenDistancePt: number }[]) => void;
  /** A route stop tapped: its marker, or (`viaCallout`) a callout whose target it is, which the host may resolve to another visit. */
  onRouteStopTap?: (routeId: Id, direction: Direction, occurrence: number, locationId: Id, viaCallout?: boolean) => void;
  onVehicleTap?: (vehicleId: VehicleKey) => void;
  onSignalTap?: (signalId: Id) => void;
  /** A YouBike station tapped (a renderer that reports `bikeStations`). */
  onBikeStationTap?: (stationId: Id) => void;
  /**
   * The MRT stations near a tap (§21), found by the page from the tap's coordinate (no renderer reports them): each `metroStation`
   * target ranks with the renderer's own. Absent: none.
   */
  metroHitsAt?: (coordinate: readonly [number, number]) => readonly HitTarget[];
  /** An MRT station tapped: the id of the disc tapped (its first station id). */
  onMetroStationTap?: (markId: Id) => void;
  onEmptyMapTap?: (coordinate: readonly [number, number]) => void;
  /** A long press (renderers that send it): where, in the map view, and the stop under it, if one is. */
  onLongPress?: (
    coordinate: readonly [number, number],
    point: { x: number; y: number },
    stop: { placeId: Id; locationId: Id } | null,
  ) => void;
  /** The person touched the map: a tap (on anything, or on nothing), a long press or the start of a gesture. */
  onTouched?: () => void;
  onGestureStarted?: (axes: readonly ('center' | 'zoom' | 'bearing' | 'tilt')[], camera: CameraAxes) => void;
  onGestureEnded?: (axes: readonly ('center' | 'zoom' | 'bearing' | 'tilt')[], camera: CameraAxes) => void;
  onCameraSettled?: (camera: CameraAxes, userInitiated: boolean) => void;
  onCommandEnded?: (commandId: string, outcome: 'completed' | 'interrupted' | 'superseded' | 'rejected') => void;
  /** A framing watch's target crossed the band boundary (from an event or a camera checkpoint). */
  onFramingWatchChanged?: (watch: FramingWatchState) => void;
}

const AMBIGUOUS_STOP_CLUSTER_PT = 14;

export class ScenePresenter {
  private renderer: TPBusRenderer & Partial<RendererDiagnostics>;
  private unsub: (() => void) | null = null;
  private generation: number;
  private revision = 0;
  private commandSeq = 0;
  private activeCommandId: string | null = null;
  private fleetSync: FleetPathSync;
  readonly cameraTracker = new CameraStateTracker();
  private status: RendererStatus;
  private scene: SceneSnapshot;
  private styleConfig?: RendererStyleConfig;
  private callbacks: ScenePresenterCallbacks;
  private lastKnownCamera: CameraAxes;
  private resyncBudget = 3;
  /** Context resends left for `missingRouteShape`; refilled when the app changes the context. */
  private shapeResyncBudget = 3;
  private lastVisibleBounds: GeoBounds | null = null;
  private watchStates = new Map<string, boolean>();
  /**
   * Each context part as this generation's renderer was last sent it (snapshot or transaction), or null when it may hold anything (after
   * a rejection): contract §19 C3. A flush sends only the parts that differ. `contextDirty`: the desired context changed since.
   */
  private sentParts: Partial<Record<ContextPart, unknown>> | null = null;
  private contextDirty = false;
  private flushQueued = false;
  /** An epoch advance requested with a context change that is not sent yet. */
  private pendingEpoch: number | undefined = undefined;
  /**
   * State parts (basemap, interaction, …) committed while a context transaction is pending: they go in that transaction, so one action
   * sends one atomic transaction instead of flushing the context before each of them and again after the next context change.
   */
  private pendingReplace: Omit<SceneTransaction['replace'], 'context' | 'fleet'> = {};
  /** What the current renderer reported at initialize; null until it has. */
  private capabilities: RendererCapabilities | null = null;
  /** What the current renderer said it can do at `initialize` (the previous one's during a recovery), or null before it answered. */
  get rendererCapabilities(): RendererCapabilities | null {
    return this.capabilities;
  }

  constructor(opts: {
    renderer: TPBusRenderer & Partial<RendererDiagnostics>;
    generation?: number;
    initialCamera: CameraAxes;
    initialScene: SceneSnapshot;
    styleConfig?: RendererStyleConfig;
    callbacks?: ScenePresenterCallbacks;
  }) {
    this.renderer = opts.renderer;
    this.generation = opts.generation ?? 1;
    this.fleetSync = new FleetPathSync(this.generation);
    this.scene = opts.initialScene;
    this.lastKnownCamera = { ...opts.initialCamera, center: [opts.initialCamera.center[0], opts.initialCamera.center[1]] };
    this.styleConfig = opts.styleConfig;
    this.callbacks = opts.callbacks ?? {};
    this.status = { generation: this.generation, phase: 'initializing', basemap: 'loading' };
  }

  get currentGeneration(): number {
    return this.generation;
  }

  get currentRevision(): number {
    return this.revision;
  }

  get contextEpoch(): number {
    return this.scene.contextEpoch;
  }

  get currentStatus(): RendererStatus {
    return this.status;
  }

  get currentCamera(): CameraAxes {
    return this.cameraTracker.checkpoint?.axes ?? this.lastKnownCamera;
  }

  get currentScene(): SceneSnapshot {
    return this.scene;
  }

  /** The ground visible in the framing band at the latest checkpoint that reported it (backend projection), or null. */
  get visibleBounds(): GeoBounds | null {
    return this.lastVisibleBounds;
  }

  /** Whether a framing watch's target was inside the band at the latest report; undefined before any report. */
  watchInside(id: string): boolean | undefined {
    return this.watchStates.get(id);
  }

  get diagnostics(): Partial<RendererDiagnostics> {
    return this.renderer;
  }

  setCallbacks(callbacks: ScenePresenterCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  async start(): Promise<RendererCapabilities> {
    this.unsub?.();
    this.unsub = this.renderer.subscribe(event => this.onEvent(event));
    const seedCamera = resolveRestorationCamera({
      checkpoint: this.cameraTracker.checkpoint,
      contextEpoch: this.scene.contextEpoch,
      initialFallback: this.lastKnownCamera,
    });
    const initFleet = this.fleetSync.prepareFullReplay(this.scene.fleet.tracks);
    this.scene = { ...this.scene, fleet: initFleet };
    this.markContextSent();
    // The previous renderer's capabilities stand until the new one answers, so a stop tap during recovery is not dropped.
    this.capabilities = await this.renderer.initialize({
      generation: this.generation,
      initialCamera: seedCamera,
      initialScene: this.scene,
      ...(this.styleConfig ? { styleConfig: this.styleConfig } : {}),
    });
    return this.capabilities;
  }

  /**
   * Recreate or replace the renderer instance cleanly (e.g. WebContent/surface recovery).
   * Increments generation, resets path delivery knowledge, replays desired scene + paths,
   * and restores from the compatible camera checkpoint without replaying old commands.
   */
  async attachReplacement(nextRenderer: TPBusRenderer & Partial<RendererDiagnostics>): Promise<RendererCapabilities> {
    this.unsub?.();
    this.unsub = null;
    try {
      await this.renderer.dispose();
    } catch {
      // Previous instance may already be dead.
    }
    this.generation += 1;
    this.revision = 0;
    this.activeCommandId = null;
    this.renderer = nextRenderer;
    this.fleetSync.resetForGeneration(this.generation);
    // The desired fleet still holds the old generation's refs: re-mint them for the new generation; start() replays every path.
    this.scene = { ...this.scene, fleet: { tracks: this.fleetSync.remint(this.scene.fleet.tracks) } };
    this.watchStates.clear();
    this.status = { generation: this.generation, phase: 'recovering', basemap: 'loading' };
    return this.start();
  }

  /**
   * Advance interaction context epoch ONLY when tap/camera meaning changes (stop/route/mode/journey transition). The advance goes with
   * the context transaction of this task (see updateTransitContext): at its end, or before a camera command or a fleet update.
   */
  advanceContextEpoch(): number {
    const next = this.scene.contextEpoch + 1;
    this.pendingEpoch = next;
    this.scene = { ...this.scene, contextEpoch: next };
    this.queueFlush();
    return next;
  }

  updateViewport(viewport: Viewport): void {
    this.commit({ replace: { viewport } });
  }

  updateBasemap(basemap: BasemapState): void {
    this.commit({ replace: { basemap } });
  }

  /**
   * The context is the heaviest part of the scene (every boarding side in the city, about 2 MB as JSON) and one user action often sets
   * several of its parts in a row (a stop open set stops, lanes, callouts, route, islands, lanes again and crossings: eight whole contexts,
   * five of them unchanged). So it is not sent at once: the desired state changes now, and the renderer gets one transaction when the task
   * ends (or before a camera command or a fleet update, so order and epochs hold), and none when the context is the one it already has.
   * State parts and epoch advances made meanwhile go in that same transaction.
   */
  updateTransitContext(context: TransitContext, advanceEpoch = false): void {
    if (advanceEpoch) this.pendingEpoch = this.scene.contextEpoch + 1;
    this.scene = { ...this.scene, context, contextEpoch: this.pendingEpoch ?? this.scene.contextEpoch };
    this.contextDirty = true;
    this.shapeResyncBudget = 3;
    this.queueFlush();
  }

  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      this.flushContext();
    });
  }

  /** Whether a transaction is waiting for the end of the task: a context change, an epoch advance or state parts committed with them. */
  private get flushPending(): boolean {
    return this.contextDirty || this.pendingEpoch !== undefined || Object.keys(this.pendingReplace).length > 0;
  }

  /**
   * Send what changed since the last transaction as one transaction: the context if it differs from what the renderer has, the epoch
   * advance, and the state parts committed meanwhile (see updateTransitContext).
   */
  flushContext(): void {
    if (!this.flushPending) return;
    const changed = this.contextDirty ? this.dirtyParts() : undefined;
    const epoch = this.pendingEpoch;
    const parts = this.pendingReplace;
    this.contextDirty = false;
    this.pendingEpoch = undefined;
    this.pendingReplace = {};
    if (!changed && epoch === undefined && Object.keys(parts).length === 0) return;
    this.sendTransaction({
      ...(epoch !== undefined ? { contextEpoch: epoch } : {}),
      replace: { ...(changed ? { context: changed } : {}), ...parts },
    });
  }

  /**
   * The desired context's parts the renderer does not hold (contract §19 C3, C4: a part that has not changed is never sent), or undefined
   * when it holds them all. An optional part left out of the desired context (`routeStops`, `callouts`) is none, sent as `[]`.
   */
  private dirtyParts(): ContextReplace | undefined {
    const sent = this.sentParts;
    const out: Record<string, unknown> = {};
    for (const part of CONTEXT_PARTS) {
      const value = this.scene.context[part] ?? [];
      if (sent && part in sent && (sent[part] === value || sameData(sent[part], value))) continue;
      out[part] = value;
    }
    return Object.keys(out).length ? (out as ContextReplace) : undefined;
  }

  updateContextPart(part: ContextReplace, advanceEpoch = false): void {
    // The desired context stays whole; the flush sends the renderer only the parts that changed.
    this.updateTransitContext(mergeContext(this.scene.context, part), advanceEpoch);
  }

  /** The immutable generation-scoped PathRef for a route shape, keyed by a stable shape key (pattern plus shape version). */
  pathRefFor(shapeKey: string, geometry: PathGeometrySource | (() => PathGeometrySource)): PathRef {
    return this.fleetSync.refFor(shapeKey, geometry);
  }

  updateFleet(tracks: readonly VehicleTrack[]): void {
    const fleet = this.fleetSync.prepare(tracks);
    this.resyncBudget = 3;
    this.commit({ replace: { fleet } });
  }

  updateSignals(heads: readonly SignalHead[]): void {
    this.commit({ replace: { signals: { heads } } });
  }

  /** The bike station layer and its live counts (§20): each sent only to a renderer that draws it (the host sends the layer again once
   *  one reports it). */
  updateBikes(parts: { bikes?: BikeStationsState; bikeCounts?: BikeCountsState }): void {
    const caps = this.capabilities;
    if (!caps?.bikeStations || (parts.bikeCounts && !caps.bikeCounts)) return;
    this.commit({ replace: parts });
  }

  /** The MRT layer (§21): sent only to a renderer that switches it (the host sends it again once one reports it). */
  updateMetro(metro: MetroLayerState): void {
    if (!this.capabilities?.metroLayer) return;
    this.commit({ replace: { metro } });
  }

  updateLocation(location: LocationPresentation): void {
    this.commit({ replace: { location } });
  }

  updateInteraction(interaction: InteractionPolicy): void {
    this.commit({ replace: { interaction } });
  }

  updateProfile(profile: RenderProfile): void {
    this.commit({ replace: { profile } });
  }

  /** Replace the framing watches (see FramingWatch). States of removed watches are forgotten. */
  updateWatches(watches: readonly FramingWatch[]): void {
    const ids = new Set(watches.map(w => w.id));
    for (const id of [...this.watchStates.keys()]) if (!ids.has(id)) this.watchStates.delete(id);
    this.commit({ replace: { watches } });
  }

  /** Request a one-shot camera move by explicit axes. Returns the command ID. */
  moveCamera(
    axes: Partial<CameraAxes>,
    opts: { source: CameraCommand['source']; durationMs?: number; framingInsets?: Insets; continues?: boolean },
  ): string {
    this.flushContext(); // the renderer must know the context (and epoch) the command is stamped with
    const id = `cam-${this.generation}-${++this.commandSeq}`;
    this.activeCommandId = id;
    const ms = opts.durationMs ?? 0;
    const cmd: CameraCommand = {
      id,
      generation: this.generation,
      contextEpoch: this.scene.contextEpoch,
      source: opts.source,
      target: { kind: 'axes', axes },
      ...(opts.framingInsets ? { framingInsets: opts.framingInsets } : {}),
      transition: ms > 0 ? { kind: 'animate', durationMs: ms, ...(opts.continues ? { continues: true } : {}) } : { kind: 'instant' },
    };
    this.renderer.requestCamera(cmd);
    return id;
  }

  /** Request a one-shot native camera fit over required/preferred targets. Returns the command ID. */
  fitCamera(
    targets: readonly FitTarget[],
    constraints: FitConstraints,
    opts: { source: CameraCommand['source']; durationMs?: number; framingInsets?: Insets },
  ): string {
    this.flushContext();
    const id = `fit-${this.generation}-${++this.commandSeq}`;
    this.activeCommandId = id;
    const ms = opts.durationMs ?? 550;
    const cmd: CameraCommand = {
      id,
      generation: this.generation,
      contextEpoch: this.scene.contextEpoch,
      source: opts.source,
      target: { kind: 'fit', targets, constraints },
      ...(opts.framingInsets ? { framingInsets: opts.framingInsets } : {}),
      transition: ms > 0 ? { kind: 'animate', durationMs: ms } : { kind: 'instant' },
    };
    this.renderer.requestCamera(cmd);
    return id;
  }

  /** Whether the renderer carries on its camera's movement for a continuing command (its `continuousCamera`). */
  get continuousCamera(): boolean {
    return !!this.capabilities?.continuousCamera;
  }

  cancelActiveCamera(): void {
    if (!this.activeCommandId) return;
    const id = this.activeCommandId;
    this.activeCommandId = null;
    this.flushContext(); // state parts committed before the cancel reach the renderer before it, as when each was sent at once
    this.renderer.cancelCamera(id);
  }

  async suspend(): Promise<void> {
    this.flushContext();
    await this.renderer.suspend();
  }

  async resume(): Promise<void> {
    const replayFleet = this.fleetSync.prepareFullReplay(this.scene.fleet.tracks);
    this.scene = { ...this.scene, fleet: replayFleet };
    this.markContextSent();
    this.revision += 1;
    await this.renderer.resume({ revision: this.revision, snapshot: this.scene });
  }

  /** A snapshot is about to carry the whole desired scene: nothing is left to flush. */
  private markContextSent(): void {
    this.contextDirty = false;
    this.pendingEpoch = undefined;
    this.pendingReplace = {};
    const c = this.scene.context;
    this.sentParts = Object.fromEntries(CONTEXT_PARTS.map(part => [part, c[part] ?? []]));
  }

  async dispose(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
    await this.renderer.dispose();
  }

  private commit(input: { replace: SceneTransaction['replace'] }): void {
    // A state part equal to the one the renderer has is not sent again: the sheet's animation sets the profile and the viewport on every
    // frame, and each transaction costs a bridge message, a native apply and a sceneApplied event back. Fleet and context have their own sync.
    // (While a transaction is pending, `scene` already holds its parts: a part equal to the pending one is not added again.)
    const replace = { ...input.replace };
    for (const part of DEDUPED_PARTS) {
      if (replace[part] !== undefined && sameData(replace[part], this.scene[part])) delete replace[part];
    }
    // A context change, epoch advance or state part is waiting for the end of this task: a state part joins that transaction, so the
    // action stays one atomic transaction. A fleet update goes after it on its own (its path sync assumes each update is sent at once).
    if (this.flushPending && !replace.fleet && !replace.context) {
      if (Object.keys(replace).length === 0) return;
      Object.assign(this.pendingReplace, replace);
      this.scene = { ...this.scene, ...replace, context: this.scene.context };
      return;
    }
    this.flushContext();
    if (Object.keys(replace).length === 0) return;
    this.sendTransaction({ replace });
  }

  private sendTransaction(input: { contextEpoch?: number; replace: SceneTransaction['replace'] }): void {
    this.revision += 1;
    const nextEpoch = input.contextEpoch ?? this.scene.contextEpoch;
    const tx: SceneTransaction = {
      generation: this.generation,
      revision: this.revision,
      ...(input.contextEpoch !== undefined ? { contextEpoch: input.contextEpoch } : {}),
      replace: input.replace,
    };
    this.scene = {
      ...this.scene,
      ...input.replace,
      context: mergeContext(this.scene.context, input.replace.context),
      contextEpoch: nextEpoch,
      fleet: input.replace.fleet ? { tracks: input.replace.fleet.tracks } : this.scene.fleet,
    };
    if (input.replace.context) {
      const sent = (this.sentParts ??= {});
      for (const part of CONTEXT_PARTS) if (input.replace.context[part] !== undefined) sent[part] = input.replace.context[part];
    }
    this.renderer.update(tx);
  }

  private onEvent(event: RendererEvent): void {
    if (event.kind === 'status') {
      if (event.status.generation !== this.generation) return;
      this.status = event.status;
      this.callbacks.onStatus?.(event.status);
      return;
    }

    if (event.generation !== this.generation) return;

    if (event.kind === 'tap' || event.kind === 'longPress' || event.kind === 'cameraGestureStarted') this.callbacks.onTouched?.();
    switch (event.kind) {
      case 'sceneApplied':
        return;
      case 'framingWatchChanged':
        this.noteWatch(event.watch);
        return;
      case 'sceneRejected':
        // A rejected transaction changed nothing, and later ones merged over an older context: every part counts as unsent (§19 C3). A
        // missing path rejects a fleet update, which never carries the context (commit sends it on its own).
        if (event.reason !== 'missingPath') this.sentParts = null;
        if (event.reason === 'missingPath' && event.recoverable && event.missingPaths?.length && this.resyncBudget > 0) {
          this.resyncBudget -= 1;
          this.fleetSync.markMissing(event.missingPaths);
          const resyncFleet: FleetState = this.fleetSync.prepare(this.scene.fleet.tracks, event.missingPaths);
          this.commit({ replace: { fleet: resyncFleet } });
        } else if (event.reason === 'missingRouteShape' && event.recoverable) {
          // The backend encoder now sends those shapes with their points (NativeRendererClient), so neither resend can miss again.
          if (this.shapeResyncBudget > 0) {
            this.shapeResyncBudget -= 1;
            this.flushContext();
            // The renderer rejected the whole transaction: its epoch advance and any state parts that went with the context (a route open
            // carries interaction and basemap) were lost too. Resend them all, small next to the context, at the current epoch (a
            // renderer that already has it keeps it), so camera commands stamped with it are not rejected for a stale epoch.
            const state: SceneTransaction['replace'] = {};
            for (const part of DEDUPED_PARTS) if (this.scene[part] !== undefined) Object.assign(state, { [part]: this.scene[part] });
            this.sendTransaction({ contextEpoch: this.scene.contextEpoch, replace: { context: this.scene.context, ...state } });
          }
          // Bus paths on those shapes, resent with their points as after a missing path. Not budgeted: fleet misses come without a
          // context change, which is what refills the budget, and a fleet that never got a path would lose its buses.
          const refs = this.fleetSync.refsOnRoadShapes(event.missingRouteShapes ?? []);
          if (refs.length) {
            this.fleetSync.markMissing(refs);
            this.commit({ replace: { fleet: this.fleetSync.prepare(this.scene.fleet.tracks, refs) } });
          }
        }
        return;
      case 'cameraGestureStarted':
        this.cameraTracker.onCameraEvent(event);
        this.lastKnownCamera = event.checkpoint.axes;
        this.noteCheckpoint(event.checkpoint);
        this.callbacks.onGestureStarted?.(event.axes, event.checkpoint.axes);
        return;
      case 'cameraGestureAxesChanged':
        this.cameraTracker.onCameraEvent(event);
        this.lastKnownCamera = event.checkpoint.axes;
        this.noteCheckpoint(event.checkpoint);
        return;
      case 'cameraGestureEnded':
        this.cameraTracker.onCameraEvent(event);
        this.lastKnownCamera = event.checkpoint.axes;
        this.noteCheckpoint(event.checkpoint);
        this.callbacks.onGestureEnded?.(event.axes, event.checkpoint.axes);
        this.callbacks.onCameraSettled?.(event.checkpoint.axes, true);
        return;
      case 'cameraCommandEnded':
        if (this.activeCommandId === event.commandId) this.activeCommandId = null;
        this.cameraTracker.onCameraEvent(event);
        if (event.checkpoint) {
          this.lastKnownCamera = event.checkpoint.axes;
          this.noteCheckpoint(event.checkpoint);
          if (event.outcome === 'completed') {
            this.callbacks.onCameraSettled?.(event.checkpoint.axes, false);
          }
        }
        this.callbacks.onCommandEnded?.(event.commandId, event.outcome);
        return;
      case 'tap':
        this.handleTap(event);
        return;
      case 'longPress': {
        if (event.generation !== this.generation) return;
        const stop = event.candidates.find((t): t is Extract<HitTarget, { kind: 'stop' }> => t.kind === 'stop' && this.isTargetPresent(t));
        this.callbacks.onLongPress?.(event.coordinate, event.point, stop ? { placeId: stop.placeId, locationId: stop.locationId } : null);
        return;
      }
    }
  }

  private noteCheckpoint(checkpoint: CameraCheckpoint): void {
    if (checkpoint.visibleBounds) this.lastVisibleBounds = checkpoint.visibleBounds;
    for (const w of checkpoint.watches ?? []) this.noteWatch(w);
  }

  private noteWatch(watch: FramingWatchState): void {
    if (!(this.scene.watches ?? []).some(w => w.id === watch.id)) return;
    const before = this.watchStates.get(watch.id);
    this.watchStates.set(watch.id, watch.inside);
    if (before !== watch.inside) this.callbacks.onFramingWatchChanged?.(watch);
  }

  /** Whether the app acts on a tap on this target (a target with no handler must not swallow a tap meant for one below it). */
  private isActionable(target: HitTarget): boolean {
    switch (target.kind) {
      case 'vehicle':
        return !!this.callbacks.onVehicleTap;
      case 'signal':
        return !!this.callbacks.onSignalTap;
      case 'bikeStation':
        return !!this.callbacks.onBikeStationTap;
      case 'metroStation':
        return !!this.callbacks.onMetroStationTap;
      case 'callout': {
        const c = this.scene.context.callouts?.find(x => x.id === target.id);
        return !!c?.target && (c.target.kind === 'stop' ? !!this.callbacks.onStopTap : !!this.callbacks.onRouteStopTap);
      }
      case 'stop':
        return !!(this.callbacks.onStopTap || this.callbacks.onStopChoose);
      case 'routeStop':
        return !!this.callbacks.onRouteStopTap;
      case 'map':
        return true;
    }
  }

  private handleTap(event: TapEvent): void {
    // The MRT stations' discs are style layers the renderer does not hit-test: the page adds them from the tap's coordinate.
    const metro = this.callbacks.metroHitsAt?.(event.coordinate) ?? [];
    const tap = metro.length ? { ...event, candidates: [...event.candidates, ...metro] } : event;
    const valid = currentTapCandidates(
      tap,
      { generation: this.generation, contextEpoch: this.scene.contextEpoch },
      target => this.isTargetPresent(target),
      target => this.isActionable(target),
    );
    if (!valid.length) return;
    const top = valid[0]!;
    if (top.kind === 'vehicle') {
      this.callbacks.onVehicleTap?.(top.id);
      return;
    }
    if (top.kind === 'callout') {
      const target = this.scene.context.callouts?.find(c => c.id === top.id)?.target;
      if (target?.kind === 'stop') this.callbacks.onStopTap?.(target.placeId, target.locationId);
      else if (target?.kind === 'routeStop')
        this.callbacks.onRouteStopTap?.(target.routeId, target.direction, target.occurrence, target.locationId, true);
      return;
    }
    if (top.kind === 'routeStop') {
      this.callbacks.onRouteStopTap?.(top.routeId, top.direction, top.occurrence, top.locationId);
      return;
    }
    if (top.kind === 'stop') {
      const nearbyStops = valid.filter(
        (t): t is Extract<HitTarget, { kind: 'stop' }> =>
          t.kind === 'stop' && t.screenDistancePt <= top.screenDistancePt + AMBIGUOUS_STOP_CLUSTER_PT,
      );
      const uniquePlaces = new Map<string, Extract<HitTarget, { kind: 'stop' }>>();
      for (const s of nearbyStops) {
        if (!uniquePlaces.has(s.placeId)) uniquePlaces.set(s.placeId, s);
      }
      if (uniquePlaces.size > 1 && this.callbacks.onStopChoose) {
        this.callbacks.onStopChoose([...uniquePlaces.values()]);
      } else {
        this.callbacks.onStopTap?.(top.placeId, top.locationId);
      }
      return;
    }
    if (top.kind === 'signal') {
      this.callbacks.onSignalTap?.(top.id);
      return;
    }
    if (top.kind === 'bikeStation') {
      this.callbacks.onBikeStationTap?.(top.id);
      return;
    }
    if (top.kind === 'metroStation') {
      this.callbacks.onMetroStationTap?.(top.id);
      return;
    }
    this.callbacks.onEmptyMapTap?.(tap.coordinate);
  }

  private isTargetPresent(target: HitTarget): boolean {
    switch (target.kind) {
      case 'map':
        return true;
      case 'vehicle':
        return this.scene.fleet.tracks.some(t => t.id === target.id);
      case 'stop':
        // A renderer with its own stop catalog draws (and hits) sides the context does not carry (§17); the app drops a place it lacks.
        return (
          !!this.capabilities?.stopCatalog ||
          this.scene.context.stops.some(s => s.placeId === target.placeId && s.locationId === target.locationId)
        );
      case 'routeStop':
        return (this.scene.context.routeStops ?? []).some(
          s =>
            s.routeOccurrence?.routeId === target.routeId &&
            s.routeOccurrence.direction === target.direction &&
            s.routeOccurrence.occurrence === target.occurrence,
        );
      case 'signal':
        return this.scene.signals.heads.some(h => h.id === target.id);
      case 'bikeStation':
        return !!this.scene.bikes?.visible;
      case 'metroStation':
        // the free map's layer only: with a stop or route open (the faint set) the stops lead
        return !!this.scene.metro?.visible && !this.scene.metro.dim;
      case 'callout':
        return (this.scene.context.callouts ?? []).some(c => c.id === target.id);
    }
  }
}

/** State parts the presenter does not resend when unchanged (commit). */
const DEDUPED_PARTS = [
  'viewport',
  'basemap',
  'signals',
  'location',
  'interaction',
  'profile',
  'watches',
  'bikes',
  'bikeCounts',
  'metro',
] as const;

// Slim GlJsRenderer implementing TPBusRenderer + RendererDiagnostics (Contract §§1, 3, 11).
// Used by conformance tests and ready for the GL JS consumer cutover without letting GL JS dictate native contracts.
import {
  DEFAULT_STYLE_CONFIG,
  RENDERER_PROTOCOL_VERSION,
  mergeContext,
  StyleConfigStore,
  sortHitCandidates,
  framingBandCorners,
  insideFramingBand,
  invalidSceneParts,
  validLonLat,
  boundsOf,
  type CameraAxes,
  type CameraAxis,
  type CameraCheckpoint,
  type CameraCommand,
  type FramingWatchState,
  type CameraOutcome,
  type HitTarget,
  type Insets,
  type MotionPath,
  type PathRef,
  type RendererCapabilities,
  type RendererConfig,
  type RendererDiagnostics,
  type RendererDiagnosticsSnapshot,
  type RendererEvent,
  type RendererStatus,
  type RendererStyleConfig,
  type SceneReplay,
  type SceneSnapshot,
  type SceneTransaction,
  type SignalHead,
  type TransitContext,
  type TPBusRenderer,
  type BasemapState,
  type BikeCountsState,
  type BikeStationsState,
  type MetroLayerState,
  type LocationPresentation,
  type RenderProfile,
  type Viewport,
  type VehicleTrack,
} from '../renderer-api';
import { trackPosition, type FleetTrack } from '../core/fleet-motion';
import { fitCamera } from './camera-fit';
import { sameData } from '../core/same-data';

/** The scene's parts as GL JS draws them (step 3.6b: backends/gl-js/gl-scene-feed.ts), each handed over when it changed. */
export interface GlSceneDrawing {
  drawContext(context: TransitContext): void;
  setViewport(viewport: Viewport): void;
  setLocation(location: LocationPresentation): void;
  setBasemap(basemap: BasemapState): void;
  setProfile(profile: RenderProfile): void;
  /**
   * The committed fleet: every track with its path (contract §7). The backend moves each bus along it on its own clock (fleet-motion.ts,
   * the native renderers' motion) and draws it; sent again whenever the tracks change.
   */
  setFleet(fleet: readonly FleetTrack[]): void;
  /** The scene's signal heads (contract §7), with their web map look (`signalDetail`); the backend ticks their countdowns itself. */
  setSignals(heads: readonly SignalHead[]): void;
  /** The bike station layer (contract §20): shown or hidden, and the open card's station. Absent: the driver draws no stations. */
  setBikes?(bikes: BikeStationsState | undefined): void;
  setBikeCounts?(counts: BikeCountsState | undefined): void;
  /** The MRT layer (contract §21): which of its style layers show. Absent: the driver has no MRT layer. */
  setMetro?(metro: MetroLayerState | undefined): void;
}

/** An animated command that carries on the camera's movement (CameraCommand `continues`). */
const isContinuing = (c: CameraCommand) => c.transition.kind === 'animate' && c.transition.continues === true;

/** Minimal MapLibre GL JS surface driven by GlJsRenderer (injectable for deterministic tests). */
export interface GlMapDriver extends GlSceneDrawing {
  getCamera(): CameraAxes;
  /** `continues`: carry on a continuing move still running instead of stopping it, at a constant speed (CameraCommand `continues`). */
  setCamera(axes: CameraAxes, insets: Insets, durationMs: number, onEnd?: () => void, continues?: boolean): void;
  stopCamera(): void;
  setInteraction(policy: { pan: boolean; zoom: boolean; rotate: boolean; pitch: boolean; doubleTapZoom: boolean }): void;
  setVisible(visible: boolean): void;
  onGesture(callbacks: {
    onStart: (axes: CameraAxis[], cam: CameraAxes) => void;
    onEnd: (axes: CameraAxis[], cam: CameraAxes) => void;
  }): () => void;
  onTap(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void;
  /** A long press (optional: a test driver need not have one). */
  onLongPress?(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void;
  onBasemapUsable(cb: () => void): () => void;
  onFrame(cb: () => void): () => void;
  /** Screen point (logical pt from the map's top-left) of a coordinate under the current camera (MapLibre `project`). */
  project(lonLat: readonly [number, number]): { x: number; y: number };
  /** Coordinate under a screen point (MapLibre `unproject`). */
  unproject(point: { x: number; y: number }): [number, number];
  /** Each frame the backend's bus layer draws (its canvas, not a map frame): its vehicles moved while the camera may rest. */
  onFleetFrame?(cb: () => void): () => void;
  dispose(): void;
}

function pathGeomEqual(a: MotionPath, b: MotionPath): boolean {
  if (a.points.length !== b.points.length || a.cumulativeMetres.length !== b.cumulativeMetres.length) return false;
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i]![0] !== b.points[i]![0] || a.points[i]![1] !== b.points[i]![1]) return false;
    if (a.cumulativeMetres[i] !== b.cumulativeMetres[i]) return false;
  }
  return true;
}

// GL JS advertises no road-shape store, so all lines must still have valid inline geometry.
function invalidRoutes(routes: TransitContext['routes'] | undefined): boolean {
  return !!routes?.some(r => !Array.isArray(r.points) || r.points.length < 2 || !r.points.every(validLonLat));
}

export class GlJsRenderer implements TPBusRenderer, RendererDiagnostics {
  private listeners = new Set<(event: RendererEvent) => void>();
  private unsubs: (() => void)[] = [];
  private status: RendererStatus = { generation: 0, phase: 'initializing', basemap: 'loading' };
  private revision = 0;
  private paths = new Map<string, MotionPath>();
  private pathOrder: string[] = [];
  private maxCachedPaths: number;
  private pending?: CameraCommand;
  private commandIds = new Set<string>();
  private configStore = new StyleConfigStore();
  private scene?: SceneSnapshot;
  private basemapFrames = 0;
  private overlayFrames = 0;
  private overlayMotionTicks = 0;
  private bridgeIn = 0;
  private bridgeOut = 0;
  private gestureSeq = 0;
  private tapSeq = 0;
  private activeGestureId: string | null = null;
  /** The device clock the tracks' epochs are on, when the renderer runs live (platform.ts: `now`); else a clock stepped by `stepOverlay`. */
  private liveClock: (() => number) | null;
  private epochAnchorMs: number;
  private monoOffsetMs = 0;
  private lastWatch = new Map<string, boolean>();
  private fovDeg?: number;

  constructor(
    private driver: GlMapDriver,
    /**
     * `fovDeg`: the map's vertical field of view, for camera fits (camera-fit.ts; FOV_DEG, the app's GL JS map, by default). `now`: the
     * device clock the tracks are on (the app passes it); without it the renderer's clock starts at `initialEpochMs` and moves only by
     * `stepOverlay` (the conformance tests' deterministic clock).
     */
    opts: { maxCachedPaths?: number; now?: () => number; initialEpochMs?: number; fovDeg?: number } = {},
  ) {
    this.fovDeg = opts.fovDeg;
    this.maxCachedPaths = opts.maxCachedPaths ?? DEFAULT_STYLE_CONFIG.preferences.maxCachedPaths;
    this.liveClock = opts.now ?? null;
    this.epochAnchorMs = opts.initialEpochMs ?? (opts.now ?? Date.now)();
  }

  async initialize(config: RendererConfig): Promise<RendererCapabilities> {
    this.bridgeIn++;
    if (config.protocolVersion !== undefined && config.protocolVersion !== RENDERER_PROTOCOL_VERSION) {
      throw new Error(`TPBusRenderer protocol mismatch: expected ${RENDERER_PROTOCOL_VERSION}, got ${config.protocolVersion}`);
    }
    if (config.styleConfig) this.configStore.activate(config.styleConfig);
    this.status = { generation: config.generation, phase: 'ready', basemap: 'loading' };
    this.revision = 0;
    this.scene = undefined;
    this.activeGestureId = null;
    this.lastWatch.clear();
    this.paths.clear();
    this.pathOrder = [];
    this.commandIds.clear();
    this.pending = undefined;
    this.unsubs.forEach(u => u());
    this.unsubs = [];

    const check = this.validateScene(config.generation, config.initialScene);
    if (!check.ok) {
      this.status = { generation: config.generation, phase: 'failed', basemap: 'unavailable' };
      this.emit({ kind: 'status', status: this.status });
      this.emit({
        kind: 'sceneRejected',
        generation: config.generation,
        revision: 0,
        reason: check.reason,
        ...(check.missingPaths ? { missingPaths: check.missingPaths } : {}),
        recoverable: check.reason === 'missingPath',
      });
      return {
        closeUpVehicleQuads: false,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
        stopCatalog: true,
        routeShapes: false,
        vehicleDetail: true,
        signalDetail: true,
      };
    }

    this.commitPaths(check.staged, config.initialScene.fleet.tracks);
    this.scene = { ...config.initialScene, fleet: { tracks: config.initialScene.fleet.tracks } };
    this.driver.setFleet(this.fleetTracks(this.scene.fleet.tracks));
    this.driver.setCamera(config.initialCamera, config.initialScene.viewport.framingInsets, 0);
    this.driver.setInteraction(config.initialScene.interaction);
    this.driver.setVisible(config.initialScene.profile.visibility === 'visible');
    this.drawScene(this.scene);

    this.unsubs.push(
      this.driver.onFrame(() => {
        this.basemapFrames++;
        this.reportWatchCrossings();
      }),
      this.driver.onFleetFrame?.(() => this.reportWatchCrossings()) ?? (() => {}),
      this.driver.onBasemapUsable(() => {
        if (this.status.basemap !== 'usable') {
          this.status = { ...this.status, basemap: 'usable' };
          this.emit({ kind: 'status', status: this.status });
        }
      }),
      this.driver.onGesture({
        onStart: (axes, cam) => {
          if (!this.scene || this.status.phase !== 'ready') return;
          const gid = `gl-g-${this.status.generation}-${++this.gestureSeq}`;
          this.activeGestureId = gid;
          this.emit({
            kind: 'cameraGestureStarted',
            generation: this.status.generation,
            contextEpoch: this.scene.contextEpoch,
            gestureId: gid,
            axes,
            checkpoint: this.checkpoint(this.scene.contextEpoch, cam),
          });
          if (this.pending) this.finishCamera('interrupted', cam);
        },
        onEnd: (axes, cam) => {
          if (!this.scene || !this.activeGestureId) return;
          const gid = this.activeGestureId;
          this.activeGestureId = null;
          this.emit({
            kind: 'cameraGestureEnded',
            generation: this.status.generation,
            contextEpoch: this.scene.contextEpoch,
            gestureId: gid,
            axes,
            checkpoint: this.checkpoint(this.scene.contextEpoch, cam),
          });
        },
      }),
      this.driver.onLongPress?.((point, coord, hits) => {
        if (!this.scene || this.status.phase !== 'ready') return;
        this.emit({
          kind: 'longPress',
          generation: this.status.generation,
          contextEpoch: this.scene.contextEpoch,
          coordinate: coord,
          point,
          candidates: sortHitCandidates([...hits, { kind: 'map', coordinate: coord }]),
        });
      }) ?? (() => {}),
      this.driver.onTap((_pt, coord, hits) => {
        if (!this.scene || this.status.phase !== 'ready') return;
        const candidates = sortHitCandidates([...hits, { kind: 'map', coordinate: coord }]);
        this.emit({
          kind: 'tap',
          interactionId: `gl-tap-${this.status.generation}-${++this.tapSeq}`,
          generation: this.status.generation,
          sceneRevision: this.revision,
          contextEpoch: this.scene.contextEpoch,
          coordinate: coord,
          candidates,
        });
      }),
    );

    this.emit({ kind: 'status', status: this.status });
    return {
      closeUpVehicleQuads: false,
      tiltLevels: ['flat', 'tilted'],
      persistentOfflineBasemap: true,
      // Its driver draws the city's stops from the app's place list, in the page (platform.ts hands it over; gl-scene-feed.ts): the
      // host sends only the open place's sides (contract §17).
      stopCatalog: true,
      routeShapes: false,
      vehicleDetail: true, // its bus layer draws each bus's livery and report trail (backends/gl-js/bus-layer.ts)
      signalDetail: true, // its signal layer draws the web map's look of each head (backends/gl-js/signal-layer.ts)
      continuousCamera: true, // MapLibre's `easeId` (gl-map-driver.ts `setCamera`)
      bikeStations: !!this.driver.setBikes, // its bike layer, from the app's catalog (backends/gl-js/bike-layer.ts)
      bikeCounts: !!this.driver.setBikeCounts,
      metroLayer: !!this.driver.setMetro, // its MRT layer, from the style the page hands over (backends/gl-js/metro-layer.ts)
    };
  }

  update(transaction: SceneTransaction): void {
    this.bridgeIn++;
    if (!this.scene || this.status.phase === 'disposed') return;
    const { generation, revision, replace } = transaction;
    if (generation !== this.status.generation) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'staleGeneration', recoverable: false });
      return;
    }
    if (!Number.isInteger(revision) || revision <= this.revision) return;
    const nextEpoch = transaction.contextEpoch ?? this.scene.contextEpoch;
    if (!Number.isInteger(nextEpoch) || nextEpoch < this.scene.contextEpoch) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'invalidPayload', recoverable: false });
      return;
    }
    // The context parts it carries over the ones held (contract §19 C1), validated as the merged result (C7).
    const context = mergeContext(this.scene.context, replace.context);
    const routes = replace.context?.routes;
    const nullPart = replace.context && Object.values(replace.context).some(v => v === null); // clear a part with [], never null (C1)
    if (nullPart || invalidSceneParts({ ...replace, context }) || (routes !== this.scene.context.routes && invalidRoutes(routes))) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'invalidPayload', recoverable: false });
      return;
    }
    if (replace.fleet) {
      const check = this.validateFleet(generation, replace.fleet.paths, replace.fleet.tracks);
      if (!check.ok) {
        this.revision = revision;
        this.emit({
          kind: 'sceneRejected',
          generation,
          revision,
          reason: check.reason,
          ...(check.missingPaths ? { missingPaths: check.missingPaths } : {}),
          recoverable: check.reason === 'missingPath',
        });
        return;
      }
      this.commitPaths(check.staged, replace.fleet.tracks);
    }

    const previous = this.scene;
    const contextChanged = nextEpoch !== previous.contextEpoch;
    this.revision = revision;
    this.scene = {
      ...this.scene,
      ...replace,
      context: replace.context ? context : previous.context,
      fleet: { tracks: replace.fleet?.tracks ?? this.scene.fleet.tracks },
      contextEpoch: nextEpoch,
    };

    if (replace.interaction && !sameData(previous.interaction, replace.interaction)) this.driver.setInteraction(replace.interaction);
    if (replace.profile && previous.profile.visibility !== replace.profile.visibility) {
      this.driver.setVisible(replace.profile.visibility === 'visible');
    }
    this.drawScene(this.scene, previous);
    if (replace.fleet) this.driver.setFleet(this.fleetTracks(this.scene.fleet.tracks));

    if (contextChanged && this.pending && this.pending.contextEpoch !== nextEpoch) {
      this.driver.stopCamera();
      this.finishCamera('superseded');
    }
    this.emit({ kind: 'sceneApplied', generation, revision });
  }

  requestCamera(command: CameraCommand): void {
    this.bridgeIn++;
    if (command.generation !== this.status.generation || this.commandIds.has(command.id)) return;
    this.commandIds.add(command.id);
    if (this.status.phase !== 'ready' || !this.scene || command.contextEpoch !== this.scene.contextEpoch) {
      this.endCamera(command, 'rejected');
      return;
    }
    const instant = command.transition.kind === 'instant' || this.scene.profile.motion === 'reduced';
    const continues = !instant && isContinuing(command);
    if (this.pending) {
      // A continuing command carries on the continuing one in flight: the camera keeps moving, only its target changes. (One whose end
      // MapLibre has fired but the driver has not yet reported ends `superseded` here, and the new one starts afresh: harmless.)
      if (!continues || !isContinuing(this.pending)) this.driver.stopCamera();
      this.finishCamera('superseded');
    }
    this.pending = command;
    const targetAxes = this.resolveTarget(command);
    const insets = command.framingInsets ?? this.scene.viewport.framingInsets;
    const ms = command.transition.kind === 'instant' || this.scene.profile.motion === 'reduced' ? 0 : command.transition.durationMs;
    const cmdId = command.id;
    this.driver.setCamera(
      targetAxes,
      insets,
      ms,
      () => {
        if (this.pending?.id === cmdId) this.finishCamera('completed');
      },
      continues,
    );
    if (instant && this.pending?.id === cmdId) this.finishCamera('completed');
  }

  cancelCamera(commandId: string): void {
    this.bridgeIn++;
    if (this.pending?.id === commandId) {
      this.driver.stopCamera();
      this.finishCamera('interrupted');
    }
  }

  subscribe(listener: (event: RendererEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async suspend(): Promise<void> {
    if (this.status.phase !== 'ready') return;
    this.driver.stopCamera();
    this.finishCamera('interrupted');
    this.driver.setVisible(false);
    this.status = { ...this.status, phase: 'suspended' };
    this.emit({ kind: 'status', status: this.status });
  }

  async resume({ revision, snapshot }: SceneReplay): Promise<void> {
    if (this.status.phase !== 'suspended') return;
    if (Number.isInteger(revision) && revision >= this.revision && this.scene && snapshot.contextEpoch >= this.scene.contextEpoch) {
      const previous = this.scene;
      const check = this.validateScene(this.status.generation, snapshot);
      if (!check.ok) {
        this.emit({
          kind: 'sceneRejected',
          generation: this.status.generation,
          revision,
          reason: check.reason,
          ...(check.missingPaths ? { missingPaths: check.missingPaths } : {}),
          recoverable: check.reason === 'missingPath',
        });
      } else {
        this.commitPaths(check.staged, snapshot.fleet.tracks);
        this.revision = revision;
        this.scene = { ...snapshot, fleet: { tracks: snapshot.fleet.tracks } };
        this.drawScene(this.scene, previous);
        this.driver.setFleet(this.fleetTracks(this.scene.fleet.tracks));
        if (!sameData(previous.interaction, snapshot.interaction)) this.driver.setInteraction(snapshot.interaction);
      }
    }
    this.driver.setVisible(this.scene?.profile.visibility === 'visible');
    this.status = { ...this.status, phase: 'ready' };
    this.emit({ kind: 'status', status: this.status });
  }

  async dispose(): Promise<void> {
    if (this.status.phase === 'disposed') return;
    this.driver.stopCamera();
    this.finishCamera('interrupted');
    this.status = { ...this.status, phase: 'disposed' };
    this.emit({ kind: 'status', status: this.status });
    this.unsubs.forEach(u => u());
    this.unsubs = [];
    this.driver.dispose();
    this.listeners.clear();
  }

  async applyStyleConfig(config: RendererStyleConfig) {
    const res = this.configStore.activate(config);
    if (res.accepted) this.maxCachedPaths = res.effective.preferences.maxCachedPaths;
    return { accepted: res.accepted, clamped: res.clamped, effective: res.effective };
  }

  async getDiagnostics(): Promise<RendererDiagnosticsSnapshot> {
    const pinned = this.pinnedIds(this.scene?.fleet.tracks ?? []);
    return {
      generation: this.status.generation,
      presentedRevision: this.revision,
      basemapFrames: this.basemapFrames,
      overlayFrames: this.overlayFrames,
      overlayMotionTicks: this.overlayMotionTicks,
      overlayVehiclesVisible: this.scene?.profile.visibility === 'visible' ? this.activeVehicles().length : 0,
      overlayVehiclesTotal: this.scene?.fleet.tracks.length ?? 0,
      bridgeMessagesIn: this.bridgeIn,
      bridgeMessagesOut: this.bridgeOut,
      effectivePreferences: this.configStore.current.preferences,
      pinnedPathCount: pinned.size,
      cachedPathCount: this.paths.size,
    };
  }

  async resetDiagnostics(): Promise<void> {
    this.basemapFrames = 0;
    this.overlayFrames = 0;
    this.overlayMotionTicks = 0;
    this.bridgeIn = 0;
    this.bridgeOut = 0;
  }

  /** Step decoupled fleet overlay clock without triggering basemap redraws. */
  stepOverlay(deltaMs: number): readonly { id: string; coordinate: [number, number] }[] {
    this.monoOffsetMs += deltaMs;
    const now = this.currentEpochMs();
    const active = this.activeVehicles();
    if (this.status.phase === 'ready' && this.scene?.profile.visibility === 'visible' && active.length > 0) {
      this.overlayFrames++;
      this.overlayMotionTicks++;
    }
    const drawn = active.flatMap(tr => {
      const coordinate = this.positionOf(tr, now);
      return coordinate ? [{ id: tr.id, coordinate: [coordinate[0], coordinate[1]] as [number, number] }] : [];
    });
    this.reportWatchCrossings();
    return drawn;
  }

  /** A resting camera: report watch targets (moving vehicles) that crossed the band boundary (each overlay step and map frame). */
  private reportWatchCrossings(): void {
    if (this.status.phase !== 'ready' || !this.scene || this.pending || this.activeGestureId) return;
    for (const w of this.evaluateWatches()) {
      if (this.lastWatch.get(w.id) === w.inside) continue;
      this.lastWatch.set(w.id, w.inside);
      this.emit({ kind: 'framingWatchChanged', generation: this.status.generation, contextEpoch: this.scene.contextEpoch, watch: w });
    }
  }

  /** Where a track's curve puts its bus at `now` (fleet-motion.ts, the curve the bus layer draws the bus on). */
  private positionOf(tr: VehicleTrack, now: number): readonly [number, number] | null {
    return trackPosition({ track: tr, path: 'pathRef' in tr ? (this.paths.get(tr.pathRef.id) ?? null) : null }, now);
  }

  /** The tracks with their committed paths, for the driver (every matched track's path is in the cache: validateFleet checked it). */
  private fleetTracks(tracks: readonly VehicleTrack[]): FleetTrack[] {
    return tracks.map(track => ({ track, path: 'pathRef' in track ? (this.paths.get(track.pathRef.id) ?? null) : null }));
  }

  /** Every framing watch of the applied scene, under the driver's projection. */
  private evaluateWatches(): FramingWatchState[] {
    if (!this.scene) return [];
    const now = this.currentEpochMs();
    const vp = this.scene.viewport;
    return (this.scene.watches ?? []).map(w => {
      const target = w.target;
      const tr = target.kind === 'vehicle' ? this.activeVehicles().find(t => t.id === target.id) : undefined;
      if (target.kind === 'vehicle' && !tr) {
        // no valid track (not sent yet, or expired): the last verdict stands, so an unknown position never reads as the bus leaving the band
        return { id: w.id, inside: this.lastWatch.get(w.id) ?? true };
      }
      const at = target.kind === 'point' ? target.coordinate : tr ? this.positionOf(tr, now) : null;
      return { id: w.id, inside: !!at && insideFramingBand(this.driver.project(at), vp, w.marginPt) };
    });
  }

  private checkpoint(contextEpoch: number, axes: CameraAxes): CameraCheckpoint {
    if (!this.scene) return { contextEpoch, axes };
    const watches = this.evaluateWatches();
    for (const w of watches) this.lastWatch.set(w.id, w.inside);
    const visibleBounds = boundsOf(framingBandCorners(this.scene.viewport).map(c => this.driver.unproject(c)));
    return { contextEpoch, axes, ...(visibleBounds ? { visibleBounds } : {}), ...(watches.length ? { watches } : {}) };
  }

  reanchorWallClock(newEpochMs: number): void {
    this.epochAnchorMs = newEpochMs;
    this.monoOffsetMs = this.liveClock ? newEpochMs - this.liveClock() : 0;
  }

  activeVehicles(): readonly VehicleTrack[] {
    const now = this.currentEpochMs();
    return (this.scene?.fleet.tracks ?? []).filter(t => t.validUntilEpochMs > now);
  }

  cachedPathIds(): string[] {
    return [...this.paths.keys()];
  }

  private currentEpochMs(): number {
    return (this.liveClock ? this.liveClock() : this.epochAnchorMs) + this.monoOffsetMs;
  }

  private validateScene(generation: number, scene: SceneSnapshot): ReturnType<GlJsRenderer['validateFleet']> {
    if (!Number.isInteger(scene.contextEpoch) || invalidSceneParts(scene) || invalidRoutes(scene.context.routes)) {
      return { ok: false, reason: 'invalidPayload' };
    }
    return this.validateFleet(generation, scene.fleet.paths, scene.fleet.tracks);
  }

  private validateFleet(
    generation: number,
    paths: readonly MotionPath[] | undefined,
    tracks: readonly VehicleTrack[],
  ): { ok: true; staged: Map<string, MotionPath> } | { ok: false; reason: 'invalidPayload' | 'missingPath'; missingPaths?: PathRef[] } {
    const staged = new Map(this.paths);
    for (const p of paths ?? []) {
      if (p.ref.generation !== generation || !p.ref.id || p.points.length < 2 || p.points.length !== p.cumulativeMetres.length) {
        return { ok: false, reason: 'invalidPayload' };
      }
      const existing = staged.get(p.ref.id);
      if (existing && !pathGeomEqual(existing, p)) return { ok: false, reason: 'invalidPayload' };
      staged.set(p.ref.id, p);
    }
    const missing = new Map<string, PathRef>();
    for (const tr of tracks) {
      if (!tr.id || !Number.isFinite(tr.validUntilEpochMs)) return { ok: false, reason: 'invalidPayload' };
      if ('pathRef' in tr) {
        if (!tr.knots.length) return { ok: false, reason: 'invalidPayload' };
        if (tr.pathRef.generation !== generation || !staged.has(tr.pathRef.id)) {
          missing.set(`${tr.pathRef.generation}:${tr.pathRef.id}`, tr.pathRef);
        }
      }
    }
    if (missing.size) return { ok: false, reason: 'missingPath', missingPaths: [...missing.values()] };
    return { ok: true, staged };
  }

  private pinnedIds(tracks: readonly VehicleTrack[]): Set<string> {
    const s = new Set<string>();
    for (const tr of tracks) if ('pathRef' in tr) s.add(tr.pathRef.id);
    return s;
  }

  private commitPaths(staged: Map<string, MotionPath>, tracks: readonly VehicleTrack[]): void {
    const pinned = this.pinnedIds(tracks);
    for (const [id, p] of staged) {
      if (!this.paths.has(id)) this.pathOrder.push(id);
      this.paths.set(id, p);
    }
    for (const id of pinned) {
      const idx = this.pathOrder.indexOf(id);
      if (idx >= 0) {
        this.pathOrder.splice(idx, 1);
        this.pathOrder.push(id);
      }
    }
    let i = 0;
    while (this.paths.size > this.maxCachedPaths && i < this.pathOrder.length) {
      const id = this.pathOrder[i]!;
      if (pinned.has(id)) {
        i++;
        continue;
      }
      this.pathOrder.splice(i, 1);
      this.paths.delete(id);
    }
  }

  /** Hand the driver each drawn part of the scene that changed since `previous` (all of them without one). */
  private drawScene(next: SceneSnapshot, previous?: SceneSnapshot): void {
    if (next.basemap !== previous?.basemap) this.driver.setBasemap(next.basemap);
    if (next.profile !== previous?.profile) this.driver.setProfile(next.profile);
    if (next.viewport !== previous?.viewport) this.driver.setViewport(next.viewport);
    if (next.context !== previous?.context) this.driver.drawContext(next.context);
    if (next.location !== previous?.location) this.driver.setLocation(next.location);
    if (next.signals !== previous?.signals) this.driver.setSignals(next.signals.heads);
    if (next.bikes !== previous?.bikes) this.driver.setBikes?.(next.bikes);
    if (next.bikeCounts !== previous?.bikeCounts) this.driver.setBikeCounts?.(next.bikeCounts);
    if (next.metro !== previous?.metro) this.driver.setMetro?.(next.metro);
  }

  private resolveTarget(command: CameraCommand): CameraAxes {
    const cur = this.driver.getCamera();
    const low = this.scene?.profile.power === 'low';
    if (command.target.kind === 'axes') {
      const a = command.target.axes;
      return {
        center: a.center ? [a.center[0], a.center[1]] : cur.center,
        zoom: a.zoom ?? cur.zoom,
        bearingDeg: a.bearingDeg ?? cur.bearingDeg,
        tilt: low ? 'flat' : (a.tilt ?? cur.tilt),
      };
    }
    // The fit under the map's own projection (camera-fit.ts), in the band the command will be drawn with.
    const vp = this.scene!.viewport;
    return fitCamera(
      command.target.targets,
      command.target.constraints,
      cur,
      { widthPt: vp.widthPt, heightPt: vp.heightPt, insets: command.framingInsets ?? vp.framingInsets },
      { fovDeg: this.fovDeg, forceFlat: low },
    );
  }

  private finishCamera(outcome: CameraOutcome, camOverride?: CameraAxes): void {
    const cmd = this.pending;
    this.pending = undefined;
    if (cmd) this.endCamera(cmd, outcome, camOverride);
  }

  private endCamera(cmd: CameraCommand, outcome: CameraOutcome, camOverride?: CameraAxes): void {
    const axes = camOverride ?? this.driver.getCamera();
    this.emit({
      kind: 'cameraCommandEnded',
      generation: this.status.generation,
      contextEpoch: cmd.contextEpoch,
      commandId: cmd.id,
      outcome,
      ...(outcome !== 'rejected' ? { checkpoint: this.checkpoint(cmd.contextEpoch, axes) } : {}),
    });
  }

  private emit(event: RendererEvent): void {
    this.bridgeOut++;
    for (const fn of [...this.listeners]) fn(event);
  }
}

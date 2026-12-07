// Slim GlJsRenderer implementing TPBusRenderer + RendererDiagnostics (Contract §§1, 3, 11).
// Used by conformance tests and ready for #241 GL JS consumer cutover without letting GL JS dictate native contracts.
import {
  DEFAULT_STYLE_CONFIG,
  RENDERER_PROTOCOL_VERSION,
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
  type StopPresentation,
  type TransitContext,
  type TPBusRenderer,
  type VehicleTrack,
} from '../renderer-api';
import { trackAt } from '../core/bus-track';
import { sameData } from '../core/same-data';

/** Minimal MapLibre GL JS surface driven by GlJsRenderer (injectable for deterministic tests). */
export interface GlMapDriver {
  getCamera(): CameraAxes;
  setCamera(axes: CameraAxes, insets: Insets, durationMs: number, onEnd?: () => void): void;
  stopCamera(): void;
  setInteraction(policy: { pan: boolean; zoom: boolean; rotate: boolean; pitch: boolean; doubleTapZoom: boolean }): void;
  setSourceData(sourceId: string, fc: GeoJSON.FeatureCollection): void;
  /** Base stop layers dim and leave these sides to the active layers using paint, without changing the base source data. */
  setStopEmphasis(activeLocationIds: readonly string[], dim: boolean): void;
  setVisible(visible: boolean): void;
  onGesture(callbacks: {
    onStart: (axes: CameraAxis[], cam: CameraAxes) => void;
    onEnd: (axes: CameraAxis[], cam: CameraAxes) => void;
  }): () => void;
  onTap(cb: (point: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void): () => void;
  onBasemapUsable(cb: () => void): () => void;
  onFrame(cb: () => void): () => void;
  /** Screen point (logical pt from the map's top-left) of a coordinate under the current camera (MapLibre `project`). */
  project(lonLat: readonly [number, number]): { x: number; y: number };
  /** Coordinate under a screen point (MapLibre `unproject`). */
  unproject(point: { x: number; y: number }): [number, number];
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

function evaluatePathPoint(path: MotionPath, s: number): [number, number] {
  const n = path.cumulativeMetres.length;
  if (n === 0) return [0, 0];
  const clamped = Math.max(0, Math.min(path.cumulativeMetres[n - 1]!, s));
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path.cumulativeMetres[mid]! <= clamped) lo = mid;
    else hi = mid;
  }
  const len = path.cumulativeMetres[hi]! - path.cumulativeMetres[lo]!;
  const u = len > 0 ? (clamped - path.cumulativeMetres[lo]!) / len : 0;
  const a = path.points[lo]!;
  const b = path.points[hi]!;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}

// GL JS advertises no road-shape store, so all lines must still have valid inline geometry.
function invalidRoutes(routes: TransitContext['routes'] | undefined): boolean {
  return !!routes?.some(r => !Array.isArray(r.points) || r.points.length < 2 || !r.points.every(validLonLat));
}

// Compare only neutral fields. Opening a stop changes its presentation, not its entry in the base catalog.
function sameBaseStop(a: StopPresentation, b: StopPresentation | undefined): boolean {
  return (
    a === b ||
    (b !== undefined &&
      a.placeId === b.placeId &&
      a.locationId === b.locationId &&
      a.coordinate[0] === b.coordinate[0] &&
      a.coordinate[1] === b.coordinate[1] &&
      a.label === b.label &&
      a.secondaryLabel === b.secondaryLabel &&
      a.weight === b.weight)
  );
}

function baseStopProperties(s: StopPresentation) {
  return { placeId: s.placeId, locationId: s.locationId, label: s.label, secondaryLabel: s.secondaryLabel, weight: s.weight };
}

function stopPoint(s: StopPresentation): GeoJSON.Point {
  return { type: 'Point', coordinates: [s.coordinate[0], s.coordinate[1]] };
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
  private baseStops: readonly StopPresentation[] = [];
  private activeStops: readonly StopPresentation[] = [];
  private emphasizedIds: readonly string[] = [];
  private basemapFrames = 0;
  private overlayFrames = 0;
  private overlayMotionTicks = 0;
  private bridgeIn = 0;
  private bridgeOut = 0;
  private gestureSeq = 0;
  private tapSeq = 0;
  private activeGestureId: string | null = null;
  private nowFn: () => number;
  private epochAnchorMs: number;
  private monoOffsetMs = 0;
  private lastWatch = new Map<string, boolean>();

  constructor(
    private driver: GlMapDriver,
    opts: { maxCachedPaths?: number; now?: () => number; initialEpochMs?: number } = {},
  ) {
    this.maxCachedPaths = opts.maxCachedPaths ?? DEFAULT_STYLE_CONFIG.preferences.maxCachedPaths;
    this.nowFn = opts.now ?? (() => Date.now());
    this.epochAnchorMs = opts.initialEpochMs ?? this.nowFn();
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
        stopCatalog: false,
        routeShapes: false,
      };
    }

    this.commitPaths(check.staged, config.initialScene.fleet.tracks);
    this.scene = { ...config.initialScene, fleet: { tracks: config.initialScene.fleet.tracks } };
    this.driver.setCamera(config.initialCamera, config.initialScene.viewport.framingInsets, 0);
    this.driver.setInteraction(config.initialScene.interaction);
    this.driver.setVisible(config.initialScene.profile.visibility === 'visible');
    this.applyContext(this.scene.context);

    this.unsubs.push(
      this.driver.onFrame(() => {
        this.basemapFrames++;
      }),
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
      stopCatalog: false,
      routeShapes: false,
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
    const routes = replace.context?.routes;
    if (invalidSceneParts(replace) || (routes !== this.scene.context.routes && invalidRoutes(routes))) {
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
      fleet: { tracks: replace.fleet?.tracks ?? this.scene.fleet.tracks },
      contextEpoch: nextEpoch,
    };

    if (replace.interaction && !sameData(previous.interaction, replace.interaction)) this.driver.setInteraction(replace.interaction);
    if (replace.profile && previous.profile.visibility !== replace.profile.visibility) {
      this.driver.setVisible(replace.profile.visibility === 'visible');
    }
    if (replace.context) this.applyContext(replace.context, previous.context);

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
    if (this.pending) {
      this.driver.stopCamera();
      this.finishCamera('superseded');
    }
    this.pending = command;
    const targetAxes = this.resolveTarget(command);
    const insets = command.framingInsets ?? this.scene.viewport.framingInsets;
    const instant = command.transition.kind === 'instant' || this.scene.profile.motion === 'reduced';
    const ms = command.transition.kind === 'instant' || this.scene.profile.motion === 'reduced' ? 0 : command.transition.durationMs;
    const cmdId = command.id;
    this.driver.setCamera(targetAxes, insets, ms, () => {
      if (this.pending?.id === cmdId) this.finishCamera('completed');
    });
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
        this.applyContext(snapshot.context, previous.context);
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
      return coordinate ? [{ id: tr.id, coordinate }] : [];
    });
    // A resting camera: report watch targets (moving vehicles) that crossed the band boundary.
    if (this.status.phase === 'ready' && this.scene && !this.pending && !this.activeGestureId) {
      for (const w of this.evaluateWatches()) {
        if (this.lastWatch.get(w.id) === w.inside) continue;
        this.lastWatch.set(w.id, w.inside);
        this.emit({ kind: 'framingWatchChanged', generation: this.status.generation, contextEpoch: this.scene.contextEpoch, watch: w });
      }
    }
    return drawn;
  }

  private positionOf(tr: VehicleTrack, now: number): [number, number] | null {
    if ('pointPosition' in tr) return [tr.pointPosition.coordinate[0], tr.pointPosition.coordinate[1]];
    const path = this.paths.get(tr.pathRef.id);
    if (!path || tr.knots.length === 0) return null;
    const at = tr.knots[0]!.atEpochMs;
    const t = tr.knots.map(k => k.atEpochMs - at);
    const s = tr.knots.map(k => k.distanceMetres);
    const v = tr.knots.map(k => k.speedMetresPerSecond);
    const brk = tr.knots.flatMap((k, i) => (k.breakBefore ? [i] : []));
    const ev = trackAt({ t, s, v, brk }, at, now);
    return evaluatePathPoint(path, ev.s);
  }

  /** Every framing watch of the applied scene, under the driver's projection. */
  private evaluateWatches(): FramingWatchState[] {
    if (!this.scene) return [];
    const now = this.currentEpochMs();
    const vp = this.scene.viewport;
    return (this.scene.watches ?? []).map(w => {
      const target = w.target;
      const tr = target.kind === 'vehicle' ? this.activeVehicles().find(t => t.id === target.id) : undefined;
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
    this.monoOffsetMs = 0;
  }

  activeVehicles(): readonly VehicleTrack[] {
    const now = this.currentEpochMs();
    return (this.scene?.fleet.tracks ?? []).filter(t => t.validUntilEpochMs > now);
  }

  cachedPathIds(): string[] {
    return [...this.paths.keys()];
  }

  private currentEpochMs(): number {
    return this.epochAnchorMs + this.monoOffsetMs;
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

  private applyContext(next: TransitContext, previous?: TransitContext): void {
    if (next.stops !== previous?.stops) this.applyStops(next.stops, previous === undefined);
    if (!sameData(next.routes, previous?.routes)) {
      this.driver.setSourceData('tpbus-routes', {
        type: 'FeatureCollection',
        features: next.routes.map(r => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: r.points.map(p => [p[0], p[1]]) },
          properties: {
            id: r.id,
            routeId: r.routeId,
            direction: r.direction,
            approximate: r.approximate,
            branch: r.branch,
            opacity: r.opacity,
          },
        })),
      });
    }
  }

  private applyStops(stops: readonly StopPresentation[], initialize: boolean): void {
    const active: StopPresentation[] = [];
    const emphasized = new Set<string>();
    let count = 0,
      baseChanged = initialize;
    for (const stop of stops) {
      if (!stop.routeOccurrence) {
        if (!baseChanged && !sameBaseStop(stop, this.baseStops[count])) baseChanged = true;
        count++;
      }
      if (stop.routeOccurrence || stop.role !== 'context' || stop.selected || stop.colorIndex !== undefined) {
        active.push(stop);
        if (!stop.routeOccurrence) emphasized.add(stop.locationId);
      }
    }

    if (baseChanged || count !== this.baseStops.length) {
      this.baseStops = stops.filter(s => !s.routeOccurrence);
      this.driver.setSourceData('tpbus-stops', {
        type: 'FeatureCollection',
        features: this.baseStops.map(s => ({
          type: 'Feature',
          geometry: stopPoint(s),
          properties: { ...baseStopProperties(s), role: 'context' },
        })),
      });
    }
    if (initialize || !sameData(active, this.activeStops)) {
      this.activeStops = active;
      this.driver.setSourceData('tpbus-stops-active', {
        type: 'FeatureCollection',
        features: active.map(s => ({
          type: 'Feature',
          geometry: stopPoint(s),
          properties: {
            ...baseStopProperties(s),
            role: s.role,
            colorIndex: s.colorIndex,
            selected: s.selected,
            bearingDeg: s.bearingDeg,
            routeOccurrence: s.routeOccurrence,
          },
        })),
      });
    }
    const ids = [...emphasized].sort();
    if (initialize || !sameData(ids, this.emphasizedIds)) {
      this.emphasizedIds = ids;
      this.driver.setStopEmphasis(ids, ids.length > 0);
    }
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
    const { targets, constraints } = command.target;
    const req = targets.filter(t => t.priority === 'required').flatMap(t => t.points);
    const pts = req.length ? req : targets.flatMap(t => t.points);
    const center: [number, number] =
      pts.length && constraints.mutableAxes.includes('center')
        ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
        : [cur.center[0], cur.center[1]];
    const pref = constraints.preferredZoom ?? cur.zoom;
    const floor =
      constraints.maxAutoZoomOut !== undefined
        ? Math.max(constraints.zoomRange.min, pref - constraints.maxAutoZoomOut)
        : constraints.zoomRange.min;
    const zoom = constraints.mutableAxes.includes('zoom') ? Math.max(floor, Math.min(constraints.zoomRange.max, pref)) : cur.zoom;
    const bearingDeg = constraints.mutableAxes.includes('bearing') ? (constraints.bearingDeg ?? cur.bearingDeg) : cur.bearingDeg;
    const tilt = low ? 'flat' : constraints.mutableAxes.includes('tilt') ? (constraints.tilt ?? cur.tilt) : cur.tilt;
    return { center, zoom, bearingDeg, tilt };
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

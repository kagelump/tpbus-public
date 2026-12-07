import {
  DEFAULT_STYLE_CONFIG,
  StyleConfigStore,
  type CameraAxis,
  type CameraAxes,
  type CameraCheckpoint,
  type CameraCommand,
  type CameraOutcome,
  type FramingWatchState,
  type GeoBounds,
  insideFramingBand,
  invalidSceneParts,
  type MotionPath,
  type PathRef,
  type RendererConfig,
  type RendererDiagnostics,
  type RendererDiagnosticsSnapshot,
  type RendererEvent,
  type RendererStatus,
  type RendererStyleConfig,
  type SceneReplay,
  type SceneSnapshot,
  type SceneTransaction,
  type TPBusRenderer,
  type VehicleTrack,
} from '../../../src/renderer-api';
import { BASE_EPOCH_MS } from './scenes';

function pathGeometryEqual(a: MotionPath, b: MotionPath): boolean {
  if (a.points.length !== b.points.length || a.cumulativeMetres.length !== b.cumulativeMetres.length) return false;
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i]![0] !== b.points[i]![0] || a.points[i]![1] !== b.points[i]![1]) return false;
    if (a.cumulativeMetres[i] !== b.cumulativeMetres[i]) return false;
  }
  return true;
}

function validLonLat(pt: readonly [number, number]): boolean {
  return (
    Array.isArray(pt) &&
    pt.length === 2 &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1]) &&
    pt[0] >= -180 &&
    pt[0] <= 180 &&
    pt[1] >= -90 &&
    pt[1] <= 90
  );
}

/** Metres per logical point at a zoom (512-pt tiles, as MapLibre). */
const metresPerPt = (zoom: number, latDeg: number) => (78271.517 * Math.cos((latDeg * Math.PI) / 180)) / 2 ** zoom;
const M_PER_DEG = 111_320;

function validatePath(path: MotionPath): boolean {
  if (!path.ref?.id || path.points.length < 2 || path.points.length !== path.cumulativeMetres.length) return false;
  for (let i = 0; i < path.points.length; i++) {
    if (!validLonLat(path.points[i]!)) return false;
    const cm = path.cumulativeMetres[i]!;
    if (!Number.isFinite(cm) || cm < 0 || (i > 0 && cm < path.cumulativeMetres[i - 1]!)) return false;
  }
  return true;
}

function validateTrack(track: VehicleTrack): boolean {
  if (!track.id || !Number.isFinite(track.validUntilEpochMs)) return false;
  if ('pathRef' in track) {
    if (!track.pathRef?.id || !Array.isArray(track.knots) || track.knots.length === 0) return false;
    for (let i = 0; i < track.knots.length; i++) {
      const k = track.knots[i]!;
      if (!Number.isFinite(k.atEpochMs) || !Number.isFinite(k.distanceMetres) || !Number.isFinite(k.speedMetresPerSecond)) return false;
      if (i > 0 && k.atEpochMs < track.knots[i - 1]!.atEpochMs) return false;
    }
    return true;
  }
  return validLonLat(track.pointPosition.coordinate);
}

/**
 * Deterministic protocol double faithfully enforcing contract semantics:
 * generation fencing, immutable path IDs, bounded path LRU retention with active-track pinning,
 * track expiry + monotonic clock reanchoring, camera checkpoints + gestures + interruption,
 * invalid payload rejection, and atomic StyleConfig validation/clamping/LKG.
 */
export class FakeRenderer implements TPBusRenderer, RendererDiagnostics {
  private listeners = new Set<(event: RendererEvent) => void>();
  private status: RendererStatus = { generation: 0, phase: 'initializing', basemap: 'unavailable' };
  private revision = 0;
  private paths = new Map<string, MotionPath>();
  private pathOrder: string[] = [];
  private maxCachedPaths: number;
  private pending?: CameraCommand;
  private commandIds = new Set<string>();
  private camera!: CameraAxes;
  private configStore: StyleConfigStore;
  private nowEpochMs: number;
  private monoBaseMs = 0;
  private epochAnchorMs: number;
  private basemapFrames = 0;
  private overlayFrames = 0;
  private overlayMotionTicks = 0;
  private bridgeIn = 0;
  private bridgeOut = 0;
  private activeGesture: { id: string; axes: CameraAxis[] } | null = null;
  private lastWatch = new Map<string, boolean>();
  scene?: SceneSnapshot;

  constructor(opts: { maxCachedPaths?: number; initialEpochMs?: number } = {}) {
    this.maxCachedPaths = opts.maxCachedPaths ?? 64;
    this.nowEpochMs = opts.initialEpochMs ?? BASE_EPOCH_MS;
    this.epochAnchorMs = this.nowEpochMs;
    this.configStore = new StyleConfigStore();
  }

  async initialize(config: RendererConfig) {
    this.bridgeIn++;
    if (config.styleConfig) {
      this.configStore.activate(config.styleConfig);
    }
    this.status = { generation: config.generation, phase: 'ready', basemap: 'unavailable' };
    this.camera = { ...config.initialCamera, center: [...config.initialCamera.center] as [number, number] };
    this.revision = 0;
    this.paths.clear();
    this.pathOrder = [];
    this.commandIds.clear();
    this.pending = undefined;
    this.activeGesture = null;

    const initCheck = this.validateAndStagePaths(config.generation, config.initialScene.fleet.paths, config.initialScene.fleet.tracks);
    if (!initCheck.ok) {
      this.status = { generation: config.generation, phase: 'failed', basemap: 'unavailable' };
      this.emit({ kind: 'status', status: this.status });
      this.emit({
        kind: 'sceneRejected',
        generation: config.generation,
        revision: 0,
        reason: initCheck.reason,
        ...(initCheck.missingPaths ? { missingPaths: initCheck.missingPaths } : {}),
        recoverable: initCheck.reason === 'missingPath',
      });
      return { closeUpVehicleQuads: false, tiltLevels: ['flat' as const], persistentOfflineBasemap: false, stopCatalog: false, routeShapes: false };
    }
    this.commitPaths(initCheck.stagedPaths, config.initialScene.fleet.tracks);
    this.scene = config.initialScene;
    this.emit({ kind: 'status', status: this.status });
    return { closeUpVehicleQuads: false, tiltLevels: ['flat' as const, 'tilted' as const], persistentOfflineBasemap: false, stopCatalog: false, routeShapes: false };
  }

  update(transaction: SceneTransaction) {
    this.bridgeIn++;
    if (!this.scene || this.status.phase === 'disposed') return;
    const { generation, revision, replace } = transaction;
    if (generation !== this.status.generation) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'staleGeneration', recoverable: false });
      return;
    }
    if (!Number.isInteger(revision) || revision <= this.revision) return;
    const contextEpoch = transaction.contextEpoch ?? this.scene.contextEpoch;
    if (!Number.isInteger(contextEpoch) || contextEpoch < this.scene.contextEpoch) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'invalidPayload', recoverable: false });
      return;
    }

    if (invalidSceneParts(replace)) {
      this.emit({ kind: 'sceneRejected', generation, revision, reason: 'invalidPayload', recoverable: false });
      return;
    }

    const nextFleet = replace.fleet ?? this.scene.fleet;
    if (replace.fleet) {
      const check = this.validateAndStagePaths(generation, replace.fleet.paths, replace.fleet.tracks);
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
      this.commitPaths(check.stagedPaths, replace.fleet.tracks);
    }

    const contextChanged = contextEpoch !== this.scene.contextEpoch;
    this.revision = revision;
    this.scene = {
      ...this.scene,
      ...replace,
      fleet: { tracks: nextFleet.tracks },
      contextEpoch,
    };
    if (replace.profile?.power === 'low' && this.camera.tilt === 'tilted') {
      this.camera = { ...this.camera, tilt: 'flat' };
    }
    // Pre-freeze ordering rule: if an accepted transaction changes context, end pending commands before sceneApplied.
    if (contextChanged && this.pending && this.pending.contextEpoch !== contextEpoch) {
      this.finishCamera('superseded');
    }
    this.emit({ kind: 'sceneApplied', generation, revision });
  }

  requestCamera(command: CameraCommand) {
    this.bridgeIn++;
    if (command.generation !== this.status.generation || this.commandIds.has(command.id)) return;
    this.commandIds.add(command.id);
    if (this.status.phase !== 'ready' || !this.scene || command.contextEpoch !== this.scene.contextEpoch) {
      this.endCamera(command, 'rejected');
      return;
    }
    this.finishCamera('superseded');
    this.pending = command;
    const instant = command.transition.kind === 'instant' || this.scene.profile.motion === 'reduced';
    if (instant) {
      this.applyCommandTarget(command);
      this.finishCamera('completed');
    }
  }

  cancelCamera(commandId: string) {
    this.bridgeIn++;
    if (this.pending?.id === commandId) this.finishCamera('interrupted');
  }

  /** Test helper: complete or interrupt an in-flight animated camera command. */
  finishCamera(outcome: CameraOutcome) {
    const command = this.pending;
    this.pending = undefined;
    if (!command) return;
    if (outcome === 'completed') this.applyCommandTarget(command);
    this.endCamera(command, outcome);
  }

  /** Test helper: simulate a native user gesture interrupting any in-flight camera command. */
  simulateGesture(gestureId: string, axes: readonly CameraAxis[], nextAxes: Partial<CameraAxes>): void {
    if (!this.scene || this.status.phase !== 'ready') return;
    const appliedAxes = [...axes];
    this.activeGesture = { id: gestureId, axes: appliedAxes };
    const startCheckpoint = this.checkpoint(this.scene.contextEpoch);
    // Contract pre-freeze rule: gesture event precedes the interrupted command's terminal event.
    this.emit({
      kind: 'cameraGestureStarted',
      generation: this.status.generation,
      contextEpoch: this.scene.contextEpoch,
      gestureId,
      axes: appliedAxes,
      checkpoint: startCheckpoint,
    });
    if (this.pending) {
      this.finishCamera('interrupted');
    }
    this.camera = {
      ...this.camera,
      ...nextAxes,
      center: nextAxes.center ? ([...nextAxes.center] as [number, number]) : [...this.camera.center] as [number, number],
    };
    this.basemapFrames++;
    const endCheckpoint = this.checkpoint(this.scene.contextEpoch);
    this.activeGesture = null;
    this.emit({
      kind: 'cameraGestureEnded',
      generation: this.status.generation,
      contextEpoch: this.scene.contextEpoch,
      gestureId,
      axes: appliedAxes,
      checkpoint: endCheckpoint,
    });
  }

  /** Test helper: advance monotonic clock and tick the decoupled overlay (never increments basemapFrames). */
  advanceClockMs(deltaMs: number): void {
    this.monoBaseMs += deltaMs;
    this.nowEpochMs = this.epochAnchorMs + this.monoBaseMs;
    if (this.status.phase === 'ready' && this.scene?.profile.visibility === 'visible') {
      const live = this.activeVehicles();
      if (live.length > 0) {
        this.overlayFrames++;
        this.overlayMotionTicks++;
      }
    }
    // A resting camera: report watch targets (moving vehicles) that crossed the band boundary.
    if (this.status.phase === 'ready' && this.scene && !this.pending && !this.activeGesture) {
      for (const w of this.evaluateWatches()) {
        if (this.lastWatch.get(w.id) === w.inside) continue;
        this.lastWatch.set(w.id, w.inside);
        this.emit({ kind: 'framingWatchChanged', generation: this.status.generation, contextEpoch: this.scene.contextEpoch, watch: w });
      }
    }
  }

  /** The ground visible in the framing band (flat projection, rotated by bearing; ignores tilt). */
  visibleBounds(): GeoBounds {
    const vp = this.scene!.viewport;
    const ins = vp.framingInsets;
    const w = Math.max(0, vp.widthPt - ins.left - ins.right);
    const h = Math.max(0, vp.heightPt - ins.top - ins.bottom);
    const corners = [
      [-w / 2, -h / 2],
      [w / 2, -h / 2],
      [-w / 2, h / 2],
      [w / 2, h / 2],
    ].map(([x, y]) => this.unproject(x!, y!));
    return {
      west: Math.min(...corners.map(c => c[0])),
      east: Math.max(...corners.map(c => c[0])),
      south: Math.min(...corners.map(c => c[1])),
      north: Math.max(...corners.map(c => c[1])),
    };
  }

  /** Band-centred screen offset (pt, y down) of a coordinate under the current camera (flat). */
  projectToBand(lonLat: readonly [number, number]): { x: number; y: number } {
    const [lon0, lat0] = this.camera.center;
    const m = metresPerPt(this.camera.zoom, lat0);
    const east = (lonLat[0] - lon0) * M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
    const north = (lonLat[1] - lat0) * M_PER_DEG;
    const b = (-this.camera.bearingDeg * Math.PI) / 180;
    const rx = east * Math.cos(b) - north * Math.sin(b);
    const ry = east * Math.sin(b) + north * Math.cos(b);
    return { x: rx / m, y: -ry / m };
  }

  private unproject(x: number, y: number): [number, number] {
    const [lon0, lat0] = this.camera.center;
    const m = metresPerPt(this.camera.zoom, lat0);
    const rx = x * m,
      ry = -y * m;
    const b = (this.camera.bearingDeg * Math.PI) / 180;
    const east = rx * Math.cos(b) - ry * Math.sin(b);
    const north = rx * Math.sin(b) + ry * Math.cos(b);
    return [lon0 + east / (M_PER_DEG * Math.cos((lat0 * Math.PI) / 180)), lat0 + north / M_PER_DEG];
  }

  /** Where the fake draws a vehicle now: its point, or its path at the knot nearest the clock. */
  vehiclePosition(id: string): [number, number] | null {
    const t = this.activeVehicles().find(v => v.id === id);
    if (!t) return null;
    if (!('pathRef' in t)) return [t.pointPosition.coordinate[0], t.pointPosition.coordinate[1]];
    const path = this.paths.get(t.pathRef.id);
    if (!path) return null;
    let knot = t.knots[0]!;
    for (const k of t.knots) if (k.atEpochMs <= this.nowEpochMs) knot = k;
    const d = knot.distanceMetres;
    const cum = path.cumulativeMetres;
    let i = 1;
    while (i < cum.length - 1 && cum[i]! < d) i++;
    const span = cum[i]! - cum[i - 1]!;
    const f = span > 0 ? Math.max(0, Math.min(1, (d - cum[i - 1]!) / span)) : 0;
    const a = path.points[i - 1]!,
      b = path.points[i]!;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }

  private evaluateWatches(): FramingWatchState[] {
    if (!this.scene) return [];
    const vp = this.scene.viewport;
    const ins = vp.framingInsets;
    const cx = ins.left + Math.max(0, vp.widthPt - ins.left - ins.right) / 2;
    const cy = ins.top + Math.max(0, vp.heightPt - ins.top - ins.bottom) / 2;
    return (this.scene.watches ?? []).map(w => {
      const at = w.target.kind === 'vehicle' ? this.vehiclePosition(w.target.id) : w.target.coordinate;
      if (!at) return { id: w.id, inside: false };
      const p = this.projectToBand(at);
      return { id: w.id, inside: insideFramingBand({ x: cx + p.x, y: cy + p.y }, vp, w.marginPt) };
    });
  }

  private checkpoint(contextEpoch: number): CameraCheckpoint {
    const watches = this.evaluateWatches();
    for (const w of watches) this.lastWatch.set(w.id, w.inside);
    return {
      contextEpoch,
      axes: this.cloneCamera(),
      ...(this.scene ? { visibleBounds: this.visibleBounds() } : {}),
      ...(watches.length ? { watches } : {}),
    };
  }

  /** Test helper: simulate a wall-clock jump (e.g. NTP sync or foreground resume) and re-anchor monotonic clock. */
  reanchorWallClock(newWallEpochMs: number): void {
    this.monoBaseMs = 0;
    this.epochAnchorMs = newWallEpochMs;
    this.nowEpochMs = newWallEpochMs;
  }

  /** Currently non-expired tracks evaluated at the anchored clock. */
  activeVehicles(): readonly VehicleTrack[] {
    if (!this.scene) return [];
    return this.scene.fleet.tracks.filter(t => t.validUntilEpochMs > this.nowEpochMs);
  }

  /** Paths currently held in the bounded path cache. */
  cachedPathIds(): string[] {
    return [...this.paths.keys()];
  }

  /** Actual camera owned by this renderer. */
  actualCamera(): CameraAxes {
    return this.cloneCamera();
  }

  subscribe(listener: (event: RendererEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async suspend() {
    if (this.status.phase !== 'ready') return;
    this.finishCamera('interrupted');
    this.setPhase('suspended');
  }

  async resume({ revision, snapshot }: SceneReplay) {
    if (this.status.phase !== 'suspended') return;
    if (revision >= this.revision && (!this.scene || snapshot.contextEpoch >= this.scene.contextEpoch)) {
      const check = this.validateAndStagePaths(this.status.generation, snapshot.fleet.paths, snapshot.fleet.tracks);
      if (!check.ok) {
        this.emit({
          kind: 'sceneRejected',
          generation: this.status.generation,
          revision,
          reason: check.reason,
          ...(check.missingPaths ? { missingPaths: check.missingPaths } : {}),
          recoverable: check.reason === 'missingPath',
        });
        this.setPhase('ready');
        return;
      }
      this.commitPaths(check.stagedPaths, snapshot.fleet.tracks);
      this.revision = revision;
      this.scene = { ...snapshot, fleet: { tracks: snapshot.fleet.tracks } };
    }
    this.setPhase('ready');
  }

  async dispose() {
    if (this.status.phase === 'disposed') return;
    this.finishCamera('interrupted');
    this.setPhase('disposed');
    this.listeners.clear();
  }

  async applyStyleConfig(config: RendererStyleConfig) {
    const res = this.configStore.activate(config);
    if (res.accepted) {
      this.maxCachedPaths = res.effective.preferences.maxCachedPaths;
    }
    return { accepted: res.accepted, clamped: res.clamped, effective: res.effective };
  }

  async getDiagnostics(): Promise<RendererDiagnosticsSnapshot> {
    const pinned = this.pinnedPathIds(this.scene?.fleet.tracks ?? []);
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
      effectivePreferences: this.configStore.current.preferences ?? DEFAULT_STYLE_CONFIG.preferences,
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

  private validateAndStagePaths(
    generation: number,
    incomingPaths: readonly MotionPath[] | undefined,
    tracks: readonly VehicleTrack[],
  ):
    | { ok: true; stagedPaths: Map<string, MotionPath> }
    | { ok: false; reason: 'invalidPayload' | 'missingPath'; missingPaths?: PathRef[] } {
    const staged = new Map(this.paths);
    for (const path of incomingPaths ?? []) {
      if (!validatePath(path) || path.ref.generation !== generation) {
        return { ok: false, reason: 'invalidPayload' };
      }
      const existing = staged.get(path.ref.id);
      if (existing && !pathGeometryEqual(existing, path)) {
        // Contract §7 rule 1: immutable path IDs within a generation.
        return { ok: false, reason: 'invalidPayload' };
      }
      staged.set(path.ref.id, path);
    }

    const missing = new Map<string, PathRef>();
    for (const track of tracks) {
      if (!validateTrack(track)) {
        return { ok: false, reason: 'invalidPayload' };
      }
      if (!('pathRef' in track)) continue;
      if (track.pathRef.generation !== generation || !staged.has(track.pathRef.id)) {
        missing.set(`${track.pathRef.generation}:${track.pathRef.id}`, track.pathRef);
      }
    }
    if (missing.size > 0) {
      return { ok: false, reason: 'missingPath', missingPaths: [...missing.values()] };
    }
    return { ok: true, stagedPaths: staged };
  }

  private pinnedPathIds(tracks: readonly VehicleTrack[]): Set<string> {
    const pinned = new Set<string>();
    for (const track of tracks) {
      if ('pathRef' in track) pinned.add(track.pathRef.id);
    }
    return pinned;
  }

  private commitPaths(staged: Map<string, MotionPath>, tracks: readonly VehicleTrack[]): void {
    const pinned = this.pinnedPathIds(tracks);
    for (const [id, p] of staged) {
      if (!this.paths.has(id)) this.pathOrder.push(id);
      this.paths.set(id, p);
    }
    // Touch pinned paths so they stay freshest in LRU order.
    for (const id of pinned) {
      const idx = this.pathOrder.indexOf(id);
      if (idx >= 0) {
        this.pathOrder.splice(idx, 1);
        this.pathOrder.push(id);
      }
    }
    // Bounded eviction: never evict pinned paths.
    let i = 0;
    while (this.paths.size > this.maxCachedPaths && i < this.pathOrder.length) {
      const candidate = this.pathOrder[i]!;
      if (pinned.has(candidate)) {
        i++;
        continue;
      }
      this.pathOrder.splice(i, 1);
      this.paths.delete(candidate);
    }
  }

  private applyCommandTarget(command: CameraCommand): void {
    const lowPower = this.scene?.profile.power === 'low';
    if (command.target.kind === 'axes') {
      const a = command.target.axes;
      this.camera = {
        center: a.center ? ([...a.center] as [number, number]) : this.camera.center,
        zoom: a.zoom ?? this.camera.zoom,
        bearingDeg: a.bearingDeg ?? this.camera.bearingDeg,
        tilt: lowPower ? 'flat' : (a.tilt ?? this.camera.tilt),
      };
    } else {
      const { targets, constraints } = command.target;
      const reqPoints = targets.filter(t => t.priority === 'required').flatMap(t => t.points);
      const pts = reqPoints.length ? reqPoints : targets.flatMap(t => t.points);
      if (pts.length > 0 && constraints.mutableAxes.includes('center')) {
        const lon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        this.camera.center = [lon, lat];
      }
      if (constraints.mutableAxes.includes('zoom')) {
        const pref = constraints.preferredZoom ?? this.camera.zoom;
        const floor = constraints.maxAutoZoomOut !== undefined ? Math.max(constraints.zoomRange.min, pref - constraints.maxAutoZoomOut) : constraints.zoomRange.min;
        this.camera.zoom = Math.max(floor, Math.min(constraints.zoomRange.max, pref));
      }
      if (constraints.mutableAxes.includes('bearing') && constraints.bearingDeg !== undefined) {
        this.camera.bearingDeg = constraints.bearingDeg;
      }
      if (constraints.mutableAxes.includes('tilt') && constraints.tilt !== undefined) {
        this.camera.tilt = lowPower ? 'flat' : constraints.tilt;
      }
    }
    this.basemapFrames++;
  }

  private cloneCamera(): CameraAxes {
    return { ...this.camera, center: [this.camera.center[0], this.camera.center[1]] };
  }

  private endCamera(command: CameraCommand, outcome: CameraOutcome) {
    this.emit({
      kind: 'cameraCommandEnded',
      generation: this.status.generation,
      contextEpoch: command.contextEpoch,
      commandId: command.id,
      outcome,
      ...(outcome !== 'rejected' ? { checkpoint: this.checkpoint(command.contextEpoch) } : {}),
    });
  }

  private setPhase(phase: RendererStatus['phase']) {
    this.status = { ...this.status, phase };
    this.emit({ kind: 'status', status: this.status });
  }

  private emit(event: RendererEvent) {
    this.bridgeOut++;
    for (const listener of this.listeners) listener(event);
  }
}

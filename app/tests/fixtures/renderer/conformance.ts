// Reusable TPBusRenderer conformance test suite (Contract §11).
// Runs identically against FakeRenderer, GlJsRenderer, and NativeIOSRenderer protocol harnesses.
import { describe, expect, it } from 'vitest';
import {
  CameraStateTracker,
  DEFAULT_STYLE_CONFIG,
  FleetPathSync,
  resolveRestorationCamera,
  type CameraAxes,
  type CameraCommand,
  type FramingWatch,
  type MapCallout,
  type RendererDiagnostics,
  type SignalHead,
  type RendererEvent,
  type SceneSnapshot,
  type TPBusRenderer,
  type VehicleTrack,
} from '../../../src/renderer-api';
import { BASE_EPOCH_MS, emptyScene, makePath, offRouteTrack, taipeiCamera, taipeiFleet } from './scenes';

export interface ConformanceHarness {
  renderer: TPBusRenderer & Partial<RendererDiagnostics>;
  events: RendererEvent[];
  /** Optional hooks for backends that support deterministic clock/gesture simulation. */
  simulateGesture?: (gestureId: string, axes: readonly ('center' | 'zoom' | 'bearing' | 'tilt')[], next: Partial<CameraAxes>) => void;
  advanceClockMs?: (deltaMs: number) => void;
  reanchorWallClock?: (epochMs: number) => void;
  activeVehicleIds?: () => readonly string[];
  cachedPathIds?: () => readonly string[];
  actualCamera?: () => CameraAxes;
  maxCachedPaths?: number;
}

export type HarnessFactory = (opts?: {
  generation?: number;
  maxCachedPaths?: number;
  initialScene?: SceneSnapshot;
}) => Promise<ConformanceHarness>;

export function runRendererConformanceSuite(backendName: string, createHarness: HarnessFactory): void {
  describe(`TPBusRenderer conformance (${backendName})`, () => {
    it('rejects a fleet without paths, atomically retaining the previous scene until resynced', async () => {
      const h = await createHarness({ generation: 1 });
      const fleet = taipeiFleet(1);
      h.renderer.update({
        generation: 1,
        revision: 1,
        replace: {
          fleet: { tracks: fleet.tracks },
          location: { source: 'device', visibility: 'visible', coordinate: taipeiCamera.center, accuracyMetres: 25 },
        },
      });
      expect(h.events.at(-1)).toMatchObject({
        kind: 'sceneRejected',
        generation: 1,
        revision: 1,
        reason: 'missingPath',
        recoverable: true,
        missingPaths: [{ generation: 1, id: fleet.paths[0]!.ref.id }],
      });
      // Resync with fresh revision and required paths
      h.renderer.update({ generation: 1, revision: 2, replace: { fleet } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 2 });
      // Subsequent track update referencing delivered path succeeds without re-sending path
      h.renderer.update({ generation: 1, revision: 3, replace: { fleet: { tracks: fleet.tracks } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 3 });
      await h.renderer.dispose();
    });

    it('rejects mutating an existing path ID in place within the same generation', async () => {
      const h = await createHarness({ generation: 1 });
      const p1 = makePath(1, 'tpe:R307:0~0', 0);
      const p1Mutated = makePath(1, 'tpe:R307:0~0', 0.002);
      h.renderer.update({ generation: 1, revision: 1, replace: { fleet: { paths: [p1], tracks: [] } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });

      h.renderer.update({ generation: 1, revision: 2, replace: { fleet: { paths: [p1Mutated], tracks: [] } } });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', generation: 1, revision: 2, reason: 'invalidPayload' });
      await h.renderer.dispose();
    });

    it('enforces bounded path retention while pinning all active-track paths', async () => {
      const h = await createHarness({ generation: 1, maxCachedPaths: 3 });
      if (!h.cachedPathIds) {
        await h.renderer.dispose();
        return;
      }
      const p0 = makePath(1, 'p~0', 0);
      const p1 = makePath(1, 'p~1', 0.001);
      const p2 = makePath(1, 'p~2', 0.002);
      const p3 = makePath(1, 'p~3', 0.003);
      const trackOnP0: VehicleTrack = {
        id: 'tpe:pinned',
        label: '307',
        role: 'focused',
        validUntilEpochMs: BASE_EPOCH_MS + 90_000,
        correction: 'continuous',
        pathRef: p0.ref,
        knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 10, speedMetresPerSecond: 5 }],
      };
      // Pin p0 with an active track while adding p1, p2, p3 (capacity 3)
      h.renderer.update({ generation: 1, revision: 1, replace: { fleet: { paths: [p0, p1, p2], tracks: [trackOnP0] } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });
      h.renderer.update({ generation: 1, revision: 2, replace: { fleet: { paths: [p3], tracks: [trackOnP0] } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 2 });

      const cached = h.cachedPathIds();
      expect(cached).toHaveLength(3);
      expect(cached).toContain('p~0'); // active pinned path survived eviction
      expect(cached).toContain('p~3');
      expect(cached).not.toContain('p~1'); // oldest unpinned path evicted
      await h.renderer.dispose();
    });

    it('supports off-route vehicles without pathRef alongside route-matched vehicles', async () => {
      const h = await createHarness({ generation: 1 });
      const off = offRouteTrack('tpe:bus-off');
      h.renderer.update({ generation: 1, revision: 1, replace: { fleet: { tracks: [off] } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });
      if (h.activeVehicleIds) expect(h.activeVehicleIds()).toEqual(['tpe:bus-off']);
      await h.renderer.dispose();
    });

    it('enforces local track expiry and clock reanchoring without basemap redraws', async () => {
      const h = await createHarness({ generation: 1 });
      if (!h.advanceClockMs || !h.reanchorWallClock || !h.activeVehicleIds) {
        await h.renderer.dispose();
        return;
      }
      const fleet = taipeiFleet(1, { validUntilEpochMs: BASE_EPOCH_MS + 10_000 });
      h.renderer.update({ generation: 1, revision: 1, replace: { fleet } });
      await h.renderer.resetDiagnostics?.();

      h.advanceClockMs(5_000);
      expect(h.activeVehicleIds()).toEqual(['tpe:bus-688']);
      h.advanceClockMs(6_000);
      expect(h.activeVehicleIds()).toEqual([]);

      // Re-anchor clock backward/forward (e.g. wall clock jump on resume)
      h.reanchorWallClock(BASE_EPOCH_MS + 200_000);
      expect(h.activeVehicleIds()).toEqual([]);

      const diag = await h.renderer.getDiagnostics?.();
      if (diag) {
        expect(diag.basemapFrames).toBe(0);
        expect(diag.overlayMotionTicks).toBeGreaterThan(0);
      }
      await h.renderer.dispose();
    });

    it('validates fleet dependencies on initialization, resume, and renderer recreation', async () => {
      // 1. Missing path on initialize fails safely
      const brokenScene: SceneSnapshot = {
        ...emptyScene,
        fleet: { tracks: taipeiFleet(1).tracks },
      };
      const hBad = await createHarness({ generation: 1, initialScene: brokenScene });
      expect(hBad.events.some(e => e.kind === 'sceneRejected' && e.reason === 'missingPath')).toBe(true);
      await hBad.renderer.dispose();

      // 2. Recreation (generation 2) rejects stale generation 1 and demands generation-2 paths
      const h2 = await createHarness({ generation: 2 });
      h2.renderer.update({ generation: 1, revision: 5, replace: { fleet: taipeiFleet(1) } });
      expect(h2.events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'staleGeneration' });

      const sync = new FleetPathSync(2);
      const geom = { points: taipeiFleet(2).paths[0]!.points, cumulativeMetres: taipeiFleet(2).paths[0]!.cumulativeMetres };
      const ref = sync.refFor('tpe:R688:0', geom);
      const track: VehicleTrack = {
        id: 'tpe:bus-688',
        label: '688',
        role: 'focused',
        validUntilEpochMs: BASE_EPOCH_MS + 90_000,
        correction: 'continuous',
        pathRef: ref,
        knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 10, speedMetresPerSecond: 5 }],
      };
      // First send tracks only → missingPath
      h2.renderer.update({ generation: 2, revision: 1, replace: { fleet: { tracks: [track] } } });
      expect(h2.events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'missingPath' });
      // Resync via FleetPathSync
      const payload = sync.prepare([track]);
      h2.renderer.update({ generation: 2, revision: 2, replace: { fleet: payload } });
      expect(h2.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 2, revision: 2 });

      // 3. Suspend + resume with missing path rejects cleanly
      await h2.renderer.suspend();
      const unseenTrack: VehicleTrack = {
        ...track,
        id: 'tpe:bus-new',
        pathRef: { generation: 2, id: 'never-sent~0' },
      };
      await h2.renderer.resume({ revision: 3, snapshot: { ...emptyScene, fleet: { tracks: [unseenTrack] } } });
      expect(h2.events.some(e => e.kind === 'sceneRejected' && e.revision === 3 && e.reason === 'missingPath')).toBe(true);
      await h2.renderer.dispose();
    });

    it('enforces context ordering, command idempotency, gesture interruption, and camera restoration checkpoints', async () => {
      const h = await createHarness({ generation: 1 });
      const tracker = new CameraStateTracker();
      h.renderer.subscribe(e => {
        if (
          e.kind === 'cameraCommandEnded' ||
          e.kind === 'cameraGestureStarted' ||
          e.kind === 'cameraGestureAxesChanged' ||
          e.kind === 'cameraGestureEnded'
        ) {
          tracker.onCameraEvent(e);
        }
      });

      const cmd1: CameraCommand = {
        id: 'cmd-1',
        generation: 1,
        contextEpoch: 1,
        source: 'smartFollow',
        target: { kind: 'axes', axes: { zoom: 17.5, tilt: 'tilted' } },
        transition: { kind: 'animate', durationMs: 600 },
      };
      h.renderer.requestCamera(cmd1);
      // Duplicate command ID in the same generation is idempotent (ignored)
      h.renderer.requestCamera(cmd1);

      if (h.simulateGesture) {
        h.simulateGesture('g-1', ['center', 'zoom'], { center: [121.52, 25.05], zoom: 16.2 });
        const relevant = h.events.filter(
          e => e.kind === 'cameraGestureStarted' || e.kind === 'cameraCommandEnded' || e.kind === 'cameraGestureEnded',
        );
        // Gesture start must precede the interrupted command's terminal event
        expect(relevant.map(e => e.kind)).toEqual(['cameraGestureStarted', 'cameraCommandEnded', 'cameraGestureEnded']);
        expect(relevant[1]).toMatchObject({ kind: 'cameraCommandEnded', commandId: 'cmd-1', outcome: 'interrupted' });
        // the settled gesture is the checkpoint (the sticky axes are the app's camera director's, not the tracker's)
        expect(tracker.checkpoint?.axes.zoom).toBeCloseTo(16.2, 4);
      }

      // Context epoch advancement ends pending commands BEFORE sceneApplied
      const cmd2: CameraCommand = { ...cmd1, id: 'cmd-2' };
      h.renderer.requestCamera(cmd2);
      h.renderer.update({ generation: 1, revision: 1, contextEpoch: 2, replace: {} });
      const afterCmd2 = h.events.slice(-2);
      expect(afterCmd2.map(e => e.kind)).toEqual(['cameraCommandEnded', 'sceneApplied']);
      expect(afterCmd2[0]).toMatchObject({ commandId: 'cmd-2', outcome: 'superseded' });

      // Stale contextEpoch command is rejected
      h.renderer.requestCamera({ ...cmd1, id: 'cmd-stale', contextEpoch: 1 });
      expect(h.events.at(-1)).toMatchObject({ kind: 'cameraCommandEnded', commandId: 'cmd-stale', outcome: 'rejected' });

      // Restoration precedence: same context uses checkpoint; newer context uses explicit target
      if (tracker.checkpoint) {
        const same = resolveRestorationCamera({
          checkpoint: tracker.checkpoint,
          contextEpoch: tracker.checkpoint.contextEpoch,
          initialFallback: taipeiCamera,
        });
        expect(same.center).toEqual(tracker.checkpoint.axes.center);
        const newerExplicit: CameraAxes = { center: [121.55, 25.04], zoom: 18, bearingDeg: 10, tilt: 'flat' };
        const newer = resolveRestorationCamera({
          checkpoint: tracker.checkpoint,
          contextEpoch: tracker.checkpoint.contextEpoch + 1,
          explicitContextCamera: newerExplicit,
          initialFallback: taipeiCamera,
        });
        expect(newer).toEqual(newerExplicit);
      }

      await h.renderer.dispose();
    });

    it('rejects invalid payloads cleanly without corrupting scene state', async () => {
      const h = await createHarness({ generation: 1 });
      // Decreasing contextEpoch
      h.renderer.update({ generation: 1, revision: 1, contextEpoch: 2, replace: {} });
      h.renderer.update({ generation: 1, revision: 2, contextEpoch: 1, replace: {} });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision: 2, reason: 'invalidPayload' });

      // Invalid viewport dimensions
      h.renderer.update({
        generation: 1,
        revision: 3,
        replace: { viewport: { ...emptyScene.viewport, widthPt: -10 } },
      });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision: 3, reason: 'invalidPayload' });

      // Valid subsequent update still applies
      h.renderer.update({ generation: 1, revision: 4, replace: { profile: { ...emptyScene.profile, power: 'low' } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 4 });
      await h.renderer.dispose();
    });

    it('validates, clamps, and preserves LKG for appearance tokens and rendering preferences', async () => {
      const h = await createHarness({ generation: 1 });
      if (!h.renderer.applyStyleConfig) {
        await h.renderer.dispose();
        return;
      }
      // Out-of-range valid preference is clamped safely
      const clamped = await h.renderer.applyStyleConfig({
        ...DEFAULT_STYLE_CONFIG,
        configRevision: 'ota-2',
        preferences: { ...DEFAULT_STYLE_CONFIG.preferences, focusedFleetHz: 120, lowPowerMaxFps: 90 },
      });
      expect(clamped.accepted).toBe(true);
      expect(clamped.clamped).toBe(true);
      expect(clamped.effective.preferences.focusedFleetHz).toBe(30);
      expect(clamped.effective.preferences.lowPowerMaxFps).toBe(30);

      // Invalid schema is rejected atomically, retaining last-known-good 'ota-2'
      const invalid = await h.renderer.applyStyleConfig({
        ...DEFAULT_STYLE_CONFIG,
        configRevision: 'ota-bad',
        appearance: { ...DEFAULT_STYLE_CONFIG.appearance, approachColorHex: 'not-a-hex' },
      });
      expect(invalid.accepted).toBe(false);
      expect(invalid.effective.configRevision).toBe('ota-2');
      await h.renderer.dispose();
    });

    it('accepts map callouts and rejects malformed or duplicate ones atomically', async () => {
      const h = await createHarness({ generation: 1 });
      const callout: MapCallout = {
        id: 'board:l1',
        kind: 'boardingSide',
        anchor: [121.5172, 25.0479],
        text: 'to Daan Junior High School',
        colorIndex: 1,
        emphasis: 'normal',
        priority: 10,
        leader: true,
        target: { kind: 'stop', placeId: 'p1', locationId: 'l1' },
      };
      const context = { ...emptyScene.context, callouts: [callout] };
      h.renderer.update({ generation: 1, revision: 1, replace: { context } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });
      for (const [revision, bad] of [
        [2, [{ ...callout, anchor: [999, 0] as const }]],
        [3, [{ ...callout, colorIndex: 7 }]],
        [4, [callout, { ...callout }]],
        [5, [{ ...callout, text: '' }]],
      ] as const) {
        h.renderer.update({ generation: 1, revision, replace: { context: { ...emptyScene.context, callouts: bad } } });
        expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision, reason: 'invalidPayload', recoverable: false });
      }
      // The rejected transactions changed nothing: a later valid update still applies on top of the accepted callout.
      h.renderer.update({ generation: 1, revision: 6, replace: { profile: { ...emptyScene.profile, motion: 'reduced' } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 6 });
      await h.renderer.dispose();
    });

    it('accepts signal heads with arrow lamps and rejects malformed lamp timelines', async () => {
      const h = await createHarness({ generation: 1 });
      const head: SignalHead = {
        id: 'd:1001',
        coordinate: [121.5173, 25.048],
        bearingDeg: 90,
        phases: [
          { state: 'red', validUntilEpochMs: BASE_EPOCH_MS + 20_000 },
          { state: 'green', validUntilEpochMs: BASE_EPOCH_MS + 50_000 },
          { state: 'amber', flashing: true, validUntilEpochMs: BASE_EPOCH_MS + 53_000 },
        ],
        showCountdown: true,
        arrowLamps: [
          {
            move: 'L',
            windows: [
              { on: false, validUntilEpochMs: BASE_EPOCH_MS + 20_000 },
              { on: true, validUntilEpochMs: BASE_EPOCH_MS + 30_000 },
            ],
          },
          { move: 'S', windows: [{ on: true, validUntilEpochMs: BASE_EPOCH_MS + 50_000 }] },
        ],
        emphasisMove: 'S',
        placement: 'kerbPost',
      };
      h.renderer.update({ generation: 1, revision: 1, replace: { signals: { heads: [head] } } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });
      const duplicateLamp = { ...head, arrowLamps: [head.arrowLamps![1]!, head.arrowLamps![1]!] };
      h.renderer.update({ generation: 1, revision: 2, replace: { signals: { heads: [duplicateLamp] } } });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision: 2, reason: 'invalidPayload' });
      const backwards = {
        ...head,
        arrowLamps: [
          {
            move: 'R' as const,
            windows: [
              { on: true, validUntilEpochMs: BASE_EPOCH_MS + 9_000 },
              { on: false, validUntilEpochMs: BASE_EPOCH_MS + 1_000 },
            ],
          },
        ],
      };
      h.renderer.update({ generation: 1, revision: 3, replace: { signals: { heads: [backwards] } } });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision: 3, reason: 'invalidPayload' });
      await h.renderer.dispose();
    });

    it('reports visible bounds and framing watches on checkpoints, and a watch change when a vehicle leaves the band', async () => {
      const h = await createHarness({ generation: 1 });
      const path = makePath(1, 'tpe:R52:0@1');
      const track: VehicleTrack = {
        id: 'tpe:bus-52',
        role: 'focused',
        label: '52',
        validUntilEpochMs: BASE_EPOCH_MS + 90_000,
        correction: 'continuous',
        pathRef: path.ref,
        knots: [
          { atEpochMs: BASE_EPOCH_MS, distanceMetres: 0, speedMetresPerSecond: 9 },
          { atEpochMs: BASE_EPOCH_MS + 10_000, distanceMetres: 90, speedMetresPerSecond: 9 },
        ],
      };
      const watches: FramingWatch[] = [
        { id: 'centre', target: { kind: 'point', coordinate: taipeiCamera.center }, marginPt: 16 },
        { id: 'far', target: { kind: 'point', coordinate: [121.6, 25.1] }, marginPt: 16 },
        { id: 'bus', target: { kind: 'vehicle', id: 'tpe:bus-52' }, marginPt: 40 },
      ];
      h.renderer.update({ generation: 1, revision: 1, replace: { fleet: { paths: [path], tracks: [track] }, watches } });
      expect(h.events.at(-1)).toEqual({ kind: 'sceneApplied', generation: 1, revision: 1 });

      h.renderer.requestCamera({
        id: 'cmd-centre',
        generation: 1,
        contextEpoch: 1,
        source: 'selection',
        target: { kind: 'axes', axes: { center: taipeiCamera.center, zoom: 17 } },
        transition: { kind: 'instant' },
      });
      const ended = h.events.at(-1);
      expect(ended).toMatchObject({ kind: 'cameraCommandEnded', commandId: 'cmd-centre', outcome: 'completed' });
      const cp = ended && ended.kind === 'cameraCommandEnded' ? ended.checkpoint : undefined;
      const states = Object.fromEntries((cp?.watches ?? []).map(w => [w.id, w.inside]));
      expect(states).toEqual({ centre: true, far: false, bus: true });
      const b = cp?.visibleBounds;
      expect(b).toBeDefined();
      expect(b!.west).toBeLessThan(taipeiCamera.center[0]);
      expect(b!.east).toBeGreaterThan(taipeiCamera.center[0]);
      expect(b!.south).toBeLessThan(taipeiCamera.center[1]);
      expect(b!.north).toBeGreaterThan(taipeiCamera.center[1]);

      // Duplicate watch IDs are malformed.
      h.renderer.update({ generation: 1, revision: 2, replace: { watches: [watches[0]!, watches[0]!] } });
      expect(h.events.at(-1)).toMatchObject({ kind: 'sceneRejected', revision: 2, reason: 'invalidPayload' });

      if (h.advanceClockMs) {
        // The bus runs 90 m east (about 165 pt at zoom 17) and leaves the band's 40 pt margin while the camera rests.
        h.advanceClockMs(10_000);
        const change = h.events.filter(e => e.kind === 'framingWatchChanged');
        expect(change).toEqual([{ kind: 'framingWatchChanged', generation: 1, contextEpoch: 1, watch: { id: 'bus', inside: false } }]);
        // No repeat while the state holds.
        h.advanceClockMs(1_000);
        expect(h.events.filter(e => e.kind === 'framingWatchChanged')).toHaveLength(1);
      }
      await h.renderer.dispose();
    });
    it('fits a fit command into the framing band: zooms out within the floor, sheds preferred targets, honours bearing and mutable axes (Contract §4)', async () => {
      const h = await createHarness({ generation: 1 });
      const west: [number, number] = [121.5171, 25.0478];
      const east: [number, number] = [121.532, 25.0478]; // about 1.5 km east
      const far: [number, number] = [121.6171, 25.0478]; // about 10 km east
      const watches: FramingWatch[] = [
        { id: 'west', target: { kind: 'point', coordinate: west }, marginPt: 20 },
        { id: 'east', target: { kind: 'point', coordinate: east }, marginPt: 20 },
        { id: 'far', target: { kind: 'point', coordinate: far }, marginPt: 0 },
      ];
      h.renderer.update({ generation: 1, revision: 1, replace: { watches } });
      let n = 0;
      const fit = (targets: CameraCommand['target'] & { kind: 'fit' }) => {
        const id = `cmd-fit-${++n}`;
        h.renderer.requestCamera({
          id,
          generation: 1,
          contextEpoch: 1,
          source: 'selection',
          target: targets,
          transition: { kind: 'instant' },
        });
        const ended = h.events.at(-1);
        expect(ended).toMatchObject({ kind: 'cameraCommandEnded', commandId: id, outcome: 'completed' });
        const cp = ended && ended.kind === 'cameraCommandEnded' ? ended.checkpoint : undefined;
        return { axes: cp!.axes, inside: Object.fromEntries((cp?.watches ?? []).map(w => [w.id, w.inside])) };
      };
      const constraints = {
        mutableAxes: ['center', 'zoom', 'bearing'] as const,
        preferredZoom: 17,
        zoomRange: { min: 10, max: 18 },
        maxAutoZoomOut: 6,
        marginPt: 40,
      };

      // Two required points too far apart for preferredZoom: zoom out until both clear the margin, no further than the floor.
      const both = fit({
        kind: 'fit',
        targets: [{ points: [west, east], priority: 'required' }],
        constraints: { ...constraints, bearingDeg: 0 },
      });
      expect(both.inside).toMatchObject({ west: true, east: true, far: false });
      expect(both.axes.zoom).toBeLessThan(17);
      expect(both.axes.zoom).toBeGreaterThanOrEqual(11);
      expect(both.axes.center[0]).toBeGreaterThan(west[0]);
      expect(both.axes.center[0]).toBeLessThan(east[0]);

      // Turned 90°, the east-west pair runs along the band's longer axis: the fit zooms in further, and both still fit.
      const turned = fit({
        kind: 'fit',
        targets: [{ points: [west, east], priority: 'required' }],
        constraints: { ...constraints, bearingDeg: 90 },
      });
      expect(turned.axes.bearingDeg).toBe(90);
      expect(turned.inside).toMatchObject({ west: true, east: true });
      expect(turned.axes.zoom).toBeGreaterThan(both.axes.zoom);

      // Points close together: the zoom stays at preferredZoom, never past it.
      const near = fit({
        kind: 'fit',
        targets: [{ points: [west, [121.5173, 25.0479]], priority: 'required' }],
        constraints: { ...constraints, bearingDeg: 0 },
      });
      expect(near.axes.zoom).toBe(17);

      // A preferred target that would need more than maxAutoZoomOut is dropped: the required point is framed at preferredZoom.
      const shed = fit({
        kind: 'fit',
        targets: [
          { points: [west], priority: 'required' },
          { points: [far], priority: 'preferred' },
        ],
        constraints: { ...constraints, bearingDeg: 0, maxAutoZoomOut: 0.5 },
      });
      expect(shed.axes.zoom).toBe(17);
      expect(shed.axes.center[0]).toBeCloseTo(west[0], 6);
      expect(shed.axes.center[1]).toBeCloseTo(west[1], 6);
      expect(shed.inside).toMatchObject({ west: true, far: false });

      // An axis the command does not claim keeps its current value. From an explicit camera (the pair's midpoint, zoomed out), a
      // zoom-only fit takes the zoom that fits the pair centred on them and keeps the centre, as iOS does.
      h.renderer.requestCamera({
        id: 'cmd-fit-start',
        generation: 1,
        contextEpoch: 1,
        source: 'selection',
        target: { kind: 'axes', axes: { center: both.axes.center, zoom: 12, bearingDeg: 0, tilt: 'flat' } },
        transition: { kind: 'instant' },
      });
      expect(h.events.at(-1)).toMatchObject({ kind: 'cameraCommandEnded', commandId: 'cmd-fit-start', outcome: 'completed' });
      const zoomOnly = fit({
        kind: 'fit',
        targets: [{ points: [west, east], priority: 'required' }],
        constraints: { ...constraints, mutableAxes: ['zoom'] },
      });
      expect(zoomOnly.axes.center[0]).toBeCloseTo(both.axes.center[0], 9);
      expect(zoomOnly.axes.center[1]).toBeCloseTo(both.axes.center[1], 9);
      expect(zoomOnly.axes.bearingDeg).toBe(0);
      expect(zoomOnly.axes.zoom).toBeCloseTo(both.axes.zoom, 6);
      expect(zoomOnly.inside).toMatchObject({ west: true, east: true });
      await h.renderer.dispose();
    });
  });
}

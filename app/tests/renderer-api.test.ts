import { describe, expect, it } from 'vitest';
import {
  CameraStateTracker,
  DEFAULT_STYLE_CONFIG,
  FleetPathSync,
  StyleConfigStore,
  currentTapCandidates,
  sortHitCandidates,
  type HitTarget,
  type RendererEvent,
  type TapEvent,
} from '../src/renderer-api';
import { trackAt } from '../src/core/bus-track';
import { FakeRenderer } from './fixtures/renderer/fake-renderer';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { emptyScene, taipeiCamera } from './fixtures/renderer/scenes';
import golden from './fixtures/renderer/motion-golden.json';

runRendererConformanceSuite('FakeRenderer', async (opts = {}) => {
  const renderer = new FakeRenderer({ maxCachedPaths: opts.maxCachedPaths });
  const events: RendererEvent[] = [];
  renderer.subscribe(event => events.push(event));
  await renderer.initialize({
    generation: opts.generation ?? 1,
    initialCamera: taipeiCamera,
    initialScene: opts.initialScene ?? emptyScene,
  });
  return {
    renderer,
    events,
    simulateGesture: (id, axes, next) => renderer.simulateGesture(id, axes, next),
    advanceClockMs: ms => renderer.advanceClockMs(ms),
    reanchorWallClock: epoch => renderer.reanchorWallClock(epoch),
    activeVehicleIds: () => renderer.activeVehicles().map(v => v.id),
    cachedPathIds: () => renderer.cachedPathIds(),
    actualCamera: () => renderer.actualCamera(),
    maxCachedPaths: opts.maxCachedPaths,
  };
});

describe('renderer-api helpers and golden parity fixtures', () => {
  it('orders hit candidates deterministically by semantic priority, distance, and stable ID', () => {
    const coord = taipeiCamera.center;
    const mixed: HitTarget[] = [
      { kind: 'map', coordinate: coord },
      { kind: 'signal', id: 'sig-2', screenDistancePt: 1 },
      { kind: 'stop', placeId: 'p2', locationId: 'l2', screenDistancePt: 4 },
      { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 4 },
      { kind: 'vehicle', id: 'tpe:bus-b', screenDistancePt: 8 },
      { kind: 'vehicle', id: 'tpe:bus-a', screenDistancePt: 3 },
    ];
    expect(sortHitCandidates(mixed)).toEqual([
      { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 4 },
      { kind: 'stop', placeId: 'p2', locationId: 'l2', screenDistancePt: 4 },
      { kind: 'vehicle', id: 'tpe:bus-a', screenDistancePt: 3 },
      { kind: 'vehicle', id: 'tpe:bus-b', screenDistancePt: 8 },
      { kind: 'signal', id: 'sig-2', screenDistancePt: 1 },
      { kind: 'map', coordinate: coord },
    ]);
  });

  it('validates a tap by generation, context and target relevance independent of ordinary revision changes', () => {
    const coordinate = taipeiCamera.center;
    const tap: TapEvent = {
      kind: 'tap',
      interactionId: 'touch-1',
      sceneRevision: 3,
      generation: 2,
      contextEpoch: 4,
      coordinate,
      candidates: [
        { kind: 'vehicle', id: 'tpe:bus-688', screenDistancePt: 2 },
        { kind: 'map', coordinate },
      ],
    };
    const current = { generation: 2, contextEpoch: 4 };
    expect(currentTapCandidates(tap, current, () => true)).toEqual(tap.candidates);
    expect(currentTapCandidates(tap, current, target => target.kind !== 'vehicle')).toEqual([{ kind: 'map', coordinate }]);
    expect(currentTapCandidates(tap, { ...current, contextEpoch: 5 }, () => true)).toEqual([]);
    expect(currentTapCandidates(tap, { ...current, generation: 3 }, () => true)).toEqual([]);
  });

  it("persists a settled pinch and a terminal automatic command as checkpoints (the sticky zoom is the camera director's)", () => {
    const tracker = new CameraStateTracker();
    tracker.onCameraEvent({
      kind: 'cameraGestureEnded',
      generation: 1,
      contextEpoch: 1,
      gestureId: 'pinch-1',
      axes: ['zoom'],
      checkpoint: { contextEpoch: 1, axes: { ...taipeiCamera, zoom: 16.4 } },
    });
    expect(tracker.checkpoint?.axes.zoom).toBe(16.4);

    // An automatic zoom-out command completes at 15.9: the camera's checkpoint, nothing more
    tracker.onCameraEvent({
      kind: 'cameraCommandEnded',
      generation: 1,
      contextEpoch: 1,
      commandId: 'auto-1',
      outcome: 'completed',
      checkpoint: { contextEpoch: 1, axes: { ...taipeiCamera, zoom: 15.9 } },
    });
    expect(tracker.checkpoint?.axes.zoom).toBe(15.9);
    expect(Object.keys(tracker)).toEqual(['checkpoint']);
  });

  it('resets FleetPathSync delivery knowledge across generations and resends marked-missing paths', () => {
    const sync = new FleetPathSync(1);
    const geomA = {
      points: [
        [121.5, 25.04],
        [121.51, 25.04],
      ] as const,
      cumulativeMetres: [0, 100] as const,
    };
    const refA = sync.refFor('tpe:R1:0', geomA);
    const track = {
      id: 'tpe:b1' as const,
      label: '1',
      role: 'context' as const,
      validUntilEpochMs: 1_900_000_000_000,
      correction: 'continuous' as const,
      pathRef: refA,
      knots: [{ atEpochMs: 1_800_000_000_000, distanceMetres: 10, speedMetresPerSecond: 5 }],
    };
    const first = sync.prepare([track]);
    expect(first.paths).toHaveLength(1);
    expect(sync.prepare([track]).paths).toBeUndefined();

    sync.markMissing([refA]);
    expect(sync.prepare([track]).paths).toHaveLength(1);

    sync.resetForGeneration(2);
    const refA2 = sync.refFor('tpe:R1:0', geomA);
    expect(refA2.generation).toBe(2);
    expect(sync.prepare([{ ...track, pathRef: refA2 }]).paths).toHaveLength(1);
  });

  it('persists last-known-good StyleConfig and falls back cleanly on corrupt storage', () => {
    const mem = new Map<string, string>();
    const kv = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const s1 = new StyleConfigStore(kv);
    const ok = s1.activate({ ...DEFAULT_STYLE_CONFIG, configRevision: 'ota-good' });
    expect(ok.accepted).toBe(true);

    const s2 = new StyleConfigStore(kv);
    expect(s2.current.configRevision).toBe('ota-good');

    // Corrupt storage falls back to bundled defaults
    mem.set('tpbus.renderer.lkgStyleConfig.v1', '{bad json');
    const s3 = new StyleConfigStore(kv);
    expect(s3.current.configRevision).toBe(DEFAULT_STYLE_CONFIG.configRevision);
  });

  it('matches the shared Hermite motion golden fixture', () => {
    for (const c of golden.hermiteCases) {
      for (const q of c.queries) {
        const res = trackAt({ t: c.t, s: c.s, v: c.v, brk: c.brk }, c.at, q.tMs);
        expect(res.s, `${c.name}@${q.tMs} s`).toBeCloseTo(q.expectedS, 4);
        expect(res.v, `${c.name}@${q.tMs} v`).toBeCloseTo(q.expectedV, 4);
      }
    }
  });
});

describe('FakeRenderer framing projection', () => {
  it('turns with the bearing like the real map: at bearing 90 east is at the top of the band and north at its left', async () => {
    const r = new FakeRenderer();
    await r.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    const [lon, lat] = taipeiCamera.center;
    const east: [number, number] = [lon + 0.001, lat];
    const north: [number, number] = [lon, lat + 0.001];
    // bearing 0: east is right, north is up
    expect(r.projectToBand(east).x).toBeGreaterThan(0);
    expect(r.projectToBand(north).y).toBeLessThan(0);
    r.requestCamera({
      id: 'turn',
      generation: 1,
      contextEpoch: 1,
      source: 'selection',
      target: { kind: 'axes', axes: { ...taipeiCamera, bearingDeg: 90 } },
      transition: { kind: 'instant' },
    });
    const e = r.projectToBand(east),
      n = r.projectToBand(north);
    expect(e.y).toBeLessThan(0);
    expect(Math.abs(e.x)).toBeLessThan(1e-6 * Math.abs(e.y));
    expect(n.x).toBeLessThan(0);
    expect(Math.abs(n.y)).toBeLessThan(1e-6 * Math.abs(n.x));
  });
});

import { describe, expect, it } from 'vitest';
import { type FramingWatch, type RendererEvent, type StopPresentation, type TransitContext } from '../src/renderer-api';
import { GlJsRenderer } from '../src/renderers/gl-js-renderer';
import { ScenePresenter } from '../src/renderer-host/scene-presenter';
import { createMockGlDriver } from './support/mock-gl-driver';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { BASE_EPOCH_MS, emptyScene, taipeiCamera, taipeiFleet } from './fixtures/renderer/scenes';

runRendererConformanceSuite('GlJsRenderer', async (opts = {}) => {
  const mock = createMockGlDriver(taipeiCamera);
  const renderer = new GlJsRenderer(mock.driver, { maxCachedPaths: opts.maxCachedPaths, initialEpochMs: BASE_EPOCH_MS });
  const events: RendererEvent[] = [];
  renderer.subscribe(e => events.push(e));
  await renderer.initialize({
    generation: opts.generation ?? 1,
    initialCamera: taipeiCamera,
    initialScene: opts.initialScene ?? emptyScene,
  });
  return {
    renderer,
    events,
    simulateGesture: (_id, axes, next) => mock.simulateGesture(axes, next),
    advanceClockMs: ms => {
      renderer.stepOverlay(ms);
    },
    reanchorWallClock: epoch => renderer.reanchorWallClock(epoch),
    activeVehicleIds: () => renderer.activeVehicles().map(v => v.id),
    cachedPathIds: () => renderer.cachedPathIds(),
    actualCamera: () => mock.driver.getCamera(),
    maxCachedPaths: opts.maxCachedPaths,
  };
});

describe('GlJsRenderer basemap status and tap ordering', () => {
  it('reports usable basemap status and deterministic sorted tap candidates', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });

    mock.markUsable();
    expect(events.at(-1)).toEqual({ kind: 'status', status: { generation: 1, phase: 'ready', basemap: 'usable' } });

    mock.emitTap(
      [121.5171, 25.0478],
      [
        { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 6 },
        { kind: 'vehicle', id: 'tpe:b1', screenDistancePt: 10 },
      ],
    );
    const tap = events.at(-1);
    expect(tap?.kind).toBe('tap');
    if (tap?.kind === 'tap') {
      expect(tap.candidates.map(c => c.kind)).toEqual(['stop', 'vehicle', 'map']); // ratified v1: stops win over buses
    }
    await renderer.dispose();
  });
});

describe('GlJsRenderer hands the driver the scene parts that changed', () => {
  const route = {
    id: 'line0',
    routeId: 'tpe:R688',
    direction: 0 as const,
    points: [
      [121.5, 25.04],
      [121.52, 25.06],
    ] as const,
    approximate: false,
  };

  it('every part at start, then only the parts a transaction replaces, and the snapshot on resume', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const stops: StopPresentation[] = [{ placeId: 'p0', locationId: 'l0', coordinate: [121.5, 25.04], label: '市政府', role: 'context' }];
    const context: TransitContext = { ...emptyScene.context, stops, routes: [route] };
    const initialScene = { ...emptyScene, context };
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene });
    expect(mock.draws.splice(0).map(d => d[0])).toEqual(['basemap', 'profile', 'viewport', 'context', 'location']);

    const selection: TransitContext = { ...context, stops: [{ ...stops[0]!, role: 'focused', selected: true, colorIndex: 0 }] };
    renderer.update({ generation: 1, revision: 1, replace: { context: selection } });
    expect(mock.draws.splice(0)).toEqual([['context', selection]]);

    const location = { source: 'device' as const, visibility: 'visible' as const, coordinate: [121.51, 25.05] as const };
    renderer.update({ generation: 1, revision: 2, replace: { location, fleet: taipeiFleet(1) } });
    expect(mock.draws.splice(0)).toEqual([['location', location]]); // the fleet is not a drawn part (GL keeps its bus layer)

    const low = { ...emptyScene.profile, power: 'low' as const };
    renderer.update({ generation: 1, revision: 3, replace: { profile: low, basemap: { ...emptyScene.basemap, language: 'en' } } });
    expect(mock.draws.splice(0).map(d => d[0])).toEqual(['basemap', 'profile']);

    await renderer.suspend();
    await renderer.resume({ revision: 4, snapshot: { ...initialScene, context: selection } });
    expect(mock.draws.splice(0).map(d => d[0])).toEqual(['basemap', 'profile', 'location']); // the context and viewport are the same objects
  });

  it('draws an inline route only after the rest of the scene passes validation', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 5, initialCamera: taipeiCamera, initialScene: emptyScene });
    mock.draws.length = 0;
    const context: TransitContext = { ...emptyScene.context, routes: [route] };
    const fleet = taipeiFleet(5);
    renderer.update({ generation: 4, revision: 1, replace: { context } });
    renderer.update({ generation: 5, revision: 1, replace: { context, fleet: { tracks: fleet.tracks } } });
    expect(events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'missingPath', recoverable: true });
    expect(mock.draws).toEqual([]);
    renderer.update({
      generation: 5,
      revision: 2,
      replace: { context: { ...context, routes: [{ ...context.routes[0]!, points: [] }] }, fleet },
    });
    expect(events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'invalidPayload', recoverable: false });
    expect(renderer.cachedPathIds()).toEqual([]);
    expect(mock.draws).toEqual([]);
    renderer.update({ generation: 5, revision: 3, replace: { context, fleet } });
    expect(mock.contexts()).toEqual([context]);
    expect(events.at(-1)).toMatchObject({ kind: 'sceneApplied', revision: 3 });
  });
});

describe('GlJsRenderer under ScenePresenter: signal heads it draws itself', () => {
  it('a tap on a head the scene does not carry reaches onSignalTap (the GL backend draws them from its own data)', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver, { initialEpochMs: BASE_EPOCH_MS });
    const signalTaps: string[] = [];
    const presenter = new ScenePresenter({
      renderer,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
      callbacks: { onSignalTap: id => signalTaps.push(id) },
    });
    await presenter.start();
    expect(emptyScene.signals.heads).toEqual([]);
    mock.emitTap(
      [121.5, 25.05],
      [
        { kind: 'signal', id: '121.5,25.05', screenDistancePt: 2 },
        { kind: 'map', coordinate: [121.5, 25.05] },
      ],
    );
    await new Promise(r => setTimeout(r, 0));
    expect(signalTaps).toEqual(['121.5,25.05']);
    await presenter.dispose();
  });
});

describe('GlJsRenderer framing watches on the driver-drawn fleet', () => {
  it("watches a vehicle with no track at the driver's position, and reports its crossings on map and fleet frames", async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver, { initialEpochMs: BASE_EPOCH_MS });
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    const watches: FramingWatch[] = [{ id: 'ride', target: { kind: 'vehicle', id: 'tpe:bus' }, marginPt: 16 }];
    mock.vehicles.set('tpe:bus', taipeiCamera.center);
    renderer.update({ generation: 1, revision: 1, replace: { watches } });
    const crossings = () => events.filter(e => e.kind === 'framingWatchChanged');
    mock.frame();
    expect(crossings().map(e => e.kind === 'framingWatchChanged' && e.watch)).toEqual([{ id: 'ride', inside: true }]);
    mock.frame(); // no crossing, no event
    expect(crossings()).toHaveLength(1);
    mock.vehicles.delete('tpe:bus'); // not drawn now (faded, its layer paused): the last verdict stands, never "out of the band"
    mock.frame();
    expect(crossings()).toHaveLength(1);
    mock.vehicles.set('tpe:bus', [taipeiCamera.center[0] + 0.05, taipeiCamera.center[1]]); // far off screen
    mock.fleetFrame(); // the bus moved on its own canvas while the map rests
    expect(crossings().map(e => e.kind === 'framingWatchChanged' && e.watch)).toEqual([
      { id: 'ride', inside: true },
      { id: 'ride', inside: false },
    ]);
    await renderer.dispose();
  });
});

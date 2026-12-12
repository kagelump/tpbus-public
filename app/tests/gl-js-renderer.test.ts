import { describe, expect, it } from 'vitest';
import { type FramingWatch, type RendererEvent, type SignalHead, type StopPresentation, type TransitContext } from '../src/renderer-api';
import { GlJsRenderer } from '../src/renderers/gl-js-renderer';
import { ScenePresenter } from '../src/renderer-host/scene-presenter';
import { createMockGlDriver } from './support/mock-gl-driver';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { BASE_EPOCH_MS, emptyScene, offRouteTrack, taipeiCamera, taipeiFleet } from './fixtures/renderer/scenes';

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

  it('merges a transaction’s context parts over the ones it holds, and refuses a part sent as null (contract §19 C1)', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: { ...emptyScene, context: { ...emptyScene.context, routes: [route] } },
    });
    mock.draws.length = 0;
    const ahead = { id: 'ride-ahead', kind: 'approach' as const, points: route.points };
    renderer.update({ generation: 1, revision: 1, replace: { context: { highlights: [ahead] } } });
    expect(mock.contexts()).toEqual([{ ...emptyScene.context, routes: [route], highlights: [ahead] }]);
    renderer.update({ generation: 1, revision: 2, replace: { context: { stops: null as never } } });
    expect(events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'invalidPayload', recoverable: false });
    expect(mock.contexts()).toHaveLength(1);
  });
});

describe('GlJsRenderer signal heads: the scene heads, with their web map look', () => {
  const head = (id: string): SignalHead => ({
    id,
    coordinate: [121.5, 25.05],
    bearingDeg: 90,
    phases: [],
    look: { ball: { state: 'unknown' }, movements: [{ move: 'S', state: 'unknown' }] },
  });

  it('hands the driver the heads at start and whenever a transaction replaces them, and asks for their look', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const caps = await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    expect(caps.signalDetail).toBe(true);
    expect(mock.signals).toEqual([[]]);
    renderer.update({ generation: 1, revision: 1, replace: { signals: { heads: [head('d:A:90')] } } });
    expect(mock.signals.at(-1)).toEqual([head('d:A:90')]);
    renderer.update({ generation: 1, revision: 2, replace: { location: emptyScene.location } });
    expect(mock.signals).toHaveLength(2);
  });

  it('a tap reaches onSignalTap only for a head the scene carries', async () => {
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
    const tap = async (id: string) => {
      mock.emitTap(
        [121.5, 25.05],
        [
          { kind: 'signal', id, screenDistancePt: 2 },
          { kind: 'map', coordinate: [121.5, 25.05] },
        ],
      );
      await new Promise(r => setTimeout(r, 0));
    };
    await tap('d:A:90');
    expect(signalTaps).toEqual([]);
    presenter.updateSignals([head('d:A:90')]);
    await new Promise(r => setTimeout(r, 0));
    await tap('d:A:90');
    expect(signalTaps).toEqual(['d:A:90']);
    await presenter.dispose();
  });
});

describe('GlJsRenderer fleet: the driver draws the committed tracks', () => {
  it('hands the driver every committed track with its path, again on each fleet update', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver, { initialEpochMs: BASE_EPOCH_MS });
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    expect(mock.fleets).toEqual([[]]);
    const fleet = taipeiFleet(1);
    renderer.update({ generation: 1, revision: 1, replace: { fleet } });
    expect(mock.fleets.at(-1)).toEqual([{ track: fleet.tracks[0], path: fleet.paths[0] }]);
    const off = offRouteTrack();
    renderer.update({ generation: 1, revision: 2, replace: { fleet: { tracks: [...fleet.tracks, off] } } }); // the path is cached
    expect(mock.fleets.at(-1)).toEqual([
      { track: fleet.tracks[0], path: fleet.paths[0] },
      { track: off, path: null },
    ]);
    renderer.update({ generation: 1, revision: 3, replace: { viewport: emptyScene.viewport } }); // no fleet in it: not handed again
    expect(mock.fleets).toHaveLength(3);
    // a track whose path is missing is rejected whole: the driver keeps the fleet it has
    renderer.update({ generation: 1, revision: 4, replace: { fleet: { tracks: taipeiFleet(1, { pathId: 'tpe:R688:0~9' }).tracks } } });
    expect(mock.fleets).toHaveLength(3);
    await renderer.dispose();
  });

  it('reports the tracks as the GL map can draw them (livery and report trails)', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const caps = await new GlJsRenderer(mock.driver).initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    expect(caps.vehicleDetail).toBe(true);
  });
});

describe('GlJsRenderer framing watches on the fleet', () => {
  it("watches a vehicle at its track's position, and reports its crossings on map and fleet frames", async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver, { initialEpochMs: BASE_EPOCH_MS });
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    const watches: FramingWatch[] = [{ id: 'ride', target: { kind: 'vehicle', id: 'tpe:bus' }, marginPt: 16 }];
    const at = (coordinate: readonly [number, number]) => ({
      tracks: [{ ...offRouteTrack('tpe:bus'), pointPosition: { coordinate: [coordinate[0], coordinate[1]] as const, headingDeg: 0 } }],
    });
    renderer.update({ generation: 1, revision: 1, replace: { watches, fleet: at(taipeiCamera.center) } });
    const crossings = () => events.filter(e => e.kind === 'framingWatchChanged');
    mock.frame();
    expect(crossings().map(e => e.kind === 'framingWatchChanged' && e.watch)).toEqual([{ id: 'ride', inside: true }]);
    mock.frame(); // no crossing, no event
    expect(crossings()).toHaveLength(1);
    renderer.update({ generation: 1, revision: 2, replace: { fleet: { tracks: [] } } }); // no track now: the last verdict stands
    mock.frame();
    expect(crossings()).toHaveLength(1);
    renderer.update({ generation: 1, revision: 3, replace: { fleet: at([taipeiCamera.center[0] + 0.05, taipeiCamera.center[1]]) } });
    mock.fleetFrame(); // the bus moved on the bus layer's canvas while the map rests
    expect(crossings().map(e => e.kind === 'framingWatchChanged' && e.watch)).toEqual([
      { id: 'ride', inside: true },
      { id: 'ride', inside: false },
    ]);
    await renderer.dispose();
  });

  it('runs on the device clock it is given: a track expires when that clock passes its validity', async () => {
    let now = BASE_EPOCH_MS;
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver, { now: () => now });
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    renderer.update({ generation: 1, revision: 1, replace: { fleet: { tracks: [offRouteTrack('tpe:bus', BASE_EPOCH_MS + 1000)] } } });
    expect(renderer.activeVehicles().map(v => v.id)).toEqual(['tpe:bus']);
    now += 1000;
    expect(renderer.activeVehicles()).toEqual([]);
    await renderer.dispose();
  });
});

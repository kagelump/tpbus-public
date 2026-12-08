import { describe, expect, it } from 'vitest';
import {
  type CameraAxes,
  type CameraAxis,
  type HitTarget,
  type RendererEvent,
  type StopPresentation,
  type TransitContext,
} from '../src/renderer-api';
import { GlJsRenderer, type GlMapDriver } from '../src/renderers/gl-js-renderer';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { BASE_EPOCH_MS, emptyScene, taipeiCamera, taipeiFleet } from './fixtures/renderer/scenes';

function createMockGlDriver(initial: CameraAxes) {
  let camera: CameraAxes = { ...initial, center: [initial.center[0], initial.center[1]] };
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const size = { w: 375, h: 812 }; // emptyScene.viewport
  // Flat projection with the camera centre at the framing band's centre (MapLibre padding semantics), turned by the bearing, 512-pt
  // tiles.
  const mPerPt = () => (78271.517 * Math.cos((camera.center[1] * Math.PI) / 180)) / 2 ** camera.zoom;
  const centre = () => ({
    x: insets.left + (size.w - insets.left - insets.right) / 2,
    y: insets.top + (size.h - insets.top - insets.bottom) / 2,
  });
  const cosLat = () => Math.cos((camera.center[1] * Math.PI) / 180);
  let gestureCbs: { onStart: (axes: CameraAxis[], cam: CameraAxes) => void; onEnd: (axes: CameraAxis[], cam: CameraAxes) => void } | null =
    null;
  let frameCb: (() => void) | null = null;
  let usableCb: (() => void) | null = null;
  let tapCb: ((pt: { x: number; y: number }, coord: [number, number], hits: HitTarget[]) => void) | null = null;
  const sources = new Map<string, GeoJSON.FeatureCollection>();
  const sourceWrites: [id: string, features: number][] = [];
  const stopStyles: { ids: readonly string[]; dim: boolean }[] = [];

  const driver: GlMapDriver = {
    getCamera: () => ({ ...camera, center: [camera.center[0], camera.center[1]] }),
    setCamera: (axes, nextInsets, durationMs, onEnd) => {
      camera = { ...axes, center: [axes.center[0], axes.center[1]] };
      insets = { ...nextInsets };
      frameCb?.();
      if (durationMs === 0) onEnd?.();
    },
    stopCamera: () => {},
    setInteraction: () => {},
    setSourceData: (id, fc) => {
      sources.set(id, fc);
      sourceWrites.push([id, fc.features.length]);
    },
    setStopEmphasis: (ids, dim) => stopStyles.push({ ids, dim }),
    setVisible: () => {},
    onGesture: cbs => {
      gestureCbs = cbs;
      return () => {
        gestureCbs = null;
      };
    },
    onTap: cb => {
      tapCb = cb;
      return () => {
        tapCb = null;
      };
    },
    onBasemapUsable: cb => {
      usableCb = cb;
      return () => {
        usableCb = null;
      };
    },
    onFrame: cb => {
      frameCb = cb;
      return () => {
        frameCb = null;
      };
    },
    project: ll => {
      const east = ((ll[0] - camera.center[0]) * 111_320 * cosLat()) / mPerPt(),
        north = ((ll[1] - camera.center[1]) * 111_320) / mPerPt();
      const b = (camera.bearingDeg * Math.PI) / 180;
      return { x: centre().x + east * Math.cos(b) - north * Math.sin(b), y: centre().y - (east * Math.sin(b) + north * Math.cos(b)) };
    },
    unproject: p => {
      const x = p.x - centre().x,
        y = centre().y - p.y;
      const b = (camera.bearingDeg * Math.PI) / 180;
      const east = x * Math.cos(b) + y * Math.sin(b),
        north = -x * Math.sin(b) + y * Math.cos(b);
      return [camera.center[0] + (east * mPerPt()) / (111_320 * cosLat()), camera.center[1] + (north * mPerPt()) / 111_320];
    },
    dispose: () => {},
  };

  return {
    driver,
    sources,
    sourceWrites,
    stopStyles,
    markUsable: () => usableCb?.(),
    emitTap: (coord: [number, number], hits: HitTarget[]) => tapCb?.({ x: 100, y: 100 }, coord, hits),
    simulateGesture: (axes: readonly CameraAxis[], next: Partial<CameraAxes>) => {
      const startCam = driver.getCamera();
      gestureCbs?.onStart([...axes], startCam);
      camera = {
        ...camera,
        ...next,
        center: next.center ? [next.center[0], next.center[1]] : [camera.center[0], camera.center[1]],
      };
      frameCb?.();
      gestureCbs?.onEnd([...axes], driver.getCamera());
    },
  };
}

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

describe('GlJsRenderer retained transit sources', () => {
  it('keeps the 12,000-side catalog through selection, unrelated updates, and replay', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const stops: StopPresentation[] = Array.from({ length: 12_000 }, (_, i) => ({
      placeId: `p${Math.floor(i / 2)}`,
      locationId: `l${i}`,
      coordinate: [121.5 + i * 0.000001, 25.04],
      label: '市政府',
      secondaryLabel: 'City Hall',
      weight: 10,
      role: 'context',
    }));
    const context: TransitContext = {
      ...emptyScene.context,
      stops,
      routes: [
        {
          id: 'line0',
          routeId: 'tpe:R688',
          direction: 0,
          points: [
            [121.5, 25.04],
            [121.52, 25.06],
          ],
          approximate: false,
        },
      ],
    };
    const initialScene = { ...emptyScene, context };
    await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene });
    expect(mock.sourceWrites.splice(0)).toEqual([
      ['tpbus-stops', 12000],
      ['tpbus-stops-active', 0],
      ['tpbus-routes', 1],
    ]);
    const base = mock.sources.get('tpbus-stops');

    const selection: TransitContext = {
      ...context,
      stops: stops.map((s, i) => (i < 2 ? { ...s, role: i === 0 ? 'focused' : 'relevant', selected: i === 0, colorIndex: i } : { ...s })),
    };
    renderer.update({ generation: 1, revision: 1, replace: { context: selection } });
    expect(mock.sourceWrites.splice(0)).toEqual([['tpbus-stops-active', 2]]);
    expect(mock.sources.get('tpbus-stops')).toBe(base);
    expect(mock.stopStyles.at(-1)).toEqual({ ids: ['l0', 'l1'], dim: true });
    expect(mock.sources.get('tpbus-stops-active')?.features[0]?.properties).toMatchObject({
      selected: true,
      locationId: 'l0',
      colorIndex: 0,
    });

    renderer.update({
      generation: 1,
      revision: 2,
      replace: {
        location: { source: 'device', visibility: 'visible', coordinate: [121.51, 25.05] },
        signals: {
          heads: [
            { id: 'sig0', coordinate: [121.5, 25.04], bearingDeg: 80, phases: [{ state: 'green', validUntilEpochMs: BASE_EPOCH_MS }] },
          ],
        },
        fleet: taipeiFleet(1),
      },
    });
    renderer.update({ generation: 1, revision: 3, replace: { context: structuredClone(selection) } });
    await renderer.suspend();
    await renderer.resume({ revision: 3, snapshot: { ...initialScene, context: structuredClone(selection) } });
    expect(mock.sourceWrites.splice(0)).toEqual([]);
    expect(mock.stopStyles).toHaveLength(2);

    const routeStop: StopPresentation = { ...stops[0]!, routeOccurrence: { routeId: 'tpe:R688', direction: 0, occurrence: 3 } };
    renderer.update({ generation: 1, revision: 4, replace: { context: { ...selection, stops: [...selection.stops, routeStop] } } });
    expect(mock.sourceWrites.splice(0)).toEqual([['tpbus-stops-active', 3]]);
    expect(mock.stopStyles).toHaveLength(2); // a route stop occurrence does not suppress the place side
    renderer.update({ generation: 1, revision: 5, replace: { context: { ...context, routes: [] } } });
    expect(mock.sourceWrites.splice(0)).toEqual([
      ['tpbus-stops-active', 0],
      ['tpbus-routes', 0],
    ]);
    expect(mock.stopStyles.at(-1)).toEqual({ ids: [], dim: false });

    const refreshed = [{ ...stops[0]!, label: '市政府（新）' }, ...stops.slice(1)];
    renderer.update({ generation: 1, revision: 6, replace: { context: { ...context, stops: refreshed, routes: [] } } });
    expect(mock.sourceWrites.splice(0)).toEqual([['tpbus-stops', 12000]]);
    expect(mock.sources.get('tpbus-stops')?.features[0]?.properties?.label).toEqual('市政府（新）');
  });

  it('applies an inline route only after the rest of the scene passes validation', async () => {
    const mock = createMockGlDriver(taipeiCamera);
    const renderer = new GlJsRenderer(mock.driver);
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    await renderer.initialize({ generation: 5, initialCamera: taipeiCamera, initialScene: emptyScene });
    mock.sourceWrites.length = 0;
    const context: TransitContext = {
      ...emptyScene.context,
      routes: [
        {
          id: 'line0',
          routeId: 'tpe:R688',
          direction: 0,
          points: [
            [121.5, 25.04],
            [121.52, 25.06],
          ],
          approximate: false,
        },
      ],
    };
    const fleet = taipeiFleet(5);
    renderer.update({ generation: 4, revision: 1, replace: { context } });
    renderer.update({ generation: 5, revision: 1, replace: { context, fleet: { tracks: fleet.tracks } } });
    expect(events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'missingPath', recoverable: true });
    expect(mock.sourceWrites).toEqual([]);
    renderer.update({
      generation: 5,
      revision: 2,
      replace: { context: { ...context, routes: [{ ...context.routes[0]!, points: [] }] }, fleet },
    });
    expect(events.at(-1)).toMatchObject({ kind: 'sceneRejected', reason: 'invalidPayload', recoverable: false });
    expect(renderer.cachedPathIds()).toEqual([]);
    expect(mock.sourceWrites).toEqual([]);
    renderer.update({ generation: 5, revision: 3, replace: { context, fleet } });
    expect(mock.sourceWrites).toEqual([['tpbus-routes', 1]]);
    expect(events.at(-1)).toMatchObject({ kind: 'sceneApplied', revision: 3 });
    await renderer.initialize({ generation: 6, initialCamera: taipeiCamera, initialScene: emptyScene });
    expect(mock.sources.get('tpbus-routes')?.features).toEqual([]);
  });
});

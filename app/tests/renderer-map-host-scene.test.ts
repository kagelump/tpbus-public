// RendererMapHost.updateScene (step 3.4d): how a write of several context fields reaches the presenter. And its interactivity as the camera
// director's port (step 3.5d): the interaction policy it sends. On both kinds of renderer (step 3.6c): the native client and GlJsRenderer.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type SemanticHighlight } from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { HOST_KINDS, glRenderer, rendererHost } from './support/renderer-hosts';
import { RendererMapHost, type GlMap, type HostRenderer } from '../src/renderer-host/renderer-map-host';
import { CameraDirector } from '../src/presentation/camera-director';
import type { Place, StopLocation } from '../src/core/types';
import { GlJsRenderer } from '../src/renderers/gl-js-renderer';
import { toAxes } from '../src/renderer-host/camera-driver';
import { createMockGlDriver } from './support/mock-gl-driver';
import { HANDLE_PX } from '../src/core/scene';
import { routeLoopInput } from './fixtures/route-loop-input';

const start = { center: [121.55, 25.03] as [number, number], zoom: 15, pitch: 0, bearing: 0 };

let restore: () => void = () => {};
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = ['document', 'window', 'matchMedia'].map(k => [k, g[k]] as const);
  const mapEl = {
    id: 'map',
    clientWidth: 390,
    clientHeight: 844,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 }),
  };
  g.document = {
    hidden: false,
    documentElement: { classList: { add: () => {}, remove: () => {} } },
    body: mapEl,
    getElementById: (id: string) => (id === 'map' ? mapEl : null),
    querySelectorAll: () => [],
  };
  g.window = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.matchMedia = () => ({ matches: false });
  restore = () => saved.forEach(([k, v]) => (g[k] = v));
});
afterAll(() => restore());

function bridge(): NativeRendererBridge {
  const handlers = new Set<Parameters<NativeRendererBridge['subscribeDirect']>[0]>();
  return {
    initialize: async opts => {
      const { generation } = JSON.parse(opts.payload) as { generation: number };
      for (const h of handlers) h({ kind: 'status', status: { phase: 'ready', basemap: 'usable', generation } });
      return {
        protocolVersion: RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
        stopCatalog: true,
        routeShapes: true,
      };
    },
    suspend: async () => {},
    resume: async () => {},
    dispose: async () => {},
    applyStyleConfig: async opts => ({ accepted: true, clamped: false, effectiveJson: opts.payload }),
    getDiagnostics: async () => {
      throw new Error('not used');
    },
    resetDiagnostics: async () => {},
    postDirect: () => {},
    subscribeDirect: fn => {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
  };
}

const loc = (id: string, lon: number): StopLocation => ({ id, name: id, address: '', lat: 25.03, lon, bearing: '' });
const lane = (lon: number) => [
  {
    k: 'in' as const,
    coords: [
      [lon, 25.03],
      [lon + 0.001, 25.03],
    ] as [number, number][],
  },
];

describe.each(HOST_KINDS)('RendererMapHost (%s)', kind => {
  const makeHost = () => rendererHost(kind, start, () => new NativeRendererClient(bridge(), { loadBaseStyleJson: async () => undefined }));
  describe('updateScene', () => {
    it('starts the map in the language written before it, as the app writes it (app/bootstrap)', async () => {
      const host = makeHost();
      host.updateScene({ lang: 'en' });
      await host.init('map', [], start);
      const { currentScene } = (host as unknown as { presenter: { currentScene: { basemap: { language: string } } } }).presenter;
      expect(currentScene.basemap.language).toBe('en');
      await host.dispose();
    });
    it('applies the lane focus before the lanes, and sends the lane highlights once, in the new focus colour', async () => {
      const host = makeHost();
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { updateContextPart: (p: { highlights?: SemanticHighlight[] }) => void } })
        .presenter;
      const spy = vi.spyOn(presenter, 'updateContextPart');
      const card = loc('c1', 121.5);
      host.updateScene({ lanes: new Map([['c1', lane(121.5)]]), laneFocus: { loc: card, ci: 3 } });
      const sent = spy.mock.calls.map(([part]) => part.highlights).filter(h => h !== undefined);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.filter(h => h.kind === 'lane').map(h => [h.id, h.colorIndex, h.selected])).toEqual([['lane:c1:0', 3, true]]);
      // The same focus again with the lanes: the lanes alone are sent, once.
      spy.mockClear();
      host.updateScene({ lanes: new Map([['c1', lane(121.5)]]), laneFocus: { loc: card, ci: 3 } });
      expect(spy.mock.calls.filter(([part]) => part.highlights !== undefined)).toHaveLength(1);
      // The same focus alone sends nothing.
      spy.mockClear();
      host.updateScene({ laneFocus: { loc: card, ci: 3 } });
      expect(spy).not.toHaveBeenCalled();
      await host.dispose();
    });
  });

  describe('the route and the context epoch (#136, #621)', () => {
    it('advances the epoch only when what a tap or a camera command means changed, not on a redraw of the same route', async () => {
      const host = makeHost();
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { currentScene: { contextEpoch: number } } }).presenter;
      const epoch = () => presenter.currentScene.contextEpoch;
      const e0 = epoch();
      // "No route" written again over no route (the map frame does it on every show): the same context.
      host.setRoute(null);
      host.setRoute(null);
      expect(epoch()).toBe(e0);
      // A route drawn: a new context.
      const route = (selected?: number) => ({ ...routeLoopInput({ selected }), roadPatternKey: '22:0' });
      host.setRoute(route());
      const e1 = epoch();
      expect(e1).toBe(e0 + 1);
      // The same route redrawn, as a new object and with a branch hint: the same context, so a running route fit is not cut short on a
      // native renderer.
      host.setRoute(route());
      host.setRoute({ ...route(), sequenceMayMixBranches: true });
      expect(epoch()).toBe(e1);
      // Another direction of the route: a new context.
      host.setRoute({ ...route(), direction: 1, roadPatternKey: '22:1' });
      expect(epoch()).toBe(e1 + 1);
      host.setRoute(route());
      const e1b = epoch();
      // A stop selected: the selection is part of the interaction context, as the contract lists it.
      host.setRoute(route(1));
      const e2 = epoch();
      expect(e2).toBe(e1b + 1);
      // The route closed: a new context; closed again: none.
      host.setRoute(null);
      expect(epoch()).toBe(e2 + 1);
      host.setRoute(null);
      expect(epoch()).toBe(e2 + 1);
      await host.dispose();
    });
    it('advances the epoch when a stop opens, opens another place or closes, not on a side switch or the same place again', async () => {
      const host = makeHost();
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { currentScene: { contextEpoch: number } } }).presenter;
      const epoch = () => presenter.currentScene.contextEpoch;
      const a1 = loc('a1', 121.5),
        a2 = loc('a2', 121.501),
        b1 = loc('b1', 121.51);
      const e0 = epoch();
      // A stop opens, as the stop screen writes it: its sides and "no route".
      host.updateScene({ sides: { locs: [a1, a2], selectedId: 'a1', labels: [] }, route: null });
      expect(epoch()).toBe(e0 + 1);
      // A side switch inside the place, and the same place written again: the same context.
      host.updateScene({ sides: { locs: [a1, a2], selectedId: 'a2', labels: [] }, route: null });
      host.updateScene({ sides: { locs: [a1, a2], selectedId: 'a2', labels: [] } });
      expect(epoch()).toBe(e0 + 1);
      // Another place, then closed to the map: each a new context; the map shown again: none.
      host.updateScene({ sides: { locs: [b1], selectedId: 'b1', labels: [] }, route: null });
      expect(epoch()).toBe(e0 + 2);
      host.updateScene({ sides: { locs: [], selectedId: null, labels: [] }, route: null });
      expect(epoch()).toBe(e0 + 3);
      host.updateScene({ sides: { locs: [], selectedId: null, labels: [] }, route: null });
      expect(epoch()).toBe(e0 + 3);
      await host.dispose();
    });
    it('remembers a route written before init as unseen: its first write to the renderer still advances', async () => {
      const host = makeHost();
      const route = { ...routeLoopInput(), roadPatternKey: '22:0' };
      host.setRoute(route);
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { currentScene: { contextEpoch: number } } }).presenter;
      const e0 = presenter.currentScene.contextEpoch;
      host.setRoute(route);
      expect(presenter.currentScene.contextEpoch).toBe(e0 + 1);
      await host.dispose();
    });
  });

  describe('interactivity through the camera director (step 3.5d)', () => {
    it('sends the interaction policy: every gesture off, then on, the two-finger tilt only outside route mode', async () => {
      const host = makeHost();
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { updateInteraction: (p: unknown) => void } }).presenter;
      const spy = vi.spyOn(presenter, 'updateInteraction');
      const director = new CameraDirector({ port: () => host });
      director.interactive(false);
      expect(spy.mock.calls.at(-1)?.[0]).toEqual({ pan: false, zoom: false, rotate: false, pitch: false, doubleTapZoom: false });
      director.interactive(true);
      expect(spy.mock.calls.at(-1)?.[0]).toEqual({ pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true });
      // Route mode alone keeps the setting as it was and takes the tilt away (SceneController switches gestures on as it enters route mode).
      director.interactive(false);
      host.setRouteMode(true);
      expect(spy.mock.calls.at(-1)?.[0]).toEqual({ pan: false, zoom: false, rotate: false, pitch: false, doubleTapZoom: false });
      director.interactive(true);
      expect(spy.mock.calls.at(-1)?.[0]).toEqual({ pan: true, zoom: true, rotate: true, pitch: false, doubleTapZoom: true });
      await host.dispose();
    });
    it("the ride's gestures (step 3.5e): no rotation while riding, in one policy send; rotation back after, and off while not interactive", async () => {
      const host = makeHost();
      await host.init('map', [], start);
      const presenter = (host as unknown as { presenter: { updateInteraction: (p: unknown) => void } }).presenter;
      const spy = vi.spyOn(presenter, 'updateInteraction');
      const director = new CameraDirector({ port: () => host });
      host.setRouteMode(true);
      director.interactive(true);
      spy.mockClear();
      director.rideGestures(true);
      expect(spy.mock.calls).toEqual([[{ pan: true, zoom: true, rotate: false, pitch: false, doubleTapZoom: true }]]);
      director.interactive(false);
      director.interactive(true);
      expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({ rotate: false }); // still riding
      director.rideGestures(false);
      expect(spy.mock.calls.at(-1)?.[0]).toEqual({ pan: true, zoom: true, rotate: true, pitch: false, doubleTapZoom: true });
      director.interactive(false);
      director.rideGestures(false);
      expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({ rotate: false });
      await host.dispose();
    });
  });
});

describe('RendererMapHost options (step 3.6c)', () => {
  const failing = (): HostRenderer => {
    const r = new NativeRendererClient(bridge(), { loadBaseStyleJson: async () => undefined });
    r.initialize = () => Promise.reject(new Error('no renderer'));
    return r;
  };
  it('the recovery policy decides a renderer that cannot start: the page takes over (init resolves null), or init throws', async () => {
    const takeOver = vi.fn(() => true);
    const host = new RendererMapHost({ kind: 'native', makeRenderer: failing, recovery: { maxReplacements: 2, fallBack: takeOver } });
    await expect(host.init('map', [], start)).resolves.toBeNull();
    expect(takeOver).toHaveBeenCalledOnce();
    const plain = new RendererMapHost({ kind: 'native', makeRenderer: failing, recovery: { maxReplacements: 2, fallBack: () => false } });
    await expect(plain.init('map', [], start)).rejects.toThrow('no renderer');
  });
  it('tells the start-up probe a renderer that could not be made failed, and a host started again is not answered until it is', async () => {
    const seen: string[] = [];
    const startup = {
      state: (started: boolean, st: { phase: string } | null, failed?: boolean) => void seen.push(`${started}:${st?.phase}:${!!failed}`),
      resumed: () => {},
    };
    const broken = new RendererMapHost({
      kind: 'native',
      makeRenderer: () => Promise.reject(new Error('no renderer')),
      recovery: { maxReplacements: 2, fallBack: () => true },
      startup,
    });
    await broken.init('map', [], start);
    expect(seen.at(-1)).toBe('false:undefined:true');
    const make = () => new NativeRendererClient(bridge(), { loadBaseStyleJson: async () => undefined });
    const host = new RendererMapHost({
      kind: 'native',
      makeRenderer: make,
      recovery: { maxReplacements: 2, fallBack: () => false },
      startup,
    });
    await host.init('map', [], start);
    expect(seen.at(-1)).toBe('true:ready:false');
    seen.length = 0;
    await host.init('map', [], start);
    expect(seen.slice(0, 2)).toEqual(['false:undefined:false', 'false:ready:false']); // its status before the answer: not started yet
    expect(seen.at(-1)).toBe('true:ready:false');
  });
  it("opens on each kind's own map band: native's (which its launch camera and the device gate's map-tap point use), gl's MapAdapter's", async () => {
    const payloads: string[] = [];
    const b = bridge(),
      init = b.initialize;
    b.initialize = async opts => {
      payloads.push(opts.payload);
      return init(opts);
    };
    const native = rendererHost('native', start, () => new NativeRendererClient(b, { loadBaseStyleJson: async () => undefined }));
    expect(native.framing()).toEqual({ top: 70, right: 0, bottom: 140, left: 0 });
    await native.init('map', [], start);
    expect(payloads[0]).toMatch(/"framingInsets":\{"top":70,"right":0,"bottom":140,"left":0\}/); // the launch scene's viewport
    await native.dispose();
    expect(rendererHost('gl', start, () => glRenderer(start)).framing()).toEqual({ top: 70, right: 0, bottom: HANDLE_PX, left: 0 });
  });
  it("makes its renderer at init, in init's container and camera, and on gl reads its map from the renderer's", async () => {
    const map = { kind: 'maplibre' };
    const make = vi.fn(() => glRenderer(start));
    const host = new RendererMapHost({
      kind: 'gl',
      makeRenderer: make,
      recovery: { maxReplacements: 0, fallBack: () => false },
      glMap: () => map as unknown as GlMap,
      stopCatalog: () => {},
    });
    expect(make).not.toHaveBeenCalled();
    await host.init('box', [], start);
    expect(make).toHaveBeenCalledWith(expect.objectContaining({ container: 'box', start }));
    expect(host.glMap()).toBe(map);
    expect(host.mapReady()).toBe(true);
    expect(host.bridgeRecords()).toEqual([]); // GL has no bridge
    await host.dispose();
  });

  it("on gl, hands the app's places to the renderer's stop catalog, and the context carries only the open place's sides", async () => {
    const mock = createMockGlDriver(toAxes(start));
    const stopCatalog = vi.fn();
    const host = new RendererMapHost({
      kind: 'gl',
      makeRenderer: () => new GlJsRenderer(mock.driver),
      recovery: { maxReplacements: 0, fallBack: () => false },
      stopCatalog,
    });
    const loc = (id: string, lon: number): StopLocation => ({ id, name: id, address: '', lon, lat: 25.05, bearing: '' });
    const place = (id: string, ...locations: StopLocation[]): Place => ({ id, name: id, lon: locations[0]!.lon, lat: 25.05, locations });
    const a = place('pa', loc('a1', 121.5), loc('a2', 121.5001)),
      b = place('pb', loc('b1', 121.51));
    const weight = (p: Place) => p.locations.length * 10;
    await host.init('box', [], start, weight);
    expect(stopCatalog).toHaveBeenLastCalledWith([], weight);
    host.setPlaces([a, b], weight);
    expect(stopCatalog).toHaveBeenLastCalledWith([a, b], weight);
    host.setPlaces([a, b], weight); // a new list with the same places is a new catalog; the same list again is not
    const places = [a, b];
    host.setPlaces(places, weight);
    host.setPlaces(places, weight);
    expect(stopCatalog).toHaveBeenCalledTimes(4);
    // New weights come as a new function (a weight function stands for fixed weights): the same list is handed on again with them.
    const reweighed = (p: Place) => p.locations.length;
    host.setPlaces(places, reweighed);
    expect(stopCatalog).toHaveBeenCalledTimes(5);
    expect(stopCatalog).toHaveBeenLastCalledWith(places, reweighed);
    const side = vi.spyOn(host.buses, 'setSelected'); // the fleet channel's side rule follows the open place's selected side
    host.setLocations(a.locations, 'a1');
    expect(side).toHaveBeenLastCalledWith('a1', 0);
    await new Promise(r => setTimeout(r, 0));
    const sent = () =>
      (mock.draws.filter(([part]) => part === 'context').at(-1)![1] as { stops: { locationId: string }[] }).stops.map(s => s.locationId);
    expect(sent()).toEqual(['a1', 'a2']);
    host.setLocations([], null);
    expect(side).toHaveBeenLastCalledWith(null, 0);
    await new Promise(r => setTimeout(r, 0));
    expect(sent()).toEqual([]);
    await host.dispose();
  });

  it('on gl, a stale device fix (old or saved) reaches the renderer as stale, never drawn as live', async () => {
    const mock = createMockGlDriver(toAxes(start));
    const host = new RendererMapHost({
      kind: 'gl',
      makeRenderer: () => new GlJsRenderer(mock.driver),
      recovery: { maxReplacements: 0, fallBack: () => false },
      stopCatalog: () => {},
    });
    await host.init('box', [], start);
    const last = () => mock.draws.filter(([part]) => part === 'location').at(-1)?.[1] as { visibility: string; stale?: boolean };
    host.setYou([121.5, 25.05], { accuracyM: 20, stale: true });
    await new Promise(r => setTimeout(r, 0));
    expect(last()).toMatchObject({ visibility: 'visible', stale: true });
    host.setYou([121.5, 25.05], { accuracyM: 20, stale: false });
    await new Promise(r => setTimeout(r, 0));
    expect(last().visibility).toBe('visible');
    expect(last().stale).toBeUndefined();
    await host.dispose();
  });

  it('gates the signal heads on the whole map view on gl, and on the framing band on native', () => {
    const map = { getBounds: () => ({ getWest: () => 121.5, getSouth: () => 25, getEast: () => 121.6, getNorth: () => 25.1 }) };
    const gl = new RendererMapHost({
      kind: 'gl',
      makeRenderer: () => new GlJsRenderer(createMockGlDriver(toAxes(start)).driver),
      recovery: { maxReplacements: 0, fallBack: () => false },
      glMap: () => map as unknown as GlMap,
      stopCatalog: () => {},
    });
    expect(gl.signalBounds()).toEqual({ west: 121.5, south: 25, east: 121.6, north: 25.1 });
    const native = new RendererMapHost({
      kind: 'native',
      makeRenderer: () => new GlJsRenderer(createMockGlDriver(toAxes(start)).driver),
      recovery: { maxReplacements: 0, fallBack: () => false },
    });
    expect(native.signalBounds()).toBe(native.visibleBounds()); // null before the first checkpoint
  });

  it("on gl, drives the GL backend's own layers (`overlays`): built once, the sheet's hold and the profile's detail", async () => {
    const mock = createMockGlDriver(toAxes(start));
    // GL's bus canvas draws the tracks the fleet coordinator pushes: the host's `buses` is that coordinator, on gl as on native.
    const busCanvas = {},
      labels = { schedule: vi.fn() },
      stops = { setContext: vi.fn(), schedule: vi.fn() };
    const setMarchPaused = vi.fn(),
      overlays = vi.fn(() => ({ busCanvas, labels, stops, setMarchPaused }));
    const host = new RendererMapHost({
      kind: 'gl',
      makeRenderer: () => new GlJsRenderer(mock.driver),
      recovery: { maxReplacements: 0, fallBack: () => false },
      overlays,
      stopCatalog: () => {},
    });
    await host.init('box', [], start);
    expect(host.busCanvas).toBe(busCanvas);
    expect(host.buses).toBeTruthy();
    expect(host.signals).toBeTruthy(); // the signal coordinator, on gl as on native: GL draws the scene's heads
    expect(host.labels).toBe(labels);
    expect(overlays).toHaveBeenCalledOnce();
    expect(() => {
      host.sheetMotion(true);
      host.holdBuses(); // a stop opening from the map (features/stop): nothing to hold on gl
    }).not.toThrow();
    host.setMarchPaused(true); // the sheet moving holds the chevron march
    host.setMarchPaused(false);
    expect(setMarchPaused.mock.calls).toEqual([[true], [false]]);
    expect(host.mapReady()).toBe(false); // no MapLibre map in this test
    expect(() => host.onMapEvent('moveend', () => {})).toThrow(/mapReady/);
    host.stops.setContext({ search: ['a'] }); // the search and nearby marks reach GL's stop layer
    host.stops.schedule(150);
    expect(stops.setContext).toHaveBeenCalledWith({ search: ['a'] });
    expect(stops.schedule).toHaveBeenCalledWith(150);
    const profiles = () => mock.draws.filter(([part]) => part === 'profile').map(([, p]) => (p as { detail: string }).detail);
    host.buses.setSolid(false); // the 3D-bus setting (bootstrap sets it from the settings)
    await new Promise(r => setTimeout(r, 0));
    host.buses.setSolid(true);

    await new Promise(r => setTimeout(r, 0));
    expect(profiles().at(-1)).toBe('adaptive');
    expect(profiles()).toContain('simplified');
    await host.dispose();
  });
});

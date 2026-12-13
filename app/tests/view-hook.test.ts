import { describe, expect, it, vi } from 'vitest';
import type { GlMap } from '../src/renderer-host/renderer-map-host';
import type { RouteVisit, StopLocation } from '../src/core/types';
import { routeMapFeatures, type RouteMapInput } from '../src/core/route-map';
import type { Camera } from '../src/core/scene';
import { installViewHook, noteRideAhead, type ViewHookHost } from '../src/ui/view-hook';

type Listener = (e: { originalEvent?: unknown }) => void;

/** A raw GL map, as the host's `glMap` gives it on gl. */
function fakeGlMap(calls: string[], move: (o: Partial<Camera>) => void) {
  return {
    jumpTo(o: object, _e?: unknown) {
      calls.push('jumpTo');
      move(o as Partial<Camera>);
      return this;
    },
    easeTo(_o: object, _e?: unknown) {
      calls.push('easeTo');
      return this;
    },
    loaded: () => false,
    isMoving: () => false,
    project: ([lon, lat]: [number, number]) => ({ x: lon * 10, y: lat * 10 }),
    unproject: ([x, y]: [number, number]) => ({ lng: x / 10, lat: y / 10 }),
  };
}

/** A host shaped like RendererMapHost, recording what reaches it. */
function fakeHost(kind: 'gl' | 'native' = 'gl') {
  const listeners = new Map<string, Set<Listener>>();
  const calls: string[] = [];
  let cam: Camera = { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 };
  const fire = (ev: string, e: { originalEvent?: unknown } = {}) => listeners.get(ev)?.forEach(fn => fn(e));
  const map = kind === 'gl' ? fakeGlMap(calls, o => (cam = { ...cam, ...o })) : undefined;
  const buses = { view: { playTime: 42 }, kick: vi.fn(), refreshLabels: vi.fn() },
    busCanvas = {
      lastBuses: [{}, {}],
      obscured: true,
      quietSince: 0,
      wake: vi.fn(),
      // the signal countdowns Smart Follow draws on the bus canvas
      badges: { list: () => [{ lon: 1, lat: 2, key: 'k', tall: false }] },
    };
  const host: ViewHookHost & { calls: string[]; fire: typeof fire; map: typeof map } = {
    kind,
    calls,
    fire,
    map,
    camera: () => cam,
    whenIdle: async () => calls.push('idle'),
    whenBaseShown: async () => true,
    isRouteGestureActive: () => false,
    isRouteFocusVisible: () => false,
    updateScene: w => void calls.push(w.route === undefined ? 'scene' : `route:${w.route ? 'set' : 'clear'}`),
    setYou: lonLat => void calls.push(`you:${JSON.stringify(lonLat)}`),
    buses,
    busCanvas,
    signals: null,
    labels: { items: [] },
    framing: () => ({ top: 10, bottom: 34, left: 0, right: 0 }),
    jumpTo: c => {
      calls.push('host.jumpTo');
      cam = { ...cam, ...c };
    },
    easeTo: () => void calls.push('host.easeTo'),
    glMap: () => map as unknown as GlMap | undefined,
    liveCamera: () => cam,
    onMapEvent: (ev, fn) => {
      listeners.set(ev, (listeners.get(ev) ?? new Set()).add(fn));
      return () => void listeners.get(ev)?.delete(fn);
    },
  };
  return host;
}

const loc = (id: string, north: number): StopLocation => ({ id, name: id, address: '', bearing: '', lat: 25 + north / 111195, lon: 121.5 });
const visit = (locationId: string, seq: number): RouteVisit => ({
  routeId: 'tpe:R1',
  stopId: `S${seq}`,
  direction: 0,
  seq,
  locationId,
  name: locationId,
});

describe('view hook', () => {
  it('records camera commands the map receives, still passing them on', () => {
    const host = fakeHost(),
      view = installViewHook(host);
    expect(view.lastCameraCommand()).toBeNull();
    // the wrapped methods keep `this` and pass the result on (GL JS chains them)
    const map = host.map!;
    expect(map.easeTo({ bearing: 30, duration: 150 })).toBe(map);
    expect(map.jumpTo({ center: { lng: 121.6, lat: 25.1 }, zoom: 16 }, { originalEvent: { type: 'touchend' } })).toBe(map);
    expect(host.calls).toEqual(['easeTo', 'jumpTo']);
    expect(view.cameraCommands()).toEqual([
      { kind: 'ease', seq: 1, bearing: 30, durationMs: 150, user: false },
      { kind: 'jump', seq: 2, center: [121.6, 25.1], zoom: 16, user: true },
    ]);
    expect(view.lastCameraCommand()?.seq).toBe(2);
    view.jumpTo({ zoom: 17 }, { user: true }); // a gesture's jump: the GL map's own input
    expect(view.cameraCommands().slice(2)).toEqual([{ kind: 'jump', seq: 3, zoom: 17, user: true }]);
    expect(view.camera().zoom).toBe(17);
    view.jumpTo({ zoom: 18 }); // the app's: through the host's camera
    view.easeTo({ zoom: 19 }, 300);
    expect(host.calls.slice(2)).toEqual(['jumpTo', 'host.jumpTo', 'host.easeTo']);
    expect(view.camera().zoom).toBe(18);
  });

  it('records the native host’s camera port moves as the map calls they replaced (step 3.5b)', async () => {
    const sent: unknown[] = [];
    const host = Object.assign(fakeHost(), {
      moveCamera(this: unknown, m: unknown) {
        sent.push(m);
        return Promise.resolve('completed');
      },
    });
    const view = installViewHook(host);
    await expect(host.moveCamera({ source: 'heading', target: { bearing: 40 }, durationMs: 150, byUser: false })).resolves.toBe(
      'completed',
    );
    void host.moveCamera({ source: 'selection', target: { center: [121.5, 25], zoom: 16 }, durationMs: null, byUser: false });
    void host.moveCamera({ source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true });
    expect(sent).toHaveLength(3);
    expect(view.cameraCommands()).toEqual([
      { kind: 'ease', seq: 1, bearing: 40, durationMs: 150, user: false },
      { kind: 'jump', seq: 2, center: [121.5, 25], zoom: 16, user: false },
      { kind: 'ease', seq: 3, bearing: 0, durationMs: 300, user: true },
    ]);
  });

  it('reports camera movements with whether a gesture made them, until unsubscribed', () => {
    const host = fakeHost(),
      view = installViewHook(host),
      moves: string[] = [];
    const off = view.onMove(m => moves.push(`${m.phase}:${m.user}`));
    host.fire('movestart');
    host.fire('moveend', { originalEvent: {} });
    off();
    host.fire('moveend');
    expect(moves).toEqual(['start:false', 'end:true']);
  });

  it('answers the route scene the app last asked for, as the web map draws it from core/route-map', () => {
    const host = fakeHost(),
      view = installViewHook(host);
    expect(view.routeScene()).toBeNull();
    const locations = Object.fromEntries([loc('a', 0), loc('b', 300), loc('c', 600)].map(l => [l.id, l]));
    const input: RouteMapInput = { sequence: ['a', 'b', 'c'].map(visit), locations, direction: 0, contextOccurrence: 1 };
    host.updateScene({ route: input });
    host.updateScene({});
    expect(host.calls).toEqual(['route:set', 'scene']);
    expect(view.routeScene()).not.toBeNull(); // a write without a route keeps it
    const scene = view.routeScene()!,
      f = routeMapFeatures(input);
    // As drawn from the route channel (backends/gl-js/route-draw.ts): without the source stop id, which no layer reads.
    expect(scene.stops).toEqual(f.stops.features.map(x => ({ ...x.properties, stop: undefined })));
    expect(scene.casing).toEqual(f.casing.features.map(x => x.properties));
    expect(scene.stopAt.b).toEqual([locations.b!.lon, locations.b!.lat]);
    // a snapshot of the request: later changes to the data it points into do not rewrite it
    locations.b = { ...locations.b!, lat: 0 };
    expect(view.routeScene()!.stopAt.b![1]).not.toBe(0);
    host.updateScene({ route: null });
    expect(view.routeScene()).toBeNull();
    expect(view.routeFocusVisible()).toBe(false);
  });

  it('records the ride line only once a hook is installed', async () => {
    vi.resetModules();
    const fresh = await import('../src/ui/view-hook');
    fresh.noteRideAhead([
      [121.5, 25],
      [121.51, 25.01],
    ]);
    expect(fresh.installViewHook(fakeHost()).rideAhead()).toBeNull(); // nothing kept from before
    const view = installViewHook(fakeHost());
    noteRideAhead([
      [121.5, 25],
      [121.51, 25.01],
    ]);
    expect(view.rideAhead()).toEqual({
      points: [
        [121.5, 25],
        [121.51, 25.01],
      ],
      muted: false,
    });
    noteRideAhead([[121.5, 25]], true); // one point is no line
    expect(view.rideAhead()).toBeNull();
  });

  it('reads the buses, signals, padding and projection without the flows touching the host', async () => {
    const host = fakeHost(),
      view = installViewHook(host);
    expect(view.backend).toBe('gl');
    expect(view.gl).toBe(host.map);
    expect(view.moving()).toBe(false);
    expect(view.padding()).toEqual({ top: 10, bottom: 34, left: 0, right: 0 });
    expect(view.project([1, 2])).toEqual({ x: 10, y: 20 });
    expect(view.unproject([10, 20])).toEqual([1, 2]);
    expect(view.fleetView()).toEqual({ playTime: 42 });
    expect(view.fleetShown()).toBe(2);
    expect(view.fleetObscured()).toBe(true);
    expect(view.fleetQuietMs()).toBeGreaterThanOrEqual(0);
    expect(view.signalBadges()).toEqual([{ lon: 1, lat: 2 }]);
    expect(view.stopLabels()).toEqual({ items: [] });
    view.kickFleet();
    view.refreshFleetLabels();
    expect((host.buses as { kick: () => void }).kick).toHaveBeenCalledOnce();
    expect((host.busCanvas as { wake: () => void }).wake).toHaveBeenCalledOnce();
    view.setYou([121.5, 25]);
    await view.whenIdle(10); // not loaded yet: waits for the host
    expect(host.calls).toEqual(['you:[121.5,25]', 'idle']);
    expect(view.loaded()).toBe(false);
    host.map!.loaded = () => true;
    await view.whenIdle(10); // loaded and still: resolves at once
    expect(host.calls).toEqual(['you:[121.5,25]', 'idle']);
  });

  it('says when the signal data has reached the map, on either backend (the signal coordinator: its directional bundle)', () => {
    const gl = fakeHost(),
      view = installViewHook(gl);
    gl.signals = { dir: null };
    expect(view.signalsLoaded()).toBe(false);
    gl.signals = { dir: {} };
    expect(view.signalsLoaded()).toBe(true);
    const native = fakeHost('native'),
      nativeView = installViewHook(native);
    native.signals = { dir: null };
    expect(nativeView.signalsLoaded()).toBe(false);
    native.signals = { dir: {} };
    expect(nativeView.signalsLoaded()).toBe(true);
    native.signals = undefined;
    expect(nativeView.signalsLoaded()).toBe(false);
  });

  it('reads the themes the map was last handed, a copy', () => {
    const host = fakeHost(),
      view = installViewHook(host);
    expect(view.mapThemes()).toBeNull();
    const themes = { map: 'night', stop: 'paper' };
    Object.assign(host, { themes });
    expect(view.mapThemes()).toEqual({ map: 'night', stop: 'paper' });
    expect(view.mapThemes()).not.toBe(themes);
    Object.assign(host, { themes: { map: 'night' } });
    expect(view.mapThemes()).toBeNull();
  });

  it('has no GL map or page label overlay on a native renderer: it reads and moves the host alone', () => {
    const host = fakeHost('native'),
      view = installViewHook(host);
    expect(view.backend).toBe('native');
    expect(view.gl).toBeNull();
    expect(view.stopLabels()).toBeNull();
    expect(view.loaded()).toBe(true);
    expect(() => view.project([1, 2])).toThrow(/no projection/);
    view.jumpTo({ zoom: 17 }, { user: true });
    expect(host.calls).toEqual(['host.jumpTo']);
    expect(view.camera().zoom).toBe(17);
  });
});

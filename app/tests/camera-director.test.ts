// The camera director (presentation/camera-director.ts, steps 3.5b–3.5e) through a fake port: owned axes only, durations as asked (reduced motion is the backends'), chains, outcomes, scene moves, stop scopes, interactivity, the sticky axes and the ride's gestures.
import { describe, expect, it } from 'vitest';
import {
  CameraDirector,
  EVERY_AXIS,
  NO_STICKY,
  ownedTarget,
  SCENE_ANCHOR_MS,
  SCENE_OPEN_MS,
  sceneAnchor,
  sceneFit,
  sceneOpen,
  type CameraHostPort,
  type CameraStopScope,
  type CameraIntent,
  type CameraMove,
  type CameraOutcome,
} from '../src/presentation/camera-director';
import { RIDE, rideZoomOffset } from '../src/core/ride';

function setup(o: { port?: boolean } = {}) {
  const moves: CameraMove[] = [];
  const ends: ((x: CameraOutcome) => void)[] = [];
  let stops = 0;
  const scopes: (CameraStopScope | undefined)[] = [];
  const interactive: boolean[] = [];
  const ride: boolean[] = [];
  const port: CameraHostPort = {
    moveCamera: m => {
      moves.push(m);
      return new Promise(resolve => ends.push(resolve));
    },
    stopCamera: scope => {
      stops++;
      scopes.push(scope);
    },
    setInteractive: on => void interactive.push(on),
    setRideGestures: on => void ride.push(on),
  };
  const director = new CameraDirector({ port: () => (o.port === false ? null : port) });
  return {
    director,
    moves,
    ends,
    stops: () => stops,
    scopes,
    interactive,
    ride,
  };
}

const ease = (over: Partial<CameraIntent> = {}): CameraIntent =>
  ({
    source: 'recenter',
    owns: EVERY_AXIS,
    target: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 },
    animation: 'ease',
    durationMs: 700,
    ...over,
  }) as CameraIntent;

describe('CameraDirector', () => {
  it('sends only the owned axes: the others stay as the camera has them', () => {
    const { director, moves } = setup();
    void director.request({
      source: 'reveal',
      owns: ['center'],
      target: { center: [121.5, 25], zoom: 18, pitch: 60, bearing: 30 },
      animation: 'ease',
      durationMs: 450,
    });
    void director.request({ source: 'heading', owns: ['bearing'], target: { bearing: 90, zoom: 3 }, animation: 'ease', durationMs: 150 });
    void director.request({ source: 'selection', owns: ['tilt', 'zoom'], target: { pitch: 60, zoom: 17 }, animation: 'instant' });
    expect(moves.map(m => m.target)).toEqual([{ center: [121.5, 25] }, { bearing: 90 }, { zoom: 17, pitch: 60 }]);
  });

  it('every axis: the whole camera, as an instant jump or an ease of its duration', () => {
    const { director, moves } = setup();
    void director.request({ ...ease(), animation: 'instant' } as CameraIntent);
    void director.request(ease());
    void director.request(ease({ durationMs: 0 } as Partial<CameraIntent>));
    expect(moves.map(m => [m.target, m.durationMs])).toEqual([
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, null],
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, 700],
      [{ center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }, 0], // a 0 ms ease stays an ease (easeTo), not a jump
    ]);
  });

  it('sends the requested duration: reduced motion is left to the backends, which already honour it', () => {
    const { director, moves } = setup();
    void director.request(ease());
    void director.request(ease({ durationMs: -5 } as Partial<CameraIntent>));
    expect(moves.map(m => m.durationMs)).toEqual([700, 0]);
  });

  it('passes a chain, the easing and the person’s own moves on; every other move is the app’s', () => {
    const { director, moves } = setup();
    void director.request({
      source: 'heading',
      owns: ['bearing'],
      target: { bearing: 10 },
      animation: 'ease',
      durationMs: 150,
      easing: 'linear',
      chain: 'tpbus-heading',
    });
    void director.request({
      source: 'compass',
      owns: ['bearing'],
      target: { bearing: 0 },
      animation: 'ease',
      durationMs: 300,
      byUser: true,
    });
    void director.request(ease());
    expect(moves.map(({ source, easing, chain, byUser }) => ({ source, easing, chain, byUser }))).toEqual([
      { source: 'heading', easing: 'linear', chain: 'tpbus-heading', byUser: false },
      { source: 'compass', easing: undefined, chain: undefined, byUser: true },
      { source: 'recenter', easing: undefined, chain: undefined, byUser: false },
    ]);
  });

  it('a chained turn supersedes the one before it, and resolves with its own end', async () => {
    const { director, moves, ends } = setup();
    const turn = (b: number) =>
      director.request({ source: 'heading', owns: ['bearing'], target: { bearing: b }, animation: 'ease', durationMs: 150, chain: 'h' });
    const a = turn(10),
      b = turn(20),
      c = turn(30);
    expect(moves.map(m => [m.chain, m.target.bearing])).toEqual([
      ['h', 10],
      ['h', 20],
      ['h', 30],
    ]);
    ends[2]!('completed');
    ends[0]!('completed'); // the port's late word on a superseded move changes nothing
    expect(await Promise.all([a, b, c])).toEqual(['superseded', 'superseded', 'completed']);
  });

  it('outcomes: the port’s own, a newer request’s supersession, stop’s interruption', async () => {
    const { director, ends, stops } = setup();
    const a = director.request(ease());
    ends[0]!('interrupted'); // a gesture took the camera
    expect(await a).toBe('interrupted');
    const b = director.request(ease());
    director.stop();
    expect(stops()).toBe(1);
    expect(await b).toBe('interrupted');
    director.stop(); // nothing in flight: still stops the map (Back cancels whatever moves)
    expect(stops()).toBe(2);
    const c = director.request(ease());
    ends[2]!('completed');
    expect(await c).toBe('completed');
  });

  it('rejects without a port, an owned axis without a value, or no axes; never throws', async () => {
    expect(await setup({ port: false }).director.request(ease())).toBe('rejected');
    const { director, moves } = setup();
    expect(await director.request(ease({ owns: ['zoom'], target: { center: [1, 2] } }))).toBe('rejected');
    expect(await director.request(ease({ owns: ['zoom'], target: { zoom: NaN } }))).toBe('rejected');
    expect(await director.request(ease({ owns: ['center'], target: { center: [NaN, 2] } }))).toBe('rejected');
    expect(await director.request(ease({ owns: [] }))).toBe('rejected');
    expect(moves).toEqual([]);
    const throwing = new CameraDirector({
      port: () => ({
        moveCamera: () => {
          throw new Error('no map');
        },
        stopCamera: () => {},
        setInteractive: () => {},
        setRideGestures: () => {},
      }),
    });
    expect(await throwing.request(ease())).toBe('rejected');
    const failing = new CameraDirector({
      port: () => ({
        moveCamera: () => Promise.reject(new Error('lost')),
        stopCamera: () => {},
        setInteractive: () => {},
        setRideGestures: () => {},
      }),
    });
    expect(await failing.request(ease())).toBe('rejected');
  });

  it('ownedTarget copies the centre, so a later change to the caller’s array does not move the target', () => {
    const center: [number, number] = [121.5, 25];
    const t = ownedTarget(['center'], { center });
    center[0] = 0;
    expect(t).toEqual({ center: [121.5, 25] });
  });
});

describe('CameraDirector: scene moves and stop scopes (step 3.5c)', () => {
  const A = { center: [121.5, 25] as [number, number], zoom: 15, pitch: 0, bearing: 0 };
  const B = { center: [121.6, 25.1] as [number, number], zoom: 16, pitch: 10, bearing: 20 };

  it('passes a scene move on with every axis, its kind and its start', () => {
    const { director, moves } = setup();
    void director.request(sceneFit('route', A, B, 450));
    void director.request(sceneFit('restore', A, B, 0));
    void director.request(sceneAnchor('layout', B, 200));
    void director.request(sceneAnchor('selection', B));
    void director.request(sceneOpen('selection', B, A));
    void director.request(sceneOpen('route', B));
    expect(moves.map(m => [m.source, m.scene, m.durationMs])).toEqual([
      ['route', { kind: 'fit', from: A }, 450],
      ['restore', { kind: 'fit', from: A }, null],
      ['layout', { kind: 'anchor' }, 200],
      ['selection', { kind: 'anchor' }, SCENE_ANCHOR_MS],
      ['selection', { kind: 'open', free: A }, SCENE_OPEN_MS],
      ['route', { kind: 'open' }, SCENE_OPEN_MS],
    ]);
    expect(
      moves.every(m => m.target.center && m.target.zoom !== undefined && m.target.pitch !== undefined && m.target.bearing !== undefined),
    ).toBe(true);
  });

  it('rejects a scene move that does not own every axis, and an instant open', async () => {
    const { director, moves } = setup();
    expect(
      await director.request({
        source: 'route',
        owns: ['center', 'zoom'],
        target: B,
        scene: { kind: 'fit', from: A },
        animation: 'ease',
        durationMs: 450,
      }),
    ).toBe('rejected');
    expect(
      await director.request({ source: 'selection', owns: EVERY_AXIS, target: B, scene: { kind: 'open' }, animation: 'instant' }),
    ).toBe('rejected');
    expect(moves).toHaveLength(0);
  });

  it('hands each stop scope to the port: the map by default, a gesture, a scene fit', () => {
    const { director, scopes } = setup();
    director.stop();
    director.stop('gesture');
    director.stop('scene');
    expect(scopes).toEqual(['map', 'gesture', 'scene']);
  });

  it('a stop interrupts only a pending request of its scope', async () => {
    const map = setup();
    const m = map.director.request(ease());
    map.director.stop('scene'); // the scene's tween, not the map's ease
    map.director.stop('gesture');
    expect(await m).toBe('interrupted');

    const fit = setup();
    const f = fit.director.request(sceneFit('route', A, B, 450));
    fit.director.stop(); // the map's motion, not the scene's tween
    fit.director.stop('gesture');
    fit.ends[0]!('completed');
    expect(await f).toBe('completed');
    const g = fit.director.request(sceneFit('route', A, B, 450));
    fit.director.stop('scene');
    expect(await g).toBe('interrupted');

    const anchor = setup();
    const a = anchor.director.request(sceneAnchor('selection', B, 320));
    anchor.director.stop('scene');
    anchor.director.stop();
    anchor.ends[0]!('completed');
    expect(await a).toBe('completed');
  });
});

describe('CameraDirector: what goes wrong (step 3.5c review)', () => {
  const B = { center: [121.6, 25.1] as [number, number], zoom: 16, pitch: 10, bearing: 20 };
  const throwing = (): CameraHostPort => ({
    moveCamera: () => {
      throw new Error('boom');
    },
    stopCamera() {},
    setInteractive() {},
    setRideGestures() {},
  });

  it('a scene move passes a non-finite target on, as the controller took it before; a map move refuses it', async () => {
    const { director, moves } = setup();
    const nan = { ...B, zoom: NaN };
    void director.request(sceneOpen('selection', nan));
    expect(moves).toHaveLength(1);
    expect(Number.isNaN(moves[0]!.target.zoom)).toBe(true);
    expect(await director.request({ source: 'recenter', owns: EVERY_AXIS, target: nan, animation: 'instant' })).toBe('rejected');
  });

  it('logs a rejected scene move; throws a scene move’s exception to the caller; logs a map move the port threw on', async () => {
    const logs: string[] = [];
    const director = new CameraDirector({ port: throwing, log: m => void logs.push(m) });
    expect(() => director.request(sceneFit('route', B, B, 450))).toThrow('boom');
    expect(
      await director.request({ source: 'compass', owns: ['bearing'], target: { bearing: 0 }, animation: 'ease', durationMs: 300 }),
    ).toBe('rejected');
    expect(await director.request({ ...sceneOpen('selection', B), animation: 'instant' } as CameraIntent)).toBe('rejected');
    expect(logs).toEqual(['[tpbus] camera: compass move failed', '[tpbus] camera: scene open rejected: an opening is an ease']);
  });
});

describe('CameraDirector: interactivity (step 3.5d)', () => {
  it('hands every setting to the port, as given, and never remembers it (the GL host also switches itself on in route mode)', () => {
    const { director, interactive } = setup();
    director.interactive(false);
    director.interactive(false);
    director.interactive(true);
    expect(interactive).toEqual([false, false, true]);
  });

  it('does nothing without a port', () => {
    const { director, interactive } = setup({ port: false });
    expect(() => director.interactive(false)).not.toThrow();
    expect(interactive).toEqual([]);
  });

  it('is not a camera move: a pending move is neither superseded nor stopped, and no stop reaches the port', async () => {
    const { director, ends, stops } = setup();
    const move = director.request({ source: 'launch', owns: ['zoom'], target: { zoom: 15 }, animation: 'ease', durationMs: 300 });
    director.interactive(false);
    director.interactive(true);
    ends[0]!('completed');
    expect(await move).toBe('completed');
    expect(stops()).toBe(0);
  });
});

describe("CameraDirector: sticky axes and the ride's gestures (step 3.5e)", () => {
  const at = (zoom: number, lon = 121.5) => ({ center: [lon, 25.05] as [number, number], zoom, pitch: 50, bearing: 10 });

  it('starts with no sticky zoom', () => {
    const { director } = setup();
    expect(director.sticky).toEqual(NO_STICKY);
    expect(director.sticky.followZoomOffset).toBe(0);
  });

  it("keeps a gesture's zoom relative to the camera the follow last set (follow-view's rule), clamped to the ride's range", () => {
    const { director } = setup();
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom + 0.6), from: at(RIDE.zoom) });
    expect(director.sticky.followZoomOffset).toBeCloseTo(0.6, 9);
    // a second gesture adds to it, from wherever the follow framed (an automatic zoom-out of a leg does not count)
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom - 1.1), from: at(RIDE.zoom - 0.9) });
    expect(director.sticky.followZoomOffset).toBeCloseTo(0.4, 9);
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom - 40), from: at(RIDE.zoom) });
    expect(director.sticky.followZoomOffset).toBe(RIDE.minZoom - RIDE.zoom);
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom + 40), from: at(RIDE.zoom) });
    expect(director.sticky.followZoomOffset).toBe(RIDE.maxZoom - RIDE.zoom);
    // the rule is follow-view's: rideZoomOffset(RIDE.zoom + offset + Δzoom)
    director.restoreSticky({ followZoomOffset: -0.3 });
    director.onGesture({ kind: 'end', camera: at(16.2), from: at(16.9) });
    expect(director.sticky.followZoomOffset).toBe(rideZoomOffset(RIDE.zoom - 0.3 + 16.2 - 16.9));
  });

  it('leaves the sticky zoom as it is with no camera to judge against (none set since a look around or a return)', () => {
    const { director } = setup();
    director.restoreSticky({ followZoomOffset: 0.7 });
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom + 2), from: null });
    expect(director.sticky.followZoomOffset).toBe(0.7);
  });

  it('a recenter (back to the bus, resume) gives the ride its own zoom back', () => {
    const { director } = setup();
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom - 1), from: at(RIDE.zoom) });
    director.onGesture({ kind: 'recenter' });
    expect(director.sticky).toEqual(NO_STICKY);
  });

  it('a snapshot stays as it was taken, and restoreSticky gives it back (a suspended ride resuming)', () => {
    const { director } = setup();
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom + 1.2), from: at(RIDE.zoom) });
    const snapshot = director.sticky;
    director.onGesture({ kind: 'recenter' });
    director.restoreSticky(NO_STICKY);
    expect(snapshot.followZoomOffset).toBeCloseTo(1.2, 9);
    director.restoreSticky(snapshot);
    expect(director.sticky).toEqual(snapshot);
  });

  it("restoreSticky keeps the zoom within the ride's range, as a gesture does; a non-finite one is 0; an in-range one exact", () => {
    const { director } = setup();
    director.restoreSticky({ followZoomOffset: 40 });
    expect(director.sticky.followZoomOffset).toBe(RIDE.maxZoom - RIDE.zoom);
    director.restoreSticky({ followZoomOffset: -40 });
    expect(director.sticky.followZoomOffset).toBe(RIDE.minZoom - RIDE.zoom);
    for (const bad of [NaN, Infinity, -Infinity]) {
      director.restoreSticky({ followZoomOffset: bad });
      expect(director.sticky).toEqual(NO_STICKY);
    }
    director.restoreSticky({ followZoomOffset: 0.7 });
    expect(director.sticky.followZoomOffset).toBe(0.7);
    expect(Object.isFrozen(NO_STICKY)).toBe(true);
  });

  it('neither a gesture nor a restore moves the camera', () => {
    const { director, moves, stops } = setup();
    director.onGesture({ kind: 'end', camera: at(RIDE.zoom + 1), from: at(RIDE.zoom) });
    director.onGesture({ kind: 'recenter' });
    director.restoreSticky({ followZoomOffset: 0.5 });
    expect(moves).toEqual([]);
    expect(stops()).toBe(0);
  });

  it("hands the ride's gesture policy to the port every time, and does nothing without one", async () => {
    const { director, ride, ends } = setup();
    const move = director.request({ source: 'launch', owns: ['zoom'], target: { zoom: 15 }, animation: 'ease', durationMs: 300 });
    director.rideGestures(true);
    director.rideGestures(true);
    director.rideGestures(false);
    expect(ride).toEqual([true, true, false]);
    ends[0]!('completed');
    expect(await move).toBe('completed'); // not a camera move
    const none = setup({ port: false });
    expect(() => none.director.rideGestures(true)).not.toThrow();
    expect(none.ride).toEqual([]);
  });
});

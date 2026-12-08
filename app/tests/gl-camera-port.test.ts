// The GL JS camera port (backends/gl-js/gl-camera-port.ts, step 3.5b) over a fake MapLibre map: the same calls main.ts made directly, every move tagged
// as the app's own (no `originalEvent`, so GL's user-move checks never fire on it), the compass on a route as the person's, and outcomes.
// Interactivity (step 3.5d) and the ride's gesture policy (step 3.5e): the port passes them to MapAdapter's `setInteractive` and
// `setRideGestures`, unchanged.
import { describe, expect, it } from 'vitest';
import { CAMERA_MOVE_TAG, GlCameraPort, type GlCameraMap } from '../src/backends/gl-js/gl-camera-port';
import type { Camera } from '../src/core/scene';

type Ev = Record<string, unknown>;

/** The adapter the port takes: its map (or none yet), and interactivity and the ride's gestures, which these tests do not look at. */
const host = (map?: GlCameraMap) => ({ map, setInteractive() {}, setRideGestures() {} });

/** A map that records its calls and fires `moveend` with the call's event data, as MapLibre does (inside a jump, at an ease's end). */
function fakeMap() {
  const calls: { kind: string; options?: Record<string, unknown>; eventData?: Ev }[] = [];
  const listeners = new Set<(e: Ev) => void>();
  let cam: Camera = { center: [121, 25], zoom: 15, pitch: 0, bearing: 0 };
  let running: { target: Partial<Camera>; eventData: Ev; easeId?: string } | null = null;
  const fire = (e: Ev) => [...listeners].forEach(l => l(e));
  // MapLibre clamps the zoom and pitch to the map's limits.
  const land = (t: Partial<Camera>) =>
    (cam = {
      ...cam,
      ...t,
      center: t.center ? [t.center[0], t.center[1]] : cam.center,
      zoom: Math.min(19, t.zoom ?? cam.zoom),
      pitch: Math.min(60, t.pitch ?? cam.pitch),
    });
  const map: GlCameraMap = {
    jumpTo: (o, eventData) => {
      calls.push({ kind: 'jumpTo', options: o as Ev, eventData: eventData as Ev });
      if (running) map.stop();
      land(o);
      fire({ ...(eventData as Ev) });
    },
    easeTo: (o, eventData) => {
      calls.push({ kind: 'easeTo', options: o as Ev, eventData: eventData as Ev });
      const { duration, easing: _e, easeId, ...target } = o;
      if (running && !(easeId && running.easeId === easeId)) map.stop();
      running = { target, eventData: eventData as Ev, easeId };
      if (duration === 0) finish();
    },
    stop: () => {
      calls.push({ kind: 'stop' });
      const r = running;
      running = null;
      if (r) fire({ ...r.eventData }); // interrupted where it is: the camera has not reached the target
    },
    on: (_t, l) => listeners.add(l as (e: Ev) => void),
    off: (_t, l) => listeners.delete(l as (e: Ev) => void),
    getCenter: () => ({ lng: cam.center[0], lat: cam.center[1] }),
    getZoom: () => cam.zoom,
    getPitch: () => cam.pitch,
    getBearing: () => cam.bearing,
    getMinZoom: () => 0,
    getMaxZoom: () => 19,
    getMinPitch: () => 0,
    getMaxPitch: () => 60,
  };
  function finish() {
    const r = running;
    running = null;
    if (!r) return;
    land(r.target);
    fire({ ...r.eventData });
  }
  return { map, calls, finish, listeners, gesture: (e: Ev) => fire(e) };
}

describe('GlCameraPort', () => {
  it('a jump is jumpTo and an ease easeTo (even at 0 ms), with only the target’s axes, the easing and the chain', () => {
    const { map, calls, finish } = fakeMap();
    const port = new GlCameraPort(host(map));
    void port.moveCamera({
      source: 'selection',
      target: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 },
      durationMs: null,
      byUser: false,
    });
    void port.moveCamera({ source: 'reveal', target: { center: [121.6, 25] }, durationMs: 450, byUser: false });
    finish();
    void port.moveCamera({ source: 'recenter', target: { zoom: 16 }, durationMs: 0, byUser: false });
    void port.moveCamera({ source: 'heading', target: { bearing: 10 }, durationMs: 150, easing: 'linear', chain: 'h', byUser: false });
    expect(calls.map(c => [c.kind, c.options])).toEqual([
      ['jumpTo', { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }],
      ['easeTo', { center: [121.6, 25], duration: 450 }],
      ['easeTo', { zoom: 16, duration: 0 }],
      ['easeTo', { bearing: 10, duration: 150, easing: expect.any(Function), easeId: 'h' }],
    ]);
    expect((calls[3]!.options!.easing as (t: number) => number)(0.25)).toBe(0.25);
  });

  it('tags every move as the app’s own: its events carry the tag and never an originalEvent', () => {
    const { map, calls } = fakeMap();
    const port = new GlCameraPort(host(map));
    const seen: Ev[] = [];
    map.on('moveend', e => void seen.push(e));
    void port.moveCamera({ source: 'selection', target: { zoom: 17 }, durationMs: null, byUser: false });
    void port.moveCamera({ source: 'recenter', target: { zoom: 16 }, durationMs: 0, byUser: false });
    for (const c of calls) {
      expect(c.eventData).toHaveProperty(CAMERA_MOVE_TAG);
      expect(c.eventData).not.toHaveProperty('originalEvent');
    }
    expect(seen.map(e => 'originalEvent' in e)).toEqual([false, false]);
  });

  it('the person’s own move (the compass on a route) carries an originalEvent, as the compass always did', () => {
    const { map, calls } = fakeMap();
    void new GlCameraPort(host(map)).moveCamera({ source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true });
    expect(calls[0]!.eventData?.originalEvent).toEqual({ type: 'compass' });
  });

  it('outcomes: completed on the target, interrupted by a stop or another move; a chain’s links end with it; others’ moveends ignored', async () => {
    const { map, finish, gesture, listeners } = fakeMap();
    const port = new GlCameraPort(host(map));
    const jump = port.moveCamera({ source: 'selection', target: { zoom: 17 }, durationMs: null, byUser: false });
    expect(await jump).toBe('completed');

    const a = port.moveCamera({ source: 'reveal', target: { center: [122, 25] }, durationMs: 450, byUser: false });
    gesture({ originalEvent: {} }); // a pan's moveend (no tag) is not this move's
    port.stopCamera();
    expect(await a).toBe('interrupted');

    const b = port.moveCamera({ source: 'reveal', target: { center: [122, 25] }, durationMs: 450, byUser: false });
    const c = port.moveCamera({ source: 'launch', target: { zoom: 15.5 }, durationMs: 900, byUser: false });
    expect(await b).toBe('interrupted'); // the new ease stopped it where it was
    finish();
    expect(await c).toBe('completed');

    const h1 = port.moveCamera({ source: 'heading', target: { bearing: 10 }, durationMs: 150, chain: 'h', byUser: false });
    const h2 = port.moveCamera({ source: 'heading', target: { bearing: 20 }, durationMs: 150, chain: 'h', byUser: false });
    finish();
    // One moveend for the whole chain: every link resolves with it (the director has already superseded the earlier ones).
    expect(await Promise.all([h1, h2])).toEqual(['interrupted', 'completed']);
    expect(listeners.size).toBe(0); // no listener left behind
  });

  it('a zoom or pitch MapLibre clamps to its limit still completes; a centre within the route camera’s tolerance too', async () => {
    const { map, finish } = fakeMap();
    const port = new GlCameraPort(host(map));
    const a = port.moveCamera({ source: 'recenter', target: { zoom: 22, pitch: 75, center: [121.5, 25] }, durationMs: 300, byUser: false });
    finish();
    expect(await a).toBe('completed');
    const b = port.moveCamera({ source: 'heading', target: { bearing: 359.995 }, durationMs: null, byUser: false });
    expect(await b).toBe('completed');
  });

  it('a move whose call throws is rejected and leaves no listener', async () => {
    const { map, listeners } = fakeMap();
    map.easeTo = () => {
      throw new Error('style gone');
    };
    expect(await new GlCameraPort(host(map)).moveCamera({ source: 'launch', target: { zoom: 15 }, durationMs: 900, byUser: false })).toBe(
      'rejected',
    );
    expect(listeners.size).toBe(0);
  });

  it('no map yet: rejected, and stop does nothing', async () => {
    const port = new GlCameraPort(host());
    expect(await port.moveCamera({ source: 'launch', target: { zoom: 15 }, durationMs: 900, byUser: false })).toBe('rejected');
    expect(() => port.stopCamera()).not.toThrow();
  });
});

describe('GlCameraPort: interactivity (step 3.5d)', () => {
  it('passes each setting to the adapter, every time (the adapter skips one that changes nothing)', () => {
    const seen: boolean[] = [];
    const port = new GlCameraPort({ setInteractive: on => void seen.push(on), setRideGestures() {} });
    port.setInteractive(false);
    port.setInteractive(false);
    port.setInteractive(true);
    expect(seen).toEqual([false, false, true]);
  });

  it("passes the ride's gesture policy to the adapter, every time (step 3.5e)", () => {
    const seen: boolean[] = [];
    const port = new GlCameraPort({ setInteractive() {}, setRideGestures: on => void seen.push(on) });
    port.setRideGestures(true);
    port.setRideGestures(false);
    expect(seen).toEqual([true, false]);
  });
});

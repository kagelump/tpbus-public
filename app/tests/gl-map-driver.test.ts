// @vitest-environment happy-dom
// GlMapDriver over MapLibre (backends/gl-js/gl-map-driver.ts, step 3.6a) on a fake MapLibre map (fixtures/fake-maplibre): the camera
// moved from the GL camera port (every move tagged as the app's own, never an `originalEvent`, but for the compass on a route; outcomes;
// chains), setCamera in contract axes, the interaction policy (MapAdapter's interactivity and the ride's gestures, moved as they were;
// the contract's policy), gestures with their provenance, double taps, taps to hit targets, the route-stop picker,
// projection, and the renderer conformance suite over GlJsRenderer and this driver.
import { settleEase } from '../src/core/spring';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAMERA_MOVE_TAG,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP_PX,
  ATTRIBUTION_ONE_LINE_PX,
  MapLibreDriver,
  foldAttributionAtIdle,
  foldWrappedAttribution,
  isGestureEvent,
  routeStopsAt,
} from '../src/backends/gl-js/gl-map-driver';
import type { CameraAxis, HitTarget, InteractionPolicy, LocationPresentation, RendererEvent, TransitContext } from '../src/renderer-api';
import { GlJsRenderer } from '../src/renderers/gl-js-renderer';
import { TAP_WAIT_MS } from '../src/core/single-tap';
import { fakeMapLibre } from './fixtures/fake-maplibre';
import { runRendererConformanceSuite } from './fixtures/renderer/conformance';
import { BASE_EPOCH_MS, emptyScene, taipeiCamera } from './fixtures/renderer/scenes';
import { toCamera } from '../src/renderer-host/camera-driver';

type Ev = Record<string, unknown>;
const writable = () => true;

function setup(o: Parameters<typeof fakeMapLibre>[0] = {}) {
  const fake = fakeMapLibre(o);
  const driver = new MapLibreDriver(fake.map, writable);
  return { ...fake, driver };
}

let drivers: MapLibreDriver[] = [];
const make = (o: Parameters<typeof fakeMapLibre>[0] = {}) => {
  const s = setup(o);
  drivers.push(s.driver);
  return s;
};
afterEach(() => {
  drivers.forEach(d => d.dispose());
  drivers = [];
  vi.useRealTimers();
});

describe('MapLibreDriver: the camera (moved from the GL camera port)', () => {
  it('a jump is jumpTo and an ease easeTo (even at 0 ms), with only the target’s axes, the easing and the chain', () => {
    const { driver, calls, finish } = make();
    void driver.move({
      source: 'selection',
      target: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 },
      durationMs: null,
      byUser: false,
    });
    void driver.move({ source: 'reveal', target: { center: [121.6, 25] }, durationMs: 450, byUser: false });
    finish();
    void driver.move({ source: 'recenter', target: { zoom: 16 }, durationMs: 0, byUser: false });
    void driver.move({ source: 'heading', target: { bearing: 10 }, durationMs: 150, easing: 'linear', chain: 'h', byUser: false });
    expect(calls.map(c => [c.kind, c.options])).toEqual([
      ['jumpTo', { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 }],
      ['easeTo', { center: [121.6, 25], duration: 450, easing: settleEase }], // the app's one camera curve
      ['easeTo', { zoom: 16, duration: 0, easing: settleEase }],
      ['easeTo', { bearing: 10, duration: 150, easing: expect.any(Function), easeId: 'h' }],
    ]);
    expect((calls[3]!.options!.easing as (t: number) => number)(0.25)).toBe(0.25);
  });

  it('tags every move as the app’s own: its events carry the tag and never an originalEvent', () => {
    const { driver, calls, map } = make();
    const seen: Ev[] = [];
    map.on('moveend', e => void seen.push(e as unknown as Ev));
    void driver.move({ source: 'selection', target: { zoom: 17 }, durationMs: null, byUser: false });
    void driver.move({ source: 'recenter', target: { zoom: 16 }, durationMs: 0, byUser: false });
    for (const c of calls) {
      expect(c.eventData).toHaveProperty(CAMERA_MOVE_TAG);
      expect(c.eventData).not.toHaveProperty('originalEvent');
    }
    expect(seen.map(isGestureEvent)).toEqual([false, false]);
  });

  it('the person’s own move (the compass on a route) carries an originalEvent, as the compass always did', () => {
    const { driver, calls } = make();
    void driver.move({ source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true });
    expect(calls[0]!.eventData?.originalEvent).toEqual({ type: 'compass' });
  });

  it('outcomes: completed on the target, interrupted by a stop or another move; a chain’s link ends when the next carries it on, the last with the chain; others’ moveends ignored', async () => {
    const { driver, finish, fire, listenerCount } = make();
    const base = listenerCount('moveend');
    const jump = driver.move({ source: 'selection', target: { zoom: 17 }, durationMs: null, byUser: false });
    expect(await jump).toBe('completed');

    const a = driver.move({ source: 'reveal', target: { center: [122, 25] }, durationMs: 450, byUser: false });
    fire('moveend', { originalEvent: {} }); // a pan's moveend (no tag) is not this move's
    driver.stopCamera();
    expect(await a).toBe('interrupted');

    const b = driver.move({ source: 'reveal', target: { center: [122, 25] }, durationMs: 450, byUser: false });
    const c = driver.move({ source: 'launch', target: { zoom: 15.5 }, durationMs: 900, byUser: false });
    expect(await b).toBe('interrupted'); // the new ease stopped it where it was
    finish();
    expect(await c).toBe('completed');

    const h1 = driver.move({ source: 'heading', target: { bearing: 10 }, durationMs: 150, chain: 'h', byUser: false });
    const h2 = driver.move({ source: 'heading', target: { bearing: 20 }, durationMs: 150, chain: 'h', byUser: false });
    finish();
    // One moveend for the whole chain: an earlier link resolves superseded when the next carries it on, the last with the chain's end.
    expect(await Promise.all([h1, h2])).toEqual(['superseded', 'completed']);
    expect(listenerCount('moveend')).toBe(base); // no listener left behind
  });

  it('a zoom or pitch MapLibre clamps to its limit still completes; a centre within the route camera’s tolerance too', async () => {
    const { driver, finish } = make();
    const a = driver.move({ source: 'recenter', target: { zoom: 22, pitch: 75, center: [121.5, 25] }, durationMs: 300, byUser: false });
    finish();
    expect(await a).toBe('completed');
    const b = driver.move({ source: 'heading', target: { bearing: 359.995 }, durationMs: null, byUser: false });
    expect(await b).toBe('completed');
  });

  it('a move whose call throws is rejected and leaves no listener', async () => {
    const { driver, map, listenerCount } = make();
    const base = listenerCount('moveend');
    (map as unknown as { easeTo: () => never }).easeTo = () => {
      throw new Error('style gone');
    };
    expect(await driver.move({ source: 'launch', target: { zoom: 15 }, durationMs: 900, byUser: false })).toBe('rejected');
    expect(listenerCount('moveend')).toBe(base);
  });

  it('setCamera: contract axes as MapLibre’s camera in the framing band (padding), a jump at 0 ms; onEnd once it ends, whatever the outcome', async () => {
    const { driver, calls, finish, padding } = make();
    const insets = { top: 90, right: 0, bottom: 160, left: 0 };
    const ends: string[] = [];
    driver.setCamera({ center: [121.5, 25.04], zoom: 16, bearingDeg: 20, tilt: 'tilted' }, insets, 0, () => ends.push('jump'));
    expect(calls[0]).toMatchObject({ kind: 'jumpTo', options: { ...toCamera(driver.getCamera()), padding: insets } });
    expect(driver.getCamera()).toEqual({ center: [121.5, 25.04], zoom: 16, bearingDeg: 20, tilt: 'tilted' });
    expect(padding()).toEqual(insets);
    driver.setCamera({ center: [121.6, 25.04], zoom: 15, bearingDeg: 0, tilt: 'flat' }, insets, 400, () => ends.push('stopped'));
    driver.stopCamera();
    driver.setCamera({ center: [121.6, 25.04], zoom: 15, bearingDeg: 0, tilt: 'flat' }, insets, 400, () => ends.push('ease'));
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(ends).toEqual(['jump', 'stopped', 'ease']);
  });
});

describe('MapLibreDriver: interaction', () => {
  it('setInteractive switches every handler once per crossing; the two-finger tilt only where allowed (not in the route view)', () => {
    const { driver, handlers } = make();
    driver.setInteractive(false);
    expect(Object.values(handlers).every(h => !h.enabled)).toBe(true);
    expect(driver.interactive).toBe(false);
    driver.allowTouchPitch(false);
    driver.setInteractive(true);
    expect(
      Object.entries(handlers)
        .filter(([, h]) => !h.enabled)
        .map(([k]) => k),
    ).toEqual(['touchPitch']);
    driver.allowTouchPitch(true);
    expect(handlers.touchPitch.enabled).toBe(true);
    handlers.dragPan.disable();
    driver.setInteractive(true); // no crossing: nothing switched
    expect(handlers.dragPan.enabled).toBe(false);
  });

  it("the ride's gestures: zoom about the centre, no rotation; a switched-off handler stays off; mouse rotation back only when interactive", () => {
    const { driver, handlers } = make();
    driver.setRideGestures(true);
    expect(handlers.scrollZoom.options).toEqual({ around: 'center' });
    expect(handlers.touchZoomRotate.options).toEqual({ around: 'center' });
    expect(handlers.dragRotate.enabled).toBe(false);
    expect(handlers.touchZoomRotate.rotation).toBe(false);
    driver.setInteractive(false);
    driver.setInteractive(true); // the ride narrows what the policy turns back on: about the centre, no rotation
    expect(handlers.scrollZoom.options).toEqual({ around: 'center' });
    expect(handlers.dragRotate.enabled).toBe(false);
    expect(handlers.touchZoomRotate.rotation).toBe(false);
    driver.setInteractive(false);
    driver.setRideGestures(false);
    expect(handlers.scrollZoom.enabled).toBe(false);
    expect(handlers.dragRotate.enabled).toBe(false);
    driver.setInteractive(true);
    expect(handlers.scrollZoom.options).toBeUndefined();
    expect(handlers.dragRotate.enabled).toBe(true);
    expect(handlers.touchZoomRotate.rotation).toBe(true);
  });

  it('one state for both ways of setting it: a policy, interactivity, the route view’s tilt and the ride agree', () => {
    const { driver, handlers } = make();
    driver.setInteraction({ pan: true, zoom: false, rotate: false, pitch: false, doubleTapZoom: false });
    expect(driver.interactive).toBe(true);
    expect([handlers.dragPan.enabled, handlers.scrollZoom.enabled, handlers.dragRotate.enabled]).toEqual([true, false, false]);
    driver.setInteractive(false);
    driver.setInteractive(true); // all on again, zoom included
    expect([handlers.scrollZoom.enabled, handlers.dragRotate.enabled, handlers.touchPitch.enabled]).toEqual([true, true, true]);
    driver.setRideGestures(true);
    driver.allowTouchPitch(false);
    driver.setInteraction({ pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true });
    expect(handlers.touchZoomRotate.options).toEqual({ around: 'center' }); // the ride survives a new policy
    expect([handlers.dragRotate.enabled, handlers.touchZoomRotate.rotation, handlers.touchPitch.enabled]).toEqual([false, false, false]);
    expect(driver.gestureState()).toEqual({
      policy: { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true },
      touchPitch: false,
      ride: true,
    });
  });

  it('the contract’s interaction policy as handlers, every handler set each time', () => {
    const { driver, handlers } = make();
    const browse: InteractionPolicy = { pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true };
    driver.setInteraction({ ...browse, rotate: false, pitch: false });
    expect(handlers.dragRotate.enabled).toBe(false);
    expect(handlers.touchZoomRotate.rotation).toBe(false);
    expect(handlers.touchPitch.enabled).toBe(false);
    expect(handlers.dragPan.enabled && handlers.scrollZoom.enabled && handlers.touchZoomRotate.enabled).toBe(true);
    driver.setInteraction({ pan: false, zoom: false, rotate: false, pitch: false, doubleTapZoom: false });
    expect(Object.values(handlers).every(h => !h.enabled)).toBe(true);
    expect(driver.interactive).toBe(false);
    handlers.dragPan.enable();
    driver.setInteraction({ pan: false, zoom: false, rotate: false, pitch: false, doubleTapZoom: false });
    expect(handlers.dragPan.enabled).toBe(false);
    driver.setInteraction(browse);
    expect(Object.values(handlers).every(h => h.enabled)).toBe(true);
    expect(handlers.touchZoomRotate.rotation).toBe(true);
  });
});

describe('MapLibreDriver: gestures and their provenance', () => {
  function watch(driver: MapLibreDriver) {
    const seen: [string, CameraAxis[], number][] = [];
    driver.onGesture({
      onStart: (axes, cam) => seen.push(['start', axes, cam.zoom]),
      onEnd: (axes, cam) => seen.push(['end', axes, cam.zoom]),
    });
    return seen;
  }

  it('a gesture by hand starts with the axes it takes, from the camera before its first frame, and ends at its own moveend', () => {
    const { driver, gesture } = make();
    const seen = watch(driver);
    gesture(['center', 'zoom'], { zoom: 16 });
    gesture(['zoom'], { zoom: 16.5 });
    expect(seen).toEqual([
      ['start', ['center', 'zoom'], 15],
      ['end', ['center', 'zoom'], 16],
      ['start', ['zoom'], 16],
      ['end', ['zoom'], 16.5],
    ]);
  });

  it('a gesture that cuts an ease short starts from where the ease stopped, not after its own first frame (#637 item 15)', () => {
    const { driver, gesture, frame } = make();
    const seen = watch(driver);
    driver.setCamera({ center: [121, 25], zoom: 17, bearingDeg: 0, tilt: 'flat' }, { top: 0, right: 0, bottom: 0, left: 0 }, 400);
    frame({ zoom: 15.6 });
    gesture(['zoom'], { zoom: 15.65 }); // a pinch's first step
    expect(seen[0]).toEqual(['start', ['zoom'], 15.6]);
  });

  it('the app’s own moves are never gestures, even one that runs while a gesture’s inertia does; the compass’s byUser move is one', async () => {
    const { driver, gesture, finish } = make();
    const seen = watch(driver);
    await driver.move({ source: 'selection', target: { zoom: 17 }, durationMs: null, byUser: false });
    expect(seen).toEqual([]);
    gesture(['center'], { center: [121.01, 25] }, { inertia: true });
    void driver.move({ source: 'heading', target: { bearing: 5 }, durationMs: null, byUser: false }); // a jump during inertia
    expect(seen.map(s => s[0])).toEqual(['start', 'end']); // the jump stopped the inertia: its moveend ends the gesture, the jump's does not
    seen.length = 0;
    void driver.move({ source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true });
    finish();
    expect(seen).toEqual([
      ['start', ['bearing'], 17],
      ['end', ['bearing'], 17],
    ]);
  });

  it('a gesture whose end comes without its input still ends once the map has stopped, so the next one starts', () => {
    const { driver, fire, gesture } = make();
    const seen = watch(driver);
    fire('movestart', { originalEvent: {} });
    fire('dragstart', { originalEvent: {} });
    fire('move', { originalEvent: {} });
    fire('moveend', {});
    gesture(['zoom'], { zoom: 14 });
    expect(seen.map(([k, axes]) => [k, axes])).toEqual([
      ['start', ['center']],
      ['end', ['center']],
      ['start', ['zoom']],
      ['end', ['zoom']],
    ]);
  });

  it('unsubscribing stops the callbacks', () => {
    const { driver, gesture } = make();
    const seen: string[] = [];
    const off = driver.onGesture({ onStart: () => seen.push('start'), onEnd: () => seen.push('end') });
    off();
    gesture(['zoom'], { zoom: 14 });
    expect(seen).toEqual([]);
  });
});

describe('MapLibreDriver: double taps and taps', () => {
  beforeEach(() => vi.useFakeTimers());

  function touch(target: EventTarget, type: string, at: number, x = 100, y = 100) {
    const t = { clientX: x, clientY: y };
    const e = Object.assign(new Event(type, { cancelable: true }), {
      touches: type === 'touchstart' ? [t] : [],
      changedTouches: [t],
    });
    Object.defineProperty(e, 'timeStamp', { value: at });
    target.dispatchEvent(e);
    return e;
  }

  it('the second touch of a double tap is kept from the system (default-prevented); a first touch, or one elsewhere, is not', () => {
    const { canvasContainer } = make();
    expect(touch(canvasContainer, 'touchstart', 1000).defaultPrevented).toBe(false);
    touch(canvasContainer, 'touchend', 1080);
    expect(touch(canvasContainer, 'touchstart', 1250).defaultPrevented).toBe(true);
    touch(canvasContainer, 'touchend', 1300);
    expect(touch(canvasContainer, 'touchstart', 1400, 300, 500).defaultPrevented).toBe(false); // far away: a tap of its own
  });

  it('taps: hits as found when it landed; a mouse acts at once, a finger waits out a double tap, a second tap or a zoom by hand cancels', () => {
    const { driver, click, features, fire } = make({ camera: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 } });
    let found: HitTarget[] = [{ kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 3 }];
    driver.addHitSource(() => found);
    const taps: HitTarget[][] = [];
    driver.onTap((_pt, _coord, hits) => taps.push(hits));
    click({ x: 187, y: 406 });
    expect(taps).toEqual([[{ kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 3 }]]);
    click({ x: 187, y: 406 }, 'touch');
    found = []; // what the map shows after the tap does not change what it hit
    vi.advanceTimersByTime(TAP_WAIT_MS - 1);
    expect(taps).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(taps.at(-1)).toHaveLength(1);
    click({ x: 187, y: 406 }, 'touch');
    click({ x: 190, y: 400 }, 'touch'); // the second tap of a double tap: neither acts
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(taps).toHaveLength(2);
    click({ x: 187, y: 406 }, 'touch');
    fire('zoomstart', { originalEvent: {} }); // a pinch
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(taps).toHaveLength(2);
    expect(features).toEqual([]);
  });

  it('with double-tap zoom off (the policy, or a map that takes no gestures), a finger’s tap acts at once', () => {
    const { driver, click } = make();
    const taps: [number, number][] = [];
    driver.onTap((_pt, coord) => taps.push(coord));
    driver.setInteraction({ pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: false });
    click({ x: 10, y: 10 }, 'touch');
    expect(taps).toHaveLength(1);
    driver.setInteraction({ pan: true, zoom: true, rotate: true, pitch: true, doubleTapZoom: true });
    driver.setInteractive(false);
    click({ x: 10, y: 10 }, 'touch');
    expect(taps).toHaveLength(2);
    driver.setInteractive(true);
    click({ x: 10, y: 10 }, 'touch');
    expect(taps).toHaveLength(2);
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(taps).toHaveLength(3);
  });
});

describe('MapLibreDriver: the route-stop picker', () => {
  it('routeStopsAt: the nearest testable route stop', () => {
    const { map, features } = make({ camera: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 } });
    const at: [number, number] = [121.5, 25];
    features.push(
      { layer: 'rt-hit', coordinates: at, properties: { loc: 'L1', dir: 0, occ: 3, ctx: 1, sel: 0 } },
      { layer: 'rt-hit', coordinates: [121.50005, 25], properties: { loc: 'L2', dir: 0, occ: 4, ctx: 0, sel: 0 } },
    );
    const p = map.project(at);
    expect(routeStopsAt(map, p)).toMatchObject({ nearest: { properties: { loc: 'L1' }, distance: 0 } });
  });
});

describe('MapLibreDriver: projection, sources, the base map, frames', () => {
  it('project and unproject round-trip under the camera', () => {
    const { driver } = make({ camera: { center: [121.5, 25], zoom: 16, pitch: 0, bearing: 0 } });
    const p = driver.project([121.501, 25.001]);
    const ll = driver.unproject(p);
    expect(ll[0]).toBeCloseTo(121.501, 9);
    expect(ll[1]).toBeCloseTo(25.001, 9);
  });

  it('hands each scene part to the scene drawing on its map, and draws nothing without one', () => {
    const { driver } = make();
    const context: TransitContext = { routes: [], stops: [], highlights: [] };
    driver.drawContext(context); // no scene: nothing to do
    const parts: unknown[][] = [];
    driver.scene = {
      drawContext: c => void parts.push(['context', c]),
      setViewport: v => void parts.push(['viewport', v]),
      setLocation: l => void parts.push(['location', l]),
      setBasemap: b => void parts.push(['basemap', b]),
      setProfile: p => void parts.push(['profile', p]),
      setFleet: f => void parts.push(['fleet', f]),
      setSignals: h => void parts.push(['signals', h]),
      setFollowing: on => void parts.push(['following', on]),
    };
    driver.drawContext(context);
    const location: LocationPresentation = { source: 'device', visibility: 'hidden' };
    driver.setLocation(location);
    driver.setFleet([]);
    driver.setSignals([]);
    // the interaction policy's anchorGesturesToCenter: a bus is followed (the bus layer's ride look)
    driver.setInteraction({ pan: true, zoom: true, rotate: true, pitch: false, doubleTapZoom: true, anchorGesturesToCenter: true });
    expect(parts).toEqual([
      ['context', context],
      ['location', location],
      ['fleet', []],
      ['signals', []],
      ['following', true],
    ]);
  });

  it('the base map is usable on the first frame its source has settled, once; whenBaseShown gives up after its grace', async () => {
    const { driver, render, setSourceLoaded } = make();
    setSourceLoaded(false);
    (driver.map as unknown as { getSource: (id: string) => unknown }).getSource = () => ({});
    let usable = 0;
    driver.onBasemapUsable(() => usable++);
    render();
    expect(usable).toBe(0);
    setSourceLoaded(true);
    render();
    render();
    expect(usable).toBe(1);
    vi.useFakeTimers();
    setSourceLoaded(false);
    const shown = driver.whenBaseShown(300);
    vi.advanceTimersByTime(300);
    expect(await shown).toBe(false);
  });

  it('disposes of itself when its map is removed: no listener of its own is left', () => {
    const { fire, listenerCount } = make();
    expect(listenerCount('dblclick')).toBe(1);
    fire('remove');
    expect(listenerCount('dblclick') + listenerCount('zoomstart') + listenerCount('remove')).toBe(0);
  });

  it('frames, visibility and dispose', () => {
    const { driver, render, map } = make();
    let frames = 0;
    const off = driver.onFrame(() => frames++);
    render();
    off();
    render();
    expect(frames).toBe(1);
    driver.setVisible(false);
    expect(map.getContainer().style.visibility).toBe('hidden');
    driver.setVisible(true);
    expect(map.getContainer().style.visibility).toBe('');
  });
});

// The renderer's conformance suite over GlJsRenderer and this driver on the fake map (an ease lands at once and ends at `finish`, as the
// renderer tests' mock driver does).
describe('GlJsRenderer over MapLibreDriver: continuing camera commands (#637 item 5)', () => {
  it('a continuing command carries on the one running: no stop, one easeId, constant speed; the one before ends superseded', async () => {
    const fake = fakeMapLibre({ camera: toCamera(taipeiCamera) });
    const driver = new MapLibreDriver(fake.map, writable);
    drivers.push(driver);
    const renderer = new GlJsRenderer(driver, { initialEpochMs: BASE_EPOCH_MS });
    const events: RendererEvent[] = [];
    renderer.subscribe(e => events.push(e));
    const caps = await renderer.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    expect(caps.continuousCamera).toBe(true);
    const ends = () => events.flatMap(e => (e.kind === 'cameraCommandEnded' ? [[e.commandId, e.outcome]] : []));
    const turn = (id: string, bearingDeg: number, continues = true) =>
      renderer.requestCamera({
        id,
        generation: 1,
        contextEpoch: emptyScene.contextEpoch,
        source: 'selection',
        target: { kind: 'axes', axes: { ...taipeiCamera, bearingDeg } },
        transition: { kind: 'animate', durationMs: 150, ...(continues ? { continues: true } : {}) },
      });
    fake.calls.length = 0;
    const baseline = fake.listenerCount('moveend');
    turn('a', 10);
    turn('b', 20);
    turn('c', 30);
    expect(fake.calls.map(c => c.kind)).toEqual(['easeTo', 'easeTo', 'easeTo']); // never a stop between them
    expect(fake.calls.map(c => c.options!.easeId)).toEqual(['tpbus-continuing', 'tpbus-continuing', 'tpbus-continuing']);
    expect((fake.calls[2]!.options!.easing as (t: number) => number)(0.25)).toBe(0.25);
    expect(ends()).toEqual([
      ['a', 'superseded'],
      ['b', 'superseded'],
    ]);
    for (let i = 0; i < 50; i++) turn(`x${i}`, 30); // a long turn keeps one moveend listener for the chain, not one per link
    expect(fake.listenerCount('moveend')).toBeLessThanOrEqual(baseline + 1);
    fake.finish();
    await Promise.resolve();
    expect(ends().at(-1)).toEqual(['x49', 'completed']);
    // A command that does not continue stops the camera first, as before.
    turn('d', 40);
    turn('e', 50, false);
    expect(fake.calls.slice(53).map(c => c.kind)).toEqual(['easeTo', 'stop', 'easeTo']);
    expect(fake.calls.at(-1)!.options!.easeId).toBeUndefined();
    await renderer.dispose();
  });
});

runRendererConformanceSuite('GlJsRenderer over MapLibreDriver', async (opts = {}) => {
  const fake = fakeMapLibre({ camera: toCamera(taipeiCamera), landAtStart: true });
  const driver = new MapLibreDriver(fake.map, writable);
  const renderer = new GlJsRenderer(driver, { maxCachedPaths: opts.maxCachedPaths, initialEpochMs: BASE_EPOCH_MS });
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
    simulateGesture: (_id, axes, next) => {
      const cur = driver.getCamera();
      fake.gesture(axes, toCamera({ ...cur, ...next }));
    },
    advanceClockMs: ms => void renderer.stepOverlay(ms),
    reanchorWallClock: epoch => renderer.reanchorWallClock(epoch),
    activeVehicleIds: () => renderer.activeVehicles().map(v => v.id),
    cachedPathIds: () => renderer.cachedPathIds(),
    actualCamera: () => driver.getCamera(),
    maxCachedPaths: opts.maxCachedPaths,
  };
});

describe('MapLibreDriver: long press (trip setup design 2.4b)', () => {
  const ptr = (el: HTMLElement, type: string, o: Partial<PointerEventInit> = {}) =>
    el.dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 50, clientY: 60, ...o }),
    );
  function press() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const s = make();
    const got: { x: number; y: number }[] = [];
    s.driver.onLongPress(p => got.push(p));
    return { ...s, el: s.canvasContainer, got };
  }
  it('fires once a finger is held still for LONG_PRESS_MS', () => {
    const { el, got } = press();
    ptr(el, 'pointerdown');
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(got).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(got).toHaveLength(1);
    ptr(el, 'pointerup');
  });
  it('a drag past the slop, a second finger, a release or a map move is not a press', () => {
    const { el, got, map } = press();
    ptr(el, 'pointerdown');
    ptr(el, 'pointermove', { clientX: 50 + LONG_PRESS_SLOP_PX + 1 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    ptr(el, 'pointerup');
    vi.advanceTimersByTime(400);
    ptr(el, 'pointerdown');
    ptr(el, 'pointerdown', { pointerId: 2, isPrimary: false });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    ptr(el, 'pointerup');
    vi.advanceTimersByTime(400);
    ptr(el, 'pointerdown');
    (map as unknown as { fire?: (t: string) => void }).fire?.('movestart');
    map.jumpTo({ center: [121.51, 25.04] });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(got).toHaveLength(0);
  });
  it('a press right after a release (the second tap of a double-tap zoom) is not a press', () => {
    const { el, got } = press();
    ptr(el, 'pointerdown');
    ptr(el, 'pointerup');
    vi.advanceTimersByTime(100);
    ptr(el, 'pointerdown');
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(got).toHaveLength(0);
  });
  it.each([0, 700, 3000])('its release is not a tap, held %i ms past the pin; the next tap is one', heldMs => {
    const { el, got, driver, map, click } = press();
    const taps: string[] = [];
    driver.onTap(() => taps.push('map'));
    map.doubleClickZoom.disable(); // a tap acts at once
    document.body.append(el); // the driver also hears the press on the window
    const release = () => click({ x: 50, y: 60 }, 'touch');
    ptr(el, 'pointerdown');
    vi.advanceTimersByTime(LONG_PRESS_MS + heldMs);
    expect(got).toHaveLength(1);
    ptr(el, 'pointerup');
    release();
    // A boarding side's pill under the finger takes its own click: the same rule.
    driver.actOnMapTap(new MouseEvent('click', { detail: 1 }), () => taps.push('pill'));
    expect(taps).toEqual([]);
    driver.actOnMapTap(new MouseEvent('click', { detail: 0 }), () => taps.push('keyboard'));
    expect(taps).toEqual(['keyboard']);
    vi.advanceTimersByTime(50);
    ptr(el, 'pointerdown');
    ptr(el, 'pointerup');
    release();
    expect(taps).toEqual(['keyboard', 'map']);
    el.remove();
  });
  it("a mouse's right-click is one; a touch's own menu is left to the timer", () => {
    const { el, got } = press();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }));
    expect(got).toHaveLength(1);
    ptr(el, 'pointerdown');
    vi.advanceTimersByTime(LONG_PRESS_MS);
    // An older WebView's menu for the same touch, with no pointerType: not a second press.
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 60 }));
    expect(got).toHaveLength(2);
  });
});

describe('foldWrappedAttribution: the credit line stays one line or folds to its button', () => {
  const attribution = (heightPx: number, open = true) => {
    const root = document.createElement('div');
    root.innerHTML = `<details class="maplibregl-ctrl maplibregl-ctrl-attrib maplibregl-compact${open ? ' maplibregl-compact-show' : ''}" open></details>`;
    const el = root.firstElementChild as HTMLElement;
    Object.defineProperty(el, 'offsetHeight', { value: heightPx });
    return { root, el };
  };

  it('folds an open credit line that wrapped (a large system text size), as a drag would', () => {
    const { root, el } = attribution(48);
    expect(foldWrappedAttribution(root)).toBe(true);
    expect(el.classList.contains('maplibregl-compact-show')).toBe(false);
    expect(el.classList.contains('maplibregl-compact')).toBe(true); // ⓘ stays, and a tap opens it again
  });

  it('leaves a credit line that fits on one line open, at default and slightly larger text', () => {
    for (const h of [24, 30, ATTRIBUTION_ONE_LINE_PX]) {
      const { root, el } = attribution(h);
      expect(foldWrappedAttribution(root)).toBe(false);
      expect(el.classList.contains('maplibregl-compact-show')).toBe(true);
    }
  });

  it('does nothing when the credit line is already folded or absent', () => {
    expect(foldWrappedAttribution(attribution(48, false).root)).toBe(false);
    expect(foldWrappedAttribution(document.createElement('div'))).toBe(false);
  });

  it('folds at the first idle, unless the rider tapped the attribution before it', () => {
    const atIdle = (tap: boolean) => {
      const { root, el } = attribution(48);
      let idle = () => {};
      foldAttributionAtIdle({
        getContainer: () => root as unknown as HTMLElement,
        once: ((_: string, f: () => void) => (idle = f)) as never,
      });
      if (tap) el.click();
      idle();
      return el.classList.contains('maplibregl-compact-show');
    };
    expect(atIdle(false)).toBe(false);
    expect(atIdle(true)).toBe(true);
  });
});

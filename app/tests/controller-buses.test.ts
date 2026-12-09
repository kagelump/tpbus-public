import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { FleetView } from '../src/core/prediction/contract';
import { BusLayer } from '../src/backends/gl-js/bus-layer';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { NO_INTERACTIVITY } from './support/interactivity';

// The debug load readout builds real DOM and timers; these tests use a minimal fake page.
vi.mock('../src/ui/load-hud', () => ({ startLoadHud: () => ({ work() {}, stop() {} }) }));

function setup() {
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => {
    frames.set(++id, f);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (n: number) => frames.delete(n));
  // Between draws the layer sleeps on a timer while the map is still: a tick first runs whatever timers are due, then the frames.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('window', globalThis);
  const tick = (time: number) => {
    vi.runOnlyPendingTimers();
    const pending = [...frames];
    for (const [n, f] of pending) if (frames.delete(n)) f(time);
  };
  // Use the canvas path at a close zoom, with one moving bus and no report trail.
  const arc = vi.fn();
  const context = {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    arc,
    fill() {},
    stroke() {},
    measureText: () => ({ width: 40 }),
    strokeText() {},
    fillText() {},
  };
  const canvas = { style: {}, setAttribute() {}, remove() {}, getContext: () => context };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: () => canvas,
    body: { appendChild() {} },
  });
  vi.stubGlobal('document', document);
  const setData = vi.fn();
  const handlers = new Map<string, (() => void)[]>();
  const emit = (ev: string) => handlers.get(ev)?.forEach(f => f());
  let panX = 0;
  const map = {
    addSource() {},
    addLayer() {},
    on: (ev: string, f: () => void) => handlers.set(ev, [...(handlers.get(ev) ?? []), f]),
    getSource: () => ({ setData }),
    getZoom: () => 17,
    isMoving: () => false,
    getContainer: () => ({ insertBefore() {} }),
    getCanvas: () => ({ clientWidth: 200, clientHeight: 100, width: 200 }),
    project: ([lon]: [number, number]) => ({ x: (lon - 121) * 100 + panX, y: 50 }),
  } as unknown as MapLibreMap;
  const buses = new BusLayer(map);
  const bus = { displayLon: 121.5, displayLat: 25, fade: 1, liveAgeS: 3, vehicle: 'bus' };
  const draw = vi.fn(() => [bus]);
  const view = { frame: draw, dots: () => [], revision: 1, inBox: 1, setDelay() {}, dispose() {}, pin() {}, scopeMs: 0 };
  buses.attach(view as unknown as FleetView, () => 'route', true);
  const camera = { center: [121.5, 25] as [number, number], zoom: 17, pitch: 0, bearing: 0 };
  const controller = new SceneController(
    {
      buses,
      apply() {},
      setRouteMode() {},
      setMarchPaused() {},
      animateCamera() {},
      stopCamera() {},
    } as unknown as SceneMapHost,
    undefined,
    NO_INTERACTIVITY,
  );
  controller.hasPlace = true;
  controller.setRoutePadding({ top: 50, left: 24, right: 24 });
  /** The camera moves `dx` px to the right on screen, as a gesture applied in the map's frame does (no paint yet). */
  const pan = (dx: number) => {
    panX += dx;
    emit('move');
  };
  return { controller, buses, camera, document, bus, draw, arc, setData, tick, emit, pan, pendingFrames: () => frames.size };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('resumes the canvas with current positions after a full stop sheet closes', () => {
  const { controller, buses, camera, bus, draw, arc, setData, tick } = setup();
  tick(1000);
  expect(arc).toHaveBeenLastCalledWith(50, 50, expect.any(Number), 0, Math.PI * 2);
  controller.setRoutePadding(null); // a stop sheet: at full it covers the whole map
  controller.p = -1;
  controller.render();
  bus.displayLon = 121.75;
  buses.wake(); // GPS delivery continues while the sheet covers the map.
  tick(1016);
  expect(draw).toHaveBeenCalledTimes(1);

  controller.easeCameraFrom(camera, { ...camera, zoom: 18 });
  controller.exitStop();
  controller.showFreeMap(camera);
  expect(controller.isCameraMoving()).toBe(false);
  tick(1032);
  expect(arc).toHaveBeenLastCalledWith(75, 50, expect.any(Number), 0, Math.PI * 2);
  bus.displayLon = 122;
  buses.wake();
  tick(1600);
  expect(arc).toHaveBeenLastCalledWith(100, 50, expect.any(Number), 0, Math.PI * 2);
  expect(setData).not.toHaveBeenCalled(); // the map's bus sources start empty and the canvas never fills them
});

it('keeps the map and its buses drawn above a full portrait route sheet', () => {
  // The full route sheet leaves a band of map above it (routeFullPx). Marking it covered hid the native iOS map: the band went black.
  const { controller, buses, bus, draw, tick } = setup();
  const obscured = vi.spyOn(buses, 'setObscured');
  tick(1000);
  controller.p = -1;
  controller.render();
  expect(obscured).toHaveBeenLastCalledWith(false);
  bus.displayLon = 121.75;
  buses.wake();
  tick(1200);
  expect(draw).toHaveBeenCalledTimes(2);
});

it('sleeps on a timer between draws while the map is still, instead of taking every display frame', () => {
  const { draw, tick, pendingFrames } = setup();
  tick(1000);
  expect(draw).toHaveBeenCalledTimes(1);
  expect(pendingFrames()).toBe(0); // no display frame is held between draws
  expect(vi.getTimerCount()).toBe(1); // the next draw is a timer away
  tick(1016); // woken early: not due yet, so nothing is predicted and it sleeps again
  expect(draw).toHaveBeenCalledTimes(1);
  expect(pendingFrames()).toBe(0);
  tick(1100); // 12 Hz cadence reached
  expect(draw).toHaveBeenCalledTimes(2);
});

it('draws a camera move with the map paint that shows it, not a frame ahead of or behind it', () => {
  const { arc, draw, tick, emit, pan } = setup();
  tick(1000);
  expect(arc).toHaveBeenLastCalledWith(50, 50, expect.any(Number), 0, Math.PI * 2);
  arc.mockClear();
  pan(10);
  tick(1016); // the layer's frame runs before the map paints the new camera: it leaves the dots to that paint
  expect(arc).not.toHaveBeenCalled();
  emit('render');
  expect(arc).toHaveBeenCalledTimes(1);
  expect(arc).toHaveBeenLastCalledWith(60, 50, expect.any(Number), 0, Math.PI * 2);
  expect(draw).toHaveBeenCalledTimes(1); // from the buses already predicted
  emit('render'); // a paint without a camera move (a fade, a tile) draws nothing
  expect(arc).toHaveBeenCalledTimes(1);
  pan(10);
  tick(1100); // a prediction is due, but the map has yet to paint the camera: drawn with that paint
  expect(draw).toHaveBeenCalledTimes(2);
  expect(arc).toHaveBeenCalledTimes(1);
  emit('render');
  expect(arc).toHaveBeenLastCalledWith(70, 50, expect.any(Number), 0, Math.PI * 2);
  tick(1200); // the camera is still: the prediction cadence draws as before
  expect(arc).toHaveBeenCalledTimes(3);
});

it('resumes after a hidden exit, and keeps drawing beside the full landscape route sheet', () => {
  const { controller, camera, document, draw, tick } = setup();
  controller.p = -1;
  controller.render();
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  controller.showFreeMap(camera);
  tick(1000);
  expect(draw).not.toHaveBeenCalled();

  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  tick(1200);
  expect(draw).toHaveBeenCalledTimes(1);
  controller.hasPlace = true;
  controller.p = -1;
  controller.setRoutePadding({ top: 50, left: 24, right: 250, bottomBase: 24 });
  controller.render();
  tick(1400);
  expect(draw).toHaveBeenCalledTimes(2);
});

it('draws only the buses going the shown direction, plus the focused one from the other', () => {
  const { buses, document, tick } = setup();
  const xs: number[] = [];
  const context = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate: (x: number) => xs.push(x),
    rotate() {},
    fillRect() {},
    strokeRect() {},
    scale() {},
  };
  Object.assign(document, { createElement: () => ({ style: {}, setAttribute() {}, remove() {}, getContext: () => context }) });
  const bus = (vehicle: string, pattern: string, displayLon: number) => ({
    vehicle,
    pattern,
    displayLon,
    displayLat: 25,
    displayHeading: 0,
    fade: 1,
    liveAgeS: 3,
  });
  const view = {
    frame: () => [bus('ours', 'r:0', 121.1), bus('turning', 'r:1', 121.2), bus('away', 'r:1', 121.3)],
    dots: () => [],
    revision: 1,
    inBox: 3,
    setDelay() {},
    dispose() {},
    scopeMs: 0,
  };
  Object.assign((buses as unknown as { map: object }).map, { getBearing: () => 0, off() {} });
  buses.attach(
    view as unknown as FleetView,
    () => 'route',
    false,
    () => ['#123456'],
    true,
  );
  const drawn = (time: number) => {
    xs.length = 0;
    buses.wake();
    tick(time);
    return xs.map(Math.round);
  };
  buses.showDirection('r:0' as never);
  expect(drawn(2000)).toEqual([10]);
  buses.focusVehicle('turning' as never);
  expect(drawn(3000)).toEqual([10, 20]);
  buses.focusVehicle();
  buses.showDirection('r:1' as never);
  expect(drawn(4000)).toEqual([20, 30]);
});

it("draws the open stop's side and buses with no side, plus a focused bus from another side (the fleet channel's rule)", () => {
  const { buses, draw, arc, tick } = setup();
  const at = (vehicle: string, locationId: string, displayLon: number) => ({
    vehicle,
    locationId,
    displayLon,
    displayLat: 25,
    fade: 1,
    liveAgeS: 3,
  });
  draw.mockReturnValue([at('here', 'S1', 121.1), at('there', 'S2', 121.2), at('free', '', 121.3)] as never);
  const drawn = (time: number) => {
    arc.mockClear();
    buses.wake();
    tick(time);
    return arc.mock.calls.map(c => Math.round(c[0] as number));
  };
  buses.setSelected('S1', 0);
  expect(drawn(2000)).toEqual([10, 30]);
  // Before the web map took the fleet channel's rule it dropped this one too, as it dropped every bus on another side.
  buses.focusVehicle('there' as never);
  expect(drawn(3000)).toEqual([10, 20, 30]);
  buses.setSelected(null, 0);
  buses.focusVehicle();
  expect(drawn(4000)).toEqual([10, 20, 30]);
});

it('keeps a route view bus that does not show (the earlier leg) for displayPosition, and draws nothing for it', () => {
  const { buses, draw, arc, tick } = setup();
  draw.mockReturnValue([
    { vehicle: 'turning', pattern: 'r:1', locationId: '', displayLon: 121.2, displayLat: 25, fade: 1, liveAgeS: 3 },
  ] as never);
  buses.showDirection('r:0' as never);
  arc.mockClear();
  tick(2000);
  expect(arc).not.toHaveBeenCalled();
  expect(buses.displayPosition('turning' as never)).toMatchObject({ lon: 121.2, lat: 25 });
});

it('keeps the ride loop going while every bus is hidden, and draws the ridden bus on another side', () => {
  const { buses, draw, arc, tick } = setup();
  Object.assign((buses as unknown as { map: object }).map, { getPitch: () => 0, getBearing: () => 0 });
  (buses as unknown as { view: { inBox: number } }).view.inBox = 0; // no retry timer: only the ride keeps the loop going
  const at = (vehicle: string, locationId: string, displayLon: number) => ({
    vehicle,
    locationId,
    displayLon,
    displayLat: 25,
    fade: 1,
    liveAgeS: 3,
  });
  buses.setSelected('S1', 0);
  draw.mockReturnValue([at('other', 'S2', 121.2)] as never);
  buses.setRide('ridden' as never);
  tick(2000);
  tick(3000);
  tick(4000);
  expect(draw).toHaveBeenCalledTimes(3);
  expect(arc).not.toHaveBeenCalled();
  draw.mockReturnValue([at('other', 'S2', 121.2), at('ridden', 'S2', 121.3)] as never);
  tick(5000);
  expect(arc.mock.calls.map(c => Math.round(c[0] as number))).toEqual([30]);
});

it('a direction hides the other buses and their trails on the dot map too', () => {
  const { buses, arc, tick } = setup();
  const dots = vi.fn(() => []);
  const view = {
    frame: () => [
      { vehicle: 'ours', pattern: 'r:0', locationId: '', displayLon: 121.1, displayLat: 25, fade: 1, liveAgeS: 3 },
      { vehicle: 'away', pattern: 'r:1', locationId: '', displayLon: 121.2, displayLat: 25, fade: 1, liveAgeS: 3 },
    ],
    dots,
    revision: 1,
    inBox: 2,
    setDelay() {},
    dispose() {},
    scopeMs: 0,
  };
  buses.attach(view as unknown as FleetView, () => 'route', true);
  buses.showDirection('r:0' as never);
  arc.mockClear();
  tick(2000);
  expect(arc.mock.calls.map(c => Math.round(c[0] as number))).toEqual([10]);
  expect(dots.mock.calls).toEqual([['ours']]);
});

it("answers displayPosition for the stop view's shown buses only", () => {
  const { buses, draw, tick } = setup();
  draw.mockReturnValue([
    { vehicle: 'here', locationId: 'S1', displayLon: 121.1, displayLat: 25, fade: 1, liveAgeS: 3 },
    { vehicle: 'there', locationId: 'S2', displayLon: 121.2, displayLat: 25, fade: 1, liveAgeS: 3 },
  ] as never);
  buses.setSelected('S1', 0);
  tick(2000);
  expect(buses.displayPosition('here' as never)).toMatchObject({ lon: 121.1 });
  expect(buses.displayPosition('there' as never)).toBeNull();
});

it('draws buses past the selected stop first, smaller and fainter, and the next bus on top at full size', () => {
  const { buses, document, tick } = setup();
  const drawn: { x: number; scale: number; alpha: number }[] = [];
  let current = { x: 0, scale: 1, alpha: 1 };
  const context = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    rotate() {},
    strokeRect() {},
    translate: (x: number) => {
      current = { x: Math.round(x), scale: 1, alpha: 1 };
    },
    scale: (s: number) => {
      current.scale = s;
    },
    set globalAlpha(a: number) {
      current.alpha = a;
    },
    fillRect() {
      if (drawn.at(-1) !== current) drawn.push(current);
    },
  };
  Object.assign(document, { createElement: () => ({ style: {}, setAttribute() {}, remove() {}, getContext: () => context }) });
  const bus = (vehicle: string, displayS: number | null, displayLon: number) => ({
    vehicle,
    pattern: 'r:0',
    displayS,
    displayLon,
    displayLat: 25,
    displayHeading: 0,
    fade: 1,
    liveAgeS: 3,
  });
  const view = {
    frame: () => [bus('next', 900, 121.1), bus('coming', 200, 121.2), bus('gone', 1500, 121.3), bus('unmatched', null, 121.4)],
    dots: () => [],
    revision: 1,
    inBox: 4,
    setDelay() {},
    dispose() {},
    scopeMs: 0,
  };
  Object.assign((buses as unknown as { map: object }).map, { getBearing: () => 0, off() {} });
  buses.attach(
    view as unknown as FleetView,
    () => 'route',
    false,
    () => ['#123456'],
    true,
  );
  buses.showDirection('r:0' as never, 1000);
  buses.focusVehicle('next' as never);
  tick(2000);
  expect(drawn.map(d => d.x)).toEqual([30, 20, 40, 10]);
  const [gone, coming, unmatched, next] = drawn;
  expect(gone!.scale).toBeLessThan(coming!.scale);
  expect(gone!.alpha).toBeLessThan(coming!.alpha);
  expect(unmatched).toMatchObject({ scale: coming!.scale, alpha: coming!.alpha });
  expect(next).toMatchObject({ scale: 1, alpha: 1 });

  drawn.length = 0;
  buses.showDirection('r:0' as never); // no stop selected: nothing counts as passed
  buses.wake();
  tick(3000);
  expect(drawn.slice(0, 3).map(d => d.alpha)).toEqual([coming!.alpha, coming!.alpha, coming!.alpha]);
});

it('redraws the stops still to come over the approach path, places the chip where told, and reports when the labels are out of date', () => {
  const { buses, document, tick } = setup();
  const calls: string[] = [],
    arcs: number[] = [],
    texts: { x: number; y: number }[] = [];
  let zoom = 14;
  const context = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    rotate() {},
    translate() {},
    scale() {},
    beginPath() {},
    roundRect() {},
    fill() {},
    strokeRect() {},
    stroke: () => calls.push('stroke'),
    fillRect: () => calls.push('bus'),
    arc: (x: number) => {
      arcs.push(Math.round(x));
      calls.push('mark');
    },
    measureText: () => ({ width: 50 }),
    fillText: (_: string, x: number, y: number) => texts.push({ x, y }),
  };
  Object.assign(document, { createElement: () => ({ style: {}, setAttribute() {}, remove() {}, getContext: () => context }) });
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo() {}
      lineTo() {}
      addPath() {}
    },
  );
  const map = (buses as unknown as { map: Record<string, unknown> }).map;
  Object.assign(map, {
    getBearing: () => 0,
    off() {},
    getZoom: () => zoom,
    getCenter: () => ({ lng: 121, lat: 25 }),
    getPitch: () => 0,
    getPadding: () => ({}),
  });
  let lon = 121.1;
  const view = {
    frame: () => [
      { vehicle: 'next', pattern: 'r:0', displayS: 100, displayLon: lon, displayLat: 25, displayHeading: 0, fade: 1, liveAgeS: 3 },
    ],
    dots: () => [],
    revision: 1,
    inBox: 1,
    setDelay() {},
    dispose() {},
    scopeMs: 0,
  };
  let chipX = 200;
  const layout = vi.fn(() => ({ x0: chipX, y0: 60, x1: chipX + 64, y1: 82 })),
    stale = vi.fn();
  buses.focusLayout = layout;
  buses.onObstaclesStale = stale;
  buses.attach(
    view as unknown as FleetView,
    () => 'route',
    false,
    () => null,
    true,
  );
  const shape = {
    segmentStart: () => 0,
    lineBetween: () => [
      [121, 25],
      [121.4, 25],
    ],
  };
  const marks = [50, 500, 900].map((s, i) => ({ s, lon: 121.1 + i / 10, lat: 25 }));
  buses.focusVehicle('next' as never, { shape: shape as never, stopS: 900, marks }, '2 stops');
  tick(2000);
  expect(arcs).toEqual([20, 20]); // only the stop between the bus and the selected one (a ring and its centre)
  expect(calls.indexOf('mark')).toBeGreaterThan(calls.indexOf('stroke'));
  expect(calls.lastIndexOf('mark')).toBeLessThan(calls.indexOf('bus'));
  expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ lngLat: [121.1, 25] }), { w: 64, h: 22 });
  expect(texts.at(-1)).toEqual({ x: 232, y: 71.5 });

  expect(stale).toHaveBeenCalledTimes(1);
  const { rects, segs } = buses.labelObstacles();
  expect(rects).toHaveLength(1);
  expect(segs.length).toBeGreaterThan(0);
  buses.wake();
  tick(3000);
  expect(stale).toHaveBeenCalledTimes(1);
  lon = 121.9;
  chipX = 300; // well outside the area the labels left free
  buses.wake();
  tick(4000);
  buses.wake();
  tick(5000);
  expect(stale).toHaveBeenCalledTimes(2);

  zoom = 11.5;
  arcs.length = 0;
  buses.wake();
  tick(6000);
  expect(arcs).toEqual([]);
  buses.detach();
  expect(layout).toHaveBeenLastCalledWith(null, null);
});

import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { VehicleKey } from '../src/core/prediction/types';
import type { MotionPath, RenderProfile, VehicleTrack } from '../src/renderer-api';
import type { FleetTrack } from '../src/core/fleet-motion';
import { BusLayer } from '../src/backends/gl-js/bus-layer';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { NO_INTERACTIVITY } from './support/interactivity';

// The debug load readout builds real DOM and timers; these tests use a minimal fake page.
vi.mock('../src/ui/load-hud', () => ({ startLoadHud: () => ({ work() {}, stop() {} }) }));

const NOW = 1_800_000_000_000;
const PROFILE: RenderProfile = { power: 'normal', visibility: 'visible', detail: 'simplified', motion: 'standard' };

/** A bus at `lon` (on the fake map, x = (lon - 121) * 100), as the GL renderer commits it: a point track, valid for a while. */
function at(id: string, lon: number, extra: Partial<VehicleTrack> = {}): FleetTrack {
  return {
    track: {
      id: `tpe:${id}` as VehicleKey,
      role: 'context',
      label: '307',
      colorHex: '#26598f',
      feedId: 'tpe',
      validUntilEpochMs: NOW + 3_600_000,
      correction: 'snap',
      pointPosition: { coordinate: [lon, 25], headingDeg: 0 },
      ...extra,
    } as VehicleTrack,
    path: null,
  };
}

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
  // The tracks' clock runs with the frames' (ms since the test began), so fades and glides advance as on a device.
  let clock = 0;
  const tick = (time: number) => {
    clock = time;
    vi.runOnlyPendingTimers();
    const pending = [...frames];
    for (const [n, f] of pending) if (frames.delete(n)) f(time);
  };
  // Use the canvas path at a close zoom.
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
    getBearing: () => 0,
    getPitch: () => 0,
    isMoving: () => false,
    getContainer: () => ({ insertBefore() {} }),
    getCanvas: () => ({ clientWidth: 200, clientHeight: 100, width: 200 }),
    project: ([lon]: [number, number]) => ({ x: (lon - 121) * 100 + panX, y: 50 }),
  } as unknown as MapLibreMap;
  const buses = new BusLayer(map);
  buses.now = () => NOW + clock;
  buses.setProfile(PROFILE);
  buses.setFleet([at('bus', 121.5)]);
  // Each step of the fleet: one per prediction the layer draws from (a camera move redraws the last step instead).
  const step = vi.spyOn((buses as unknown as { motion: { step: (now: number) => unknown } }).motion, 'step');
  /** The camera moves `dx` px to the right on screen, as a gesture applied in the map's frame does (no paint yet). */
  const pan = (dx: number) => {
    panX += dx;
    emit('move');
  };
  const xs = () => arc.mock.calls.map(c => Math.round(c[0] as number));
  return { buses, map, document, step, arc, xs, setData, tick, emit, pan, pendingFrames: () => frames.size };
}

/** Replace the canvas with one that records each rectangle (a route view or ride bus): where, how large, and how opaque. */
function recordRectangles(document: object) {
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
    beginPath() {},
    roundRect() {},
    fill() {},
    stroke() {},
    measureText: () => ({ width: 50 }),
    fillText() {},
  };
  Object.assign(document, { createElement: () => ({ style: {}, setAttribute() {}, remove() {}, getContext: () => context }) });
  return drawn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('draws the committed tracks, resumes with current positions once the map is uncovered, and never fills the bus sources', () => {
  const { buses, step, arc, setData, tick } = setup();
  tick(1000);
  expect(arc).toHaveBeenLastCalledWith(50, 50, expect.any(Number), 0, Math.PI * 2);
  buses.setProfile({ ...PROFILE, visibility: 'obscured' }); // a full sheet covers the map
  buses.setFleet([at('bus', 121.75)]); // pushes continue while it does
  tick(1016);
  expect(step).toHaveBeenCalledTimes(1);

  buses.setProfile(PROFILE);
  tick(1032);
  expect(arc).toHaveBeenLastCalledWith(75, 50, expect.any(Number), 0, Math.PI * 2);
  buses.setFleet([at('bus', 122)]);
  tick(1600);
  expect(arc).toHaveBeenLastCalledWith(100, 50, expect.any(Number), 0, Math.PI * 2);
  expect(setData).not.toHaveBeenCalled(); // the map's bus sources start empty and the canvas never fills them
});

it('keeps the map and its buses drawn above a full portrait route sheet', () => {
  // The full route sheet leaves a band of map above it (routeFullPx). Marking it covered hid the native iOS map: the band went black.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const fleet = { setObscured: vi.fn() };
  const controller = new SceneController(
    { buses: fleet, apply() {}, setRouteMode() {}, setMarchPaused() {}, animateCamera() {}, stopCamera() {} } as unknown as SceneMapHost,
    undefined,
    NO_INTERACTIVITY,
  );
  controller.hasPlace = true;
  controller.setRoutePadding({ top: 50, left: 24, right: 24 });
  controller.p = -1;
  controller.render();
  expect(fleet.setObscured).toHaveBeenLastCalledWith(false);
  controller.setRoutePadding(null); // a stop sheet: at full it covers the whole map
  controller.render();
  expect(fleet.setObscured).toHaveBeenLastCalledWith(true);
});

it('sleeps on a timer between draws while the map is still, instead of taking every display frame', () => {
  const { step, tick, pendingFrames } = setup();
  tick(1000);
  expect(step).toHaveBeenCalledTimes(1);
  expect(pendingFrames()).toBe(0); // no display frame is held between draws
  expect(vi.getTimerCount()).toBe(1); // the next draw is a timer away
  tick(1016); // woken early: not due yet, so nothing is stepped and it sleeps again
  expect(step).toHaveBeenCalledTimes(1);
  expect(pendingFrames()).toBe(0);
  tick(1100); // 12 Hz cadence reached
  expect(step).toHaveBeenCalledTimes(2);
});

it('draws a camera move with the map paint that shows it, not a frame ahead of or behind it', () => {
  const { arc, step, tick, emit, pan } = setup();
  tick(1000);
  expect(arc).toHaveBeenLastCalledWith(50, 50, expect.any(Number), 0, Math.PI * 2);
  arc.mockClear();
  pan(10);
  tick(1016); // the layer's frame runs before the map paints the new camera: it leaves the dots to that paint
  expect(arc).not.toHaveBeenCalled();
  emit('render');
  expect(arc).toHaveBeenCalledTimes(1);
  expect(arc).toHaveBeenLastCalledWith(60, 50, expect.any(Number), 0, Math.PI * 2);
  expect(step).toHaveBeenCalledTimes(1); // from the buses already stepped
  emit('render'); // a paint without a camera move (a fade, a tile) draws nothing
  expect(arc).toHaveBeenCalledTimes(1);
  pan(10);
  tick(1100); // a step is due, but the map has yet to paint the camera: drawn with that paint
  expect(step).toHaveBeenCalledTimes(2);
  expect(arc).toHaveBeenCalledTimes(1);
  emit('render');
  expect(arc).toHaveBeenLastCalledWith(70, 50, expect.any(Number), 0, Math.PI * 2);
  tick(1200); // the camera is still: the step cadence draws as before
  expect(arc).toHaveBeenCalledTimes(3);
});

it('resumes after the page was hidden', () => {
  const { document, step, tick } = setup();
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  tick(1000);
  expect(step).not.toHaveBeenCalled();
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  tick(1200);
  expect(step).toHaveBeenCalledTimes(1);
});

it('fades a bus left out of a push where it was, then stops drawing it and the loop', () => {
  const { buses, xs, arc, tick, pendingFrames } = setup();
  buses.setFleet([at('a', 121.1), at('b', 121.2)]);
  tick(1000);
  tick(1700); // both faded in
  arc.mockClear();
  buses.setFleet([at('a', 121.1)]);
  tick(1800);
  expect(xs()).toEqual([10, 20]); // b fades out where it was
  for (let t = 1900; t <= 2600; t += 100) tick(t);
  arc.mockClear();
  tick(2700);
  expect(xs()).toEqual([10]);
  buses.setFleet([]);
  for (let t = 2800; t <= 3600; t += 100) tick(t);
  expect(vi.getTimerCount() + pendingFrames()).toBe(0); // nothing left: the next push wakes it
});

it("draws the stop view's muted buses first and faint, under the ones that head for the stop", () => {
  const { buses, xs, arc, tick } = setup();
  buses.setFleet([at('here', 121.1), at('there', 121.2, { muted: true }), at('free', 121.3)]);
  arc.mockClear();
  tick(2000);
  expect(xs()).toEqual([20, 30, 10]); // muted first, then the rest in id order
});

it("draws each track's report trail as dots, the newest larger", () => {
  const { buses, arc, tick } = setup();
  const reports = [
    { coordinate: [121.05, 25] as const, atEpochMs: NOW - 30_000 },
    { coordinate: [121.08, 25] as const, atEpochMs: NOW - 10_000 },
  ];
  buses.setFleet([at('bus', 121.1, { reports })]);
  // The trail's line needs a few more canvas calls than the dots.
  const canvas = (globalThis.document as unknown as { createElement(): { getContext(): object } }).createElement().getContext();
  Object.assign(canvas, { createLinearGradient: () => ({ addColorStop() {} }), setLineDash() {}, moveTo() {}, lineTo() {} });
  arc.mockClear();
  tick(2000);
  expect(arc.mock.calls.map(c => [Math.round(c[0] as number), c[2]])).toEqual([
    [5, 2],
    [8, 3.2],
    [10, expect.any(Number)],
  ]);
});

it("draws the route view's passed buses first, smaller and fainter, and the focused bus on top at full size", () => {
  const { buses, document, tick } = setup();
  const drawn = recordRectangles(document);
  buses.setContext(true, null);
  buses.setFleet([
    at('next', 121.1, { role: 'focused' }),
    at('coming', 121.2, { role: 'relevant' }),
    at('gone', 121.3, { role: 'relevant', passed: true }),
    at('unmatched', 121.4, { role: 'context' }),
  ]);
  tick(2000);
  tick(2700); // faded in
  drawn.length = 0;
  tick(2800);
  expect(drawn.map(d => d.x)).toEqual([30, 20, 40, 10]);
  const [gone, coming, unmatched, next] = drawn;
  expect(gone!.scale).toBeLessThan(coming!.scale);
  expect(gone!.alpha).toBeLessThan(coming!.alpha);
  expect(unmatched).toMatchObject({ scale: coming!.scale, alpha: coming!.alpha });
  expect(next).toMatchObject({ scale: 1, alpha: 1 });
});

it('keeps the ride loop going while no bus is drawn, and draws the ridden bus once it is back', () => {
  const { buses, document, tick, pendingFrames } = setup();
  const drawn = recordRectangles(document);
  buses.setFleet([]);
  buses.setFollowing(true);
  tick(2000);
  tick(3000);
  expect(vi.getTimerCount() + pendingFrames()).toBeGreaterThan(0); // the ride keeps looking for its bus
  buses.setFleet([at('ridden', 121.3, { role: 'focused' })]);
  tick(4000);
  tick(5000);
  expect(drawn.length).toBe(0); // pitched ride buses are 3D, off the rectangle path
  expect((buses as unknown as { rideVehicle: string | null }).rideVehicle).toBe('tpe:ridden');
});

it("draws the next bus's road to its first stop ahead, places the chip where told, and reports when the labels are out of date", () => {
  const { buses, document, tick } = setup();
  const strokes: number[] = [],
    texts: { x: number; y: number }[] = [];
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
    fillRect() {},
    stroke: (p?: { pts: number[] }) => {
      if (p) strokes.push(...p.pts);
    },
    measureText: () => ({ width: 50 }),
    fillText: (_: string, x: number, y: number) => texts.push({ x, y }),
  };
  Object.assign(document, { createElement: () => ({ style: {}, setAttribute() {}, remove() {}, getContext: () => context }) });
  vi.stubGlobal(
    'Path2D',
    class {
      pts: number[] = [];
      moveTo(x: number) {
        this.pts.push(Math.round(x));
      }
      lineTo(x: number) {
        this.pts.push(Math.round(x));
      }
    },
  );
  const map = (buses as unknown as { map: Record<string, unknown> }).map;
  Object.assign(map, {
    off() {},
    getZoom: () => 14,
    getCenter: () => ({ lng: 121, lat: 25 }),
    getPadding: () => ({}),
  });
  const path: MotionPath = {
    ref: { generation: 1, id: 'tpe:R1:0~0' },
    points: [
      [121, 25],
      [121.2, 25],
      [121.4, 25],
    ],
    cumulativeMetres: [0, 20_000, 40_000],
  };
  const next = (metres: number): FleetTrack => ({
    track: {
      id: 'tpe:next' as VehicleKey,
      role: 'focused',
      label: '307',
      colorHex: '#26598f',
      feedId: 'tpe',
      validUntilEpochMs: NOW + 3_600_000,
      correction: 'snap',
      pathRef: path.ref,
      knots: [{ atEpochMs: NOW, distanceMetres: metres, speedMetresPerSecond: 0 }],
      approachToMetres: 30_000,
      chipText: '2 stops',
    },
    path,
  });
  let chipX = 200;
  const layout = vi.fn(() => ({ x0: chipX, y0: 60, x1: chipX + 64, y1: 82 })),
    stale = vi.fn();
  buses.focusLayout = layout;
  buses.onObstaclesStale = stale;
  buses.setContext(true, [
    [121.3, 25],
    [121.4, 25],
  ]);
  buses.setFleet([next(10_000)]);
  tick(2000);
  tick(2700); // faded in
  strokes.length = 0;
  tick(2800);
  // From the bus (x 10) through the path's vertex (20) to 7.5 px short of the first stop ahead (30), drawn twice: casing, then colour.
  expect(strokes).toEqual([10, 20, 23, 10, 20, 23]);
  expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ lngLat: [121.1, 25] }), { w: 64, h: 22 });
  expect(texts.at(-1)).toEqual({ x: 232, y: 71.5 });

  expect(stale).toHaveBeenCalledTimes(1);
  const { rects, segs } = buses.labelObstacles();
  expect(rects).toHaveLength(1);
  expect(segs.map(s => [Math.round(s.x0), Math.round(s.x1)])).toEqual([
    [10, 20],
    [20, 30],
    [30, 30],
    [30, 40],
  ]); // the bus's own road, then the map's next-bus line on to the selected stop
  tick(3000);
  expect(stale).toHaveBeenCalledTimes(1);
  chipX = 300; // well outside the area the labels left free
  buses.setFleet([next(12_000)]);
  tick(4000);
  tick(5000);
  expect(stale).toHaveBeenCalledTimes(2);

  buses.setFleet([]);
  tick(7000);
  expect(layout).toHaveBeenLastCalledWith(null, null);
});

// @vitest-environment happy-dom
// features/follow (step 2.4b): the follow-a-bus view's controller and the ride search panel, driven through their Deps on a real DOM: the
// FAB's bus from the route view's highlight, start and its chrome, the FAB's tap cycle, a gesture pausing the ride, the ride step's one fit
// per leg (every backend since step 3.6d), suspend on leaving the route and resume on the same bus, the
// band under the banner, and search while riding. The camera director is a real one (step 3.5e): it holds the rider's sticky zoom, and
// its port records the ride's gesture policy, the ride end's restore fit and the route motion a start ends.
import { beforeEach, describe, expect, it } from 'vitest';
import { FollowController, RIDE_HIDDEN_LAYERS, RIDE_WATCH_MARGINS, type FollowDeps } from '../src/features/follow/controller';
import { RideSearchPanel } from '../src/features/follow/search-panel';
import { NO_SUSPEND, suspendOnRouteMount } from '../src/features/follow/model';
import { RIDE, rideZoomOffset } from '../src/core/ride';
import { CameraDirector, NO_STICKY, type CameraHostPort, type CameraMove } from '../src/presentation/camera-director';
import { rideProfile } from '../src/core/ride-power';
import { SETTLE_MS } from '../src/presentation/app-camera';
import type { Camera } from '../src/core/scene';
import type { CameraSnapshot, Detent, RouteFrame } from '../src/core/navigation';
import type { DrawnBus, NextBusResult } from '../src/core/prediction/contract';
import type { VehicleKey } from '../src/core/prediction/types';
import type { StaticIndex } from '../src/core/types';

const BUS_A = 'tpe:A' as VehicleKey,
  BUS_B = 'tpe:B' as VehicleKey;
const CAM: Camera = { center: [121.5, 25.04], zoom: 15, pitch: 0, bearing: 0 };
const ROUTE_CAMERA: CameraSnapshot = { center: [121.51, 25.05], zoom: 14, pitch: 0, bearing: 0 };
// One route, no stops: enough for buildRouteDetail (the ride's stop names come out empty).
const INDEX = {
  routes: { 'tpe:R1': { name: '1' } },
  locations: {},
  sequences: {},
  visitsByLocation: {},
} as unknown as StaticIndex;
const routeFrame = (over: Partial<RouteFrame> = {}): RouteFrame =>
  ({
    kind: 'route',
    routeId: 'tpe:R1',
    direction: 0,
    selectedOccurrence: 2,
    camera: ROUTE_CAMERA,
    follow: 'auto',
    detent: 'half',
    listScrollTop: 0,
    ...over,
  }) as RouteFrame;
const bus = (over: Partial<DrawnBus> = {}): DrawnBus =>
  ({
    vehicle: BUS_A,
    quality: 'interpolated',
    displayS: 120,
    displayLon: 121.5,
    displayLat: 25.04,
    displayHeading: 90,
    fade: 1,
    liveAgeS: 2,
    hideAfterS: 120,
    ...over,
  }) as unknown as DrawnBus;
const next = (vehicle: VehicleKey): NextBusResult =>
  ({ next: { vehicle, reason: 'approaching', stopsAway: 2, distanceM: 600 }, candidates: [] }) as unknown as NextBusResult;

function page() {
  document.body.className = '';
  document.body.innerHTML = `
    <div id="map"></div><div id="sheet"></div><div id="fabs"></div>
    <button id="ride-fab" hidden></button><button id="ride-search" hidden></button>
    <div id="ride-banner" hidden><div id="ride-title"></div><div id="ride-sub" hidden></div></div>
    <input id="q"><div id="results"></div>`;
}

/** The route screen around the controller: the frame, the map, the ride camera, the scene controller and a log of what was asked. */
function harness(o: { next?: VehicleKey | null } = {}) {
  const w = {
    mounted: 'route' as string,
    frame: routeFrame() as RouteFrame | null,
    next: (o.next === undefined ? BUS_A : o.next) as VehicleKey | null,
    drawn: new Set<VehicleKey>([BUS_A]),
    gesture: false,
    inBand: true as boolean | undefined,
    searchActive: false,
    lowPower: false,
    calls: [] as string[],
    announced: [] as string[],
    journey: [] as unknown[],
    moves: [] as CameraMove[],
    settled: [] as number[],
    fits: [] as { points: readonly (readonly [number, number])[]; opts: Record<string, unknown>; end?: (c: Camera) => void }[],
    focus: [] as [VehicleKey | undefined, string][],
    hidden: [] as [string[], boolean][],
    stopEvents: [] as boolean[],
    signals: [] as string[],
    index: INDEX as typeof INDEX | null,
    /** The camera the map shows. */
    camera: CAM,
    /** The camera when the last gesture began. */
    gestureFrom: null as Camera | null,
  };
  const port: CameraHostPort = {
    moveCamera: m => (w.moves.push(m), Promise.resolve('completed')),
    stopCamera: scope => void w.calls.push(`stop ${scope}`),
    setInteractive: () => {},
    setRideGestures: on => void w.calls.push(`rideGestures ${on}`),
  };
  const camera = new CameraDirector({ port: () => port });
  const buses = {
    onRideFrame: null as ((b: DrawnBus | null) => DrawnBus | null | void) | null,
    setRide: (v: VehicleKey | null) => w.calls.push(`setRide ${v}`),
    setRideProfile: (p: { lowPower: boolean }) => w.calls.push(`profile ${p.lowPower}`),
    kick: () => w.calls.push('kick'),
    showDirection: () => {},
    focusVehicle: (v: VehicleKey | undefined, _a: unknown, label = '') => w.focus.push([v, label]),
    displayPosition: (v: VehicleKey) => (w.drawn.has(v) ? { lon: 121.5, lat: 25.04 } : null),
  };
  const adapter = {
    buses,
    signals: {
      setRide: (on: boolean) => w.signals.push(`ride ${on}`),
      setRideProgress: (s: number) => w.signals.push(`at ${s}`),
    },
    appCamera: { settleMs: 120 },
    camera: () => w.camera,
    hideLayers: (ids: string[], on: boolean) => w.hidden.push([ids, on]),
    isRouteGestureActive: () => w.gesture,
    stopRouteGesture: () => w.calls.push('stopRouteGesture'),
    routePillLids: () => [],
  };
  const rideCamera = {
    rideBusInBand: () => w.inBand,
    gestureFrom: () => w.gestureFrom,
    fitRide: (points: readonly (readonly [number, number])[], opts: Record<string, unknown>, end?: (c: Camera) => void) => {
      w.fits.push({ points, opts, end });
      return `fit-${w.fits.length}`;
    },
  };
  const ctl = {
    p: 0,
    reduced: false,
    routePadTop: 64,
    ride: null as { top: () => number } | null,
    settle: (target: number) => w.settled.push(target),
    showRideCamera: () => w.calls.push('showRideCamera'),
    adoptCamera: () => w.calls.push('adoptCamera'),
  };
  const deps = {
    router: {
      get mounted() {
        return w.mounted;
      },
    },
    frame: () => w.frame,
    ctl,
    camera,
    adapter,
    rideCamera,
    mapIntent: { writeJourney: (j: unknown) => w.journey.push(j) },
    fleet: {
      ready: true,
      wantStopEvents: (_city: unknown, on: boolean) => w.stopEvents.push(on),
      shapeFor: () => null,
    },
    settings: { get: () => ({ lowPowerRide: w.lowPower }) },
    routeMap: { ROUTE_FIT_DURATION_MS: 450, routeDirectionColour: () => '#00f' },
    layoutModel: { sheet: { peekPx: 120, sheetPx: 400 } },
    coarsePointer: true,
    recenterMinMapPx: 220,
    catIndex: () => w.index,
    uiLang: () => 'en',
    announce: (text: string) => w.announced.push(text),
    currentNextBus: () => (w.next ? next(w.next) : null),
    interruptRouteEase: () => w.calls.push('interruptRouteEase'),
    updateRouteCaption: () => {},
    updateRouteRecenter: () => w.calls.push('recenter'),
    cameraSnapshot: (c: Camera) => ({ ...c }) as CameraSnapshot,
    detentOf: (p: number): Detent => (p > 0.72 ? 'peek' : p < -0.5 ? 'full' : 'half'),
    progressOf: (d: Detent) => (d === 'peek' ? 1 : d === 'full' ? -1 : 0),
    journeyBottomPx: () => 0,
    routeSideSheetLeft: () => 0,
    rideSearchActive: () => w.searchActive,
    closeRideSearch: (back: boolean) => w.calls.push(`closeRideSearch ${back}`),
  } as unknown as FollowDeps;
  return { w, ctl, buses, adapter, camera, follow: new FollowController(deps) };
}

beforeEach(page);

describe('FollowController: the FAB and the route view highlight', () => {
  it('offers the route view next bus to follow, and labels it', () => {
    const { w, follow } = harness();
    follow.highlight();
    expect(follow.fabVehicle).toBe(BUS_A);
    expect(w.calls).toContain('recenter');
    expect(w.focus.at(-1)?.[0]).toBe(BUS_A);
    expect(w.focus.at(-1)?.[1]).not.toBe(''); // how far off the next bus is
    follow.placeFab(200, false, false);
    const b = document.getElementById('ride-fab')!;
    expect(b.hidden).toBe(false);
    expect(b.textContent).toBe('Follow this bus');
    expect(b.hasAttribute('aria-label')).toBe(false); // the name is text in the button: Android's WebView drops a pressed toggle's aria-label (#449)
    expect(b.getAttribute('aria-pressed')).toBe('false');
  });

  it('wants no stop events and offers nothing off the route screen', () => {
    const { w, follow } = harness();
    w.mounted = 'stop';
    follow.highlight();
    expect(w.stopEvents).toEqual([false]);
    expect(follow.fabVehicle).toBeUndefined();
    follow.placeFab(200, false, false);
    expect(document.getElementById('ride-fab')!.hidden).toBe(true);
  });

  it('the same bus again does not touch the recenter button', () => {
    const { w, follow } = harness();
    follow.highlight();
    const n = w.calls.filter(c => c === 'recenter').length;
    follow.updateFab(BUS_A);
    expect(w.calls.filter(c => c === 'recenter').length).toBe(n);
  });
});

describe('FollowController: start and end', () => {
  it('needs a bus to follow', () => {
    const { follow } = harness({ next: null });
    follow.highlight();
    expect(follow.start()).toBe(false);
    expect(follow.ride).toBeNull();
  });

  it('starts behind the FAB bus: watches, chrome, banner, band and announcement', () => {
    const { w, ctl, buses, follow } = harness();
    follow.highlight();
    w.calls.length = 0;
    expect(follow.start()).toBe(true);
    const ride = follow.ride!;
    expect(ride.vehicle).toBe(BUS_A);
    expect(ride.detent).toBe('half');
    expect(ride.stopAhead).toBe(2);
    expect(w.calls.slice(0, 2)).toEqual(['interruptRouteEase', 'stop gesture']); // the route's motion ends as the app's (director)
    expect(w.journey).toContainEqual({ watches: { vehicle: BUS_A, marginsPt: RIDE_WATCH_MARGINS } });
    expect(w.journey).toContainEqual({ profile: rideProfile(false) });
    expect(buses.onRideFrame).toBe(follow.step);
    expect(w.calls).toContain(`setRide ${BUS_A}`);
    expect(w.hidden).toContainEqual([RIDE_HIDDEN_LAYERS, true]);
    expect(document.body.classList.contains('riding')).toBe(true);
    expect(document.getElementById('ride-search')!.hidden).toBe(false);
    expect(document.getElementById('ride-banner')!.hidden).toBe(false);
    expect(w.calls).toContain('closeRideSearch false');
    expect(w.settled).toEqual([1]); // the sheet drops to peek
    expect(ctl.ride).not.toBeNull();
    expect(ride.bandTop).toBe(72); // under the two-line banner (64 px + 8)
    expect(w.calls.filter(c => c.startsWith('rideGestures'))).toEqual(['rideGestures true']); // zoom about the bus, no rotation
    expect(w.announced.at(-1)).toBe('Following this bus');
    expect(follow.start()).toBe(false); // one ride at a time
  });

  it('a low-power ride settles the app camera on its own clock', () => {
    const { w, adapter, follow } = harness();
    w.lowPower = true;
    follow.highlight();
    follow.start();
    expect(follow.ride!.profile.lowPower).toBe(true);
    expect(adapter.appCamera.settleMs).not.toBe(SETTLE_MS);
    follow.end(false);
    expect(adapter.appCamera.settleMs).toBe(SETTLE_MS);
  });

  it('the FAB ends the ride with restore: a restore fit back to the route camera, the detent from before, and said', () => {
    const { w, ctl, buses, follow } = harness();
    follow.highlight();
    follow.start();
    ctl.p = 1;
    follow.fabTap();
    expect(follow.ride).toBeNull();
    expect(ctl.ride).toBeNull();
    expect(buses.onRideFrame).toBeNull();
    expect(w.calls).toContain('setRide null');
    expect(w.calls.filter(c => c.startsWith('rideGestures'))).toEqual(['rideGestures true', 'rideGestures false']);
    expect(w.journey).toContainEqual({ watches: { vehicle: null } });
    expect(w.moves.at(-1)).toEqual({
      source: 'restore',
      target: ROUTE_CAMERA,
      durationMs: 450,
      byUser: false,
      scene: { kind: 'fit', from: CAM },
    });
    expect(w.settled.at(-1)).toBe(0); // back to half
    expect(document.body.classList.contains('riding')).toBe(false);
    expect(document.getElementById('ride-banner')!.hidden).toBe(true);
    expect(w.announced.at(-1)).toBe('Stopped following the bus');
    expect(follow.suspended).toBe(NO_SUSPEND);
  });

  it('an end without restore snaps to the route camera and says nothing', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    const said = w.announced.length;
    follow.end(false);
    expect(w.moves.at(-1)).toMatchObject({ source: 'restore', target: ROUTE_CAMERA, durationMs: null }); // a jump
    expect(w.announced.length).toBe(said);
  });
});

describe('FollowController: gestures and the FAB', () => {
  it('a gesture that leaves the bus out of the band pauses, its zoom not kept; the FAB resumes', () => {
    const { w, camera, follow } = harness();
    follow.highlight();
    follow.start();
    follow.step(bus());
    w.fits[0]!.end!(CAM);
    camera.restoreSticky({ followZoomOffset: 0.5 });
    w.camera = { ...CAM, zoom: CAM.zoom - 1, center: [121.6, 25.1] };
    w.inBand = false;
    follow.noteMove(true);
    expect(follow.ride!.touched).toBe(true);
    follow.gestureEnd();
    expect(follow.ride!.paused).toBe(true);
    expect(camera.sticky.followZoomOffset).toBe(0.5);
    follow.placeFab(120, false, false);
    expect(document.getElementById('ride-fab')!.textContent).toBe('Resume following');
    follow.fabTap();
    expect(follow.ride!.paused).toBe(false);
    expect(w.calls.at(-1)).toBe('kick');
    expect(camera.sticky).toEqual(NO_STICKY); // resume: back to the ride's own zoom
  });

  it('a gesture still under way is not judged; a move that is not the user is ignored', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    follow.noteMove(false);
    expect(follow.ride!.touched).toBe(false);
    follow.noteMove(true);
    w.gesture = true;
    follow.gestureEnd();
    expect(follow.ride!.touched).toBe(true);
  });

  it("a pinch in place keeps following at its zoom (the director's sticky zoom, relative to the fitted camera); the FAB returns to the ride's own", () => {
    const { w, camera, follow } = harness();
    follow.highlight();
    follow.start();
    follow.step(bus());
    const fitted: Camera = { ...CAM, zoom: 17.2 }; // the leg's fit zoomed out a little: not the rider's choice
    w.fits[0]!.end!(fitted);
    expect(camera.sticky.followZoomOffset).toBe(0);
    w.camera = { ...fitted, zoom: 17.8 };
    follow.noteMove(true);
    follow.gestureEnd();
    const r = follow.ride!;
    expect(r.lookUntil).toBe(0);
    expect(r.paused).toBe(false);
    expect(camera.sticky.followZoomOffset).toBeCloseTo(rideZoomOffset(RIDE.zoom + 0.6), 9);
    expect(r.smart.zoomOffset).toBe(camera.sticky.followZoomOffset); // framed at it: the next step does not refit for the zoom
    expect(r.applied).toEqual(w.camera);
    follow.placeFab(120, false, false);
    expect(document.getElementById('ride-fab')!.textContent).toBe('Back to the bus');
    follow.fabTap();
    expect(follow.ride).not.toBeNull();
    expect(camera.sticky.followZoomOffset).toBe(0);
    follow.step(bus());
    expect(w.fits.at(-1)!.opts.zoomRange).toEqual({ min: RIDE.zoom - 1.15, max: RIDE.zoom });
  });

  it('a pinch that cuts a fit short is judged from where the camera was when it began: it keeps following at its zoom', () => {
    const { w, camera, follow } = harness();
    follow.highlight();
    follow.start();
    follow.step(bus()); // the entry fit, still running
    w.gestureFrom = { ...CAM, zoom: 17.2 };
    w.camera = { ...CAM, zoom: 17.8 };
    follow.noteMove(true);
    follow.gestureEnd();
    const r = follow.ride!;
    expect([r.lookUntil, r.paused]).toEqual([0, false]);
    expect(camera.sticky.followZoomOffset).toBeCloseTo(rideZoomOffset(RIDE.zoom + 0.6), 9);
    w.fits[0]!.end!({ ...CAM, zoom: 17 }); // too late: the gesture interrupted it (a renderer reports no end), but harmless
  });

  it('a look around keeps the ride, and the FAB returns to the bus instead of ending it', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    follow.noteMove(true);
    follow.gestureEnd(); // in the band, not a zoom in place: look around
    expect(follow.ride!.lookUntil).toBeGreaterThan(0);
    expect(document.getElementById('ride-fab')!.classList.contains('looking')).toBe(true);
    follow.fabTap();
    expect(follow.ride).not.toBeNull();
    expect(follow.ride!.lookUntil).toBe(0);
    expect(w.calls).toContain('stopRouteGesture');
  });
});

describe('FollowController: the ride step', () => {
  it('one fit per leg, its camera adopted only while the same ride is on', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    const b = bus();
    expect(follow.step(b)).toEqual(b); // no shape: the bus stays where the predictor put it
    expect(w.signals).toContain('at 120');
    expect(w.fits).toHaveLength(1);
    const fit = w.fits[0]!;
    expect(fit.points).toEqual([[121.5, 25.04]]);
    expect(fit.opts).toMatchObject({ bearingDeg: 90, marginPt: 58, durationMs: RIDE.flightMs });
    follow.step(b);
    expect(w.fits).toHaveLength(1); // no leg to plan: the fit on the bus holds until it leaves the band, not one per step
    const fitted: Camera = { ...CAM, zoom: 17 };
    fit.end!(fitted);
    expect(follow.ride!.applied).toEqual(fitted);
    expect(w.calls).toContain('adoptCamera');
    expect(document.getElementById('ride-title')!.textContent).not.toBe('');
    follow.end(false);
    const adopted = w.calls.filter(c => c === 'adoptCamera').length;
    fit.end!(fitted);
    expect(w.calls.filter(c => c === 'adoptCamera').length).toBe(adopted);
  });

  it('a bus still on its earlier leg: no progress on this direction, so no line or signals from it; the camera fits the bus where it is', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    // The route frame is direction 0; this bus is finishing direction 1 (the follow button offers it, to turn back into this one).
    const earlier = bus({ pattern: 'tpe:R1:1', displayS: 4200, displayLon: 121.53, displayLat: 25.03 } as Partial<DrawnBus>);
    const drawn = follow.step(earlier)!;
    expect(drawn.displayS).toBeNull();
    expect([drawn.displayLon, drawn.displayLat]).toEqual([121.53, 25.03]); // drawn where it is, not pinned to this direction's path
    expect(w.signals.filter(s => s.startsWith('at '))).toEqual([]);
    expect(w.fits).toHaveLength(1);
    expect(w.fits[0]!.points).toEqual([[121.53, 25.03]]);
    expect(document.getElementById('ride-title')!.textContent).toBe('Finishing its previous trip, then coming this way');
    // Turned into this direction: its progress counts again.
    follow.step(bus({ pattern: 'tpe:R1:0', displayS: 150 } as Partial<DrawnBus>));
    expect(w.signals).toContain('at 150');
    // Past the end of this direction it switches pattern again: the end of this trip, not a previous one.
    follow.ride!.bannerAt = -Infinity; // the banner's words refresh a few times a minute
    follow.step(bus({ pattern: 'tpe:R1:1', displayS: 20, liveAgeS: 3 } as Partial<DrawnBus>));
    expect(document.getElementById('ride-title')!.textContent).toBe('Reached the last stop');
  });

  it('a paused ride or a gone bus holds the camera', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    follow.pause();
    follow.step(bus());
    expect(w.fits).toHaveLength(0);
    follow.resume();
    expect(follow.step(null)).toBeNull();
    expect(w.fits).toHaveLength(0);
  });

  it('a ridden bus silent past its hide limit is gone: the camera holds while it stays drawn', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    const silent = bus({ liveAgeS: 130 });
    expect(follow.step(silent)).toEqual(silent);
    expect(w.fits).toHaveLength(0);
    expect(w.signals).not.toContain('at 120');
  });

  it('leaving the route suspends the ride; Back to it resumes the same bus at its zoom and detent', () => {
    const { w, camera, follow } = harness();
    follow.highlight();
    follow.start();
    camera.restoreSticky({ followZoomOffset: 1 });
    follow.ride!.detent = 'full';
    w.mounted = 'stop';
    expect(follow.step(bus())).toBeNull();
    expect(follow.ride).toBeNull();
    expect(follow.suspended).toMatchObject({ kind: 'held', memo: { vehicle: BUS_A, sticky: { followZoomOffset: 1 }, detent: 'full' } });
    expect(camera.sticky).toEqual(NO_STICKY); // the ride's end cleared it, after the memo's snapshot
    camera.restoreSticky({ followZoomOffset: -2 }); // whatever the director holds meanwhile, the memo gives the rider's zoom back
    w.mounted = 'route';
    follow.suspended = suspendOnRouteMount(follow.suspended, { reason: 'back', routeId: 'tpe:R1', direction: 0 }, performance.now());
    follow.highlight();
    expect(follow.ride).toMatchObject({ vehicle: BUS_A, detent: 'full' });
    expect(camera.sticky.followZoomOffset).toBe(1);
    expect(follow.suspended).toBe(NO_SUSPEND);
    expect(w.announced.at(-1)).toMatch(/^Back to following/);
    follow.step(bus());
    expect(w.fits.at(-1)!.opts.zoomRange).toEqual({ min: RIDE.zoom + 1 - 1.15, max: RIDE.zoom + 1 }); // framed at the rider's zoom
  });

  it("the rider's zoom ends with the ride; a new ride starts at its own zoom, whatever the director holds", () => {
    const { w, camera, follow } = harness();
    follow.highlight();
    follow.start();
    camera.restoreSticky({ followZoomOffset: -1 });
    follow.end(false);
    expect(camera.sticky).toEqual(NO_STICKY);
    camera.restoreSticky({ followZoomOffset: -1 });
    follow.highlight();
    follow.start();
    expect(camera.sticky).toEqual(NO_STICKY);
    follow.step(bus());
    expect(w.fits.at(-1)!.opts.zoomRange).toEqual({ min: RIDE.zoom - 1.15, max: RIDE.zoom });
  });

  it('a resume that cannot start yet keeps the suspended ride for the next highlight', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    follow.suspend();
    const armed = suspendOnRouteMount(follow.suspended, { reason: 'back', routeId: 'tpe:R1', direction: 0 }, performance.now());
    follow.suspended = armed;
    w.index = null; // the static catalog is not there yet: start bails out
    follow.highlight();
    expect(follow.ride).toBeNull();
    expect(follow.suspended).toBe(armed);
    w.index = INDEX;
    follow.highlight();
    expect(follow.ride).toMatchObject({ vehicle: BUS_A });
    expect(follow.suspended).toBe(NO_SUSPEND);
  });

  it('another next bus drops the suspended ride; input before the verdict drops it too', () => {
    const { w, follow } = harness();
    follow.highlight();
    follow.start();
    follow.suspend();
    const held = follow.suspended;
    follow.suspended = suspendOnRouteMount(held, { reason: 'back', routeId: 'tpe:R1', direction: 0 }, performance.now());
    w.next = BUS_B;
    follow.highlight();
    expect(follow.ride).toBeNull();
    expect(follow.suspended).toBe(NO_SUSPEND);
    follow.suspended = suspendOnRouteMount(held, { reason: 'back', routeId: 'tpe:R1', direction: 0 }, performance.now());
    follow.noteInput();
    expect(follow.suspended).toBe(NO_SUSPEND);
    follow.suspended = held; // a held memo waits for Back: input does not drop it
    follow.noteInput();
    expect(follow.suspended).toBe(held);
  });

  it('the band starts under the banner wherever the layout puts it', () => {
    const { ctl, follow } = harness();
    follow.highlight();
    follow.start();
    const ride = follow.ride!;
    ride.bandTop = 0;
    follow.layoutChanged();
    expect(ride.bandTop).toBe(72);
    expect(ctl.ride!.top()).toBe(72); // from the start: the fit's command carries the band (no padding eased in)
    expect(ride.smart.reframe).toBe(true); // a new band: the leg is fitted again into it
    ride.smart.reframe = false;
    follow.layoutChanged();
    expect(ride.smart.reframe).toBe(false);
    ride.windowSize = '1x1'; // a rotation or a resize
    follow.layoutChanged();
    expect(ride.smart.reframe).toBe(true);
    follow.end(false);
    expect(follow.bandTop()).toBe(64); // no ride: the route padding
  });
});

describe('RideSearchPanel', () => {
  function panel(riding = true) {
    const w = { riding, covered: [] as boolean[], announced: [] as string[], closed: 0, fits: 0, armed: 0 };
    const p = new RideSearchPanel({
      riding: () => w.riding,
      qi: document.getElementById('q') as HTMLInputElement,
      res: document.getElementById('results')!,
      buses: () => ({ setRideCovered: v => w.covered.push(v) }),
      searchCtl: { closeTransient: () => w.closed++ },
      fitResults: () => w.fits++,
      syncBrowserBackArmed: () => w.armed++,
      announce: t => w.announced.push(t),
      uiLang: () => 'en',
    });
    return { w, p };
  }

  it('opens only over a ride: the map and sheet inert, the buses covered, focus in the box', () => {
    const off = panel(false);
    off.p.open();
    expect(document.body.classList.contains('ride-search')).toBe(false);
    const { w, p } = panel();
    p.open();
    expect(p.active()).toBe(true);
    expect(document.getElementById('map')!.inert).toBe(true);
    expect(document.getElementById('sheet')!.inert).toBe(true);
    expect(w.covered).toEqual([true]);
    expect(document.activeElement?.id).toBe('q');
    expect(w.fits).toBe(1);
    expect(w.armed).toBe(1);
    expect(w.announced).toEqual(['Search stops or routes. Still following the bus.']);
  });

  it('Cancel clears the query and goes back to the ride; a picked result takes only the panel', () => {
    const { w, p } = panel();
    document.getElementById('ride-title')!.textContent = 'Next: Stop 3';
    p.open();
    (document.getElementById('q') as HTMLInputElement).value = '307';
    p.close(false);
    expect(p.active()).toBe(false);
    expect((document.getElementById('q') as HTMLInputElement).value).toBe('307');
    expect(w.closed).toBe(0);
    p.open();
    p.close();
    expect((document.getElementById('q') as HTMLInputElement).value).toBe('');
    expect(w.closed).toBe(1);
    expect(document.getElementById('map')!.inert).toBe(false);
    expect(w.covered).toEqual([true, false, true, false]);
    expect(document.activeElement?.id).toBe('ride-search');
    expect(w.announced.at(-1)).toBe('Back to following: Next: Stop 3');
    p.close(); // closed already: nothing more
    expect(w.closed).toBe(1);
  });
});

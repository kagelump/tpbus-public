// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { RouteScreenController, type RouteScreenDeps } from '../src/features/route/screen';
import { Router } from '../src/shell/router';
import { buildRouteDetail } from '../src/core/route-detail';
import type { CameraSnapshot, NavigationFrame, RouteFrame } from '../src/core/navigation';
import type { Direction, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { NO_SUSPEND, type FollowSuspend } from '../src/features/follow';
import type { RouteArrivalsController } from '../src/features/route/arrivals';
import type { RouteCameraController } from '../src/features/route/camera';
import type { RouteListController } from '../src/features/route/list';
import type { SceneController } from '../src/ui/controller';
import type { CameraIntent, CameraStopScope } from '../src/presentation/camera-director';

// A two-direction route: A → B → C, and back C2 → B2 → A2.
const NAMES: Record<string, string> = { A: '起點', B: '中途', C: '終點', C2: '終點', B2: '中途', A2: '起點' };
const loc = (id: string, eastM: number): StopLocation => ({
  id,
  name: NAMES[id]!,
  address: '',
  lat: 25,
  lon: 121.5 + eastM / 100_779,
  bearing: '',
});
const visits = (direction: Direction, ids: string[]): RouteVisit[] =>
  ids.map((id, seq) => ({ routeId: 'tpe:R1', stopId: `tpe:S${direction}-${seq}`, direction, seq, locationId: id, name: NAMES[id]! }));
function index(): StaticIndex {
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      [loc('A', 1000), loc('B', 500), loc('C', 0), loc('C2', 10), loc('B2', 510), loc('A2', 1010)].map(l => [l.id, l]),
    ),
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: 'A', destination: 'C', operator: '' } },
    visitsByLocation: {},
    sequences: { 'tpe:R1:0': visits(0, ['A', 'B', 'C']), 'tpe:R1:1': visits(1, ['C2', 'B2', 'A2']) },
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}
const CAM: CameraSnapshot = { center: [121.5, 25], zoom: 14, pitch: 0, bearing: 0 };
const MAP: NavigationFrame = { kind: 'map', camera: CAM } as NavigationFrame;

/** The members given are used as they are (reads); any other member is an effect: a no-op that records its name. */
function recorder<T extends object>(log: string[], prefix: string, named: Partial<Record<string, unknown>> = {}): T {
  return new Proxy(named, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key];
      return () => {
        log.push(`${prefix}${key}`);
      };
    },
  }) as T;
}

function harness(over: Partial<RouteScreenDeps> = {}) {
  document.body.innerHTML =
    '<div id="sheet" hidden><div id="route-sheet" hidden></div></div><div id="handle"></div><div id="routecaption"></div>';
  const log: string[] = [];
  const intents: CameraIntent[] = [];
  const idx = index();
  const router = new Router(MAP);
  let suspend: FollowSuspend = NO_SUSPEND;
  router.register({
    map: { kind: 'map', mount: () => router.mount('map') },
    search: { kind: 'search', mount: () => router.mount('search') },
    stop: { kind: 'stop', mount: () => router.mount('stop') },
    route: { kind: 'route', mount: (frame, reason, o) => screen.apply(frame, reason, o.detail, o.stageCardMotion) },
  });
  const plan = { camera: CAM, truncated: false, limited: false, fits: true, fitState: 'full' as const };
  const base = {
    router,
    frame: () => (router.nav.current.kind === 'route' ? router.nav.current : null),
    ctl: recorder<SceneController>(log, 'ctl.', { hasPlace: false, p: 0, stop: CAM, free: CAM, isCameraMoving: () => false }),
    adapter: recorder<RouteScreenDeps['adapter']>(log, 'adapter.', {
      camera: () => CAM,
      hasDrawableRoute: () => true,
      buses: { detach: () => log.push('buses.detach') },
    }),
    camera: {
      request: (intent: CameraIntent) => {
        intents.push(intent);
        log.push(`director.request:${intent.source}:${intent.scene?.kind ?? 'map'}`);
        return Promise.resolve('completed' as const);
      },
      stop: (scope?: CameraStopScope) => void log.push(`director.stop:${scope ?? 'map'}`),
    },
    mapIntent: { writeRoute: (p: object) => log.push(`mapIntent.writeRoute:${Object.keys(p).join(',')}`) },
    fleet: recorder<RouteScreenDeps['fleet']>(log, 'fleet.'),
    sheetInput: recorder<RouteScreenDeps['sheetInput']>(log, 'sheetInput.'),
    searchCtl: recorder<RouteScreenDeps['searchCtl']>(log, 'searchCtl.'),
    layoutModel: recorder<RouteScreenDeps['layoutModel']>(log, 'layout.'),
    routeMap: {
      ROUTE_FIT_DURATION_MS: 450,
      focusRouteCamera: () => ({ camera: CAM, visible: true }),
      routeFocusPointVisible: () => true,
    } as unknown as RouteScreenDeps['routeMap'],
    routeCamera: recorder<RouteCameraController>(log, 'camera.', { partial: false }),
    routeList: recorder<RouteListController>(log, 'list.'),
    routeArrivals: recorder<RouteArrivalsController>(log, 'arrivals.'),
    followSuspend: () => suspend,
    setFollowSuspend: (s: FollowSuspend) => {
      log.push(`suspend:${s.kind}`);
      suspend = s;
    },
    stopResult: () => null,
    selLoc: () => null,
    shownNextBusText: () => '',
    roadShapesPending: () => false,
    riding: () => false,
    catIndex: () => idx,
    catPlaces: () => [],
    uiLang: () => 'zh-Hant' as const,
    cameraSnapshot: () => CAM,
    snapshotCamera: () => CAM,
    detentOf: () => 'half' as const,
    routeInputActive: () => false,
    partialFrameText: () => '部分',
    sheetHandleLabel: () => 'handle',
    defaultDirection: (_d: unknown, requested?: Direction) => requested ?? 0,
    routeContextOccurrence: () => null,
    routeContextMatch: () => ({ kind: 'none', occurrence: null }) as unknown as ReturnType<RouteScreenDeps['routeContextMatch']>,
    routeCameraPlan: () => plan,
    routeViewportKey: () => '390x780:sheet:112',
    routeFitViewport: () => ({}) as never,
    routeFocusBand: () => ({}) as never,
    routeFocusPointFor: () => null,
    routeFocusVisibleFor: () => true,
    searchOverlayState: () => ({ kind: 'search', camera: CAM }) as never,
    applyNavigationFrame: (frame: NavigationFrame, reason: 'navigate', detail: unknown, stage: boolean) => {
      log.push(`applyNavigationFrame:${reason}:${stage}`);
      router.show(frame, reason, { detail: detail as never, stageCardMotion: stage });
    },
    afterPaintAndIdle: () => Promise.resolve(),
    nextFrame: () => Promise.resolve(),
  };
  const deps = recorder<RouteScreenDeps>(log, '', { ...base, ...over });
  const screen = new RouteScreenController(deps);
  screen.entryReady = true;
  return { screen, router, log, intents, setSuspend: (s: FollowSuspend) => (suspend = s) };
}
const routeFrame = (over: Partial<RouteFrame> = {}): RouteFrame =>
  ({
    kind: 'route',
    routeId: 'tpe:R1',
    direction: 0,
    origin: MAP,
    contextLocationId: null,
    selectedOccurrence: null,
    follow: 'auto',
    detent: 'half',
    listScrollTop: 0,
    camera: CAM,
    viewportKey: '390x780:sheet:112',
    ...over,
  }) as RouteFrame;
const only = (log: string[], names: string[]) => log.filter(l => names.some(n => l === n || l.startsWith(n + ':')));

describe('features/route/screen: opening a route', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('waits for the stop data: the loading sheet shows, and Dismiss clears it', () => {
    const { screen } = harness();
    screen.entryReady = false;
    expect(screen.open('tpe:R1', 1, { badge: { name: '1' } })).toBeNull();
    expect(screen.pendingEntry).toEqual({ routeId: 'tpe:R1', requested: 1, entry: { badge: { name: '1' } } });
    const sheet = document.getElementById('sheet')!;
    expect(sheet.classList.contains('is-route-loading')).toBe(true);
    expect(sheet.hidden).toBe(false);
    screen.dismissLoading();
    expect(screen.pendingEntry).toBeNull();
    expect(sheet.hidden).toBe(true);
    expect(document.getElementById('route-sheet')!.childElementCount).toBe(0);
  });

  it('a route not in the data ends any ride and says so, without navigating', () => {
    const { screen, router, log } = harness();
    expect(screen.open('tpe:NOPE')).toBeNull();
    expect(log.slice(0, 2)).toEqual(['endRide', 'toast']);
    expect(router.nav.current.kind).toBe('map');
  });

  it('a fresh route pushes its frame and mounts it through applyNavigationFrame', () => {
    const { screen, router, log } = harness();
    const detail = screen.open('tpe:R1', 1);
    expect(detail?.routeId).toBe('tpe:R1');
    const f = router.nav.current as RouteFrame;
    expect([f.kind, f.direction, f.detent, f.follow, f.selectedOccurrence, f.cameraIntent]).toEqual([
      'route',
      1,
      'half',
      'auto',
      null,
      undefined,
    ]);
    expect(router.nav.stack.map(x => x.kind)).toEqual(['map']);
    expect(router.mounted).toBe('route');
    // The mount, in the order applyRouteFrame ran it.
    expect(
      only(log, [
        'endRide',
        'flushPendingClose',
        'syncCurrentFrame',
        'applyNavigationFrame',
        'list.cancelPending',
        'ctl.cancelMotion',
        'drawRoute',
        'searchCtl.closeTransient',
        'layout.configureSheet',
        'arrivals.start',
        'renderRouteSheet',
        'mapIntent.writeRoute:focusVisible',
        'updateRouteRecenter',
        'director.request:route:open',
        'director.request:route:fit',
        'startBuses',
        'applyPending',
        'updateNavControls',
        'announce',
      ]),
    ).toEqual([
      'endRide',
      'flushPendingClose',
      'syncCurrentFrame',
      'applyNavigationFrame:navigate:false',
      'list.cancelPending',
      'ctl.cancelMotion',
      'flushPendingClose',
      'drawRoute',
      'searchCtl.closeTransient',
      'layout.configureSheet',
      'arrivals.start',
      'renderRouteSheet',
      'mapIntent.writeRoute:focusVisible',
      'updateRouteRecenter',
      'director.request:route:open',
      'director.request:route:fit',
      'startBuses',
      'applyPending',
      'updateNavControls',
      'announce',
    ]);
    expect(screen.cardMotionEpoch).toBeNull();
  });

  it('opens the place at the route camera and fits from the live camera at the route pitch and bearing (step 3.5c intents)', () => {
    const live: CameraSnapshot = { center: [121.4, 25.1], zoom: 12, pitch: 50, bearing: 30 };
    const { screen, router, intents } = harness({ cameraSnapshot: () => live });
    screen.open('tpe:R1', 1);
    const f = router.nav.current as RouteFrame;
    expect(intents).toEqual([
      {
        source: 'route',
        owns: ['center', 'zoom', 'bearing', 'tilt'],
        target: f.camera,
        scene: { kind: 'open', free: f.camera },
        animation: 'ease',
        durationMs: 380,
      },
      {
        source: 'route',
        owns: ['center', 'zoom', 'bearing', 'tilt'],
        target: f.camera,
        scene: { kind: 'fit' },
        animation: 'ease',
        durationMs: 450,
      },
    ]);
  });

  it('the same route again only closes a search overlay', () => {
    const { screen, router, log } = harness();
    screen.open('tpe:R1');
    const epoch = router.epoch;
    log.length = 0;
    expect(screen.open('tpe:R1', undefined, { source: 'search' })?.routeId).toBe('tpe:R1');
    expect(router.epoch).toBe(epoch);
    expect(log).toEqual(['endRide', 'flushPendingClose', 'searchCtl.closeTransient']);
  });

  it('a card entry stages its motion: no arrivals poll or camera ease until it has finished', async () => {
    const { screen, router, log } = harness();
    screen.open('tpe:R1', 0, {}, true);
    expect(screen.cardMotionEpoch).toBe(router.epoch);
    expect(log).toContain('fleet.dropView');
    expect(log).not.toContain('arrivals.start');
    expect(log).not.toContain('startBuses');
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    expect(screen.cardMotionEpoch).toBeNull();
    const after = log.slice(log.indexOf('applyPending'));
    expect(only(after, ['arrivals.start', 'repaintRouteArrivals', 'startBuses', 'camera.updateArrival', 'ctl.schedule'])).toEqual([
      'arrivals.start',
      'repaintRouteArrivals',
      'startBuses',
      'camera.updateArrival',
      'ctl.schedule',
    ]);
  });
});

describe('features/route/screen: a route from search opens near the rider', () => {
  // Direction 0's C is at 0 m, direction 1's B2 at 510 m; the rider is given by metres east.
  const at = (eastM: number) => ({ lat: 25, lon: 121.5 + eastM / 100_779 });
  const frame = (router: Router) => router.nav.current as RouteFrame;

  it('selects the nearest stop, and the direction switch lands on the other direction’s', () => {
    const { screen, router } = harness();
    screen.open('tpe:R1', undefined, { source: 'search', near: at(480) });
    expect(frame(router)).toMatchObject({ direction: 0, selectedOccurrence: 1, selectedStopId: 'tpe:S0-1', near: at(480) });
    expect(frame(router).contextLocationId).toBeNull();
    screen.switchDirection(1);
    expect(frame(router)).toMatchObject({ direction: 1, selectedOccurrence: 1, selectedStopId: 'tpe:S1-1' });
    screen.switchDirection(0);
    expect(frame(router)).toMatchObject({ direction: 0, selectedOccurrence: 1 });
  });

  it('opens the direction that leaves from the terminal the rider is at, over the stop open under the search', () => {
    const { screen, router } = harness({ selLoc: () => 'A' });
    screen.open('tpe:R1', undefined, { source: 'search', near: at(5) });
    expect(frame(router)).toMatchObject({ direction: 1, selectedOccurrence: 0, contextLocationId: null });
  });

  it('from a trip on this bus, opens at the next stop in its own direction, which is not "your stop"', () => {
    const { screen, router } = harness({ selLoc: () => 'A' });
    screen.open('tpe:R1', 1, { aboard: 1 });
    expect(frame(router)).toMatchObject({ direction: 1, selectedOccurrence: 1, contextLocationId: null });
  });
  it('at that very visit, where the route passes the stop twice', () => {
    const idx = index();
    idx.sequences['tpe:R1:0'] = visits(0, ['A', 'B', 'C', 'A']);
    const { screen, router } = harness({ catIndex: () => idx, selLoc: () => null });
    screen.open('tpe:R1', 0, { aboard: 3 });
    expect(frame(router)).toMatchObject({ direction: 0, selectedOccurrence: 3, selectedStopId: 'tpe:S0-3' });
    screen.switchDirection(1);
    expect(frame(router)).toMatchObject({ direction: 1, selectedOccurrence: 2 });
  });

  it('opens as before with no position, no stop within 1 km, a named direction, or not from search', () => {
    for (const [requested, entry] of [
      [undefined, { source: 'search', near: null }],
      [undefined, { source: 'search', near: at(9000) }],
      [1, { source: 'search', near: at(480) }],
      [undefined, { source: 'map', near: at(480) }],
    ] as const) {
      const { screen, router } = harness();
      screen.open('tpe:R1', requested, entry);
      expect(frame(router)).toMatchObject({ direction: requested ?? 0, selectedOccurrence: null });
      expect(frame(router).near).toBeUndefined();
    }
  });
});

describe('features/route/screen: mounting a frame', () => {
  it('Back drops the arrival camera, guards against a late Stop camera, and arms a suspended ride on its own route', () => {
    const { screen, router, log, setSuspend } = harness();
    router.push({ kind: 'stop', placeId: 'p', locId: null, camera: CAM, freeCamera: CAM, detent: 'half' } as unknown as NavigationFrame);
    router.mount('stop');
    setSuspend({
      kind: 'held',
      memo: { routeId: 'tpe:R1', direction: 0, vehicle: 'tpe:V', sticky: { followZoomOffset: 0 }, detent: 'half' },
    });
    screen.apply(routeFrame({ cameraIntent: 'arrival' }), 'back');
    expect(log[0]).toBe('suspend:none');
    expect(log).toContain('tlog');
    expect(log).toContain('camera.armRestoreGuard');
    expect((router.nav.current as RouteFrame).cameraIntent).toBeUndefined();
    expect(log.slice(-2)).toEqual(['suspend:armed', 'refreshRouteBusHighlight']);
  });

  it('a frame whose route is gone closes to the map at its camera', () => {
    const { router, log } = harness();
    router.push(routeFrame({ routeId: 'tpe:GONE' }));
    router.show(router.nav.current, 'refresh');
    expect(log.slice(0, 1)).toEqual(['suspend:none']);
    expect(log).toContain('toast');
    expect(log).toContain('clearRouteMapChrome');
    expect(router.nav.current.kind).toBe('map');
    expect(router.mounted).toBe('map');
  });
});

describe('features/route/screen: in-place changes and exits', () => {
  it('a direction with no stops says so and keeps the frame', () => {
    const { screen, router, log } = harness();
    screen.open('tpe:R1', 0);
    const idx = index();
    idx.sequences['tpe:R1:1'] = [];
    const empty = buildRouteDetail(idx, 'tpe:R1', 'zh-Hant')!;
    expect(empty.directions[1].available).toBe(false);
    log.length = 0;
    const blank = harness({ catIndex: () => idx });
    blank.screen.open('tpe:R1', 0);
    blank.log.length = 0;
    blank.screen.switchDirection(1);
    expect(blank.log).toEqual(['endRide', 'toast']);
    expect((blank.router.nav.current as RouteFrame).direction).toBe(0);
    expect((router.nav.current as RouteFrame).direction).toBe(0);
  });

  it('a direction switch replaces the frame and frames the selected stop’s next bus', () => {
    const { screen, router, log } = harness();
    screen.open('tpe:R1', 0);
    router.patch('route', f => ({ ...f, selectedOccurrence: 1 }));
    log.length = 0;
    screen.switchDirection(1, 1);
    const f = router.nav.current as RouteFrame;
    expect([f.direction, f.selectedOccurrence, f.selectedStopId, f.cameraIntent]).toEqual([1, 1, 'tpe:S1-1', 'arrival']);
    expect(router.nav.stack.map(x => x.kind)).toEqual(['map']);
    expect(
      only(log, [
        'endRide',
        'director.stop:gesture',
        'camera.endArrival',
        'camera.frameNextArrival',
        'primeRouteFeed',
        'announce',
        'noteRecent',
      ]),
    ).toEqual([
      'endRide',
      'director.stop:gesture',
      'camera.endArrival',
      'camera.frameNextArrival',
      'primeRouteFeed',
      'announce',
      'noteRecent',
    ]);
  });

  it('a refresh that loses the route keeps route mode with a missing-route sheet', () => {
    let idx = index();
    const { screen, router, log } = harness({ catIndex: () => idx });
    screen.open('tpe:R1', 0);
    idx = { ...index(), routes: {} };
    log.length = 0;
    screen.refresh();
    expect(log).toEqual([
      'arrivals.stop',
      'installRouteSync',
      'mapIntent.writeRoute:overlay',
      'camera.clearFlags',
      'updateRouteRecenter',
      'renderMissingRouteSheet',
    ]);
    expect(router.nav.current.kind).toBe('route');
  });

  it('Close leaves at the route frame’s camera', () => {
    const { screen, router, log } = harness();
    screen.open('tpe:R1', 0);
    log.length = 0;
    screen.closeToMap();
    expect(log.slice(0, 3)).toEqual(['ctl.cancelMotion', 'director.stop:map', 'flushPendingClose']);
    expect(router.nav.current.kind).toBe('map');
  });

  it('recenter does nothing during a ride or under a finger', () => {
    for (const over of [{ riding: () => true }, { routeInputActive: () => true }]) {
      const { screen, log } = harness(over);
      screen.open('tpe:R1', 0);
      log.length = 0;
      screen.recenter();
      expect(log).toEqual([]);
    }
  });
});

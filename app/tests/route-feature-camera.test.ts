import { describe, expect, it } from 'vitest';
import {
  ARRIVAL_REFIT_MS,
  nearRestoreCamera,
  RouteCameraController,
  sameCameraValue,
  type ArrivalCameraPlan,
  type RouteCameraDeps,
} from '../src/features/route/camera';
import { ROUTE_LIST_IDLE_MS } from '../src/features/route/arrivals';
import type { RouteCameraPlan } from '../src/features/route/model';
import type { CameraSnapshot, Detent, RouteFrame } from '../src/core/navigation';
import type { RouteDetail } from '../src/core/route-detail';
import type { RouteSyncResult } from '../src/core/route-sync';
import { VirtualClock } from '../src/sim/virtual-clock';
import type { CameraIntent, CameraStopScope } from '../src/presentation/camera-director';

const FIT_MS = 450;
const cam = (lon: number, zoom = 14, pitch = 0): CameraSnapshot => ({ center: [lon, 25], zoom, pitch, bearing: 0 });
const LIVE = cam(121.4);
const frame = (over: Partial<RouteFrame> = {}): RouteFrame =>
  ({
    kind: 'route',
    routeId: 'tpe:R1',
    direction: 0,
    selectedOccurrence: 1,
    cameraIntent: 'arrival',
    follow: 'auto',
    detent: 'half',
    listScrollTop: 0,
    camera: LIVE,
    ...over,
  }) as RouteFrame;
const plan = (key: string, lon = 121.5, fitState: ArrivalCameraPlan['fitState'] = 'full'): ArrivalCameraPlan => ({
  camera: cam(lon),
  key,
  fitState,
  result: key ? { next: null, candidates: [] } : null,
});
// Two stops: occurrence 0 has no location, occurrence 1 is located.
const DETAIL = {
  routeId: 'tpe:R1',
  directions: { 0: { stops: [{ occurrence: 0 }, { occurrence: 1, location: { lon: 121.5, lat: 25 } }] } },
} as unknown as RouteDetail;

/** The route screen around the controller: a router that only holds the frame, a live camera, and a log of what was asked. */
function harness(start: Partial<RouteFrame> | null = {}) {
  const clock = new VirtualClock();
  const w = {
    frame: start ? frame(start) : null,
    mounted: true,
    epoch: 1,
    riding: false,
    cardMotion: false,
    inputActive: false,
    listBusy: false,
    settling: false,
    drawable: true,
    detent: 'half' as Detent,
    live: LIVE,
    arrival: plan('bus-a') as ArrivalCameraPlan | null,
    route: { camera: cam(121.6), truncated: false, limited: false, fits: true, fitState: 'full' } as RouteCameraPlan,
    usableBand: 400,
    placed: { camera: cam(121.55, 16), visible: true },
    status: '',
    eased: [] as CameraSnapshot[],
    intents: [] as CameraIntent[],
    logs: [] as string[],
    calls: [] as string[],
    focusVisible: [] as boolean[],
  };
  const deps: RouteCameraDeps = {
    frame: () => w.frame,
    mounted: () => w.mounted,
    epoch: () => w.epoch,
    riding: () => w.riding,
    cardMotion: () => w.cardMotion,
    inputActive: () => w.inputActive,
    listBusy: () => w.listBusy,
    settling: () => w.settling,
    hasIndex: () => true,
    detail: () => DETAIL,
    drawable: () => w.drawable,
    detent: () => w.detent,
    arrivalPlan: () => w.arrival,
    showArrivalFocus: () => w.calls.push('focus'),
    contextOccurrence: () => null,
    routePlan: (_d, _f, _c, _detent, forceWhole) => (w.calls.push(`plan:${forceWhole}`), w.route),
    focusVisible: () => true,
    setFocusVisible: v => w.focusVisible.push(v),
    viewport: () => ({ width: 390, height: 844, padding: { top: 112, bottom: 300, left: 24, right: 24 } }) as never,
    band: () => ({}) as never,
    viewportKey: () => '390x844:sheet:112',
    routeMap: {
      ROUTE_FIT_DURATION_MS: FIT_MS,
      ROUTE_MIN_USABLE_BAND_PX: 96,
      routeUsableBandHeight: () => w.usableBand,
      focusRouteCamera: () => w.placed,
    },
    replace: f => {
      w.calls.push('replace');
      w.frame = f;
    },
    patch: update => {
      w.calls.push('patch');
      w.frame = update(w.frame!);
    },
    install: (result: RouteSyncResult) => {
      w.calls.push('install');
      w.frame = result.state;
    },
    liveCamera: () => w.live,
    camera: {
      request: (intent: CameraIntent) => {
        w.intents.push(intent);
        const to = intent.target as CameraSnapshot;
        w.eased.push(to);
        w.live = to;
        return Promise.resolve('completed' as const);
      },
      stop: (scope?: CameraStopScope) => void w.calls.push(`stop:${scope ?? 'map'}`),
    },
    updateCaption: () => w.calls.push('caption'),
    updateRecenter: () => w.calls.push('recenter'),
    partialText: () => '已達最小縮放，部分站點在畫面外',
    announcement: () => w.status,
    announce: text => {
      w.status = text;
    },
    lang: () => 'zh-Hant',
    log: (event, data) => w.logs.push(`${event}:${data.cause ?? data.reason}${data.initial === true ? ':initial' : ''}`),
    scheduler: clock,
    now: () => clock.now(),
  };
  return { w, clock, camera: new RouteCameraController(deps) };
}

describe('features/route/camera: the arrival camera refits by bus', () => {
  it('fits the first bus at once, writing the camera and its viewport into the frame', () => {
    const { w, camera } = harness();
    expect(camera.updateArrival()).toBe(true);
    expect(w.frame!.camera).toEqual(cam(121.5));
    expect(w.frame!.viewportKey).toBe('390x844:sheet:112');
    expect(w.eased).toEqual([cam(121.5)]);
    expect(w.logs).toEqual(['route arrival camera fit:buses changed:initial']);
    expect(camera.arrivalFit).toMatchObject({ epoch: 1, key: 'bus-a' });
    expect(camera.truncated).toBe(false);
  });

  it('does nothing while the same bus is framed', () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    clock.advance(60_000);
    w.arrival = plan('bus-a', 121.52);
    expect(camera.updateArrival()).toBe(true);
    expect(w.eased).toHaveLength(1);
    expect(w.calls.filter(c => c === 'replace')).toHaveLength(1);
  });

  it(`waits ${ARRIVAL_REFIT_MS} ms after the last fit before framing another bus, then fits it`, () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    clock.advance(1000);
    w.arrival = plan('bus-b', 121.51);
    expect(camera.updateArrival()).toBe(true);
    expect(w.eased).toHaveLength(1);
    clock.advance(ARRIVAL_REFIT_MS - 1000 - 1);
    expect(w.eased).toHaveLength(1);
    clock.advance(1);
    expect(w.eased).toEqual([cam(121.5), cam(121.51)]);
    expect(w.logs.at(-1)).toBe('route arrival camera fit:buses changed');
  });

  it('frames the first bus at once after a whole-route frame with none', () => {
    const { w, camera } = harness();
    w.arrival = plan('');
    camera.updateArrival();
    w.arrival = plan('bus-a', 121.51);
    camera.updateArrival();
    expect(w.eased).toEqual([cam(121.5), cam(121.51)]);
  });

  it('a layout change refits at once, even for the same bus', () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    clock.advance(100);
    w.arrival = plan('bus-a', 121.53);
    camera.updateArrival(true);
    expect(w.eased).toEqual([cam(121.5), cam(121.53)]);
    expect(w.logs.at(-1)).toBe('route arrival camera fit:layout');
  });

  it(`defers under a gesture, a busy list or a settling sheet and retries ${ROUTE_LIST_IDLE_MS} ms later, keeping a layout refit`, () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    w.inputActive = true;
    w.arrival = plan('bus-a', 121.53);
    expect(camera.updateArrival(true)).toBe(true);
    expect(camera.layoutPending).toBe(true);
    w.inputActive = false;
    w.listBusy = true;
    clock.advance(ROUTE_LIST_IDLE_MS);
    expect(w.eased).toHaveLength(1);
    w.listBusy = false;
    w.settling = true;
    clock.advance(ROUTE_LIST_IDLE_MS);
    expect(w.eased).toHaveLength(1);
    w.settling = false;
    clock.advance(ROUTE_LIST_IDLE_MS);
    expect(w.eased).toEqual([cam(121.5), cam(121.53)]);
    expect(w.logs.at(-1)).toBe('route arrival camera fit:layout');
    expect(camera.layoutPending).toBe(false);
  });

  it('waits out the card entry motion, unless the layout changed', () => {
    const { w, camera } = harness();
    w.cardMotion = true;
    expect(camera.updateArrival()).toBe(true);
    expect(w.eased).toHaveLength(0);
    expect(camera.updateArrival(true)).toBe(true);
    expect(w.eased).toHaveLength(1);
  });

  it('a fit from an earlier mount does not count: the new epoch fits at once', () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    w.epoch = 2;
    clock.advance(10);
    w.arrival = plan('bus-b', 121.51);
    camera.updateArrival();
    expect(w.eased).toHaveLength(2);
    expect(w.logs.at(-1)).toBe('route arrival camera fit:buses changed:initial');
  });

  it('does not own the camera during a ride, without the arrival intent, after a pan, or with no plan', () => {
    for (const [over, set] of [
      [{}, (w: ReturnType<typeof harness>['w']) => (w.riding = true)],
      [{ cameraIntent: undefined }, () => {}],
      [{ follow: 'user' as const }, () => {}],
      [{ wholeRouteFrame: true }, () => {}],
      [{ selectedFocus: true }, () => {}],
      [{}, (w: ReturnType<typeof harness>['w']) => (w.arrival = null)],
      [{}, (w: ReturnType<typeof harness>['w']) => (w.drawable = false)],
    ] as const) {
      const { w, camera } = harness(over);
      set(w);
      expect(camera.updateArrival()).toBe(false);
      expect(w.eased).toHaveLength(0);
    }
  });

  it('ending the arrival camera drops the intent and cancels a pending refit', () => {
    const { w, clock, camera } = harness();
    camera.updateArrival();
    w.arrival = plan('bus-b', 121.51);
    camera.updateArrival();
    camera.endArrival('manual pan or zoom');
    expect(w.frame!.cameraIntent).toBeUndefined();
    expect(w.logs.at(-1)).toBe('route arrival camera ended:manual pan or zoom');
    expect(w.calls.at(-1)).toBe('recenter');
    clock.advance(ARRIVAL_REFIT_MS);
    expect(w.eased).toHaveLength(1);
    // A frame without the intent only cancels.
    const before = w.logs.length;
    camera.endArrival('again');
    expect(w.logs).toHaveLength(before);
  });

  it('frameNextArrival writes the camera, eases unless staged, and counts as the first fit', () => {
    const { w, clock, camera } = harness();
    camera.frameNextArrival(DETAIL, 'entry', 'half', true);
    expect(w.frame!.camera).toEqual(cam(121.5));
    expect(w.frame!.viewportKey).toBeUndefined();
    expect(w.eased).toHaveLength(0);
    expect(w.logs).toEqual(['route arrival camera fit:entry:initial']);
    w.arrival = plan('bus-b', 121.51);
    clock.advance(10);
    camera.updateArrival();
    expect(w.eased).toHaveLength(0); // within ARRIVAL_REFIT_MS of the entry fit
  });
});

describe('features/route/camera: the frame flags', () => {
  it('partial is announced when it turns on, not again unless asked, and only where it is allowed', () => {
    const { w, camera } = harness();
    camera.setPartial(true);
    expect(camera.partial).toBe(true);
    expect(w.status).toBe('已達最小縮放，部分站點在畫面外');
    w.status = 'other';
    camera.setPartial(true);
    expect(w.status).toBe('other');
    camera.setPartial(true, true);
    expect(w.status).toBe('已達最小縮放，部分站點在畫面外');
    camera.setPartial(false);
    expect(w.status).toBe('');
    camera.setPartial(true, false, false);
    expect([camera.partial, w.status]).toEqual([true, '']);
    expect(w.calls.filter(c => c === 'caption')).toHaveLength(5);
  });

  it('partial never holds after a pan, off the route screen or without a drawable route, and clears a stale English announcement', () => {
    for (const set of [
      (w: ReturnType<typeof harness>['w']) => (w.frame = frame({ follow: 'user' })),
      (w: ReturnType<typeof harness>['w']) => (w.mounted = false),
      (w: ReturnType<typeof harness>['w']) => (w.drawable = false),
    ]) {
      const { w, camera } = harness();
      set(w);
      w.status = 'Minimum zoom; some stops are outside the view';
      camera.setPartial(true);
      expect([camera.partial, w.status]).toEqual([false, '']);
    }
  });

  it('a whole-route frame that cannot be produced keeps the retry chip and says so', () => {
    const { w, camera } = harness();
    w.route = { ...w.route, fitState: 'unavailable', fits: false };
    camera.frameWholeRoute();
    expect(camera.truncated).toBe(true);
    expect(camera.partial).toBe(false);
    expect(w.status).toBe('無法框住整條路線，請重試');
    expect(w.eased).toHaveLength(0);
    expect(w.frame!.cameraIntent).toBeUndefined(); // the arrival camera ended first
  });

  it('a whole-route frame that fits installs the whole frame and says so; a partial one announces partial', () => {
    const { w, camera } = harness();
    camera.frameWholeRoute();
    expect(w.frame!.wholeRouteFrame).toBe(true);
    expect(w.frame!.camera).toEqual(cam(121.6));
    expect(w.eased).toEqual([cam(121.6)]);
    expect([camera.truncated, camera.partial, w.status]).toEqual([false, false, '已框住整條路線']);
    const second = harness();
    second.w.route = { ...second.w.route, fits: false, fitState: 'partial', truncated: true };
    second.camera.frameWholeRoute();
    expect([second.camera.truncated, second.camera.partial, second.w.status]).toEqual([true, true, '已達最小縮放，部分站點在畫面外']);
  });

  it('a whole-route frame is not offered at a full sheet with no usable band', () => {
    const { w, camera } = harness();
    camera.truncated = true;
    w.usableBand = 95;
    camera.frameWholeRoute();
    expect(camera.truncated).toBe(false);
    expect(w.calls).not.toContain('plan:true');
    expect(w.eased).toHaveLength(0);
  });
});

describe('features/route/camera: reframing for a detent or layout', () => {
  it('a sheet at rest at a new detent syncs the frame and reframes; the same detent does nothing', () => {
    const { w, camera } = harness({ cameraIntent: undefined });
    camera.detent = 'half';
    camera.settledAt('half');
    expect(w.calls).toHaveLength(0);
    w.detent = 'full';
    camera.settledAt('full');
    expect(camera.detent).toBe('full');
    expect(w.frame!.detent).toBe('full');
    expect(w.calls.slice(0, 2)).toEqual(['install', 'plan:false']);
    expect(w.eased).toEqual([cam(121.6)]);
  });

  it('a detent change under a finger syncs the frame without moving the camera', () => {
    const { w, camera } = harness({ cameraIntent: undefined });
    camera.detent = 'half';
    w.inputActive = true;
    camera.settledAt('peek');
    expect(w.frame!.detent).toBe('peek');
    expect(w.eased).toHaveLength(0);
  });

  it('a layout change arms the layout guard and refits the arrival camera first', () => {
    const { w, clock, camera } = harness();
    camera.layout();
    expect(camera.layoutGuardUntil).toBe(clock.now() + FIT_MS + 120);
    expect(w.eased).toEqual([cam(121.5)]);
    expect(w.calls).not.toContain('plan:false');
  });

  it('reframe keeps a selected stop in its band, and drops the selected frame when the stop has no location', () => {
    const { w, camera } = harness({ cameraIntent: undefined, selectedFocus: true, selectedOccurrence: 1 });
    camera.reframe();
    expect(w.frame!.camera).toEqual(cam(121.55, 16));
    expect(w.frame!.selectedCamera).toBe(true);
    expect(w.focusVisible).toEqual([true]);
    expect(w.eased).toEqual([cam(121.55, 16)]);
    const none = harness({ cameraIntent: undefined, selectedFocus: true, selectedOccurrence: 0 });
    none.camera.reframe();
    expect(none.w.frame!.selectedCamera).toBe(false);
    expect(none.w.focusVisible).toEqual([false]);
    expect(none.w.eased).toHaveLength(0);
  });

  it('reframe leaves a panned or ridden route alone', () => {
    const panned = harness({ follow: 'user' });
    panned.camera.reframe();
    const ridden = harness();
    ridden.w.riding = true;
    ridden.camera.reframe();
    expect([...panned.w.calls, ...ridden.w.calls]).toEqual([]);
  });
});

describe('features/route/camera: the restore guard', () => {
  it('recognizes the captured Stop camera arriving late, only within the fit duration and margin', () => {
    const { clock, camera } = harness();
    const stop = cam(121.45, 17, 50);
    camera.armRestoreGuard([stop]);
    expect(camera.staleStopCamera(cam(121.4501, 17, 50))).toBe(true);
    expect(camera.staleStopCamera(cam(121.46, 17, 50))).toBe(false);
    clock.advance(FIT_MS + 600);
    expect(camera.staleStopCamera(stop)).toBe(false);
  });

  it('compares cameras: our own fit exactly, a late Stop move loosely', () => {
    expect(sameCameraValue(cam(121.5), cam(121.5001))).toBe(true);
    expect(sameCameraValue(cam(121.5), cam(121.501))).toBe(false);
    expect(nearRestoreCamera(cam(121.5), cam(121.501))).toBe(true);
    expect(nearRestoreCamera(cam(121.5, 14, 0), cam(121.5, 14, 1))).toBe(false);
  });
});

describe('features/route/camera: every fit is a scene fit through the camera director (step 3.5c)', () => {
  it('asks for a scene fit from the live camera over the fit duration, owning every axis', () => {
    const { w, camera } = harness();
    camera.updateArrival();
    expect(w.intents).toEqual([
      {
        source: 'arrival',
        owns: ['center', 'zoom', 'bearing', 'tilt'],
        target: cam(121.5),
        scene: { kind: 'fit', from: LIVE },
        animation: 'ease',
        durationMs: FIT_MS,
      },
    ]);
  });
  it('names the fit: the whole route, a reframe and the selected stop', () => {
    const whole = harness({ cameraIntent: undefined });
    whole.camera.frameWholeRoute();
    expect(whole.w.intents.map(i => i.source)).toEqual(['route']);
    const reframe = harness({ cameraIntent: undefined, selectedOccurrence: null });
    reframe.camera.reframe(true);
    expect(reframe.w.intents.map(i => i.source)).toEqual(['route']);
    const selected = harness({ cameraIntent: undefined, selectedFocus: true, selectedOccurrence: 1 });
    selected.camera.reframe();
    expect(selected.w.intents.map(i => [i.source, i.scene?.kind])).toEqual([['selection', 'fit']]);
  });
  it('a selected stop with no honest band cancels the running fit (stop: scene), not the map', () => {
    const { w, camera } = harness({ cameraIntent: undefined, selectedFocus: true, selectedOccurrence: 1 });
    w.placed = { camera: cam(121.55, 16), visible: false };
    camera.reframe();
    expect(w.intents).toHaveLength(0);
    expect(w.calls).toContain('stop:scene');
  });
});

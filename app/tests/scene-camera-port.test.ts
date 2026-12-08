// @vitest-environment happy-dom
// The director's port (ui/scene-camera-port.ts, step 3.5c): a map move goes to the host's own port, a scene move to SceneController, the
// animator of the open place's camera on both hosts; interactivity (step 3.5d) to the host's port. Through fakes, then end to end over a real controller on a fake GL JS host (its
// per-frame tween) and a fake native host (one `animateCamera` command).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneCameraPort, type SceneAnimator } from '../src/ui/scene-camera-port';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { NO_INTERACTIVITY } from './support/interactivity';
import {
  CameraDirector,
  EVERY_AXIS,
  sceneAnchor,
  sceneFit,
  type CameraHostPort,
  type CameraMove,
  type CameraOutcome,
} from '../src/presentation/camera-director';
import type { Camera, SceneFrame } from '../src/core/scene';

const A: Camera = { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 };
const B: Camera = { center: [121.6, 25.1], zoom: 16, pitch: 10, bearing: 20 };
const LIVE: Camera = { center: [121.4, 24.9], zoom: 13, pitch: 45, bearing: -10 };

function fakes() {
  const log: string[] = [];
  const hostMoves: CameraMove[] = [];
  const host: CameraHostPort = {
    moveCamera: m => {
      hostMoves.push(m);
      return Promise.resolve('completed');
    },
    stopCamera: () => void log.push('host.stop'),
    setInteractive: on => void log.push(`host.interactive:${on}`),
    setRideGestures: on => void log.push(`host.ride:${on}`),
  };
  const calls: unknown[][] = [];
  const scene: SceneAnimator = {
    easeCameraFrom: (from, to, ms) => (calls.push(['ease', from, to, ms]), Promise.resolve('completed')),
    moveTarget: (to, ms) => (calls.push(['anchor', to, ms]), Promise.resolve('completed')),
    enterStop: (target, free, ms) => void calls.push(['open', target, free, ms]),
    cancelCameraAnimation: () => void log.push('scene.cancel'),
  };
  const port = new SceneCameraPort({
    host,
    scene,
    routeMotion: { stopRouteMotion: () => void log.push('endGesture') },
  });
  return { port, director: new CameraDirector({ port: () => port }), log, hostMoves, calls };
}

describe('SceneCameraPort: where each move goes', () => {
  it('a map move goes to the host port as it is, even with a place open (the compass on a route)', async () => {
    const { director, hostMoves, calls } = fakes();
    const outcome = await director.request({
      source: 'compass',
      owns: ['bearing'],
      target: { bearing: 0 },
      animation: 'ease',
      durationMs: 300,
      byUser: true,
    });
    expect(outcome).toBe('completed');
    expect(hostMoves).toEqual([{ source: 'compass', target: { bearing: 0 }, durationMs: 300, byUser: true }]);
    expect(calls).toEqual([]);
  });

  it('a scene fit eases the controller from its start; instant is 0 ms', () => {
    const { director, hostMoves, calls } = fakes();
    void director.request(sceneFit('route', A, B, 450));
    void director.request(sceneFit('arrival', LIVE, B, 450));
    void director.request(sceneFit('restore', A, B, 0));
    expect(calls).toEqual([
      ['ease', A, B, 450],
      ['ease', LIVE, B, 450],
      ['ease', A, B, 0],
    ]);
    expect(hostMoves).toEqual([]);
  });

  it('an anchor tweens the stop camera; an open enters the stop with its free camera and settle', async () => {
    const { director, calls } = fakes();
    void director.request(sceneAnchor('layout', B, 200));
    void director.request(sceneAnchor('selection', B, 0));
    const opened = director.request({
      source: 'selection',
      owns: EVERY_AXIS,
      target: B,
      scene: { kind: 'open', free: A },
      animation: 'ease',
      durationMs: 520,
    });
    void director.request({ source: 'route', owns: EVERY_AXIS, target: B, scene: { kind: 'open' }, animation: 'ease', durationMs: 520 });
    expect(calls).toEqual([
      ['anchor', B, 200],
      ['anchor', B, 0],
      ['open', B, A, 520],
      ['open', B, undefined, 520],
    ]);
    expect(await opened).toBe('superseded'); // the next open came first (bookkeeping: the first still ran)
  });

  it('copies what it hands on: a later change to the caller’s camera does not move the target', () => {
    const { director, calls } = fakes();
    const from: Camera = { ...A, center: [A.center[0], A.center[1]] };
    const to: Camera = { ...B, center: [B.center[0], B.center[1]] };
    void director.request(sceneFit('route', from, to, 450));
    from.center[0] = 0;
    to.center[0] = 0;
    expect(calls[0]).toEqual(['ease', A, B, 450]);
  });

  it('stop: the map by the host, a gesture as the app’s own, a scene fit by the controller', () => {
    const { director, log } = fakes();
    director.stop();
    director.stop('gesture');
    director.stop('scene');
    expect(log).toEqual(['host.stop', 'endGesture', 'scene.cancel']);
  });

  it('interactivity (step 3.5d) goes to the host port, never the scene animator', () => {
    const { director, log, calls } = fakes();
    director.interactive(false);
    director.interactive(true);
    expect(log).toEqual(['host.interactive:false', 'host.interactive:true']);
    expect(calls).toEqual([]);
  });
  it("the ride's gesture policy (step 3.5e) goes to the host port, never the scene animator", () => {
    const { director, log, calls } = fakes();
    director.rideGestures(true);
    director.rideGestures(false);
    expect(log).toEqual(['host.ride:true', 'host.ride:false']);
    expect(calls).toEqual([]);
  });
});

/** rAF on a queue the test runs, as the controller tests do. */
let frames: ((t: number) => void)[] = [];
const runFrames = (t: number) => {
  const q = frames;
  frames = [];
  q.forEach(f => f(t));
};
beforeEach(() => {
  frames = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A real controller over a fake host: GL JS (no animator: the controller steps the camera) or native (one command per transition). */
function scene(native = false) {
  let live: Camera = { ...LIVE };
  const applied: Camera[] = [];
  const commands: { frame: SceneFrame; ms: number; onEnd: (o: CameraOutcome) => void }[] = [];
  let nativeStops = 0;
  const host: SceneMapHost = {
    apply: f => {
      live = f.camera;
      applied.push(f.camera);
    },
    camera: () => live,
    setRouteMode() {},
    setMarchPaused() {},
    ...(native
      ? {
          animateCamera: (frame: SceneFrame, ms: number, onEnd: (o: CameraOutcome) => void) => void commands.push({ frame, ms, onEnd }),
          stopCamera: () => void nativeStops++,
        }
      : {}),
  };
  const ctl = new SceneController(host, undefined, NO_INTERACTIVITY);
  ctl.sheetPx = 480;
  ctl.peekPx = 150;
  ctl.fullPx = 800;
  ctl.hasPlace = true;
  ctl.setRoutePadding({ top: 112, left: 24, right: 24, bottomExtra: 24 });
  const hostPort: CameraHostPort = {
    moveCamera: () => Promise.resolve('completed'),
    stopCamera() {},
    setInteractive() {},
    setRideGestures() {},
  };
  const port = new SceneCameraPort({ host: hostPort, scene: ctl, routeMotion: { stopRouteMotion() {} } });
  return { ctl, director: new CameraDirector({ port: () => port }), applied, commands, nativeStops: () => nativeStops };
}

describe('SceneController as the scene animator', () => {
  it('GL JS: a fit tweens the stop and peek cameras to the target, frame by frame, and completes', async () => {
    const { ctl, director, applied } = scene();
    const done = director.request(sceneFit('route', A, B, 450));
    expect(ctl.isCameraMoving()).toBe(true);
    runFrames(performance.now() + 100);
    expect(applied.length).toBe(1);
    expect(applied[0]!.zoom).toBeGreaterThan(A.zoom);
    expect(applied[0]!.zoom).toBeLessThan(B.zoom);
    runFrames(performance.now() + 5000);
    expect(ctl.isCameraMoving()).toBe(false);
    expect(ctl.stop).toEqual(B);
    expect(ctl.free).toEqual(B);
    expect(await done).toBe('completed');
  });

  it('GL JS: stop(scene) interrupts the fit where it is; a ride owning the camera rejects it', async () => {
    const { ctl, director } = scene();
    const done = director.request(sceneFit('route', A, B, 450));
    director.stop('scene');
    expect(ctl.isCameraMoving()).toBe(false);
    expect(await done).toBe('interrupted');
    ctl.ride = { top: () => 200 };
    expect(await director.request(sceneFit('route', A, B, 450))).toBe('rejected');
  });

  it('GL JS: an instant fit lands at once; an anchor moves the stop camera only', async () => {
    const { ctl, director, applied } = scene();
    expect(await director.request(sceneFit('restore', A, B, 0))).toBe('completed');
    expect(applied.at(-1)).toEqual(B);
    ctl.free = { ...A, center: [A.center[0], A.center[1]] };
    const anchored = director.request(sceneAnchor('selection', A, 320));
    runFrames(performance.now() + 5000);
    expect(await anchored).toBe('completed');
    expect(ctl.stop).toEqual(A);
    expect(ctl.free).toEqual(A); // untouched by the anchor
    expect(await director.request(sceneAnchor('layout', B, 0))).toBe('completed');
    expect(ctl.stop).toEqual(B);
  });

  it('GL JS: cancelMotion interrupts a running anchor', async () => {
    const { ctl, director } = scene();
    const anchored = director.request(sceneAnchor('selection', B, 320));
    ctl.cancelMotion();
    expect(await anchored).toBe('interrupted');
  });

  it('native: a fit is one animateCamera command to the target frame, ending with the host’s outcome', async () => {
    const { ctl, director, commands } = scene(true);
    const done = director.request(sceneFit('route', A, B, 450));
    expect(commands).toHaveLength(1);
    expect(commands[0]!.frame.camera).toEqual(B);
    expect(commands[0]!.ms).toBe(450);
    expect(ctl.isCameraMoving()).toBe(true);
    commands[0]!.onEnd('interrupted');
    expect(ctl.isCameraMoving()).toBe(false);
    expect(await done).toBe('interrupted');
    const next = director.request(sceneFit('route', B, A, 450));
    commands[1]!.onEnd('completed');
    expect(await next).toBe('completed');
  });

  it('native: stop(scene) stops the running command; a newer command interrupts the older one’s end', async () => {
    const { director, commands, nativeStops } = scene(true);
    const first = director.request(sceneAnchor('selection', A, 320));
    const second = director.request(sceneFit('route', A, B, 450));
    expect(commands).toHaveLength(2);
    commands[0]!.onEnd('completed'); // stale: the second replaced it
    director.stop('scene');
    expect(nativeStops()).toBe(1);
    expect(await first).toBe('superseded');
    expect(await second).toBe('interrupted');
  });
});

// @vitest-environment happy-dom
// SceneController's interactivity (ui/controller.ts, step 3.5d): whether the map takes gestures goes through the camera director
// (presentation/camera-director) to the host's port (ui/scene-camera-port), never to the map host directly. On while the stop sheet rests
// at a detent, off while it is between detents, on throughout the route screen (from the moment it is entered) and on the plain map; a setting reaches the port only
// when it changes (the controller's threshold), not every frame of a drag. The same on a GL JS host and a native one (an animator).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { SceneCameraPort } from '../src/ui/scene-camera-port';
import { CameraDirector, type CameraHostPort } from '../src/presentation/camera-director';
import type { Camera, SceneFrame } from '../src/core/scene';
import type { CameraOutcome } from '../src/renderer-api';

const STOP: Camera = { center: [121.5, 25.03], zoom: 18, pitch: 60, bearing: 0 };
const FREE: Camera = { center: [121.5, 25.03], zoom: 15, pitch: 0, bearing: 0 };

let frames: ((t: number) => void)[] = [];
const runFrames = (t: number) => {
  const q = frames;
  frames = [];
  q.forEach(f => f(t));
};
/** Every queued frame, until none is left (a settle's steps): its end. */
const settleAll = () => {
  for (let i = 0; i < 50 && frames.length; i++) runFrames(performance.now() + 5000);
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

/** A real controller and director over a fake host: `native` gives it an animator, as RendererMapHost has. */
function setup(native: boolean) {
  let live: Camera = { ...FREE };
  const interactive: boolean[] = [];
  const host: SceneMapHost = {
    apply: (f: SceneFrame) => void (live = f.camera),
    camera: () => live,
    setRouteMode() {},
    setMarchPaused() {},
    ...(native
      ? {
          animateCamera: (f: SceneFrame, _ms: number, onEnd: (o: CameraOutcome) => void) => {
            live = f.camera;
            onEnd('completed');
          },
          stopCamera() {},
        }
      : {}),
  };
  // The host's own port: on GL JS the adapter's setInteractive behind GlCameraPort, on native RendererMapHost's.
  const hostPort: CameraHostPort = {
    moveCamera: () => Promise.resolve('completed'),
    stopCamera() {},
    setInteractive: on => void interactive.push(on),
    setRideGestures() {},
  };
  let port: SceneCameraPort | null = null;
  const director = new CameraDirector({ port: () => port });
  const ctl = new SceneController(host, undefined, director);
  port = new SceneCameraPort({ host: hostPort, scene: ctl, routeMotion: { stopRouteMotion() {} } });
  ctl.sheetPx = 480;
  ctl.peekPx = 150;
  ctl.fullPx = 800;
  return { ctl, interactive };
}

describe.each([
  ['GL JS', false],
  ['native', true],
])('SceneController interactivity through the director (%s)', (_name, native) => {
  /** A place open, its sheet dragged between detents: gestures off. */
  function midDrag(native: boolean) {
    const t = setup(native);
    t.ctl.enterStop(STOP, FREE, 0);
    settleAll();
    t.ctl.setDragging(true);
    t.ctl.setP(0.5);
    runFrames(performance.now());
    expect(t.interactive.at(-1)).toBe(false);
    t.interactive.length = 0;
    return t;
  }

  it('a place opening switches gestures on at once, even from mid-drag', () => {
    const { ctl, interactive } = midDrag(native);
    ctl.setDragging(false);
    ctl.enterStop(STOP, FREE, 0);
    expect(interactive).toEqual([true]);
    settleAll();
    expect(interactive.every(on => on)).toBe(true);
  });

  it('entering the route screen mid-drag switches them on at once, before any frame, and they stay on', () => {
    const { ctl, interactive } = midDrag(native);
    ctl.setRoutePadding({ top: 112, left: 24, right: 24, bottomExtra: 24 });
    expect(interactive).toEqual([true]);
    ctl.setP(0.4);
    runFrames(performance.now());
    expect(interactive).toEqual([true]);
    // A new band on the route screen is not a new entry: nothing is sent.
    ctl.setRoutePadding({ top: 120, left: 24, right: 24, bottomExtra: 24 });
    expect(interactive).toEqual([true]);
  });

  it('a drag between detents switches them off once, a settle at a detent back on once', () => {
    const { ctl, interactive } = setup(native);
    ctl.enterStop(STOP, FREE, 0);
    settleAll();
    interactive.length = 0;
    ctl.setDragging(true);
    for (const p of [0.9, 0.7, 0.5, 0.3]) {
      ctl.setP(p);
      runFrames(performance.now());
    }
    expect(interactive).toEqual([false]);
    ctl.setDragging(false);
    ctl.settle(0, 200);
    settleAll();
    expect(ctl.p).toBe(0);
    expect(interactive).toEqual([false, true]);
  });

  it('on the route screen the map takes gestures at every sheet position', () => {
    const { ctl, interactive } = setup(native);
    ctl.enterStop(STOP, FREE, 0);
    settleAll();
    ctl.setRoutePadding({ top: 112, left: 24, right: 24, bottomExtra: 24 });
    interactive.length = 0;
    ctl.setDragging(true);
    for (const p of [0.8, 0.5, 0.1]) {
      ctl.setP(p);
      runFrames(performance.now());
    }
    expect(interactive).toEqual([]);
  });

  it('leaving the place, or showing the plain map, switches them on, even mid-drag', () => {
    const { ctl, interactive } = setup(native);
    ctl.enterStop(STOP, FREE, 0);
    settleAll();
    ctl.setDragging(true);
    ctl.setP(0.5);
    runFrames(performance.now());
    expect(interactive.at(-1)).toBe(false);
    ctl.exitStop();
    expect(interactive.at(-1)).toBe(true);
    ctl.enterStop(STOP, FREE, 0);
    settleAll();
    ctl.setDragging(true);
    ctl.setP(0.5);
    runFrames(performance.now());
    expect(interactive.at(-1)).toBe(false);
    ctl.showFreeMap(FREE);
    expect(interactive.at(-1)).toBe(true);
  });
});

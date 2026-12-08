import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { NO_INTERACTIVITY } from './support/interactivity';

/** The chevron march repaints the whole map, so it is held while the sheet moves. These pin down when the hold is released. */
let frames: Array<(t: number) => void> = [];
const runFrames = (t: number) => {
  const q = frames;
  frames = [];
  q.forEach(f => f(t));
};
function setup() {
  const paused: boolean[] = [];
  const adapter = {
    apply() {},
    camera: () => ({ center: [121.5, 25.03], zoom: 18, pitch: 60, bearing: 0 }),
    setMarchPaused: (v: boolean) => {
      paused.push(v);
    },
  } as unknown as SceneMapHost;
  const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
  ctl.hasPlace = true;
  ctl.sheetPx = 480;
  ctl.peekPx = 150;
  ctl.fullPx = 800;
  return { ctl, paused, last: () => paused[paused.length - 1] };
}
beforeEach(() => {
  frames = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = [];
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chevron march pause', () => {
  it('holds while a settle runs and resumes when it finishes', () => {
    const { ctl, last } = setup();
    ctl.p = 0;
    ctl.settle(1, 300);
    expect(last()).toBe(true);
    runFrames(performance.now() + 5000);
    expect(ctl.p).toBe(1);
    expect(last()).toBe(false);
  });
  it('holds for the whole drag, then through the release settle', () => {
    const { ctl, last } = setup();
    ctl.p = 0;
    ctl.setDragging(true);
    expect(last()).toBe(true);
    ctl.setDragging(false);
    ctl.release(900); // flick toward the map
    expect(last()).toBe(true);
    runFrames(performance.now() + 5000);
    expect(last()).toBe(false);
  });
  it('closing the stop mid-settle releases the pause (the settle never completes)', () => {
    const { ctl, paused, last } = setup();
    ctl.p = -1;
    ctl.settle(1, 300); // closePlace(): ~600 ms settle from full height
    expect(last()).toBe(true);
    ctl.exitStop(); // its 340 ms timer fires first and cancels the animation
    expect(last()).toBe(false);
    expect(ctl.dragging).toBe(false);
    expect(paused.length).toBeGreaterThan(1);
  });
});

describe('stop view has no peek of its own', () => {
  it('hands a release toward peek to the stop (it closes); without the hook the sheet settles to peek', () => {
    const { ctl } = setup();
    let closes = 0;
    ctl.onReleaseToPeek = () => (closes++, true);
    ctl.p = 0;
    ctl.setDragging(true);
    ctl.setP(0.6);
    ctl.setDragging(false);
    ctl.release(900); // a fling down from mid
    expect(closes).toBe(1);
    expect(ctl.isSettling()).toBe(false);

    const route = setup().ctl;
    route.p = 0;
    route.setDragging(true);
    route.setDragging(false);
    route.release(900);
    runFrames(performance.now() + 5000);
    expect(route.p).toBe(1);
  });

  it('stops a fling from full at mid: only a drag from mid or lower closes', () => {
    const { ctl } = setup();
    let closes = 0;
    ctl.onReleaseToPeek = () => (closes++, true);
    ctl.p = -1;
    ctl.setDragging(true);
    ctl.setP(0.2);
    ctl.setDragging(false);
    ctl.release(2000);
    expect(closes).toBe(0);
    runFrames(performance.now() + 5000);
    expect(ctl.p).toBe(0);
  });
});

describe('closing a place without a native animator (GL JS)', () => {
  it('eases the camera flat with the sheet instead of snapping when the stop is left', () => {
    vi.stubGlobal('cancelAnimationFrame', () => {}); // the shared stub drops every queued frame, the camera ease's too
    const applied: { pitch: number }[] = [];
    let cam = { center: [121.517, 25.046] as [number, number], zoom: 16.7, pitch: 60, bearing: -21 };
    const adapter = {
      apply: (f: { camera: typeof cam }) => {
        cam = f.camera;
        applied.push(f.camera);
      },
      setMarchPaused() {},
      camera: () => cam,
    } as unknown as SceneMapHost;
    const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
    ctl.sheetPx = 480;
    ctl.peekPx = 150;
    ctl.fullPx = 800;
    const free = { center: [121.51, 25.04] as [number, number], zoom: 16, pitch: 0, bearing: 0 };
    const stop = { ...cam };
    ctl.enterStop(stop, free);
    runFrames(performance.now() + 5000);
    cam = stop; // the map shows the stop, tilted
    applied.length = 0;
    const t0 = performance.now();
    ctl.closeTo(300);
    runFrames(t0 + 150);
    const mid = applied.at(-1)!.pitch;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(60);
    runFrames(t0 + 5000);
    expect(applied.at(-1)).toMatchObject({ pitch: 0, zoom: 16, center: free.center });
  });
});

describe('native camera over a settle', () => {
  function native() {
    const animations: { camera: unknown; paddingBottom: number; ms: number }[] = [];
    const applied: unknown[] = [];
    const adapter = {
      apply: (f: { camera: unknown }) => applied.push(f.camera),
      setMarchPaused() {},
      camera: () => ({ center: [121.5, 25.03], zoom: 16, pitch: 0, bearing: 0 }),
      animateCamera: (f: { camera: unknown; paddingBottom: number }, ms: number, onEnd: () => void) => {
        animations.push({ camera: f.camera, paddingBottom: f.paddingBottom, ms });
        onEnd();
      },
      stopCamera: () => stops.push(1),
    } as unknown as SceneMapHost;
    const stops: number[] = [];
    const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
    ctl.sheetPx = 480;
    ctl.peekPx = 150;
    ctl.fullPx = 800;
    return { ctl, animations, applied, stops };
  }

  it('opens a stop as one native animation into the stop framing, started with the sheet, not a jump when it stops', () => {
    const { ctl, animations } = native();
    const stop = { center: [121.517, 25.046] as [number, number], zoom: 16.7, pitch: 60, bearing: -21 };
    ctl.enterStop(stop, { center: [121.51, 25.04], zoom: 16, pitch: 0, bearing: 0 });
    expect(animations).toHaveLength(1);
    expect(animations[0]).toMatchObject({ camera: stop, paddingBottom: 480, ms: 520 });
    runFrames(performance.now() + 5000);
    expect(ctl.p).toBe(0);
    expect(animations).toHaveLength(1); // nothing more at the end of the settle
  });

  it('applies no map-view frame before the open animation (the band change was an instant jump before the sheet showed)', () => {
    const { ctl, applied, animations } = native();
    ctl.enterStop(
      { center: [121.517, 25.046], zoom: 16.7, pitch: 60, bearing: -21 },
      { center: [121.51, 25.04], zoom: 16, pitch: 0, bearing: 0 },
    );
    expect(applied).toHaveLength(0);
    expect(animations).toHaveLength(1);
  });

  it('closes a place in one movement: one animation to the plain map framing, which the free map then shows unchanged', () => {
    const { ctl, applied, animations, stops } = native();
    const free = { center: [121.51, 25.04] as [number, number], zoom: 16, pitch: 0, bearing: 0 };
    ctl.enterStop({ center: [121.517, 25.046], zoom: 16.7, pitch: 60, bearing: -21 }, free);
    runFrames(performance.now() + 5000);
    const before = animations.length;
    expect(ctl.closeTo(300)).toBe(300);
    expect(animations.slice(before)).toEqual([{ camera: free, paddingBottom: 34, ms: 300 }]); // the plain map's band, not the stop peek's 150
    runFrames(performance.now() + 5000);
    ctl.exitStop();
    ctl.showFreeMap(free);
    expect(animations.slice(before)).toHaveLength(1);
    // The free map's frame is the animation's target: a native host drops it (same camera, same band).
    expect(applied.at(-1)).toEqual(free);
    expect(stops).toHaveLength(0);
  });

  it('closes from the lowest detent with one animation of the band alone, and from full in the longer settle', () => {
    const free = { center: [121.51, 25.04] as [number, number], zoom: 16, pitch: 0, bearing: 0 };
    const lowest = native();
    lowest.ctl.enterStop({ center: [121.517, 25.046], zoom: 16.7, pitch: 60, bearing: -21 }, free);
    runFrames(performance.now() + 5000);
    lowest.ctl.settle(1, 300);
    runFrames(performance.now() + 5000);
    const at = lowest.animations.length;
    expect(lowest.ctl.closeTo(300)).toBe(105);
    expect(lowest.animations.slice(at)).toEqual([{ camera: free, paddingBottom: 34, ms: 105 }]);

    const full = native();
    full.ctl.enterStop({ center: [121.517, 25.046], zoom: 16.7, pitch: 60, bearing: -21 }, free);
    runFrames(performance.now() + 5000);
    full.ctl.settle(-1, 300);
    runFrames(performance.now() + 5000);
    expect(full.ctl.closeTo(300)).toBe(600);
    expect(full.animations.at(-1)).toMatchObject({ paddingBottom: 34, ms: 600 });
  });

  it('keeps the framing through a settle within the same detent (main to full leaves the map fixed)', () => {
    const { ctl, animations } = native();
    ctl.enterStop(
      { center: [121.517, 25.046], zoom: 16.7, pitch: 60, bearing: -21 },
      { center: [121.51, 25.04], zoom: 16, pitch: 0, bearing: 0 },
    );
    runFrames(performance.now() + 5000);
    ctl.settle(-1, 300);
    runFrames(performance.now() + 5000);
    ctl.settle(0, 300);
    runFrames(performance.now() + 5000);
    expect(animations).toHaveLength(1); // only the open
    // Down to the map view is a new framing again: one animation back to the free camera.
    ctl.settle(1, 300);
    expect(animations).toHaveLength(2);
    expect(animations[1]).toMatchObject({ paddingBottom: 150, camera: { zoom: 16, pitch: 0 } });
  });
});

describe('sheet motion reports', () => {
  it('tells the adapter when the sheet moves (with its tallest height on the way) and when it rests', () => {
    const motion: (string | number)[] = [];
    const adapter = {
      apply() {},
      setMarchPaused() {},
      camera: () => ({ center: [121.5, 25.03], zoom: 16, pitch: 0, bearing: 0 }),
      sheetMotion: (moving: boolean, h?: number) => motion.push(moving ? `move ${h}` : 'rest'),
    } as unknown as SceneMapHost;
    const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
    ctl.hasPlace = true;
    ctl.sheetPx = 480;
    ctl.peekPx = 150;
    ctl.fullPx = 800;
    ctl.p = 1;
    ctl.settle(0, 300);
    runFrames(performance.now() + 5000);
    expect(motion).toEqual(['move 480', 'rest']);
    // A drag reports the full height (it can go anywhere), and its release settle rests at the end.
    ctl.setDragging(true);
    ctl.setDragging(false);
    ctl.release(900);
    runFrames(performance.now() + 5000);
    expect(motion.slice(2)).toEqual(['move 800', 'rest', 'move 480', 'rest']);
  });
});

describe('settle frames', () => {
  it('renders each step in its own frame (not the step before it), and reports the settle while it runs', () => {
    const { ctl } = setup();
    const shown: number[] = [];
    ctl.onFrame = (_f, p) => shown.push(p);
    ctl.p = 1;
    ctl.settle(0, 520);
    expect(ctl.settleMotion()).toEqual({ to: 0, ms: 520 });
    const t0 = performance.now();
    runFrames(t0 + 100);
    expect(ctl.p).toBeLessThan(1);
    expect(shown.at(-1)).toBe(ctl.p);
    runFrames(t0 + 600);
    expect(ctl.p).toBe(0);
    expect(shown.at(-1)).toBe(0);
    expect(ctl.settleMotion()).toBeNull();
  });
});

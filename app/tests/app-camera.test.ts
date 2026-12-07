import { describe, it, expect } from 'vitest';
import { AppCamera, SETTLE_MS } from '../src/presentation/app-camera';

/** A fake animation-frame clock: `frame(ms)` advances time and runs the callbacks queued before it. */
function clock() {
  let t = 0,
    q: (() => void)[] = [];
  return {
    raf: (f: () => void) => q.push(f),
    now: () => t,
    frame(ms = 16) {
      t += ms;
      const run = q;
      q = [];
      for (const f of run) f();
    },
    get queued() {
      return q.length;
    },
  };
}

describe('AppCamera', () => {
  it('is not moving until a scene frame moves the camera', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    expect(cam.moving).toBe(false);
    expect(c.queued).toBe(0);
  });

  it('stays moving through an animation of one jumpTo per frame and settles once after it', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    let settles = 0;
    cam.onSettle(() => settles++);
    for (let k = 0; k < 30; k++) {
      cam.moved();
      expect(cam.moving).toBe(true);
      c.frame();
    }
    expect(settles).toBe(0);
    for (let k = 0; k < 10; k++) c.frame();
    expect(cam.moving).toBe(false);
    expect(settles).toBe(1);
    expect(c.queued).toBe(0); // no frame loop left running
  });

  it('tolerates the scene callback running before or after its own tick within a frame', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    let settles = 0;
    cam.onSettle(() => settles++);
    cam.moved();
    // alternate: moved() before the tick of a frame (queued after it), then after it
    for (let k = 0; k < 20; k++) {
      if (k % 2) c.raf(() => cam.moved());
      c.frame();
      if (!(k % 2)) cam.moved();
    }
    expect(settles).toBe(0);
  });

  it('does not settle between the steps of a 30 fps ride on a 120 Hz screen, nor on slow frames', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    let settles = 0;
    cam.onSettle(() => settles++);
    for (let k = 0; k < 40; k++) {
      if (k % 4 === 0) cam.moved(); // a step every 4 frames of 8 ms
      c.frame(8);
    }
    expect(settles).toBe(0);
    for (let k = 0; k < 10; k++) {
      cam.moved(); // a slow device: 150 ms frames, a jumpTo in each
      c.frame(150);
    }
    expect(settles).toBe(0);
  });

  it(`settles after ${SETTLE_MS} ms and two quiet frames, whichever is later`, () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    let settles = 0;
    cam.onSettle(() => settles++);
    cam.moved();
    c.frame(10);
    c.frame(10);
    c.frame(10);
    expect(settles).toBe(0); // two quiet frames but only 30 ms
    while (c.queued) c.frame(10);
    expect(settles).toBe(1);
    expect(c.now()).toBeGreaterThanOrEqual(SETTLE_MS);
    cam.moved();
    c.frame(200);
    expect(settles).toBe(1); // one quiet frame is not enough, however long
    c.frame(200);
    expect(settles).toBe(2);
  });

  it('waits a raised settle time: a low-power ride stepping every 66 ms does not settle between its steps', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    cam.settleMs = 150;
    let settles = 0;
    cam.onSettle(() => settles++);
    for (let step = 0; step < 5; step++) {
      cam.moved();
      for (let k = 0; k < 4; k++) c.frame(16.5); // one 66 ms step: four display frames
    }
    expect(settles).toBe(0);
    while (c.queued) c.frame(16.5);
    expect(settles).toBe(1);
  });

  it('unsubscribes', () => {
    const c = clock(),
      cam = new AppCamera(c.raf, c.now);
    let settles = 0;
    const off = cam.onSettle(() => settles++);
    off();
    cam.moved();
    for (let k = 0; k < 10; k++) c.frame(20);
    expect(settles).toBe(0);
  });
});

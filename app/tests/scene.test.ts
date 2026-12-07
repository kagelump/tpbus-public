import { describe, expect, it } from 'vitest';
import { OPEN_STOP_MIN_ZOOM, onScreen, openStopMapCamera, sceneAt, type Camera } from '../src/core/scene';

describe('openStopMapCamera (#139)', () => {
  const live: Camera = { center: [121.5, 25.0], zoom: 14.2, pitch: 30, bearing: 12 };
  const far: [number, number] = [121.6, 25.13];

  it("keeps the user's own view when the stop is already on screen", () => {
    const c = openStopMapCamera(live, far, true);
    expect(c).toEqual(live);
    c.center[0] = 0; // a copy: the caller's live camera is never aliased into saved frames
    expect(live.center[0]).toBe(121.5);
  });

  it('frames an off-screen stop top-down at street zoom, so revealing the map lands at the stop', () => {
    expect(openStopMapCamera(live, far, false)).toEqual({ center: far, zoom: OPEN_STOP_MIN_ZOOM, pitch: 0, bearing: 0 });
    expect(openStopMapCamera({ ...live, zoom: 17.5 }, far, false).zoom).toBe(17.5);
  });

  it('the fully revealed map is centred on the stop, not where the map was left', () => {
    const free = openStopMapCamera(live, far, false);
    expect(sceneAt(1, 400, far, free).camera.center).toEqual(far);
    expect(sceneAt(1, 400, far, live).camera.center).toEqual(live.center); // what the bug did
  });
});

describe('onScreen', () => {
  const vp = { w: 390, h: 780, top: 96 };
  it('is the canvas below the top bar, edges included', () => {
    expect(onScreen({ x: 195, y: 400 }, vp)).toBe(true);
    expect(onScreen({ x: 0, y: 96 }, vp)).toBe(true);
    expect(onScreen({ x: 390, y: 780 }, vp)).toBe(true);
  });
  it('excludes points under the top bar, off the canvas, or not projectable', () => {
    expect(onScreen({ x: 195, y: 40 }, vp)).toBe(false);
    expect(onScreen({ x: -1, y: 400 }, vp)).toBe(false);
    expect(onScreen({ x: 400, y: 400 }, vp)).toBe(false);
    expect(onScreen({ x: 195, y: 781 }, vp)).toBe(false);
    expect(onScreen({ x: NaN, y: 400 }, vp)).toBe(false);
    expect(onScreen({ x: 195, y: Infinity }, vp)).toBe(false);
  });
});

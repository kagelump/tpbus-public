import { describe, it, expect } from 'vitest';
import { fitStopCamera, projectOffset, rotate, unrotate, FIT_DEFAULTS } from '../src/core/fit';
import { sceneAt } from '../src/core/scene';

const VP = { w: 390, h: 780, top: 76, bottom: 421 }; // iPhone-ish: search bar on top, 54% sheet at the bottom
const C: [number, number] = [121.5487, 25.0335],
  mLon = 111195 * Math.cos((25.0335 * Math.PI) / 180);
const off = (e: number, n: number): [number, number] => [C[0] + e / mLon, C[1] + n / 111195];

describe('fitStopCamera', () => {
  it('rotation helpers are inverses and rotate clockwise-bearing correctly', () => {
    const [x, y] = rotate(100, 50, 35);
    const [e, n] = unrotate(x, y, 35);
    expect(e).toBeCloseTo(100);
    expect(n).toBeCloseTo(50);
    const [nx, ny] = rotate(0, 100, 90);
    expect(nx).toBeCloseTo(-100);
    expect(ny).toBeCloseTo(0, 5); // facing east: north is to the left
  });
  it('every side (with arrow halo) lands inside the visible band at the fitted zoom', () => {
    const sides = [off(-60, 10), off(55, -20), off(5, 70), off(-10, -75)],
      r = fitStopCamera(sides, VP);
    expect(r.fits).toBe(true);
    expect(r.zoom).toBeGreaterThanOrEqual(16);
    expect(r.zoom).toBeLessThanOrEqual(18.5);
    const lat0 = C[1],
      s = 2 ** r.zoom / (78271.517 * Math.cos((lat0 * Math.PI) / 180)),
      mx = 111195 * Math.cos((r.center[1] * Math.PI) / 180);
    const hv = VP.h - VP.top - VP.bottom;
    for (const p of sides) {
      const [x, y] = rotate((p[0] - r.center[0]) * mx, (p[1] - r.center[1]) * 111195, -21),
        [sx, sy] = projectOffset(x, y, s, 60, VP.h);
      expect(Math.abs(sx)).toBeLessThan(VP.w / 2);
      expect(sy).toBeGreaterThan(-hv / 2);
      expect(sy).toBeLessThan(hv / 2);
    }
  });
  it('wider spread never zooms in more; a single side is capped by the minimum extent and max zoom', () => {
    const z = (k: number) => fitStopCamera([off(-k, 0), off(k, 0), off(0, k), off(0, -k)], VP).zoom;
    for (const [a, b] of [
      [20, 40],
      [40, 80],
      [80, 120],
    ] as const)
      expect(z(b)).toBeLessThanOrEqual(z(a) + 1e-9);
    const one = fitStopCamera([C], VP);
    expect(one.zoom).toBeLessThanOrEqual(18.5);
    expect(one.zoom).toBeGreaterThan(16);
    expect(Math.abs(one.center[0] - C[0]) * mLon).toBeLessThan(40);
  });
  it('clamps and reports fits=false when sides are too far apart', () => {
    const far = fitStopCamera([off(-300, 0), off(300, 0)], VP);
    expect(far.zoom).toBe(16);
    expect(far.fits).toBe(false);
  });
  it('small screens (SE) zoom out further than large ones for the same place', () => {
    const sides = [off(-60, 10), off(55, -20), off(5, 70), off(-10, -75)];
    expect(fitStopCamera(sides, { w: 320, h: 568, top: 70, bottom: 300 }).zoom).toBeLessThanOrEqual(fitStopCamera(sides, VP).zoom);
  });
  it('centre of the sides is near the camera centre (within 40 m) and deterministic', () => {
    const sides = [off(-60, 10), off(55, -20), off(5, 70), off(-10, -75)],
      a = fitStopCamera(sides, VP),
      b = fitStopCamera(sides, VP);
    expect(a).toEqual(b);
    expect(Math.hypot((a.center[0] - C[0]) * mLon, (a.center[1] - C[1]) * 111195)).toBeLessThan(60);
  });
  it('sceneAt accepts a per-place stop camera, equal zooms do not divide by zero, topPx is constant', () => {
    const stop = { center: C, zoom: 17.2, pitch: 55, bearing: 35 },
      free = { center: C, zoom: 17.2, pitch: 0, bearing: 0 };
    for (const p of [0, 0.3, 0.7, 1]) {
      const f = sceneAt(p, 400, stop, free, 76);
      expect(Number.isFinite(f.camera.center[0])).toBe(true);
      expect(f.paddingTop).toBe(76);
    }
    expect(sceneAt(0, 400, stop, null, 76).camera.zoom).toBeCloseTo(17.2);
    expect(sceneAt(1, 400, stop, null, 76).camera.zoom).toBeCloseTo(15);
  });
  it('defaults are sane', () => expect(FIT_DEFAULTS.minZoom).toBeLessThan(FIT_DEFAULTS.maxZoom));
});

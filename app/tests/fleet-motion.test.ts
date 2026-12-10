// The GL map's fleet motion (core/fleet-motion.ts): the port of Android's FleetStore motion, so web and native place a bus at the
// same point from the same track (renderer contract §7).
import { describe, expect, it } from 'vitest';
import type { VehicleKey } from '../src/core/prediction/types';
import type { MotionKnot, MotionPath, VehicleTrack } from '../src/renderer-api';
import { FADE_MS, FleetMotion, pathPoint, sampleMotion, trackPosition, type FleetTrack } from '../src/core/fleet-motion';

const T0 = 1_800_000_000_000;
// About 1 km due east: a degree of longitude at 25° N is ~100.9 km.
const path: MotionPath = {
  ref: { generation: 1, id: 'tpe:R1:0~0' },
  points: [
    [121.5, 25],
    [121.51, 25],
  ],
  cumulativeMetres: [0, 1000],
};
const knot = (atEpochMs: number, distanceMetres: number, speedMetresPerSecond = 10, breakBefore = false): MotionKnot => ({
  atEpochMs,
  distanceMetres,
  speedMetresPerSecond,
  ...(breakBefore ? { breakBefore } : {}),
});
function onPath(id: string, knots: MotionKnot[], extra: Partial<VehicleTrack> = {}): FleetTrack {
  return {
    track: {
      id: `tpe:${id}` as VehicleKey,
      role: 'context',
      label: '307',
      feedId: 'tpe',
      validUntilEpochMs: T0 + 60_000,
      correction: 'continuous',
      pathRef: path.ref,
      knots,
      ...extra,
    } as VehicleTrack,
    path,
  };
}
const lonAt = (metres: number) => 121.5 + metres / 100_000;

describe('sampleMotion', () => {
  const knots = [knot(T0, 0), knot(T0 + 10_000, 100), knot(T0 + 20_000, 100, 0, true), knot(T0 + 30_000, 300)];
  it('runs the Hermite curve through the knots and holds at either end', () => {
    expect(sampleMotion(knots, T0 - 1).distance).toBe(0);
    expect(sampleMotion(knots, T0 + 5000).distance).toBeCloseTo(50);
    expect(sampleMotion(knots, T0 + 10_000).distance).toBe(100);
    expect(sampleMotion(knots, T0 + 40_000)).toMatchObject({ distance: 300, speed: 0, epoch: 1 });
  });
  it('holds before a break, and counts the breaks it is past', () => {
    expect(sampleMotion(knots, T0 + 15_000)).toMatchObject({ distance: 100, speed: 0, epoch: 0 });
    expect(sampleMotion(knots, T0 + 25_000).epoch).toBe(1);
  });
});

it('places a point along a path with the heading of its segment', () => {
  const p = pathPoint(path, 250);
  expect(p.at[0]).toBeCloseTo(121.5025, 6);
  expect(p.headingDeg).toBeCloseTo(90);
  expect(pathPoint(path, 5000).at[0]).toBe(121.51); // clamped to the path's end
});

it("answers a track's unsmoothed position (the framing watches), with its convoy offset", () => {
  const t = onPath('a', [knot(T0, 100, 0)], { offsetMetres: [0, 111.32] });
  const p = trackPosition(t, T0)!;
  expect(p[0]).toBeCloseTo(lonAt(100), 6);
  expect(p[1]).toBeCloseTo(25.001, 6);
  expect(trackPosition({ ...t, path: null }, T0)).toBeNull();
});

describe('FleetMotion', () => {
  it('fades a new bus in over 600 ms and steps it along its track', () => {
    const m = new FleetMotion();
    m.commit([onPath('a', [knot(T0, 0), knot(T0 + 10_000, 100)])]);
    const [first] = m.step(T0);
    expect(first).toMatchObject({ s: 0, fade: 0 });
    m.step(T0 + FADE_MS / 2);
    const [later] = m.step(T0 + FADE_MS);
    expect(later!.fade).toBe(1);
    expect(later!.lon).toBeCloseTo(lonAt(later!.s!), 8);
    expect(later!.s!).toBeGreaterThan(0);
    expect(m.animating(T0 + FADE_MS)).toBe(true); // its knots still move
  });

  it('glides a small correction instead of jumping, never backwards, and snaps a large one with a new fade', () => {
    const m = new FleetMotion();
    m.commit([onPath('a', [knot(T0, 100, 0)])]);
    m.step(T0);
    m.step(T0 + 1000);
    m.commit([onPath('a', [knot(T0, 140, 0)])]);
    const [glided] = m.step(T0 + 1100);
    expect(glided!.s!).toBeGreaterThan(100);
    expect(glided!.s!).toBeLessThan(140);
    expect(glided!.fade).toBe(1);
    m.commit([onPath('a', [knot(T0, 90, 0)])]); // a correction back: held where it is
    expect(m.step(T0 + 1200)[0]!.s!).toBeGreaterThanOrEqual(glided!.s!);
    m.commit([onPath('a', [knot(T0, 900, 0)])]);
    expect(m.step(T0 + 1300)[0]).toMatchObject({ s: 900, fade: 0 });
  });

  it('fades a dropped bus out where it was over 600 ms, and an expired one over 250 ms', () => {
    const m = new FleetMotion();
    m.commit([onPath('a', [knot(T0, 100, 0)]), onPath('b', [knot(T0, 200, 0)], { validUntilEpochMs: T0 + 1000 })]);
    m.step(T0);
    m.step(T0 + 700);
    m.commit([onPath('b', [knot(T0, 200, 0)], { validUntilEpochMs: T0 + 1000 })]);
    const dropping = m.step(T0 + 1000);
    expect(dropping.map(v => [v.track.id, v.s])).toEqual([['tpe:a', 100]]); // b expired at once: its 250 ms start now
    expect(dropping[0]!.fade).toBeCloseTo(1 - 300 / FADE_MS);
    expect(m.step(T0 + 1300).map(v => v.track.id)).toEqual([]);
    expect(m.size).toBe(0);
  });

  it('re-places every bus after a long gap (a hidden page) rather than gliding there', () => {
    const m = new FleetMotion();
    m.commit([onPath('a', [knot(T0, 0), knot(T0 + 100_000, 1000)], { validUntilEpochMs: T0 + 100_000 })]);
    m.step(T0);
    m.step(T0 + 700);
    const [after] = m.step(T0 + 60_000);
    expect(after!.s!).toBeCloseTo(sampleMotion([knot(T0, 0), knot(T0 + 100_000, 1000)], T0 + 60_000).distance);
  });

  it('draws a point track at its coordinate and heading, in id order', () => {
    const m = new FleetMotion();
    const point = (id: string, lon: number): FleetTrack => ({
      track: {
        id: `tpe:${id}` as VehicleKey,
        role: 'context',
        label: '',
        feedId: 'tpe',
        validUntilEpochMs: T0 + 60_000,
        correction: 'snap',
        pointPosition: { coordinate: [lon, 25], headingDeg: 45 },
      },
      path: null,
    });
    m.commit([point('b', 121.6), point('a', 121.5)]);
    expect(m.step(T0).map(v => [v.track.id, v.lon, v.headingDeg, v.s])).toEqual([
      ['tpe:a', 121.5, 45, null],
      ['tpe:b', 121.6, 45, null],
    ]);
  });
});

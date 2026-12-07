import { describe, expect, it } from 'vitest';
import { chevronSlots, chevronScale, chevronMetres, densifyLane, sampleAt, marchMetresPerSecond, zoomStrength } from '../src/core/chevrons';
import { cumLen } from '../src/core/geo';
import { metresToPx } from '../src/core/theme';

const slots = (len: number, phase: number, kind: 'in' | 'out', sel = true) => {
  const out = new Float32Array(256),
    n = chevronSlots(len, 14, phase, kind, sel, 180, out);
  return Array.from({ length: n }, (_, i) => [+out[2 * i]!.toFixed(3), +out[2 * i + 1]!.toFixed(3)]);
};

describe('chevron slots', () => {
  it('repeat every spacing, so the march loops without a jump', () => {
    expect(slots(180, 3, 'out')).toEqual(slots(180, 3 + 14, 'out'));
    expect(slots(180, 3, 'in')).toEqual(slots(180, -11, 'in'));
  });
  it("march away from the stop on 'out' lanes and towards it on 'in' lanes", () => {
    expect(slots(180, 2, 'out')[1]![0]).toBeCloseTo(slots(180, 0, 'out')[1]![0]! + 2, 3);
    expect(slots(180, 2, 'in')[1]![0]).toBeCloseTo(slots(180, 0, 'in')[1]![0]! - 2 + 14, 3);
  });
  it('fade to nothing at both ends of the lane and along travel', () => {
    const s = slots(180, 0, 'out');
    expect(s[0]).toEqual([0, 0]); // at the stop: eased in
    for (const [, f] of s) expect(f).toBeGreaterThanOrEqual(0);
    expect(s.at(-1)![1]).toBeLessThan(0.1); // far end: faded along travel
    expect(s.every(([at]) => at! <= 178)).toBe(true);
  });
  it('stand still and sit half a spacing in when not selected', () => {
    expect(slots(100, 5, 'out', false)).toEqual(slots(100, 0, 'out', false));
    expect(slots(100, 0, 'out', false)[0]![0]).toBe(7);
  });
  it('never write past the buffer', () => {
    const out = new Float32Array(6);
    expect(chevronSlots(10_000, 3, 0, 'out', true, 10_000, out)).toBe(3);
  });
});

describe('chevron size', () => {
  it('follows the old icon-size zoom ramp', () => {
    expect(chevronScale(15, 1)).toBeCloseTo(0.35);
    expect(chevronScale(17, 1)).toBeCloseTo(0.55);
    expect(chevronScale(19, 2)).toBeCloseTo(2.2);
    expect(chevronScale(12, 1)).toBeCloseTo(0.35);
  });
  it('turns the icon into metres on the map plane', () => {
    const m = chevronMetres(18, 1);
    expect(metresToPx(m.half, 18)).toBeCloseTo(9 * chevronScale(18, 1), 5);
    expect(m.tip / m.back).toBeCloseTo(6 / 5);
  });
  it('ramps opacity by zoom and turns screen speed into metres', () => {
    expect(zoomStrength(15, 0.4)).toBeCloseTo(0.4);
    expect(zoomStrength(21, 0.4)).toBe(1);
    expect(metresToPx(marchMetresPerSecond(14, 18), 18)).toBeCloseTo(14);
  });
});

describe('lane samples', () => {
  const coords: [number, number][] = [
    [121.5, 25.03],
    [121.5003, 25.03],
    [121.5003, 25.0303],
  ];
  const lane = densifyLane(coords, cumLen(coords), 2);
  it('sample every step and end at the lane end', () => {
    expect(lane.len).toBeGreaterThan(60);
    expect(lane.lon[0]).toBe(121.5);
    expect(lane.lon[lane.count - 1]).toBeCloseTo(121.5003, 9);
    expect(lane.lat[lane.count - 1]).toBeCloseTo(25.0303, 9);
  });
  it('carry a left normal one metre long', () => {
    const k = Math.cos((25.03 * Math.PI) / 180) * 111195;
    expect(lane.nLat[0]! * 111195).toBeCloseTo(1, 6); // heading east: left is north
    expect(lane.nLon[0]).toBeCloseTo(0, 9);
    expect(-lane.nLon[lane.count - 1]! * k).toBeCloseTo(1, 6); // heading north: left is west
  });
  it('interpolate per-sample values, NaN outside the lane', () => {
    const xs = new Float32Array(lane.count).map((_, i) => Math.min(lane.len, i * lane.step));
    expect(sampleAt(xs, lane, 5)).toBeCloseTo(5, 4);
    expect(sampleAt(xs, lane, lane.len)).toBeCloseTo(lane.len, 3);
    expect(sampleAt(xs, lane, lane.len - 0.5)).toBeCloseTo(lane.len - 0.5, 3);
    expect(sampleAt(xs, lane, -1)).toBeNaN();
    expect(sampleAt(xs, lane, lane.len + 1)).toBeNaN();
  });
});

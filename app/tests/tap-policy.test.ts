import { describe, expect, it } from 'vitest';
import { routeChannels } from '../src/presentation/context-channels';
import { absorbedByHiddenFocus, routeStopKey, routeStopTap } from '../src/presentation/tap-policy';
import { routeLoopInput } from './fixtures/route-loop-input';

describe('routeStopTap', () => {
  it('opens a loop marker in its own direction, and any other stop on the shown route', () => {
    const { loops, stops } = routeChannels(routeLoopInput());
    const l2 = stops.find(s => s.locationId === 'L2')!.routeOccurrence!;
    expect(routeStopTap(loops, { direction: l2.direction, occurrence: l2.occurrence, locationId: 'L2' })).toEqual({
      kind: 'loop',
      direction: 1,
      occurrence: 1,
    });
    expect(routeStopTap(loops, { direction: 0, occurrence: 1, locationId: 'B' })).toEqual({ kind: 'stop', occurrence: 1, locationId: 'B' });
    expect(routeStopTap(new Set([routeStopKey(0, 1, 'B')]), { direction: 0, occurrence: 1, locationId: 'B' }).kind).toBe('loop');
  });
});

describe('absorbedByHiddenFocus', () => {
  const stop: [number, number] = [121.5, 25.03];
  // at z16 and this latitude a point is about 1.08 m, so the 22 pt hit area is about 24 m
  const north = (m: number): [number, number] => [stop[0], stop[1] + m / 111_195];
  it("absorbs a tap within the hidden marker's hit area, at the camera zoom", () => {
    expect(absorbedByHiddenFocus([stop], north(20), 16)).toBe(true);
    expect(absorbedByHiddenFocus([stop], north(30), 16)).toBe(false);
    expect(absorbedByHiddenFocus([stop], north(30), 15)).toBe(true); // zoomed out, the same 22 pt cover more ground
  });
  it('absorbs nothing when no focus marker is hidden', () => {
    expect(absorbedByHiddenFocus([], stop, 16)).toBe(false);
  });
});

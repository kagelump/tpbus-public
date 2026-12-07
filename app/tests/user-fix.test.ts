import { describe, expect, it } from 'vitest';
import { headingDeg, userFixUsable } from '../src/core/user-fix';

describe('user fix', () => {
  it('heading is a compass bearing from A to B', () => {
    expect(headingDeg(25, 121.5, 25.001, 121.5)).toBeCloseTo(0, 1); // due north
    expect(headingDeg(25, 121.5, 25, 121.501)).toBeCloseTo(90, 1); // due east
    expect(headingDeg(25.001, 121.5, 25, 121.5)).toBeCloseTo(180, 1); // due south
    expect(headingDeg(25, 121.501, 25, 121.5)).toBeCloseTo(270, 1); // due west
  });
  it('accepts a recent fix and rejects a stale, future or coarse fix', () => {
    const now = 1_700_000_000_000;
    const fix = { lat: 25.03, lon: 121.55, accuracy: 20, at: now };
    expect(userFixUsable(fix, now)).toBe(true);
    expect(userFixUsable({ ...fix, accuracy: null }, now)).toBe(true);
    expect(userFixUsable({ ...fix, accuracy: 400 }, now)).toBe(false);
    expect(userFixUsable({ ...fix, lat: NaN }, now)).toBe(false);
    expect(userFixUsable(fix, now + 11 * 60_000)).toBe(false);
    expect(userFixUsable(fix, now - 2000)).toBe(false);
  });
});

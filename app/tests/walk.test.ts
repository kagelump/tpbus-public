import { describe, expect, it } from 'vitest';
import { WALK_MAX_MIN, WALK_MAX_STRAIGHT_M, walkMinutes } from '../src/core/walk';

describe('walking time estimate', () => {
  it('stretches the straight line for the street grid at 75 m/min', () => {
    expect(walkMinutes(0)).toBe(1); // never "0 min"
    expect(walkMinutes(50)).toBe(1);
    expect(walkMinutes(190)).toBe(3); // 190 m straight -> ~247 m on foot
    expect(walkMinutes(577)).toBe(10);
  });
  it('stops at a 20 minute walk', () => {
    expect(walkMinutes(WALK_MAX_STRAIGHT_M)).toBe(WALK_MAX_MIN);
    expect(walkMinutes(WALK_MAX_STRAIGHT_M + 30)).toBeNull();
    expect(walkMinutes(5000)).toBeNull();
  });
  it('knows nothing about unknown distances', () => {
    expect(walkMinutes(undefined)).toBeNull();
    expect(walkMinutes(null)).toBeNull();
    expect(walkMinutes(NaN)).toBeNull();
    expect(walkMinutes(-1)).toBeNull();
  });
});

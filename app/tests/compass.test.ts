import { describe, expect, it } from 'vitest';
import { dialPose, directionName, DIAL_MAX_TILT } from '../src/core/compass';

describe('3D compass', () => {
  it('turns the dial against the bearing, so north points where north is on screen', () => {
    expect(dialPose(0, 0)).toEqual({ tilt: 0, spin: 0 });
    expect(dialPose(0, 90).spin).toBe(270); // east at the top: north is to the left
    expect(dialPose(0, -21).spin).toBe(21);
  });
  it('tips with the camera pitch, but stays flat enough to read', () => {
    expect(dialPose(30, 0).tilt).toBe(30);
    expect(dialPose(60, 0).tilt).toBe(DIAL_MAX_TILT);
  });
  it('names the nearest of eight directions, in both languages', () => {
    expect([0, 22, 23, 90, 180, -90, 338, 720].map(b => directionName(b, 'en'))).toEqual([
      'north',
      'north',
      'northeast',
      'east',
      'south',
      'west',
      'north',
      'north',
    ]);
    expect(directionName(135, 'zh-Hant')).toBe('東南');
  });
});

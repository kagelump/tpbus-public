import { describe, expect, it } from 'vitest';
import { headsForStop, mutedHex } from '../src/core/stop-buses';
import type { VehicleKey } from '../src/core/prediction/types';

describe('headsForStop', () => {
  const sides = new Map<VehicleKey, string>([
    ['tpe:a', 'side1'],
    ['tpe:b', 'side2'],
  ]);
  it('answers nothing with no stop open', () => {
    expect(headsForStop(null, null, 'tpe:a')).toBeNull();
    expect(headsForStop(null, 'side1', 'tpe:a')).toBeNull();
  });
  it('counts a bus heading for any side while none is selected, and only the selected side once one is', () => {
    expect(headsForStop(sides, null, 'tpe:a')).toBe(true);
    expect(headsForStop(sides, null, 'tpe:b')).toBe(true);
    expect(headsForStop(sides, null, 'tpe:other')).toBe(false);
    expect(headsForStop(sides, 'side1', 'tpe:a')).toBe(true);
    expect(headsForStop(sides, 'side1', 'tpe:b')).toBe(false);
  });
  it('counts no bus while the open stop has none approaching', () => {
    expect(headsForStop(new Map(), null, 'tpe:a')).toBe(false);
  });
  it('blends a muted bus toward the map as one opaque colour', () => {
    expect(mutedHex('#000000', 0.4, '#ffffff')).toBe('#999999');
    expect(mutedHex('#ad480f', 1)).toBe('#ad480f');
    expect(mutedHex('#ad480f', 0)).toBe('#e9efe8');
    expect(mutedHex('red')).toBe('red');
  });
});

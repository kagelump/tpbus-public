import { describe, expect, it } from 'vitest';
import { applyPinFixes, readPinFixes } from '../src/core/pin-fixes';
import type { StaticIndex } from '../src/core/types';

const index = (lon: number, lat: number) =>
  ({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: { 'tpe:L1': { id: 'tpe:L1', name: 'a', address: '', lon, lat, bearing: 'N' } },
    routes: {},
    visitsByLocation: {},
    sequences: {},
  }) as unknown as StaticIndex;

describe('pin fixes', () => {
  const fix = { id: 'tpe:L1', from: [121.5228117, 25.04313405] as [number, number], to: [121.522964, 25.043098] as [number, number] };
  it('moves a pin that still has the coordinate the fix corrects', () => {
    const before = index(121.5228117, 25.04313405),
      after = applyPinFixes(before, [fix]);
    expect([after.locations['tpe:L1']!.lon, after.locations['tpe:L1']!.lat]).toEqual(fix.to);
    expect(before.locations['tpe:L1']!.lon).toBe(121.5228117); // the input is not changed
  });
  it('ignores a fix once the source has moved the stop, and fixes for stops not in the index', () => {
    const moved = index(121.5229, 25.0431);
    expect(applyPinFixes(moved, [fix, { ...fix, id: 'tpe:L9' }])).toBe(moved);
  });
  it('reads only well-formed fixes, and nothing from a broken file', () => {
    expect(readPinFixes({ fixes: [fix, { id: 'x', from: [1], to: [1, 2] }, null] })).toEqual([fix]);
    expect(readPinFixes(null)).toEqual([]);
    expect(readPinFixes({ fixes: 'no' })).toEqual([]);
  });
});

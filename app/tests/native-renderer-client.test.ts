import { describe, expect, it } from 'vitest';
import { compactTrack } from '../src/renderers/native-renderer-client';
import type { VehicleTrack } from '../src/renderer-api';

describe('compactTrack', () => {
  const base = {
    id: 'tpe:b1',
    label: '52',
    role: 'context',
    validUntilEpochMs: 1_800_000_090_000,
    correction: 'continuous',
    pathRef: { generation: 1, id: 'p1' },
  } as const;

  it('sends knots as columns after the first knot, with break indices', () => {
    const track: VehicleTrack = {
      ...base,
      knots: [
        { atEpochMs: 1_800_000_000_000.4, distanceMetres: 10, speedMetresPerSecond: 5 },
        { atEpochMs: 1_800_000_004_000.4, distanceMetres: 30, speedMetresPerSecond: 5 },
        { atEpochMs: 1_800_000_005_000.4, distanceMetres: 400, speedMetresPerSecond: 0, breakBefore: true },
      ],
    };
    expect(compactTrack(track)).toEqual({
      ...base,
      motion: { at: 1_800_000_000_000, t: [0, 4000, 5000], s: [10, 30, 400], v: [5, 5, 0], brk: [2] },
    });
  });

  it('leaves an off-route track and a track without knots as they are', () => {
    const off: VehicleTrack = {
      id: 'tpe:b2',
      label: '52',
      role: 'context',
      validUntilEpochMs: 1,
      correction: 'snap',
      pointPosition: { coordinate: [121.5, 25.03] },
    };
    expect(compactTrack(off)).toBe(off);
    const empty: VehicleTrack = { ...base, knots: [] };
    expect(compactTrack(empty)).toBe(empty);
  });
});

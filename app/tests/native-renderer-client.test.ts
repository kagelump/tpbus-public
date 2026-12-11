import { describe, expect, it } from 'vitest';
import { compactTrack, compileNativeBaseStyle, NATIVE_ZEBRA_METADATA } from '../src/renderers/native-renderer-client';
import { THEMES } from '../src/core/theme';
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

describe('compileNativeBaseStyle', () => {
  const raw = { version: 8, metadata: { kept: 1 }, sources: {}, layers: [] };

  it("names the map theme's zebra colour in the root metadata, for the Android crossings", () => {
    const compiled = JSON.parse(compileNativeBaseStyle(raw, 'classic', 'sage'));
    expect(compiled.metadata).toEqual({ kept: 1, [NATIVE_ZEBRA_METADATA]: THEMES.classic.marks.zebra });
    expect(raw.metadata).toEqual({ kept: 1 }); // the page's copy is left alone
  });

  it('points the base tiles and glyphs at the map host this device draws from (data/tile-hosts.ts)', () => {
    const host = { id: 'backup', index: 'https://b/planet', glyphs: 'https://b/fonts/{fontstack}/{range}.pbf' };
    const style = { version: 8, sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } }, layers: [] };
    const compiled = JSON.parse(compileNativeBaseStyle(style, 'sage', 'sage', undefined, host));
    expect(compiled.sources.openmaptiles).toEqual({ type: 'vector', url: 'https://b/planet' });
    expect(compiled.glyphs).toBe(host.glyphs);
    expect(JSON.parse(compileNativeBaseStyle(style, 'sage')).sources.openmaptiles.url).toBe('https://tiles.openfreemap.org/planet');
  });

  it('names none for a theme it does not know', () => {
    expect(JSON.parse(compileNativeBaseStyle({ version: 8, sources: {}, layers: [] }, 'nope')).metadata).toBeUndefined();
  });
});

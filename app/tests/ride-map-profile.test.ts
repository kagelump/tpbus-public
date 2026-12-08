import { describe, expect, it } from 'vitest';
import { RideMapProfile, rideMapBaseline, type RideMapTarget } from '../src/backends/gl-js/ride-map-profile';
import { MAPLIBRE_TILE_LOD, RIDE_HIDDEN_SYMBOLS, rideProfile } from '../src/core/ride-power';

interface L {
  id: string;
  type: string;
  source: string;
  minzoom?: number;
  maxzoom?: number;
}
const STYLE: { layers: L[] } = {
  layers: [
    { id: 'building', type: 'fill', minzoom: 13, maxzoom: 15, source: 'openmaptiles' },
    { id: 'building-3d', type: 'fill-extrusion', minzoom: 15, source: 'openmaptiles' },
    ...RIDE_HIDDEN_SYMBOLS.map(id => ({ id, type: 'symbol', source: 'openmaptiles' })),
  ],
};

/** A map whose style survives a context loss as MapLibre's snapshot does: runtime layout, paint and zoom ranges are kept. */
function fakeMap() {
  const layers = new Map(
    STYLE.layers.map(l => [l.id, { ...l, layout: {} as Record<string, unknown>, paint: {} as Record<string, unknown> }]),
  );
  const s = {
    writable: true,
    pixelRatio: null as number | null,
    ratioCalls: 0,
    lod: new Map<string, [number, number]>(),
    layers,
    map: {
      getLayer: (id: string) => layers.get(id),
      getSource: (id: string) => (id === 'openmaptiles' ? {} : undefined),
      setLayerZoomRange(id: string, minzoom: number, maxzoom: number) {
        if (!s.writable) throw new TypeError('style is gone');
        Object.assign(layers.get(id)!, { minzoom, maxzoom });
      },
      setLayoutProperty(id: string, k: string, v: unknown) {
        if (!s.writable) throw new TypeError('style is gone');
        layers.get(id)!.layout[k] = v;
      },
      setPaintProperty(id: string, k: string, v: unknown) {
        if (!s.writable) throw new TypeError('style is gone');
        layers.get(id)!.paint[k] = v;
      },
      setSourceTileLodParams(a: number, b: number, src?: string) {
        s.lod.set(src ?? '*', [a, b]);
      },
      setPixelRatio(r: number | null) {
        s.pixelRatio = r;
        s.ratioCalls++;
      },
    } satisfies RideMapTarget,
  };
  return s;
}
const make = () => {
  const f = fakeMap();
  return {
    f,
    rm: new RideMapProfile(
      f.map,
      rideMapBaseline(STYLE),
      () => f.writable,
      () => 3,
    ),
  };
};
/** Is the map in its normal (stylesheet) state? */
const isNormal = (f: ReturnType<typeof fakeMap>) => {
  expect(f.layers.get('building')!.maxzoom).toBe(15);
  expect(f.layers.get('building-3d')!.layout.visibility ?? 'visible').toBe('visible');
  for (const id of RIDE_HIDDEN_SYMBOLS) expect(f.layers.get(id)!.layout.visibility ?? 'visible').toBe('visible');
  expect(f.pixelRatio).toBeNull(); // following the device, not pinned to a number
  expect(f.lod.get('openmaptiles') ?? MAPLIBRE_TILE_LOD).toEqual(MAPLIBRE_TILE_LOD);
};
const isLow = (f: ReturnType<typeof fakeMap>) => {
  expect(f.layers.get('building')!.maxzoom).toBe(24);
  expect(f.layers.get('building-3d')!.layout.visibility).toBe('none');
  for (const id of RIDE_HIDDEN_SYMBOLS) expect(f.layers.get(id)!.layout.visibility).toBe('none');
  expect(f.pixelRatio).toBe(2);
};

describe('RideMapProfile', () => {
  it('reads the baseline from the stylesheet', () => {
    expect(rideMapBaseline(STYLE)).toEqual({ flat: { id: 'building', minzoom: 13, maxzoom: 15 }, solid: 'building-3d' });
  });
  it('applies the low-power ride and puts the stylesheet back after it', () => {
    const { f, rm } = make();
    rm.set(rideProfile(true));
    isLow(f);
    rm.set(null);
    isNormal(f);
  });
  it('leaves the map alone for a normal ride, and never pins the pixel ratio outside a low-power one', () => {
    const { f, rm } = make();
    rm.set(rideProfile(false));
    expect(f.layers.get('building')!.paint).toEqual({});
    isNormal(f);
    rm.restored(); // a context loss with no low-power ride
    rm.set(null);
    expect(f.ratioCalls).toBe(0);
  });
  it('restores the stylesheet zoom range after a rebuild during the ride, not the snapshot value', () => {
    const { f, rm } = make();
    rm.set(rideProfile(true));
    // context lost and rebuilt mid-ride: the snapshot keeps the low-power values (maxzoom 24)
    rm.restored();
    isLow(f);
    rm.set(null);
    isNormal(f); // 15 from the stylesheet, not 24 from the snapshot
  });
  it('ends the ride while the style is gone: the rebuild puts the normal map back', () => {
    const { f, rm } = make();
    rm.set(rideProfile(true));
    f.writable = false;
    expect(() => rm.set(null)).not.toThrow(); // nothing written to a missing style
    f.writable = true;
    rm.restored(); // the snapshot still held the low-power values
    isNormal(f);
  });
  it('starts a ride while the style is gone: the rebuild applies it', () => {
    const { f, rm } = make();
    f.writable = false;
    rm.set(rideProfile(true));
    f.writable = true;
    rm.restored();
    isLow(f);
  });
});

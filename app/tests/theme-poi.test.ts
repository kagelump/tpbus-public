import { describe, expect, it } from 'vitest';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { themeStyle } from '../src/core/theme';

const poi = (id: string, minzoom: number) => ({
  id,
  type: 'symbol',
  source: 'openmaptiles',
  'source-layer': 'poi',
  minzoom,
  filter: ['>=', ['get', 'rank'], 1],
  layout: { 'text-size': 12 },
});
const style = {
  version: 8,
  sources: {},
  layers: [
    poi('poi_r1', 15),
    poi('poi_r7', 16),
    poi('poi_r20', 17),
    { id: 'road_one_way_arrow', type: 'symbol', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 16 },
    { id: 'highway-name-major', type: 'symbol', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 12.2 },
  ],
};

describe('themeStyle: base map points of interest step back for transit', () => {
  const out = themeStyle(style);
  const byId = (id: string) => out.layers.find((l: { id: string }) => l.id === id);

  it('starts each ranked POI layer a zoom later, with smaller names', () => {
    expect([byId('poi_r1').minzoom, byId('poi_r7').minzoom, byId('poi_r20').minzoom]).toEqual([16, 17, 18]);
    expect(byId('poi_r1').layout['text-size']).toBe(11);
  });

  it('drops shops, food, banks and hotels (and OSM bus stops), keeps the rest', () => {
    const f = byId('poi_r1').filter;
    expect(JSON.stringify(f)).toContain('"restaurant"');
    expect(JSON.stringify(f)).toContain('"bus"');
    expect(JSON.stringify(f)).not.toContain('"hospital"');
  });

  it('brings shops back at z18 only (convenience stores are landmarks)', () => {
    expect(byId('poi_shop').minzoom).toBe(18);
    // Evaluate the filter itself: a 7-Eleven (class shop) passes, a restaurant does not.
    const f = featureFilter(byId('poi_shop').filter, 'layers[0].filter'),
      feat = (cls: string) => ({ type: 1, properties: { class: cls, rank: 25 }, geometry: [] }) as never;
    expect(f.filter({ zoom: 18 } as never, feat('shop'))).toBe(true);
    expect(f.filter({ zoom: 18 } as never, feat('restaurant'))).toBe(false);
    const r1 = featureFilter(byId('poi_r1').filter, 'layers[0].filter');
    expect(r1.filter({ zoom: 16 } as never, feat('shop'))).toBe(false);
    expect(r1.filter({ zoom: 16 } as never, feat('hospital'))).toBe(true);
  });

  it('holds one-way arrows to z17 and leaves street names alone', () => {
    expect(byId('road_one_way_arrow').minzoom).toBe(17);
    expect(byId('highway-name-major').minzoom).toBe(12.2);
  });
});

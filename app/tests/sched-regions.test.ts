// core/sched-regions: the region manifest, the regions in view and the regions serving an id, and the least-recently-asked bookkeeping.
import { describe, expect, it } from 'vitest';
import {
  MAX_REGIONS,
  NO_REGIONS,
  regionManifest,
  regionsInView,
  regionsOfIds,
  touchRegions,
  type SchedRegion,
} from '../src/core/sched-regions';
import { manifest, manifestRows } from './fixtures/sched-regions';

const kee: SchedRegion = {
  id: 'kee',
  name: '基隆市',
  nameEn: 'Keelung',
  bbox: [121.6, 25.0, 121.85, 25.2],
  file: 'sched/kee.json.gz',
  sources: ['kee'],
};
const box = (id: string, bbox: SchedRegion['bbox']): SchedRegion => ({ ...kee, id, bbox, sources: [id] });

describe('the region manifest', () => {
  it('reads its own format; anything else is no regions', () => {
    const m = regionManifest(manifest());
    expect(m.regions.map(r => r.id)).toEqual(['aaa', 'bbb']);
    expect(m.shared.thb!.R9).toEqual(['bbb', 'aaa']);
    expect(regionManifest(null)).toEqual(NO_REGIONS);
    expect(regionManifest('<!doctype html>')).toEqual(NO_REGIONS);
    expect(regionManifest({ format: 'sched-regions/2', regions: manifestRows() })).toEqual(NO_REGIONS);
  });

  it('leaves out a malformed row or shared entry and fills missing names', () => {
    const m = regionManifest({
      format: 'sched-regions/1',
      regions: [{ ...kee, name: undefined, nameEn: undefined }, { ...kee, id: 'bad', bbox: [1, 2, 3] }, { id: 'x' }],
      shared: { thb: { R1: ['kee'], R2: 'kee', R3: [], R4: [5] }, xyz: 3 },
    });
    expect(m).toEqual({ regions: [{ ...kee, name: 'kee', nameEn: 'kee' }], shared: { thb: { R1: ['kee'] } } });
  });
});

describe('which regions to load', () => {
  const rows = regionManifest(manifest());
  it('for the view: none below zoom 8; the region under the centre first, then those covering enough of the view, capped', () => {
    const view = { west: 120.85, south: 23.85, east: 121.0, north: 24.3 }; // between the boxes: a third in aaa, a fifth in bbb
    expect(regionsInView(rows.regions, view, 10)).toEqual(['aaa', 'bbb']);
    expect(regionsInView(rows.regions, view, 10, 1)).toEqual(['aaa']);
    expect(regionsInView(rows.regions, { west: 120.1, south: 23.1, east: 120.2, north: 23.2 }, 12)).toEqual(['aaa']);
    expect(regionsInView(rows.regions, { west: 122, south: 26, east: 123, north: 27 }, 12)).toEqual([]);
    expect(regionsInView(rows.regions, view, 7.9)).toEqual([]); // the island at country zoom: nothing
    expect(regionsInView(rows.regions, null, 12)).toEqual([]);
    // Central Taiwan at zoom 8: a dozen county boxes meet the view; only the centre's and the big overlaps, at most three.
    const grid = Array.from({ length: 12 }, (_, i) =>
      box(`c${i}`, [120 + (i % 4) * 0.5, 23 + Math.floor(i / 4) * 0.5, 120.5 + (i % 4) * 0.5, 23.5 + Math.floor(i / 4) * 0.5]),
    );
    const wide = { west: 120.2, south: 23, east: 122, north: 24.5 };
    const got = regionsInView(grid, { ...wide }, 8);
    expect(got.length).toBeLessThanOrEqual(3);
    expect(got[0]).toBe('c6'); // the box holding the centre (121.1, 23.75)
    const sliver = box('edge', [121.95, 24.4, 123, 25]); // meets the view, covers little of it
    expect(regionsInView([sliver, grid[6]!], wide, 8)).toEqual(['c6']);
  });

  it('the region owning an id source; city ids and unknown sources name none', () => {
    const all = { ...rows, regions: [...rows.regions, kee] };
    expect(regionsOfIds(all, ['kee:L5', 'place:aaa:L1', 'bbb:R1', 'kee:R2'])).toEqual(['kee', 'aaa', 'bbb']);
    expect(regionsOfIds(all, ['tpe:L1', 'ntpc:R2', 'place:tpe:L1', 'zzz:R1', 'L1'])).toEqual([]);
  });

  it('a shared-source id (a coach in several counties) by the manifest`s shared map: a loaded region, else the first listed', () => {
    expect(regionsOfIds(rows, ['thb:R9'])).toEqual(['bbb']);
    expect(regionsOfIds(rows, ['thb:R9'], ['aaa'])).toEqual(['aaa']);
    expect(regionsOfIds(rows, ['aaa:L1', 'thb:R9'])).toEqual(['aaa']); // one already named serves
    expect(regionsOfIds(rows, ['thb:T77.1', 'thb:T77'])).toEqual(['aaa']); // a stop with its direction suffix, or without
    expect(regionsOfIds(rows, ['thb:R404', 'thb:L5'])).toEqual([]); // not listed, or listed only under an unknown region
  });

  it('keeps the most recently asked, never dropping one asked now', () => {
    expect(touchRegions(['a', 'b', 'c'], ['a'], 3)).toEqual({ order: ['b', 'c', 'a'], evicted: [] });
    expect(touchRegions(['a', 'b', 'c', 'd'], ['d', 'a'], 3)).toEqual({ order: ['c', 'd', 'a'], evicted: ['b'] });
    expect(touchRegions(['a', 'b', 'c'], ['a', 'b', 'c'], 2)).toEqual({ order: ['a', 'b', 'c'], evicted: [] });
    expect(MAX_REGIONS).toBe(6);
  });
});

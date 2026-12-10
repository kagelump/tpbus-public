// core/sched-regions: the region manifest, the regions in view and the regions owning an id, and the least-recently-asked bookkeeping.
import { describe, expect, it } from 'vitest';
import { MAX_REGIONS, regionManifest, regionsInView, regionsOfIds, touchRegions, type SchedRegion } from '../src/core/sched-regions';
import { manifest, manifestRows } from './fixtures/sched-regions';

const kee: SchedRegion = {
  id: 'kee',
  name: '基隆市',
  nameEn: 'Keelung',
  bbox: [121.6, 25.0, 121.85, 25.2],
  file: 'sched/kee.json.gz',
  sources: ['kee'],
};

describe('the region manifest', () => {
  it('reads its own format; anything else is no regions', () => {
    expect(regionManifest(manifest()).map(r => r.id)).toEqual(['aaa', 'bbb']);
    expect(regionManifest(null)).toEqual([]);
    expect(regionManifest('<!doctype html>')).toEqual([]);
    expect(regionManifest({ format: 'sched-regions/2', regions: manifestRows() })).toEqual([]);
  });

  it('leaves out a malformed row and fills missing names', () => {
    const rows = regionManifest({
      format: 'sched-regions/1',
      regions: [{ ...kee, name: undefined, nameEn: undefined }, { ...kee, id: 'bad', bbox: [1, 2, 3] }, { id: 'x' }],
    });
    expect(rows).toEqual([{ ...kee, name: 'kee', nameEn: 'kee' }]);
  });
});

describe('which regions to load', () => {
  const rows = manifestRows();
  it('the regions whose box meets the view, from zoom 8 up', () => {
    const view = { west: 120.9, south: 24.0, east: 121.0, north: 24.3 }; // the corner where aaa and bbb meet
    expect(regionsInView(rows, view, 10)).toEqual(['aaa', 'bbb']);
    expect(regionsInView(rows, { west: 120.1, south: 23.1, east: 120.2, north: 23.2 }, 12)).toEqual(['aaa']);
    expect(regionsInView(rows, { west: 122, south: 26, east: 123, north: 27 }, 12)).toEqual([]);
    expect(regionsInView(rows, view, 7.9)).toEqual([]); // the island at country zoom: nothing
    expect(regionsInView(rows, null, 12)).toEqual([]);
  });

  it('the region owning an id source; a source several regions list (the island coaches) and city ids name none', () => {
    const all = [...rows, kee];
    expect(regionsOfIds(all, ['kee:L5', 'place:aaa:L1', 'bbb:R1', 'kee:R2'])).toEqual(['kee', 'aaa', 'bbb']);
    expect(regionsOfIds(all, ['thb:R9', 'tpe:L1', 'ntpc:R2', 'place:tpe:L1', 'zzz:R1', 'L1'])).toEqual([]);
  });

  it('keeps the most recently asked, never dropping one asked now', () => {
    expect(touchRegions(['a', 'b', 'c'], ['a'], 3)).toEqual({ order: ['b', 'c', 'a'], evicted: [] });
    expect(touchRegions(['a', 'b', 'c', 'd'], ['d', 'a'], 3)).toEqual({ order: ['c', 'd', 'a'], evicted: ['b'] });
    expect(touchRegions(['a', 'b', 'c'], ['a', 'b', 'c'], 2)).toEqual({ order: ['a', 'b', 'c'], evicted: [] });
    expect(MAX_REGIONS).toBe(6);
  });
});

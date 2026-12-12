// Drop-off-only stops: grouped apart and kept off the map, found in search with their tag, explained in the stop view, tagged in the
// route view.
import { describe, expect, it } from 'vitest';
import { distanceText, dropOffRoutes, dropOffTag, nearestBoardingPlace } from '../src/core/drop-off';
import { groupPlaces, mapPlaces } from '../src/core/group';
import { buildSearchIndex, search } from '../src/core/search';
import { dropOffNoticeHtml } from '../src/ui/drop-off';
import { sideDirection } from '../src/core/zero-state';
import type { Place, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const loc = (id: string, name: string, lat: number, lon: number, dropOffOnly = false): StopLocation => ({
  id,
  name,
  address: '',
  lat,
  lon,
  bearing: '',
  ...(dropOffOnly ? { dropOffOnly: true as const } : {}),
});
const visit = (routeId: string, locationId: string, name: string, seq: number, alightOnly = false): RouteVisit => ({
  routeId,
  stopId: `${routeId}:S${seq}`,
  direction: 0,
  seq,
  locationId,
  name,
  ...(alightOnly ? { alightOnly: true as const } : {}),
});

const board = loc('tpe:L1', '公館', 25.0145, 121.534);
const across = loc('kl:L9', '公館', 25.0147, 121.5342, true); // ~25 m away, set-down only
const lone = loc('kl:L7', '臺北轉運站', 25.0493, 121.5173, true);
const near = loc('tpe:L2', '臺北車站(承德)', 25.0496, 121.5174);

describe('grouping drop-off-only stops', () => {
  it('never puts a drop-off-only kerb into a place riders board at', () => {
    const places = groupPlaces([board, across, lone, near]);
    const gongguan = places.filter(p => p.name === '公館');
    expect(gongguan).toHaveLength(2);
    expect(gongguan.find(p => !p.dropOffOnly)!.locations.map(l => l.id)).toEqual(['tpe:L1']);
    expect(gongguan.find(p => p.dropOffOnly)!.locations.map(l => l.id)).toEqual(['kl:L9']);
  });

  it('leaves drop-off-only places off the map, and keeps the same list when there are none', () => {
    const places = groupPlaces([board, across, lone, near]);
    expect(mapPlaces(places).map(p => p.id)).toEqual(['place:tpe:L1', 'place:tpe:L2']);
    const plain = groupPlaces([board, near]);
    expect(mapPlaces(plain)).toBe(plain);
  });
});

describe('the nearest stop to board', () => {
  const places = groupPlaces([board, across, lone, near]);
  const terminal = places.find(p => p.name === '臺北轉運站')!;
  const served = { 'tpe:L1': [visit('tpe:R1', 'tpe:L1', '公館', 0)], 'tpe:L2': [visit('tpe:R2', 'tpe:L2', '臺北車站(承德)', 0)] };

  it('is the closest place that is not drop-off only, within a kilometre', () => {
    const got = nearestBoardingPlace(places, terminal, served)!;
    expect(got.place.name).toBe('臺北車站(承德)');
    expect(got.distM).toBeGreaterThan(20);
    expect(got.distM).toBeLessThan(50);
  });

  it('prefers the nearest place where a route that set riders down boards, and names it', () => {
    const far = loc('tpe:L3', '北門', 25.0493 + 0.004, 121.5173); // ~450 m north, where 2011 boards
    const ps = groupPlaces([lone, near, far]);
    const visits = { ...served, 'tpe:L3': [{ ...visit('kl:R2011', 'tpe:L3', '北門', 0), direction: 1 as const }] };
    const got = nearestBoardingPlace(
      ps,
      ps.find(p => p.dropOffOnly)!,
      visits,
      [{ routeId: 'kl:R2011', name: '2011' }],
    )!;
    expect(got.place.name).toBe('北門');
    expect(got.routes).toEqual(['2011']);
    expect(
      nearestBoardingPlace(
        ps,
        ps.find(p => p.dropOffOnly)!,
        visits,
        [{ routeId: 'kl:R9', name: '9' }],
      )!.place.name,
    ).toBe('臺北車站(承德)');
    expect(dropOffNoticeHtml({ routes: [], nearest: { ...got, distM: 450 }, lang: 'en' })).toContain('2011 boards here · 450 m');
  });

  it('is never a stop no bus serves', () => {
    expect(nearestBoardingPlace(places, terminal, { 'tpe:L1': served['tpe:L1'] })).toBeNull(); // 公館 is served, but 4 km off
    expect(nearestBoardingPlace(places, terminal)).toBeNull(); // 臺北車站(承德) is 30 m off, but no bus serves it
  });

  it('is none when nothing to board is near', () => {
    expect(nearestBoardingPlace(places, { id: 'x', lat: 24, lon: 121 })).toBeNull();
  });

  it('reads as metres, then kilometres', () => {
    expect(distanceText(33, 'zh-Hant')).toBe('30 公尺');
    expect(distanceText(4, 'en')).toBe('10 m');
    expect(distanceText(1530, 'en')).toBe('1.5 km');
  });
});

describe('which buses drop off at a stop', () => {
  const index: Pick<StaticIndex, 'sequences' | 'routes'> = {
    routes: {
      'kl:R9001': { id: 'kl:R9001', name: '9001', departure: '中壢', destination: '市府', operator: '' },
      'kl:R1610': { id: 'kl:R1610', name: '1610', nameEn: '1610', departure: '高雄', destination: '臺北', operator: '' },
    },
    sequences: {
      'kl:R9001:1': [
        visit('kl:R9001', 'kl:L5', '中壢', 0),
        visit('kl:R9001', 'kl:L9', '公館', 1, true),
        { ...visit('kl:R9001', 'kl:L6', '市府轉運站', 2, true), nameEn: 'Taipei City Hall Bus Station' },
      ],
      'kl:R9001:0': [visit('kl:R9001', 'kl:L6', '市府轉運站', 0), visit('kl:R9001', 'kl:L9', '公館', 1)],
      'kl:R1610:1': [visit('kl:R1610', 'kl:L8', '高雄', 0), visit('kl:R1610', 'kl:L9', '公館', 1, true)],
    },
  };

  it('lists each route and where it heads, only where it sets riders down', () => {
    expect(dropOffRoutes(index, ['kl:L9'], 'zh-Hant')).toEqual([
      { routeId: 'kl:R1610', name: '1610', toward: '' }, // it ends here
      { routeId: 'kl:R9001', name: '9001', toward: '市府轉運站' },
    ]);
    expect(dropOffRoutes(index, ['kl:L9'], 'en').find(r => r.name === '9001')?.toward).toBe('Taipei City Hall Bus Station');
    expect(dropOffRoutes(index, ['kl:L5'], 'en')).toEqual([]);
    expect(dropOffRoutes(index, ['kl:L6'], 'zh-Hant')).toEqual([{ routeId: 'kl:R9001', name: '9001', toward: '' }]); // it ends here
  });
});

describe('the stop view at a drop-off-only stop', () => {
  const nearest = { place: { id: 'place:tpe:L2', name: '臺北車站(承德)' } as Place, distM: 36 };

  it('says nobody boards here, which buses drop off, and offers the nearest stop to board', () => {
    const html = dropOffNoticeHtml({ routes: [{ routeId: 'kl:R2011', name: '2011', toward: '臺北' }], nearest, lang: 'zh-Hant' });
    expect(html).toContain('僅下車');
    expect(html).toContain('此站只能下車，不能上車');
    expect(html).toContain('2011 往臺北');
    expect(html).toContain('到 臺北車站(承德) 上車');
    expect(html).toContain('data-board-place="place:tpe:L2"');
    expect(html).toContain('40 公尺');
  });

  it('reads in English, and leaves out what it does not know', () => {
    expect(dropOffNoticeHtml({ routes: [{ routeId: 'kl:R2011', name: '2011', toward: '' }], nearest: null, lang: 'en' })).toContain(
      'Routes that set down here: 2011</p>',
    );
    const html = dropOffNoticeHtml({ routes: [], nearest: null, lang: 'en' });
    expect(html).toContain('Drop-off only');
    expect(html).toContain('only to let riders off');
    expect(html).not.toContain('Routes that set down here');
    expect(html).not.toContain('data-board-place');
    expect(dropOffTag('en')).toBe('Drop-off only');
  });
});

describe('searching a drop-off-only stop', () => {
  it('still finds it, tagged, just under a same-named stop riders board at', () => {
    const locations = [board, across, lone, near];
    const index = {
      locations: Object.fromEntries(locations.map(l => [l.id, l])),
      routes: {},
      visitsByLocation: { 'tpe:L1': [visit('tpe:R1', 'tpe:L1', '公館', 0)] },
      sequences: {},
    } as unknown as StaticIndex;
    const si = buildSearchIndex(index, groupPlaces(locations));
    const hits = search(si, '公館', 10, 'zh-Hant');
    expect(hits.map(h => h.kind === 'place' && h.placeId)).toEqual(['place:tpe:L1', 'place:kl:L9']);
    const second = hits[1]!;
    expect(second.kind === 'place' && second.dropOffOnly).toBe(true);
    expect(second.sub.startsWith('僅下車')).toBe(true);
    expect(search(si, '公館', 10, 'en')[1]!.sub.startsWith('Drop-off only')).toBe(true);
  });
});

describe('a saved drop-off-only stop', () => {
  it('says drop-off only where a boarding side says where its buses go', () => {
    const index = { locations: { 'kl:L9': across }, routes: {}, visitsByLocation: {}, sequences: {} } as unknown as StaticIndex;
    expect(sideDirection(index, 'kl:L9', 'zh-Hant')).toBe('僅下車');
    expect(sideDirection(index, 'kl:L9', 'en')).toBe('Drop-off only');
  });
});

// features/plan/picker-stops: the stop rows of the trip planner's picker. One row per place, and no two rows that read the same.
import { describe, expect, it } from 'vitest';
import type { Place } from '../src/core/types';
import { MAX_STOPS, pickerStops, stopLines } from '../src/features/plan/picker-stops';

const at = (id: string, name: string, nameEn: string, lat: number, lon: number, address = '', bearing = 'E'): Place =>
  ({ id, name, nameEn, lat, lon, locations: [{ id: `kl:${id}`, address, bearing }] }) as unknown as Place;
const none = () => '';
const rows = (places: Place[], lang: 'zh-Hant' | 'en' = 'en', district: (lat: number, lon: number) => string = none) =>
  pickerStops(
    places.map(place => ({ place, starts: true })),
    lang,
    district,
  ).map(r => [r.name, r.sub, r.end.locationId]);

const yilan = at('y1', '宜蘭轉運站', 'Yilan Transfer Station', 24.75142, 121.75925, '宜蘭縣宜蘭市校舍路190號', 'SE');
const yilanOff = { ...at('y2', '宜蘭轉運站', 'Yilan Transfer Station', 24.75142, 121.75925), dropOffOnly: true } as Place;

describe('the picker’s stop rows', () => {
  it('one row for stops of one name close together: the best match, which riders can board at', () => {
    expect(rows([yilan, yilanOff])).toEqual([['Yilan Transfer Station', '', 'y1']]);
    // The terminal's two sides are 240 m apart.
    const t1 = at('t1', '桃園機場第一航廈', 'Taoyuan Airport Terminal 1', 25.0805, 121.2369);
    const t2 = at('t2', '桃園機場第一航廈', 'Taoyuan Airport Terminal 1', 25.08255, 121.23763);
    expect(rows([t1, t2])).toHaveLength(1);
  });

  it('merged stops leave room for others, up to the limit', () => {
    const others = Array.from({ length: 9 }, (_, i) => at(`o${i}`, `宜蘭${i}`, `Yilan ${i}`, 24.7 + i / 100, 121.75));
    const out = rows([yilan, yilanOff, ...others]);
    expect(out).toHaveLength(MAX_STOPS);
    expect(out[1]![2]).toBe('o0');
  });

  it('a stop named as typed first, then the names that start with it by their routes, then the rest as found', () => {
    const [named, park, prison, train, far] = ['Yilan', 'Yilan Park', 'Yilan Prison', 'Yilan Train Station', 'New Yilan'].map((n, i) =>
      at(`n${i}`, n, n, 24.5 + i / 50, 121.75),
    ) as [Place, Place, Place, Place, Place];
    // Found by a name only some routes have for it.
    const other = at('n9', 'Ziqiang Bridge', 'Ziqiang Bridge', 24.9, 121.75);
    const found = [
      { place: other, starts: true, exact: true, routes: 80 },
      { place: named, starts: true, exact: true, named: true, routes: 1 },
      { place: park, starts: true, named: true, routes: 18 },
      { place: prison, starts: true, named: true, routes: 10 },
      { place: train, starts: true, named: true, routes: 18 },
      { place: yilan, starts: true, named: true, routes: 51 },
      { place: far, starts: false, routes: 99 },
    ];
    expect(pickerStops(found, 'en', none).map(r => r.end.locationId)).toEqual(['n0', 'y1', 'n1', 'n3', 'n2', 'n9']);
  });

  it('keeps the last row for a stop found by another name that has the most routes, when its own rows would fill the list', () => {
    const named = Array.from({ length: 8 }, (_, i) => ({
      place: at(`j${i}`, `礁溪${i}`, `Jiaoxi ${i}`, 24.7 + i / 100, 121.75),
      starts: true,
      named: true,
      routes: 10,
    }));
    const hub = (routes: number) => ({ place: at('hub', '礁溪轉運站', 'Jiaosi Transfer Station', 24.83, 121.77), starts: true, routes });
    const ids = (routes: number) => pickerStops([...named, hub(routes)], 'en', none).map(r => r.end.locationId);
    expect(ids(29)).toEqual(['j0', 'j1', 'j2', 'j3', 'j4', 'hub']);
    expect(ids(9)).toEqual(['j0', 'j1', 'j2', 'j3', 'j4', 'j5']);
  });

  it('names the city only when the rows span more than one, after the road in the name', () => {
    const taipei = at('c1', '市政府(松壽)', 'City Hall (Songshou)', 25.03588, 121.56471);
    const keelung = at('c2', '市政府', 'Keelung City Hall', 25.1313, 121.74455);
    expect(rows([taipei])).toEqual([['City Hall', 'Songshou', 'c1']]);
    expect(rows([taipei, keelung])).toEqual([
      ['City Hall', 'Songshou · Taipei', 'c1'],
      ['Keelung City Hall', 'Keelung', 'c2'],
    ]);
    expect(rows([taipei, keelung], 'zh-Hant').map(r => r[1])).toEqual(['松壽 · 臺北市', '基隆市']);
  });

  const gas = [
    at('g1', '加油站', 'Gas Sta.', 25.1088, 121.8059, '新北市瑞芳區中山路32號'),
    at('g2', '加油站', 'Gas Sta.', 24.9, 121.55, '新北市新店區新烏路二段198巷口對面'),
    at('g3', '加油站', 'Gas Sta.', 24.98, 121.54, '寶橋路156號前(向東)'),
  ];
  const district = (lang: 'zh-Hant' | 'en') => (lat: number) =>
    lat > 25 ? (lang === 'en' ? 'Ruifang District' : '瑞芳區') : lang === 'en' ? 'Xindian District' : '新店區';

  it('the picked end keeps what tells it apart, without the road its name already has', () => {
    const ends = (places: Place[]) =>
      pickerStops(
        places.map(place => ({ place, starts: true })),
        'zh-Hant',
        district('zh-Hant'),
      ).map(r => [r.end.name, r.end.where]);
    expect(ends(gas)[1]).toEqual(['加油站', '新烏路二段198巷 · 新店區']);
    expect(ends([at('c1', '市政府(松壽)', '', 25.03588, 121.56471)])).toEqual([['市政府(松壽)', undefined]]);
  });

  it('tells namesakes in one city apart by district, and by road too when the district is the same', () => {
    expect(rows(gas, 'zh-Hant', district('zh-Hant')).map(r => r[1])).toEqual(['瑞芳區', '新烏路二段198巷 · 新店區', '寶橋路 · 新店區']);
    expect(rows(gas, 'en', district('en')).map(r => r[1])).toEqual([
      'Ruifang District',
      '新烏路二段198巷 · Xindian District',
      '寶橋路 · Xindian District',
    ]);
  });

  it('before the districts are in, by road; with no address either, by the way buses go', () => {
    const subs = rows(gas, 'zh-Hant').map(r => r[1]);
    expect(new Set(subs).size).toBe(3);
    const bare = [at('b1', '招呼站', 'Stop', 24.9, 121.5, '', 'N'), at('b2', '招呼站', 'Stop', 24.95, 121.5, '', 'SE')];
    expect(rows(bare).map(r => r[1])).toEqual(['N', 'SE']);
    expect(rows(bare, 'zh-Hant').map(r => r[1])).toEqual(['北', '東南']);
  });

  it('one road and one side: by house number', () => {
    const lj = [
      at('l1', '龍江路口', 'Longjiang Rd. Entrance', 25.047, 121.54, '臺北市中山區龍江路108號(向北)', 'N'),
      at('l2', '龍江路口', 'Longjiang Rd. Entrance', 25.055, 121.54, '臺北市中山區龍江路289號(向北)', 'N'),
    ];
    expect(rows(lj, 'zh-Hant', () => '中山區').map(r => r[1])).toEqual(['龍江路108號 · 中山區', '龍江路289號 · 中山區']);
  });

  it('one name however its brackets are written, and one terminal whichever platform', () => {
    const a = at('n1', '源遠路76-1號(暖暖火車站)', 'Yuanyuan Rd.', 25.1, 121.74);
    const b = at('n2', '源遠路76-1號（暖暖火車站）', 'Yuanyuan Rd.', 25.1015, 121.74);
    expect(rows([a, b], 'zh-Hant')).toHaveLength(1);
    const off = at('p1', '第一航廈(下客站)', 'Taoyuan Airport Terminal 1', 25.08208, 121.23816);
    const p8 = at('p2', '第一航廈(第8月台)', 'Taoyuan Airport Terminal 1', 25.0808, 121.2367);
    expect(rows([off, p8], 'zh-Hant')).toEqual([['第一航廈', '', 'p1']]);
  });

  it('splits the road from a name', () => {
    expect(stopLines('捷運台北101/世貿站(信義)')).toEqual(['捷運台北101/世貿站', '信義']);
    expect(stopLines('士林')).toEqual(['士林', '']);
  });
});

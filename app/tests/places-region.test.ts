import { describe, expect, it } from 'vitest';
import { parseStreets } from '../src/core/places/addrpack';
import type { AddressBook } from '../src/core/places/address-book';
import { parseGazetteer } from '../src/core/places/gazetteer';
import { buildRegionIndex, resolveRegion } from '../src/core/places/region';

// A small gazetteer in the release's format: relation, level, region, parent, name, name_en, alt, short, lat, lon, bbox.
const row = (id: number, level: number, region: string, parent: number, name: string, en: string, alt = '') =>
  [id, level, region, parent || '', name, en, alt, '', 0, 0, 0, 0, 0, 0].join('\t');
const gaz = parseGazetteer(
  [
    row(1, 4, 'TPE', 0, '臺北市', 'Taipei', '台北市'),
    row(2, 4, 'TNN', 0, '臺南市', 'Tainan'),
    row(3, 4, 'ILA', 0, '宜蘭縣', 'Yilan County'),
    row(4, 4, 'HSZ', 0, '新竹市', 'Hsinchu'),
    row(5, 4, 'HSQ', 0, '新竹縣', 'Hsinchu County'),
    row(6, 4, 'TAO', 0, '桃園市', 'Taoyuan City'),
    row(11, 7, '', 1, '中正區', 'Zhongzheng District'),
    row(12, 7, '', 1, '大安區', "Da'an District"),
    row(21, 7, '', 2, '永康區', 'Yongkang District'),
    row(22, 7, '', 2, '東區', 'East District'),
    row(31, 8, '', 3, '礁溪鄉', 'Jiaoxi Township'),
    row(32, 8, '', 3, '羅東鎮', 'Luodong Township'),
    row(41, 7, '', 4, '東區', 'East District'),
    row(51, 8, '', 5, '竹北市', 'Zhubei City'),
    row(61, 7, '', 6, '中壢區', 'Zhongli District'),
    row(71, 9, '', 31, '玉田村', 'Yutian Village'),
    row(72, 9, '', 11, '東門里', 'Dongmen Village'),
    row(73, 9, '', 21, '東門里', 'Dongmen Village'),
  ].join('\n') + '\n',
);
// streets by county, as the release's per-county address files list them (only their names matter here)
const byRegion: Record<string, string[]> = {
  TPE: ['臺北市\t中正區\t中正路', '臺北市\t大安區\t永康街', '臺北市\t大安區\t羅斯福路四段'],
  TNN: ['臺南市\t永康區\t中正路', '臺南市\t永康區\t中正路514巷'],
  ILA: ['宜蘭縣\t礁溪鄉\t德陽路', '宜蘭縣\t礁溪鄉\t中正路'],
  TAO: ['桃園市\t中壢區\t中正路', '桃園市\t中壢區\t中央西路二段'],
};
const regions = Object.keys(byRegion);
const book: AddressBook = {
  sources: regions.map((region, i) => ({ layer: 'osm', region, first: i, count: byRegion[region]!.length })),
  streets: parseStreets(regions.flatMap(r => byRegion[r]!).join('\n') + '\n'),
  streetSource: Uint16Array.from(regions.flatMap((r, i) => byRegion[r]!.map(() => i))),
  streetLat: new Int32Array(9),
  streetLon: new Int32Array(9),
  packs: new Map(),
  maxPacks: 1,
};
const ix = buildRegionIndex(gaz, book);
const top = (q: string, opts = {}) => resolveRegion(ix, q, opts).map(c => c.region);

describe('resolveRegion', () => {
  it('reads an explicit county name in any common form', () => {
    for (const q of ['臺南市永康區中正路100號', '台南永康', '臺南', 'Tainan station', 'tainan']) expect(top(q)[0]).toBe('TNN');
    expect(top('台北市大安區羅斯福路四段1號')[0]).toBe('TPE');
    expect(resolveRegion(ix, '台南火車站')[0]).toMatchObject({
      region: 'TNN',
      confidence: 1,
      reasons: [{ reason: 'county-prefix', text: '台南' }],
    });
  });

  it('keeps both counties for an ambiguous county name', () => {
    expect(top('新竹').sort()).toEqual(['HSQ', 'HSZ']);
    expect(top('新竹市東區')[0]).toBe('HSZ');
    expect(top('新竹縣竹北')[0]).toBe('HSQ');
    expect(top('竹北')).toEqual(['HSQ']);
  });

  it('infers the county from a district and street without a county name', () => {
    const c = resolveRegion(ix, '礁溪德陽路');
    expect(c[0]).toMatchObject({ region: 'ILA', confidence: 1 });
    expect(c[0]!.reasons.map(r => r.reason)).toEqual(['district', 'street']);
    expect(top('桃園中壢中正路')[0]).toBe('TAO');
    expect(top('羅東')[0]).toBe('ILA');
    expect(top('中央西路二段')).toEqual(['TAO']);
  });

  it('counts a short form for less than the full name, and a village for less than a district', () => {
    const score = (q: string) => resolveRegion(ix, q)[0]!.score;
    expect(score('永康')).toBeLessThan(score('永康區'));
    expect(top('玉田')).toEqual(['ILA']);
    expect(score('玉田村')).toBeLessThan(score('礁溪鄉'));
    expect(resolveRegion(ix, '玉田村')[0]!.reasons).toEqual([{ reason: 'village', text: '玉田村' }]);
    expect(top('東門里').sort()).toEqual(['TNN', 'TPE']);
  });

  it('weights a widespread name by how many counties share it', () => {
    const c = resolveRegion(ix, '中正路');
    expect(c.map(x => x.region).sort()).toEqual(['ILA', 'TAO', 'TNN', 'TPE']);
    expect(Math.max(...c.map(x => x.confidence))).toBeLessThan(0.3);
    // 東區 is in two of these six counties: some evidence, not a verdict
    expect(resolveRegion(ix, '東區')[0]!.confidence).toBeLessThan(0.6);
  });

  it('lets the nearby county break a tie, never create a candidate', () => {
    expect(top('中正路', { nearbyRegion: 'TPE' })[0]).toBe('TPE');
    expect(top('東區', { nearbyRegion: 'TNN' })[0]).toBe('TNN');
    expect(top('東區', { nearbyRegion: 'TPE' })).not.toContain('TPE');
    expect(top('', { nearbyRegion: 'TPE' })).toEqual([]);
  });

  it('reads a place name as the place, not as the names inside it', () => {
    // a Taipei restaurant that starts with 台南, and one named after 永康街
    expect(top('台南擔仔麵', { placeRegions: ['TPE', 'TPE'] })).toEqual(['TPE']);
    expect(top('永康牛肉麵', { placeRegions: ['TPE'] })).toEqual(['TPE']);
    // a chain in two counties: both, with split confidence
    expect(resolveRegion(ix, '某連鎖店', { placeRegions: ['TPE', 'TNN'] }).map(c => c.confidence)).toEqual([0.5, 0.5]);
  });

  it('finds nothing in a query with no geography', () => {
    expect(top('咖啡')).toEqual([]);
    expect(top('7-11')).toEqual([]);
  });
});

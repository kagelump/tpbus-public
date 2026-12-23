// features/search/rows-apart: two shops of a chain told apart in the main search when no location says how far each is.
import { expect, it } from 'vitest';
import type { SearchIndex } from '../src/core/search';
import type { PlaceRow } from '../src/features/search/places';
import { apart, nearStop } from '../src/features/search/rows-apart';

const shop = (key: string, name: string, lat: number, distM: number | null = null) =>
  ({ key, kind: 'poi', name, sub: '大安區 · 臺北市', lat, lon: 121.54, distM, inArea: true, credit: '' }) as unknown as PlaceRow;
const stops = [
  { p: { name: '古亭(和平)', nameEn: 'Guting (Heping)', lat: 25.0301, lon: 121.54 } },
  { p: { name: '木柵市場(暫時裁撤)', nameEn: 'Muzha Market', lat: 25.0401, lon: 121.54 } },
] as unknown as SearchIndex['places'];
const rows = [shop('a', '統一超商', 25.03), shop('b', '統一超商', 25.04), shop('c', '全家', 25.03)];

it('names the stop near each when two rows read the same, and leaves the others as they are', () => {
  expect(apart(rows, stops, 'zh-Hant').map(r => r.sub)).toEqual(['古亭(和平)附近 · 大安區', '木柵市場附近 · 大安區', '大安區 · 臺北市']);
  expect(apart(rows, stops, 'en')[0]!.sub).toMatch(/^Near Guting \(Heping\)/);
});
it('with a location the distance tells them apart', () => {
  expect(apart(rows, null, 'zh-Hant')).toEqual(rows);
});
it('names no stop more than 300 m away', () => {
  expect(nearStop(stops, 25.035, 121.54, 'zh-Hant')).toBe('');
});

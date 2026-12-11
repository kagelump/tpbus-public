// Trip setup's ways in (features/search/places, features/plan/picker, features/plan/pin-card): which queries search places, place
// rows and their section, the picker's rows and recents, the dropped pin's card.
import { describe, expect, it } from 'vitest';
import { isRouteShaped, placeEndpoint, placeSectionHtml, wantsPlaces, type PlaceRow } from '../src/features/search/places';
import { MAX_RECENTS, pickerRows, pickerRowsHtml, readRecents, rememberRecent, type PickerInput } from '../src/features/plan/picker';
import { pinCardHtml } from '../src/features/plan/pin-card';
import type { PlanPoint } from '../src/core/navigation';

const PREFIXES = new Set(['', '紅', '紅3', '紅30', '忠', '忠孝', '忠孝幹', '忠孝幹線']);
const ROW: PlaceRow = {
  key: 'poi:n1',
  kind: 'poi',
  name: '台北101',
  sub: '信義區 · 臺北市',
  lat: 25.034,
  lon: 121.5645,
  approx: false,
  pending: false,
  inArea: true,
  distM: 2300,
  poiId: 'n1',
  credit: '© OpenStreetMap contributors',
};

describe('place search in the search box', () => {
  it('keeps route-shaped text to buses, whichever keyboard typed it', () => {
    expect(isRouteShaped('307', PREFIXES)).toBe(true);
    expect(isRouteShaped('紅30', PREFIXES)).toBe(true);
    expect(isRouteShaped('忠孝幹線', PREFIXES)).toBe(true);
    expect(isRouteShaped('101大樓', PREFIXES)).toBe(false);
    expect(wantsPlaces('307', PREFIXES)).toBe(false);
    expect(wantsPlaces('台', PREFIXES)).toBe(false);
    expect(wantsPlaces('松菸', PREFIXES)).toBe(true);
    expect(wantsPlaces('忠孝東路', PREFIXES)).toBe(true);
    expect(wantsPlaces('ta', PREFIXES)).toBe(false);
    expect(wantsPlaces('taipei', PREFIXES)).toBe(true);
  });
  it('draws places as their own section, saying when they are loading or out of reach', () => {
    const html = placeSectionHtml([ROW], 'ready', 'zh-Hant');
    expect(html).toContain('>地點</li>');
    expect(html).toContain('data-p="0"');
    expect(html).toContain('路線 ›');
    expect(html).toContain('2.3 公里');
    expect(html).toContain('© OpenStreetMap contributors');
    expect(html).toContain('aria-label="地點，台北101，信義區 · 臺北市，2.3 公里，按兩下查看到這裡的路線"');
    expect(placeSectionHtml([], 'loading', 'en')).toContain('Loading places…');
    expect(placeSectionHtml([], 'ready', 'zh-Hant')).toBe('');
    expect(placeSectionHtml([ROW], 'failed', 'zh-Hant')).toBe('');
    const out = placeSectionHtml([{ ...ROW, inArea: false }], 'ready', 'zh-Hant');
    expect(out).toContain('僅顯示位置');
    expect(out).toContain('不在規劃範圍');
    expect(placeSectionHtml([{ ...ROW, pending: true }], 'ready', 'zh-Hant')).toContain('aria-disabled="true"');
  });
  it('makes a row a trip end, keeping an estimated point marked', () => {
    expect(placeEndpoint(ROW)).toEqual({ kind: 'place', name: '台北101', lat: 25.034, lon: 121.5645, poiId: 'n1' });
    expect(placeEndpoint({ ...ROW, poiId: undefined, approx: true })).toEqual({
      kind: 'place',
      name: '台北101',
      lat: 25.034,
      lon: 121.5645,
      approx: true,
    });
  });
});

describe('the trip end picker', () => {
  const recent: PlanPoint = { kind: 'stop', name: '市政府', lat: 25.04, lon: 121.56, locationId: 'p9' };
  const base: PickerInput = { query: '', offerYou: true, recents: [recent], stops: [], places: [], placeState: null };
  it('offers your location, the map and recent ends before typing', () => {
    expect(pickerRows(base, 'zh-Hant').map(r => r.kind)).toEqual(['you', 'map', 'end']);
    expect(pickerRows({ ...base, offerYou: false }, 'zh-Hant').map(r => r.kind)).toEqual(['map', 'end']);
    const html = pickerRowsHtml(pickerRows(base, 'zh-Hant'), base, 'zh-Hant');
    expect(html).toContain('你的位置');
    expect(html).toContain('在地圖上選擇');
    expect(html).toContain('<em aria-hidden="true">最近</em>');
  });
  it('lists stops, then places, while typing (never routes), and disables what cannot be planned', () => {
    const typing: PickerInput = {
      ...base,
      query: '台北',
      stops: [recent],
      places: [ROW, { ...ROW, key: 'x', inArea: false }],
      placeState: 'ready',
    };
    const rows = pickerRows(typing, 'zh-Hant');
    expect(rows.map(r => (r.kind === 'end' ? r.chip : r.kind))).toEqual(['stop', 'place', 'place']);
    const html = pickerRowsHtml(rows, typing, 'zh-Hant');
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(pickerRowsHtml([], { ...typing, places: [], stops: [], placeState: 'loading' }, 'zh-Hant')).toContain('地點資料載入中');
    expect(pickerRowsHtml([], { ...typing, places: [], stops: [], placeState: 'ready' }, 'zh-Hant')).toContain('找不到「台北」');
  });
  it('remembers recent ends, newest first, once each, never your location', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    rememberRecent(st, { kind: 'you' });
    expect(readRecents(st)).toEqual([]);
    for (let i = 0; i < 7; i++) rememberRecent(st, { kind: 'pin', name: `p${i}`, lat: 25 + i / 100, lon: 121.5 });
    rememberRecent(st, { kind: 'pin', name: 'p3', lat: 25.03, lon: 121.5 });
    const r = readRecents(st);
    expect(r).toHaveLength(MAX_RECENTS);
    expect(r.map(e => e.name)).toEqual(['p3', 'p6', 'p5', 'p4', 'p2']);
    m.set('tpbus.plan.recents', 'not json');
    expect(readRecents(st)).toEqual([]);
    // Old or damaged entries are dropped, not shown (a non-string name would break the list).
    m.set(
      'tpbus.plan.recents',
      JSON.stringify([
        { kind: 'pin', name: 5, lat: 25, lon: 121.5 },
        { kind: 'you', lat: 25, lon: 121.5 },
        { kind: 'stop', name: 'B', lat: 25, lon: 121.5 },
      ]),
    );
    expect(readRecents(st).map(e => e.name)).toEqual(['B']);
  });
});

describe('the dropped pin card', () => {
  it('names the point and offers both directions', () => {
    const html = pinCardHtml({ name: '信義敦化路口附近', sub: '地圖上的位置' }, 'zh-Hant');
    expect(html).toContain('信義敦化路口附近');
    expect(html).toContain('到這裡的路線');
    expect(html).toContain('從這裡出發');
    expect(pinCardHtml({ name: '<x>', sub: '' }, 'en')).toContain('&lt;x&gt;');
  });
});

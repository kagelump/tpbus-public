// Trip setup's ways in (features/search/places, features/plan/picker, features/plan/pin-card): which queries search places, place
// rows and their section, the picker's rows and recents, the dropped pin's card.
import type { PickStop } from '../src/features/plan/picker-stops';
import { describe, expect, it } from 'vitest';
import type { Lang } from '../src/core/i18n';
import { placeRowsHtml } from '../src/features/search/place-list';
import {
  isRouteShaped,
  namedPlace,
  placeEndpoint,
  placeSectionHtml,
  wantsPlaces,
  type PlaceRow,
  type PlaceState,
} from '../src/features/search/places';
import {
  MAX_RECENTS,
  pickerPlaces,
  pickerRows,
  pickerRowsHtml,
  readRecents,
  rememberRecent,
  type PickerInput,
} from '../src/features/plan/picker';
import type { MetroSearchRow } from '../src/core/metro-station';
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

const section = (rows: PlaceRow[], state: PlaceState, lang: Lang) =>
  placeSectionHtml(state, placeRowsHtml(rows, lang).rest, lang) + placeRowsHtml(rows, lang).credit;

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
    const html = section([ROW], 'ready', 'zh-Hant');
    expect(html).toContain('>地點</li>');
    expect(html).toContain('data-p="0"');
    expect(html).toContain('<span class="place-trail" aria-hidden="true"><svg');
    expect(html).toContain('2.3 公里');
    expect(html).toContain('© OpenStreetMap contributors');
    expect(html).toContain('aria-label="地點，台北101，信義區 · 臺北市，2.3 公里，按兩下查看到這裡的路線"');
    expect(section([], 'loading', 'en')).toContain('Loading places…');
    expect(section([], 'ready', 'zh-Hant')).toBe('');
    expect(section([], 'failed', 'zh-Hant')).toContain('無法載入地點和地址');
    const out = section([{ ...ROW, inArea: false }], 'ready', 'zh-Hant');
    expect(out).toContain('僅顯示位置');
    expect(out).toContain('不在規劃範圍');
    expect(section([{ ...ROW, pending: true }], 'ready', 'zh-Hant')).toContain('aria-disabled="true"');
    const failed = section([{ ...ROW, pending: true, numbers: 'failed' }], 'ready', 'en');
    expect(failed).toContain('Can’t load house numbers');
    expect(failed).toContain('class="place-retry"');
    expect(failed).toContain('aria-disabled="true"');
    expect(failed).not.toContain('Loading');
  });
  it('knows the row the query names: the one with that whole name, not one that only starts with it', () => {
    const rows = ['臺北101置物櫃', '台北 101', '信義101'].map(name => ({ name }));
    expect(namedPlace(rows, '台北101')).toBe(1);
    expect(namedPlace(rows, '台北')).toBe(-1);
    expect(namedPlace(rows, '101')).toBe(-1);
    // Beside the MRT's own row, the station is not named again.
    const station = [{ name: '市政府', transit: true }, { name: '市政府轉運站' }];
    expect(namedPlace(station, '市政府')).toBe(0);
    expect(namedPlace(station, '市政府', true)).toBe(-1);
  });
  it('draws the row the query names apart, and the credit apart from both', () => {
    const two = placeRowsHtml([ROW, { ...ROW, key: 'poi:n2', name: '台北101購物中心' }], 'zh-Hant', true);
    expect(two.lead).toContain('data-p="0"');
    expect(two.rest).toContain('data-p="1"');
    expect(two.lead + two.rest).not.toContain('OpenStreetMap');
    expect(placeSectionHtml('ready', placeRowsHtml([ROW], 'zh-Hant', true).rest, 'zh-Hant')).toBe(''); // no heading over nothing
  });
  it('makes a row a trip end, keeping an estimated point marked', () => {
    expect(placeEndpoint(ROW)).toEqual({ kind: 'place', name: '台北101', lat: 25.034, lon: 121.5645, poiId: 'n1' });
    expect(placeEndpoint({ ...ROW, area: '信義區 · 台北市' })).toMatchObject({ where: '信義區 · 台北市' });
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
  const row = (end: PlanPoint, name = end.name, sub = '', starts = true): PickStop => ({ end, name, sub, starts });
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
      stops: [row(recent)],
      places: [ROW, { ...ROW, key: 'x', name: '新竹101', inArea: false }],
      placeState: 'ready',
    };
    const rows = pickerRows(typing, 'zh-Hant');
    expect(rows.map(r => (r.kind === 'end' ? r.chip : r.kind))).toEqual(['stop', 'place', 'place']);
    const html = pickerRowsHtml(rows, typing, 'zh-Hant');
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(pickerRowsHtml([], { ...typing, places: [], stops: [], placeState: 'loading' }, 'zh-Hant')).toContain('地點資料載入中');
    expect(pickerRowsHtml([], { ...typing, places: [], stops: [], placeState: 'ready' }, 'zh-Hant')).toContain('找不到「台北」');
    // Where the map is, places cannot be searched: said under what matched, or with what to try.
    const none = { ...typing, places: [], stops: [], placeState: 'ready' as const, noPlaces: true };
    expect(pickerRowsHtml([], none, 'en')).toContain(
      'Nothing found for “台北”. Places and addresses can be searched only in Taipei and New Taipei so far. Try a stop name.',
    );
    expect(pickerRowsHtml(rows, { ...typing, noPlaces: true }, 'zh-Hant')).toMatch(
      /市政府.*這裡還不能搜尋地點和地址<\/span><\/li>.*台北101/s,
    );
  });
  const RED = { id: 'R', nameZh: '淡水信義線', nameEn: 'Tamsui-Xinyi Line', colour: '#e3002c', operator: 'TRTC' };
  const STATION: MetroSearchRow = {
    complex: 'R03',
    station: 'R03',
    name: '台北101/世貿',
    lines: [RED],
    lat: 25.0331,
    lon: 121.5628,
    score: 1,
  };
  const place = (key: string, name: string, lat = 25.034): PlaceRow => ({ ...ROW, key, name, lat, poiId: key });
  it('shows a station as one row, the main search’s, first, with its stops below it and their road on the second line', () => {
    const stop: PlanPoint = { kind: 'stop', name: '捷運台北101/世貿站(信義)', lat: 25.033, lon: 121.563, locationId: 'p1' };
    const bus = row(stop, '捷運台北101/世貿站', '信義', false);
    const typing: PickerInput = { ...base, query: '台北101', stops: [bus], places: [ROW], placeState: 'ready', stations: [STATION] };
    const rows = pickerRows(typing, 'zh-Hant');
    expect(rows.map(r => r.kind)).toEqual(['station', 'end', 'end']);
    const [st, sp] = rows;
    // The pick plans to the station itself, and so does the recent end it leaves.
    const end = { kind: 'place', name: '捷運台北101/世貿站', lat: 25.0331, lon: 121.5628, station: 'R03', anyPlatform: true };
    expect(st).toMatchObject({ end });
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    // One kept before rows said which station they are gives way to it; another place of that name does not.
    rememberRecent(storage, { kind: 'place', name: end.name, lat: 25.033, lon: 121.5627 });
    rememberRecent(storage, { kind: 'place', name: end.name, lat: 25.1, lon: 121.5, poiId: 'n9' });
    if (st?.kind === 'station') rememberRecent(storage, st.end);
    expect(readRecents(storage)).toEqual([end, expect.objectContaining({ poiId: 'n9' })]);
    expect(pickerRows({ ...base, recents: readRecents(storage) }, 'zh-Hant').find(r => r.kind === 'end')).toMatchObject({ end });
    expect(sp).toMatchObject({ chip: 'stop', name: '捷運台北101/世貿站', sub: '信義', end: stop });
    const html = pickerRowsHtml(rows, typing, 'zh-Hant');
    expect(html).toContain('<em aria-hidden="true">捷運</em>');
    expect(html).toContain('ms-disc is-hit');
    expect(html).toContain('捷運台北101/世貿站，淡水信義線');
    expect(pickerRowsHtml(pickerRows(typing, 'en'), typing, 'en')).toContain('<em aria-hidden="true">MRT</em>');
    // Its code, or letters inside a word of its name: after the stops. Every typed word in its name: after the stops whose name starts so.
    const order = (score: number) =>
      pickerRows({ ...typing, stops: [row(recent), bus], places: [], stations: [{ ...STATION, score }] }, 'zh-Hant').map(r => r.kind);
    expect(order(3)).toEqual(['end', 'end', 'station']);
    expect(order(2)).toEqual(['end', 'station', 'end']);
    expect(order(1)).toEqual(['station', 'end', 'end']);
  });
  it('tells two shops of a chain in one district apart by the stop each is near, else by how far they are', () => {
    const shop = (key: string, lat: number, sub = '文山區 · 臺北市', distM: number | null = null): PlaceRow => ({
      ...place(key, '7-Eleven', lat),
      sub,
      area: sub,
      distM,
    });
    const near = (lat: number) => (lat < 25.02 ? '木柵市場附近' : lat < 25.04 ? '萬芳醫院附近' : '');
    const ends = (places: PlaceRow[]) =>
      pickerRows({ ...base, query: '7-eleven', places, placeState: 'ready', near }, 'zh-Hant').map(
        r => r.kind === 'end' && [r.sub, r.end.where],
      );
    // The picked end keeps it, for the recent ends and the trip's bar. Every shop of the name says it, not only the two alike.
    expect(ends([shop('a', 25.01), shop('b', 25.03), shop('c', 25.035, '大安區 · 臺北市'), shop('d', 25.05, '中山區 · 臺北市')])).toEqual([
      ['木柵市場附近 · 文山區', '木柵市場附近 · 文山區'],
      ['萬芳醫院附近 · 文山區', '萬芳醫院附近 · 文山區'],
      ['萬芳醫院附近 · 大安區', '萬芳醫院附近 · 大安區'],
      ['中山區 · 臺北市', '中山區 · 臺北市'],
    ]);
    // Told apart by their districts already: as they are.
    expect(ends([shop('a', 25.01), shop('c', 25.035, '大安區 · 臺北市')]).map(e => e && e[0])).toEqual([
      '文山區 · 臺北市',
      '大安區 · 臺北市',
    ]);
    // Near one stop, or near none: how far each is, which the picked end does not keep.
    expect(ends([shop('a', 25.01, undefined, 240), shop('b', 25.013, undefined, 560), shop('c', 25.035, undefined, 2900)])).toEqual([
      ['240 公尺 · 木柵市場附近 · 文山區', '木柵市場附近 · 文山區'],
      ['560 公尺 · 木柵市場附近 · 文山區', '木柵市場附近 · 文山區'],
      ['2.9 公里 · 萬芳醫院附近 · 文山區', '萬芳醫院附近 · 文山區'],
    ]);
    expect(ends([shop('a', 25.05, undefined, 1240), shop('b', 25.06, undefined, 2350)]).map(e => e && e[0])).toEqual([
      '1.2 公里 · 文山區 · 臺北市',
      '2.4 公里 · 文山區 · 臺北市',
    ]);
  });
  it('folds a station’s exits and same-named places under its row, merges names that differ by spacing, and puts lockers last', () => {
    const places = [
      place('a', 'Taipei101置物櫃'),
      place('b', 'Taipei 101置物櫃'),
      place('c', '捷運台北101/世貿站2號出口'),
      place('d', '台北101/世貿'),
      place('e', '台北101'),
      place('f', '台北101', 25.1),
    ];
    expect(pickerPlaces(places, [STATION], '台北101').map(r => r.key)).toEqual(['e', 'f', 'a']);
    expect(pickerPlaces(places, [STATION], '台北101 2號出口').map(r => r.key)).toEqual(['c', 'e', 'f', 'a']);
    expect(pickerPlaces(places, [STATION], 'taipei 101 M4').map(r => r.key)).toContain('c');
    // No station row: nothing to fold under.
    expect(pickerPlaces(places, [], '台北101').map(r => r.key)).toEqual(['c', 'd', 'e', 'f', 'a']);
    // An exit far from every matched station is some other place's, and stays.
    expect(pickerPlaces([place('g', '市政府站3號出口', 25.1)], [STATION], '台北101').map(r => r.key)).toEqual(['g']);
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

describe('a picked place keeps what told it apart', () => {
  const m = new Map<string, string>();
  const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  const gas = (id: string, where?: string): PlanPoint => ({
    kind: 'stop',
    name: '加油站',
    lat: 25,
    lon: 121.5,
    locationId: id,
    ...(where ? { where } : {}),
  });
  const shown = () =>
    pickerRows({ query: '', offerYou: false, recents: readRecents(st), stops: [], places: [], placeState: null }, 'zh-Hant').flatMap(r =>
      r.kind === 'end' ? [[r.name, r.sub]] : [],
    );
  it('two of one name read differently in the recent ends, and one saved by an older version still shows', () => {
    m.set('tpbus.plan.recents', JSON.stringify([gas('old')]));
    rememberRecent(st, gas('a', '寶橋路 · 新店區'));
    rememberRecent(st, gas('b', '瑞芳區'));
    expect(shown()).toEqual([
      ['加油站', '瑞芳區'],
      ['加油站', '寶橋路 · 新店區'],
      ['加油站', ''],
    ]);
    // Damaged text is not shown.
    const kept = m.get('tpbus.plan.recents')!;
    m.set('tpbus.plan.recents', JSON.stringify([{ ...gas('bad'), where: 5 }, gas('ok')]));
    expect(shown()).toEqual([['加油站', '']]);
    m.set('tpbus.plan.recents', kept);
    // Picked again where nothing shared its name; and the old one, once a search says where it is.
    rememberRecent(st, gas('a'));
    rememberRecent(st, gas('old', '汐止區'));
    expect(shown().map(r => r[1])).toEqual(['汐止區', '寶橋路 · 新店區', '瑞芳區']);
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

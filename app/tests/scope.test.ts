import { describe, it, expect } from 'vitest';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import { groupPlaces } from '../src/core/group';
import { buildRouteDetail } from '../src/core/route-detail';
import { findNearby, type NearbyResult } from '../src/core/nearby';
import type { Route, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { renderSearchResultsHtml, searchResultsStatus } from '../src/ui/search';
import { nearbyHint } from '../src/ui/nearby';
import { renderRouteDetailHtml } from '../src/ui/route-detail';
import { renderAboutHtml } from '../src/ui/about';
import { aboutScopeNote, nearbyResultsScopeNote, resultSourceLabel, routeSequenceScopeNote, sourceScopeNote } from '../src/core/scope';

const langs = ['zh-Hant', 'en'] as const;
const loc = (id: string, name: string, lat = 25, lon = 121.5): StopLocation => ({ id, name, address: '', lat, lon, bearing: '' });
const visit = (seq: number, locationId: string, name: string): RouteVisit => ({
  routeId: 'tpe:R1',
  stopId: `tpe:S${seq}`,
  direction: 0,
  seq,
  locationId,
  name,
});
const route: Route = { id: 'tpe:R1', name: '1', departure: '起點', destination: '終點', operator: '測試客運' };
const index = (o: Partial<StaticIndex> = {}): StaticIndex => ({
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '2026/11/15 00:30:00',
  locations: { 'tpe:L1': loc('tpe:L1', '甲'), 'tpe:L2': loc('tpe:L2', '乙') },
  routes: { 'tpe:R1': route },
  visitsByLocation: { 'tpe:L1': [visit(0, 'tpe:L1', '甲')], 'tpe:L2': [] },
  sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲')], 'tpe:R1:1': [] },
  stats: { visits: 1, droppedVisits: 0, syntheticLocations: 0 },
  ...o,
});

describe('source scope in search', () => {
  it('puts the first actionable result before a brief source label, without changing keyboard-operable buttons', () => {
    const hit = {
      kind: 'place' as const,
      placeId: 'place:tpe:L1',
      label: '甲',
      labelEn: 'Alpha',
      sub: '1 個站位',
      subEn: '1 boarding side',
      score: 1,
    };
    for (const lang of langs) {
      const html = renderSearchResultsHtml([hit], lang);
      expect((html.match(/<button/g) ?? []).length).toBe(1);
      expect(html).toContain('class="search-hit"');
      expect(html).toContain('data-focus-key="search:place:tpe:L1:0"');
      expect(html).toContain('class="scope-label"');
      expect(html).toContain(resultSourceLabel(lang));
      expect(html).not.toContain('class="none"');
      expect(html.indexOf('class="search-hit"')).toBeLessThan(html.indexOf('class="scope-label"'));
      expect(html.indexOf('class="scope-label"')).toBeGreaterThan(html.lastIndexOf('</button>'));
    }
  });

  it('shows a walking time only where one is known, always as an estimate, and says so under the list', () => {
    const place = { kind: 'place' as const, placeId: 'p1', label: '甲', labelEn: 'Alpha', sub: '', subEn: '', score: 1 };
    const route = {
      kind: 'route' as const,
      routeId: 'r1',
      routeName: '307',
      routeNameEn: '307',
      routeIds: ['r1'],
      label: '307',
      labelEn: '307',
      sub: '',
      subEn: '',
      score: 2,
    };
    const zh = renderSearchResultsHtml([route, place], 'zh-Hant', h => (h.kind === 'route' ? 4 : null));
    expect(zh.match(/class="walk search-walk"/g)?.length).toBe(1);
    expect(zh).toContain('<span class="sr-only">路線，307，步行約 4 分鐘</span>');
    expect(zh).toContain('class="walk-feet"'); // two footprints and the bare minutes: the footer and the spoken label say it is an estimate
    expect(zh).toContain('</svg>4分</span>');
    expect(zh).toContain('步行時間依直線距離估算，非步行路線');
    const en = renderSearchResultsHtml([route], 'en', () => 12);
    expect(en).toContain('</svg>12 min</span>');
    expect(en).toContain('Walking times are estimates from straight-line distance');
    const none = renderSearchResultsHtml([route, place], 'zh-Hant', () => null);
    expect(none).not.toContain('search-walk');
    expect(none).not.toContain('步行時間');
  });
  it('says an empty result in one line and one hint, with no source caveat', () => {
    for (const lang of langs) {
      const html = renderSearchResultsHtml([], lang, undefined, { q: 'zz' });
      expect(html).not.toContain('<button');
      expect(html).not.toContain('class="scope-label"');
      expect((html.match(/<li/g) ?? []).length).toBe(1);
      expect(html).toContain(lang === 'en' ? 'No results for &quot;zz&quot;' : '找不到「zz」');
      expect(html).toContain(lang === 'en' ? 'Try a route number or part of a stop name.' : '試試路線號碼或站名的一部分。');
      expect(html).not.toMatch(/source|來源/i);
      expect(searchResultsStatus([], lang, 0, 0, { q: 'zz' })).toBe(lang === 'en' ? 'No results for "zz"' : '找不到「zz」');
    }
  });
  it('while other cities are still loading, says only that', () => {
    for (const lang of langs) {
      const none = { q: 'zz', loading: true };
      const hit = { kind: 'place' as const, placeId: 'p1', label: '甲', labelEn: 'Alpha', sub: '', subEn: '', score: 1 };
      const loading = lang === 'en' ? 'Other cities are still loading…' : '其他縣市的路線還在載入…';
      expect(renderSearchResultsHtml([], lang, undefined, none)).toBe(`<li class="none">${loading}</li>`);
      expect(searchResultsStatus([], lang, 0, 0, none)).toBe(loading);
      // Some matched already: the rows stay, and the list still says more may come.
      const html = renderSearchResultsHtml([hit], lang, undefined, none);
      expect(html).toContain('<button');
      expect(html).toContain(`<li class="none">${loading}</li>`);
      expect(searchResultsStatus([hit], lang, 0, 0, none)).toContain(loading);
      expect(renderSearchResultsHtml([hit], lang, undefined, { q: 'zz' })).not.toContain(loading);
    }
  });
});

describe('source scope in map-first nearby hints and empty states', () => {
  const result = (status: NearbyResult['status'], over: Partial<NearbyResult> = {}): NearbyResult => ({
    status,
    radiusM: 800,
    limit: 12,
    items: [],
    nearestM: null,
    nearestIndexedM: null,
    ...over,
  });

  it('announces a successful nearby result with only the brief source label', () => {
    const a = loc('tpe:L1', '甲', 25, 121.5);
    const r = findNearby({ index: index(), places: groupPlaces([a]), origin: { lat: 25, lon: 121.5 } });
    for (const lang of langs) {
      const h = nearbyHint({ kind: 'results', result: r }, lang);
      expect(h.action).toBeNull();
      expect(h.text).toContain(resultSourceLabel(lang));
      expect(h.announce).toContain(resultSourceLabel(lang));
      expect(h.announce).toContain(lang === 'en' ? 'nearest: 甲' : '最近：甲');
      expect(h.text).not.toContain(nearbyResultsScopeNote(lang));
      expect(h.announce).not.toContain(lang === 'en' ? 'other cities or counties' : '跨縣市');
    }
  });

  it('keeps a radius miss or a distant index to one short line about the source, with no jurisdiction or absence claim', () => {
    const none = result('none', { nearestIndexedM: 1200 });
    const outside = result('outside', { nearestIndexedM: 9000 });
    for (const lang of langs)
      for (const r of [none, outside]) {
        const h = nearbyHint({ kind: 'results', result: r }, lang);
        expect(h.action?.id).toBe('search');
        // One short line about the source (no long caveat paragraph: a miss is one short line).
        expect(h.text).toContain(lang === 'en' ? 'current source' : '目前資料來源');
        expect(h.text.length).toBeLessThan(lang === 'en' ? 140 : 60);
        expect(h.announce).toBe(h.text);
        expect(h.text).not.toContain('outside Taipei City');
        expect(h.text).not.toContain('不在臺北市');
      }
  });
});

describe('source scope in route detail', () => {
  it('keeps a partial source sequence exactly and labels it as possibly incomplete', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    expect(d.directions[0].available).toBe(true);
    expect(d.directions[0].stops.map(s => s.name)).toEqual(['甲']); // no fabricated stops up to the destination
    expect(d.directions[0].destination).toBe('終點');
    for (const lang of langs) {
      const html = renderRouteDetailHtml(d, 0, lang);
      expect(html).toContain(routeSequenceScopeNote(lang));
      expect(html).toContain('class="rd-note scope rd-truth-scope"');
      expect(html).toContain('class="rd-stop"');
    }
  });
});

describe('source scope in About', () => {
  it('states the source, the non-boundary scope and the missing/incomplete-source limits in both locales', () => {
    for (const lang of langs) {
      const html = renderAboutHtml(lang);
      expect(html).toContain(aboutScopeNote(lang));
      expect(html).toContain(lang === 'en' ? 'Some services in other cities or counties may be missing' : '部分跨縣市服務可能未收錄');
      expect(html).toContain(lang === 'en' ? 'New Taipei City Government' : '新北市政府');
      expect(html).toContain(lang === 'en' ? 'Government Open Data License' : '政府資料開放授權條款');
      expect(html).toContain(lang === 'en' ? 'not a geographic clip or jurisdiction boundary' : '不是地理裁切或行政區界線');
      expect(html).toContain('OpenStreetMap');
    }
    expect(sourceScopeNote('en')).toContain('not a geographic location or jurisdiction boundary');
    expect(sourceScopeNote('zh-Hant')).toContain('不是地理位置或行政區界線');
  });
});

describe('New Taipei source and licence copy in About', () => {
  it('states the ~5 s cadence and data time, drops the stale 2-minute claim, and does not assert a New Taipei licence', () => {
    for (const lang of langs) {
      const html = renderAboutHtml(lang);
      expect(html).toContain(lang === 'en' ? 'roughly every 5 seconds' : '約每 5 秒更新一次');
      expect(html).toContain(lang === 'en' ? 'carries a data time' : '附有資料時間');
      expect(html).toContain(lang === 'en' ? 'have not been confirmed' : '尚未獲得確認');
      expect(html).not.toMatch(/2 minutes|2 分鐘|no timestamp|未附資料時間/);
      expect(html).not.toMatch(/both under|皆依政府資料開放授權/i);
    }
  });
});

describe('parser keeps feed coordinates without geographic clipping', () => {
  it('retains valid locations outside Taipei and synthesizes missing ones from their own row coordinates', () => {
    const l: Feed<RawLoc> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [
        { id: 900, name: '外縣市站位', address: '', lat: '24.1000001', lon: '120.5000002', bearing: 'N' },
        { id: 901, name: '更遠站位', address: '', lat: '22.6273', lon: '120.3014', bearing: 'S' },
      ],
    };
    const r: Feed<RawRoute> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ Id: 7, providerName: '客運', nameZh: '7', departureZh: 'A', destinationZh: 'B' }],
    };
    const s: Feed<RawStop> = {
      EssentialInfo: { UpdateTime: '2026/11/15 00:30:00' },
      BusInfo: [
        { Id: 1, routeId: 7, nameZh: '外縣市站位', seqNo: 0, goBack: '0', stopLocationId: 900 },
        { Id: 2, routeId: 7, nameZh: '更遠站位', seqNo: 1, goBack: '0', stopLocationId: 901 },
        { Id: 3, routeId: 7, nameZh: '來源合成站位', seqNo: 2, goBack: '0', stopLocationId: 0, latitude: '23.5', longitude: '120.9' },
      ],
    };
    const ix = parseStatic(l, s, r, 0);
    expect(ix.locations['tpe:L900']).toMatchObject({ lat: 24.1000001, lon: 120.5000002 });
    expect(ix.locations['tpe:L901']).toMatchObject({ lat: 22.6273, lon: 120.3014 });
    expect(ix.locations['tpe:LS3']).toMatchObject({ synthetic: true, lat: 23.5, lon: 120.9 });
    expect(ix.stats.syntheticLocations).toBe(1);
    expect(ix.sequences['tpe:R7:0']!.map(v => v.locationId)).toEqual(['tpe:L900', 'tpe:L901', 'tpe:LS3']);
    expect(Object.values(ix.locations)).toHaveLength(3); // nothing was dropped by a Taipei bounding box
  });
});

describe('About page content', () => {
  it('marks the beta update channel next to the version, and only then', () => {
    expect(renderAboutHtml('en', null, '1.2.3')).not.toMatch(/beta/i);
    expect(renderAboutHtml('en', null, '1.2.3', 'beta')).toContain('1.2.3 · beta channel');
    expect(renderAboutHtml('zh-Hant', null, '1.2.3', 'beta')).toContain('測試通道');
  });
  it('shows the native binary version and the OTA web version as "iOS x / OTA y", only when known', () => {
    const ios = { platform: 'ios', version: '1.1.4' } as const;
    expect(renderAboutHtml('en', null, '1.2.0', 'production', ios)).toContain('iOS 1.1.4 / OTA 1.2.0');
    expect(renderAboutHtml('zh-Hant', null, '1.2.0', 'production', ios)).toContain('iOS 1.1.4 / OTA 1.2.0');
    expect(renderAboutHtml('en', null, '1.2.0', 'beta', { platform: 'android', version: '1.1.4' })).toContain(
      'Android 1.1.4 / OTA 1.2.0 · beta channel',
    );
    expect(renderAboutHtml('en', null, '1.2.0', 'production', null)).not.toContain('OTA');
    expect(renderAboutHtml('en', null, '1.2.0')).toContain('Version 1.2.0');
  });
  it('shows version, unofficial notice, privacy and support links in both locales', () => {
    for (const lang of langs) {
      const html = renderAboutHtml(lang, null, '1.2.3');
      expect(html).toContain('1.2.3');
      expect(html).toContain(lang === 'en' ? 'Unofficial app' : '非官方應用');
      expect(html).toContain(lang === 'en' ? 'https://tpbus.hinoka.org/privacy/"' : 'https://tpbus.hinoka.org/privacy/zh-Hant/"'); // Chinese readers get the Chinese policy
      expect(html).not.toMatch(/never sent anywhere|不會傳送。\s*</); // location claim is qualified: tiles reveal the viewed area
      expect(html).toContain('https://tpbus.hinoka.org/support/');
      expect(html).toContain('https://tpbus.hinoka.org/data/');
      expect(html).not.toContain('published in this repository');
    }
    expect(renderAboutHtml('en')).not.toContain('Version');
  });
});

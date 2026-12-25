import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import {
  buildRouteDetail,
  formatHeadway,
  ROUTE_BRANCH_NOTE,
  ROUTE_GEOMETRY_NOTE,
  ROUTE_SOURCE_NOTE_LABEL,
  ROUTE_SOURCE_NOTE_LABEL_EN,
} from '../src/core/route-detail';
import { routeMapFeatures } from '../src/core/route-map';
import { buildSearchIndex, search } from '../src/core/search';
import {
  type RouteSheetArrivals,
  fareText,
  nextBusLineHtml,
  renderRouteDetailHtml,
  renderRouteLoadingHtml,
  renderRouteSheetHtml,
} from '../src/ui/route-detail';
import { nextBusText } from '../src/core/next-bus';
import { HomeStore } from '../src/core/home-store';
import { groupPlaces } from '../src/core/group';
import type { Lang } from '../src/core/i18n';
import type { RouteArrivals } from '../src/core/route-arrivals';
import type { Route, RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { labelNotInName } from './label-in-name';

const loc = (id: string, name: string, lat = 25, lon = 121.5): StopLocation => ({ id, name, address: '', lat, lon, bearing: '' });
const visit = (seq: number, locationId: string, name: string, direction: 0 | 1 = 0): RouteVisit => ({
  routeId: 'tpe:R1',
  stopId: `tpe:S${seq}`,
  direction,
  seq,
  locationId,
  name,
});
const lineRoute = (o: Partial<Route> = {}): Route => ({
  id: 'tpe:R1',
  name: '1',
  departure: '起點',
  destination: '終點',
  operator: '測試客運',
  ...o,
});
const index = (
  o: { routes?: Record<string, Route>; sequences?: Record<string, RouteVisit[]>; locations?: Record<string, StopLocation> } = {},
): StaticIndex => ({
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: { 'tpe:L1': loc('tpe:L1', '甲'), 'tpe:L2': loc('tpe:L2', '乙'), 'tpe:L3': loc('tpe:L3', '丙') },
  routes: { 'tpe:R1': lineRoute() },
  visitsByLocation: {},
  sequences: {
    'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙')],
    'tpe:R1:1': [visit(0, 'tpe:L2', '乙', 1), visit(1, 'tpe:L1', '甲', 1)],
  },
  stats: { visits: 4, droppedVisits: 0, syntheticLocations: 0 },
  ...o,
});

describe('route detail model (issue #5)', () => {
  it('models each direction separately: destination, origin and ordered stops', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    expect(d.routeId).toBe('tpe:R1');
    expect(d.name).toBe('1');
    expect(d.operator).toBe('測試客運');
    expect(d.directions[0]).toMatchObject({ direction: 0, destination: '終點', origin: '起點', available: true });
    expect(d.directions[1]).toMatchObject({ direction: 1, destination: '起點', origin: '終點', available: true });
    expect(d.directions[0].stops.map(s => [s.seq, s.name])).toEqual([
      [0, '甲'],
      [1, '乙'],
    ]);
    expect(d.directions[1].stops.map(s => s.name)).toEqual(['乙', '甲']);
  });

  it('keeps every repeated stop visit and marks the repeat without deduplicating', () => {
    const ix = index({ sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙'), visit(2, 'tpe:L1', '甲')] } });
    const stops = buildRouteDetail(ix, 'tpe:R1')!.directions[0].stops;
    expect(stops).toHaveLength(3);
    expect(stops.map(s => s.locationId)).toEqual(['tpe:L1', 'tpe:L2', 'tpe:L1']);
    expect(stops.map(s => s.repeated)).toEqual([false, false, true]);
    expect(stops[2]!.repeatOf).toBe(0);
  });

  it('tags a run of stops riders may only get off at once, where it starts', () => {
    const ix = index({
      sequences: {
        'tpe:R1:0': [
          visit(0, 'tpe:L1', '甲'),
          { ...visit(1, 'tpe:L2', '乙'), alightOnly: true },
          { ...visit(2, 'tpe:L3', '丙'), alightOnly: true },
        ],
      },
    });
    const html = renderRouteSheetHtml(buildRouteDetail(ix, 'tpe:R1')!, { direction: 0 });
    expect(html.match(/rd-tag dropoff-tag/g)).toHaveLength(1);
    expect(html).toContain('>以下僅下車<');
    expect(html.match(/僅下車，無法在此上車/g)).toHaveLength(2); // every row still says so to a screen reader
  });

  it('tags a stop riders may only get off at, in words and the screen reader name', () => {
    const ix = index({ sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), { ...visit(1, 'tpe:L2', '乙'), alightOnly: true }] } });
    const d = buildRouteDetail(ix, 'tpe:R1')!;
    expect(d.directions[0].stops.map(s => s.dropOffOnly)).toEqual([false, true]);
    const zh = renderRouteSheetHtml(d, { direction: 0 });
    expect(zh.match(/rd-tag dropoff-tag/g)).toHaveLength(1);
    expect(zh).toContain('>僅下車<');
    expect(zh).toContain('僅下車，無法在此上車');
    expect(zh).toMatch(/class="rd-li[^"]* dropoff[^"]*" data-occurrence="1"/);
    const en = renderRouteSheetHtml(buildRouteDetail(ix, 'tpe:R1', 'en')!, { direction: 0 }, null, 'en');
    expect(en).toContain('>Drop-off only<');
    expect(en).toContain('drop-off only, no boarding here');
  });

  it('marks missing/empty directions unavailable instead of inventing a sequence', () => {
    const d = buildRouteDetail(index({ sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲')] } }), 'tpe:R1')!;
    expect(d.directions[0].available).toBe(true);
    expect(d.directions[1].available).toBe(false);
    expect(d.directions[1].stops).toEqual([]);
    expect(d.directions[1].destination).toBe('起點'); // terminus still source-supported
    expect(buildRouteDetail(index(), 'tpe:R-missing')).toBeNull();
  });

  it('keeps source service windows per direction and never reuses outbound hours for inbound', () => {
    const r = lineRoute({
      service: {
        0: { first: '05:00', last: '23:25', peakHeadway: '0508', offPeakHeadway: '1015', note: '平日 22:00 後 15–20 分一班' },
        1: { first: null, last: null, peakHeadway: null, offPeakHeadway: null, note: null },
      },
    });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r } }), 'tpe:R1')!;
    expect(d.directions[0].service).toMatchObject({ first: '05:00', last: '23:25', frequency: '尖峰 5–8 分・離峰 10–15 分' });
    expect(d.directions[1].service).toMatchObject({ first: null, last: null, frequency: null, note: null });
    const html = renderRouteDetailHtml(d, 1);
    expect(html).toContain('未提供');
    expect(html).not.toContain('05:00');
    expect(html).not.toContain('23:25');
  });

  it('gives the hours of the day it is, and both in Route info', () => {
    const weekdays = { first: '05:00', last: '22:30', peakHeadway: '0508', offPeakHeadway: '1015', note: null };
    const none = { holidayFirst: null, holidayLast: null, holidayPeakHeadway: null, holidayOffPeakHeadway: null };
    const at = (s: string) => Date.parse(`2026-12-${s}:00+08:00`);
    const [THU, HOLIDAY, SAT] = [at('24T10:00'), at('25T10:00'), at('26T10:00')];
    const texts = (service: RouteService, now: number, lang: Lang = 'en') => {
      const d = buildRouteDetail(index({ routes: { 'tpe:R1': lineRoute({ service: { 0: service } }) } }), 'tpe:R1', lang)!;
      const arrivals = { byOccurrence: {}, sourceUpdatedAt: now, fetchedAt: now, now } as unknown as RouteArrivals;
      const html = renderRouteSheetHtml(d, { direction: 0, contextOccurrence: null, selectedOccurrence: null }, arrivals, lang);
      const info = [...html.matchAll(/<dd>(.*?)<\/dd>/g)].map(m => m[1]);
      return { head: /class="rd-sub">(.*?)<\/p>/.exec(html)![1]!.replace(/^.*? · /, ''), hours: info[1], every: info[2] };
    };
    const own = { ...weekdays, ...none, holidayFirst: '06:00', holidayLast: '22:00', holidayOffPeakHeadway: '4040' };
    expect(texts(own, THU).head).toBe('05:00–22:30');
    for (const day of [HOLIDAY, at('26T02:00')]) expect(texts(own, day).head).toBe('Holiday 06:00–22:00');
    expect(texts(own, SAT).head).toBe('Weekend 06:00–22:00');
    expect(texts(own, at('25T02:00')).head).toBe('05:00–22:30'); // still Thursday's buses
    expect(texts(own, HOLIDAY, 'zh-Hant')).toEqual({
      head: '假日 06:00–22:00',
      hours: '平日 05:00–22:30；假日 06:00–22:00',
      every: '平日：尖峰 5–8 分・離峰 10–15 分；假日：約 40 分',
    });
    // Only a weekday frequency is published: it is named so.
    expect(texts({ ...own, holidayOffPeakHeadway: null }, HOLIDAY).every).toBe('Weekdays: peak 5–8 min, off-peak 10–15 min');
    // The same hours need no word.
    expect(texts({ ...own, holidayFirst: '05:00', holidayLast: '22:30' }, SAT)).toMatchObject({
      head: '05:00–22:30',
      hours: '05:00–22:30',
    });
    // One end published: the weekdays' other end holds.
    expect(texts({ ...own, holidayFirst: null }, SAT).head).toBe('Weekend 05:00–22:00');
    const weekdayOnly = { ...weekdays, ...none };
    expect(texts(weekdayOnly, HOLIDAY)).toMatchObject({
      head: 'No holiday service',
      hours: 'Weekdays 05:00–22:30; no weekend or holiday service',
    });
    expect(texts(weekdayOnly, HOLIDAY, 'zh-Hant')).toMatchObject({ head: '僅平日行駛', hours: '05:00–22:30，僅平日行駛' });
    expect(texts(weekdayOnly, SAT).head).toBe('Weekdays only');
    // Weekend frequencies without hours: it runs, and the source leaves its hours out.
    const every = (peak: string, off: string) => ({ ...weekdayOnly, holidayPeakHeadway: peak, holidayOffPeakHeadway: off });
    expect(texts(every('2020', '3030'), SAT)).toEqual({
      head: '05:00–22:30',
      hours: '05:00–22:30',
      every: 'Weekdays: peak 5–8 min, off-peak 10–15 min; weekends and holidays: peak about 20 min, off-peak about 30 min',
    });
    expect(texts(every('1020', '1020'), SAT).every).toMatch(/holidays: 10–20 min$/);
    expect(texts(weekdayOnly, THU).head).toBe('05:00–22:30');
    const weekendOnly = { ...own, first: null, last: null, peakHeadway: null, offPeakHeadway: null };
    expect(texts(weekendOnly, THU).head).toBe('Weekends only');
    expect(texts(weekendOnly, SAT).hours).toBe('06:00–22:00. Weekends and holidays only');
    // Branches that differ then, and an older index that does not say.
    expect(texts({ ...weekdayOnly, varies: ['holidayLast'] }, SAT).head).toBe('Varies by branch; not shown');
    expect(texts(weekdays, SAT)).toMatchObject({ head: '05:00–22:30', hours: '05:00–22:30' });
  });

  it('labels the raw Chinese service note in English instead of inventing a translation', () => {
    const note = '平日 22:00 後 15–20 分一班';
    const r = lineRoute({ service: { 0: { first: '05:00', last: '23:25', peakHeadway: null, offPeakHeadway: null, note } } });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r } }), 'tpe:R1', 'en')!;
    expect(d.directions[0].service.note).toBe(note); // model keeps the source text unchanged
    const en = renderRouteDetailHtml(d, 0, 'en');
    expect(en).toContain(ROUTE_SOURCE_NOTE_LABEL_EN);
    expect(en).toContain(note);
    expect(en).not.toMatch(/Weekday|after 22:00|15–20 minutes/); // no guessed English
    const zh = renderRouteDetailHtml(d, 0, 'zh-Hant');
    expect(zh).toContain(ROUTE_SOURCE_NOTE_LABEL);
    expect(zh).toContain(note);
  });

  it('legacy firstLast is used only for direction 0, and missing operator is unavailable', () => {
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': lineRoute({ operator: '', firstLast: '0500–2325' }) } }), 'tpe:R1')!;
    expect(d.operator).toBeNull();
    expect(d.directions[0].service).toMatchObject({ first: '05:00', last: '23:25' });
    expect(d.directions[1].service).toMatchObject({ first: null, last: null });
    const html = renderRouteDetailHtml(d, 1);
    expect(html).toContain('未提供');
    expect(html).not.toContain('05:00');
    expect(html).not.toContain('23:25');
  });

  it('flags branches sharing one id and duplicated seq values, with a source-limitation note', () => {
    const r = lineRoute({ variants: ['1(經甲)', '1(經乙)'] });
    const merged = buildRouteDetail(
      index({ routes: { 'tpe:R1': r }, sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(0, 'tpe:L2', '乙')] } }),
      'tpe:R1',
    )!;
    expect(merged.directions[0].duplicateSeq).toBe(true);
    expect(merged.mergedBranches).toBe(true);
    expect(merged.branchNote).toBe(ROUTE_BRANCH_NOTE);
    expect(merged.variants).toEqual(['1(經甲)', '1(經乙)']);
    const html = renderRouteDetailHtml(merged, 0);
    expect(html).toContain('來源分支');
    expect(html).toContain('1(經甲)');
    expect(html).toContain('1(經乙)');
    expect(html).toContain('未必對應單一實際路線');
  });

  it('preserves translations by source variant without turning names into branch filters', () => {
    const r = lineRoute({ variants: ['甲線', ' ', '甲線', '乙線'], variantsEn: ['', 'Blank', 'Via A', 'Via B'] });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r } }), 'tpe:R1', 'en')!;
    expect(d.directions[0].duplicateSeq).toBe(false);
    expect(d.directions[0].branchChipOptions).toEqual([]);
    const html = renderRouteSheetHtml(d, { direction: 0 }, null, 'en');
    expect(html).not.toContain('Branches may mix.');
    expect(html).not.toContain('data-route-info-open');
    expect(html).toContain('Source branches</b> Via A, Via B');
    expect(html).not.toMatch(/<button[^>]*>[^<]*(?:Via A|Via B)/);
    expect(html).not.toContain('branch-tag');
  });

  it('tags both ambiguous rows and dashes only adjacent pairs when no variant names are available', () => {
    const locations = Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((id, i) => [id, loc(id, id, 25 + i / 1000)]));
    const sequence = [
      visit(0, 'A', 'A'),
      visit(1, 'B', 'B'),
      { ...visit(1, 'C', 'C'), stopId: 'S1b' },
      visit(2, 'D', 'D'),
      visit(3, 'E', 'E'),
    ];
    const d = buildRouteDetail(index({ locations, sequences: { 'tpe:R1:0': sequence } }), 'tpe:R1')!;
    expect(d.variants).toEqual([]);
    expect(d.branchNote).toBe(ROUTE_BRANCH_NOTE);
    const stops = d.directions[0].stops;
    expect(stops.map(s => s.duplicateSequence)).toEqual([false, true, true, false, false]);
    const html = renderRouteDetailHtml(d, 0);
    expect(html.match(/class="rd-tag branch-tag">分支/g)).toHaveLength(2);
    expect(html.match(/<span class="sr-only">[^<]*分支站序不確定/g)).toHaveLength(2);
    const map = routeMapFeatures({ sequence: stops, locations, direction: 0 });
    expect(map.approx.features.map(f => f.properties?.branch)).toEqual([1, 1, 1]);
    expect(map.line.features.map(f => f.properties?.branch)).toEqual([0]);
  });

  it('keeps a missing-location occurrence selectable, but its actions cannot open a stop', () => {
    const d = buildRouteDetail(index({ sequences: { 'tpe:R1:0': [visit(0, 'tpe:L-missing', '無位置站')] } }), 'tpe:R1')!;
    expect(d.directions[0].stops[0]).toMatchObject({ locationId: 'tpe:L-missing', location: null, name: '無位置站' });
    const html = renderRouteDetailHtml(d, 0);
    expect(html).toContain('位置未提供');
    expect(html).toMatch(/class="rd-stop"[^>]* data-no-location="true"/);
    expect(html).not.toMatch(/class="rd-stop"[^>]* disabled/);
    expect(html).toContain('aria-disabled="true"'); // the unavailable direction/action, not the row itself
  });

  it('explains the road geometry and fallback stop connections', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    expect(d.geometryNote).toBe(ROUTE_GEOMETRY_NOTE);
    expect(renderRouteDetailHtml(d, 0)).toContain(ROUTE_GEOMETRY_NOTE);
  });

  it('parser maps goFirst/goLast and backFirst/backLast into separate directions', () => {
    const l: Feed<RawLoc> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ id: 1, name: 'A', address: '', lat: '25', lon: '121.5', bearing: 'N' }],
    };
    const r: Feed<RawRoute> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [
        {
          Id: 7,
          providerName: '客運',
          nameZh: '7',
          departureZh: 'D',
          destinationZh: 'T',
          goFirstBusTime: '0500',
          goLastBusTime: '2300',
          backFirstBusTime: '0615',
          backLastBusTime: '2210',
        },
      ],
    };
    const s: Feed<RawStop> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [
        { Id: 1, routeId: 7, nameZh: 'A', seqNo: 0, goBack: '0', stopLocationId: 1, latitude: '25', longitude: '121.5' },
        { Id: 2, routeId: 7, nameZh: 'A', seqNo: 0, goBack: '1', stopLocationId: 1, latitude: '25', longitude: '121.5' },
      ],
    };
    const d = buildRouteDetail(parseStatic(l, s, r, 0), 'tpe:R7')!;
    expect(d.directions[0].service).toMatchObject({ first: '05:00', last: '23:00' });
    expect(d.directions[1].service).toMatchObject({ first: '06:15', last: '22:10' });
    expect(renderRouteDetailHtml(d, 1)).toContain('06:15–22:10');
    expect(renderRouteDetailHtml(d, 1)).not.toContain('05:00');
    expect(renderRouteDetailHtml(d, 1)).not.toContain('23:00');
  });

  it('branches that disagree never produce one precise schedule', () => {
    const l: Feed<RawLoc> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ id: 1, name: 'A', address: '', lat: '25', lon: '121.5', bearing: 'N' }],
    };
    const row = (path: string, o: Partial<RawRoute>): RawRoute => ({
      Id: 7,
      providerName: '客運',
      nameZh: '7',
      departureZh: 'D',
      destinationZh: 'T',
      pathAttributeName: path,
      ...o,
    });
    const r: Feed<RawRoute> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [
        row('7', { goFirstBusTime: '0500', goLastBusTime: '2300', peakHeadway: '0508', offPeakHeadway: '1015' }),
        row('7區', { goFirstBusTime: '0530', goLastBusTime: '2300', peakHeadway: '0508' }),
      ],
    };
    const s: Feed<RawStop> = {
      EssentialInfo: { UpdateTime: 'x' },
      BusInfo: [{ Id: 1, routeId: 7, nameZh: 'A', seqNo: 1, goBack: '0', stopLocationId: 1, latitude: '25', longitude: '121.5' }],
    };
    const d = buildRouteDetail(parseStatic(l, s, r, 0), 'tpe:R7')!;
    const svc = d.directions[0].service;
    expect(svc.first).toBeNull();
    expect(svc.windowVaries).toBe(true); // 05:00 vs 05:30
    expect(svc.last).toBe('23:00'); // agreed value kept in the model, window still withheld
    expect(svc.frequency).toBe('尖峰 5–8 分・離峰 10–15 分');
    expect(svc.frequencyVaries).toBe(false); // agreed / filled
    const html = renderRouteDetailHtml(d, 0);
    expect(html).not.toContain('05:00');
    expect(html).not.toContain('05:30');
    expect(html).not.toContain('23:00');
    expect(html).toContain('各分支不同');
  });

  it('does not claim weekday service and numbers stops by position, not by source seq base', () => {
    const ix = index({ sequences: { 'tpe:R1:0': [visit(1, 'tpe:L1', '甲'), visit(2, 'tpe:L2', '乙')] } });
    const html = renderRouteDetailHtml(buildRouteDetail(ix, 'tpe:R1')!, 0);
    expect(html).not.toContain('平日');
    expect(html).toContain('<span class="rd-name">甲</span>');
    expect(html).toContain('第 1 站，甲');
    expect(html).toContain('第 2 站，乙');
  });

  it('legacy cached indexes do not present a first-branch window for multi-branch routes', () => {
    const ix = index({ routes: { 'tpe:R1': lineRoute({ firstLast: '0500–2300', headway: '0508', variants: ['a', 'b'] }) } });
    const svc = buildRouteDetail(ix, 'tpe:R1')!.directions[0].service;
    expect(svc.first).toBeNull();
    expect(svc.frequency).toBeNull();
    const single = buildRouteDetail(index({ routes: { 'tpe:R1': lineRoute({ firstLast: '0500–2300' }) } }), 'tpe:R1')!.directions[0]
      .service;
    expect(single.first).toBe('05:00');
  });

  it('shows fare, TPASS and operator phone only when the source gives them', () => {
    const seq = { 'tpe:R1:0': [visit(1, 'tpe:L1', '甲'), visit(2, 'tpe:L2', '乙')] };
    const bare = renderRouteDetailHtml(buildRouteDetail(index({ sequences: seq }), 'tpe:R1')!, 0);
    expect(bare).not.toContain('全票票價');
    expect(bare).not.toContain('TPASS');
    expect(bare).not.toContain('客服電話');
    const full = lineRoute({ fare: { min: 15, max: 83 }, tpass: true, operatorPhone: '0800-000-000' });
    const html = renderRouteDetailHtml(buildRouteDetail(index({ sequences: seq, routes: { 'tpe:R1': full } }), 'tpe:R1')!, 0);
    expect(html).toContain('NT$15–83（依搭乘距離）');
    expect(html).toContain('TPASS');
    expect(html).toContain('0800-000-000');
    expect(fareText({ min: 30, max: 30 }, 'en')).toBe('NT$30');
    expect(fareText({ min: 0, max: 0 }, 'en')).toBe('Free');
  });
});

describe('route search distinguishes exact ids', () => {
  it('one search result per route id even when names are identical', () => {
    const routes: Record<string, Route> = {
      'tpe:R1': lineRoute({ id: 'tpe:R1', name: '299', operator: '甲客運', departure: 'A', destination: 'B' }),
      'tpe:R2': lineRoute({ id: 'tpe:R2', name: '299', operator: '乙客運', departure: 'C', destination: 'D' }),
    };
    const si = buildSearchIndex(index({ routes }), []);
    const hits = search(si, '299').filter(h => h.kind === 'route');
    expect(hits).toHaveLength(2);
    expect(hits.map(h => (h.kind === 'route' ? h.routeId : '')).sort()).toEqual(['tpe:R1', 'tpe:R2']);
    expect(hits.map(h => h.sub).join('|')).toContain('甲客運');
    expect(hits.map(h => h.sub).join('|')).toContain('乙客運');
    expect(hits.every(h => h.kind !== 'route' || h.routeIds.length === 1)).toBe(true);
  });
});

describe('route sheet host', () => {
  it('renders sheet content, not a dialog, with context and selected occurrences marked', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    const html = renderRouteSheetHtml(d, { direction: 0, contextLocationId: 'tpe:L1', contextOccurrence: 0, selectedOccurrence: 1 });
    expect(html).not.toContain('<dialog');
    expect(html).not.toContain('routedetail');
    expect(html).toContain('data-route-id="tpe:R1"');
    expect(html).toMatch(/class="[^"]*\bctx\b[^"]*"[^>]*>\s*<button/);
    expect(html).toMatch(/class="[^"]*\bsel\b[^"]*"[^>]*>\s*<button[^>]*aria-current="true"/);
    expect(html).not.toContain('aria-current="location"');
    expect(html).toContain('class="rd-stops"');
    expect(html).toContain('id="routeback"');
  });

  it('renders a selected occurrence collapsed until explicitly expanded, then only its own actions', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    const collapsed = renderRouteSheetHtml(d, {
      direction: 0,
      contextLocationId: 'tpe:L1',
      contextOccurrence: 0,
      selectedOccurrence: 1,
      selectedExpanded: false,
    });
    expect(collapsed).toMatch(/class="[^"]*\bsel\b[^"]*"[^>]*>\s*<button[^>]*aria-current="true"[^>]*aria-expanded="false"/);
    expect(collapsed).not.toContain('class="rd-expand"');
    const expanded = renderRouteSheetHtml(d, {
      direction: 0,
      contextLocationId: 'tpe:L1',
      contextOccurrence: 0,
      selectedOccurrence: 1,
      selectedExpanded: true,
      homeLocationId: 'tpe:L2',
    });
    expect(expanded).toContain('class="rd-expand"');
    expect(expanded.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(expanded).toContain('開啟這個站牌');
    expect(expanded).toContain('★ 常用');
    expect(expanded).toContain('data-home-location-id="tpe:L2"');
  });

  it('does not fall back to location context when the provided stop occurrence is unmatched', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    const html = renderRouteSheetHtml(d, { direction: 0, contextLocationId: 'tpe:L1', contextOccurrence: null, selectedOccurrence: null });
    expect(html).not.toMatch(/class="[^"]*\bctx\b/);
    expect(html).not.toContain('aria-current');
    expect(html).toContain('選站查看詳情');
  });

  it('marks only one occurrence current when a physical location repeats', () => {
    const d = buildRouteDetail(
      index({ sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙'), visit(2, 'tpe:L1', '甲')] } }),
      'tpe:R1',
    )!;
    const html = renderRouteSheetHtml(d, { direction: 0, contextLocationId: 'tpe:L1', contextOccurrence: 0, selectedOccurrence: 2 });
    expect(html.match(/aria-current=/g)).toHaveLength(1);
    expect(html).toMatch(/class="[^"]*\bsel\b[^"]*"[^>]*>\s*<button[^>]*aria-current="true"/);
    expect(html).toContain('第 2 次停靠');
    expect(renderRouteSheetHtml(d, { direction: 0, selectedOccurrence: 2 }, null, 'en')).toContain('2nd visit');
  });
});

describe('route sheet UI state', () => {
  const detail = () =>
    buildRouteDetail(
      index({
        routes: {
          'tpe:R1': lineRoute({
            service: { 0: { first: '06:00', last: '22:30', peakHeadway: '0508', offPeakHeadway: '1015', note: '尖峰加班車' } },
          }),
        },
        sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙'), visit(2, 'tpe:L3', '丙')] },
      }),
      'tpe:R1',
    )!;

  it('drops the badge for a name too long for it: the name is the title, the destination under it', () => {
    const long = buildRouteDetail(
      index({
        routes: { 'tpe:R1': lineRoute({ name: '林口－捷運忠孝敦化站', nameEn: 'linkou–MRT Zhongxiao Dunhua' }) },
        sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙'), visit(2, 'tpe:L3', '丙')] },
      }),
      'tpe:R1',
      'en',
    )!;
    const html = renderRouteSheetHtml(long, { direction: 0, contextOccurrence: null, selectedOccurrence: null }, null, 'en');
    expect(html).not.toContain('class="rd-badge"');
    expect(html).toContain('<h2 id="rd-title" tabindex="-1"><span class="rd-rname">Linkou–MRT Zhongxiao Dunhua</span>to ');
    // A route number keeps its badge, and a six-character name still fits it.
    const short = renderRouteSheetHtml(
      buildRouteDetail(
        index({
          routes: { 'tpe:R1': lineRoute({ name: '內湖幹線區1' }) },
          sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙')] },
        }),
        'tpe:R1',
      )!,
      { direction: 0, contextOccurrence: null, selectedOccurrence: null },
      null,
      'zh-Hant',
    );
    expect(short).toContain('<span class="rd-badge"><span class="rd-badge-code">內湖幹線區1</span></span>');
    expect(short).not.toContain('rd-rname');
    // The loading header has the same layout, so it does not switch once the route loads.
    const loading = renderRouteLoadingHtml('Linkou–MRT Zhongxiao Dunhua', 'en');
    expect(loading).not.toContain('class="rd-badge');
    expect(loading).toContain(
      '<h2 id="rd-title" tabindex="-1"><span class="rd-rname">Linkou–MRT Zhongxiao Dunhua</span>Loading route…</h2>',
    );
    expect(renderRouteLoadingHtml('232 Express', 'en')).toContain('<span class="rd-badge-code">232 Express</span>');
  });

  it('renders the compact header controls, truthful subtitle and route info disclosure', () => {
    const html = renderRouteSheetHtml(detail(), { direction: 0, contextOccurrence: 1, selectedOccurrence: null }, null, 'zh-Hant');
    expect(html).toContain('class="rd-badge"');
    expect(html).toContain('<h2 id="rd-title" tabindex="-1">往 終點</h2>');
    expect(html).toContain('3 站 · 06:00–22:30');
    expect(html).not.toContain('去程 ·');
    expect(html).toContain('class="rd-dir" data-dir="1"');
    expect(html).toContain('aria-label="另一個方向（往 起點）沒有站序資料"');
    expect(html).toContain('aria-label="返回"');
    expect(html).toContain('<details class="rd-info" data-route-info>');
    expect(html).toContain('營運業者');
    expect(html).toContain('班距');
    expect(html).toContain('尖峰加班車');
    expect(html).toContain('來源代碼');
    expect(html).toContain('class="rd-truth"');
    expect(html).not.toContain('class="rd-lang"');
  });

  it('marks only rows before an exact context occurrence, without claiming bus progress', () => {
    const html = renderRouteSheetHtml(detail(), { direction: 0, contextOccurrence: 1, selectedOccurrence: null });
    expect(html).toMatch(/<li class="rd-li[^"]* before[^"]*" data-occurrence="0">/);
    expect(html).not.toContain('before-tag');
    expect(html).not.toMatch(/data-occurrence="1"[^>]*>[\s\S]{0,300}在你的站牌之前/);
    expect(html).not.toContain('已過');
    expect(html).not.toContain('>Passed<');
    const noContext = renderRouteSheetHtml(detail(), { direction: 0, contextOccurrence: null, selectedOccurrence: null });
    expect(noContext).not.toMatch(/<li class="rd-li[^"]* before/);
  });

  it('shows optional fixture ETA status without inventing a route-wide arrival', () => {
    const plain = renderRouteSheetHtml(detail(), { direction: 0, selectedOccurrence: 1, selectedExpanded: true });
    expect(plain).not.toContain('4 分');
    expect(plain).not.toContain('即將進站');
    const withArrivals = renderRouteSheetHtml(
      detail(),
      { direction: 0, selectedOccurrence: 1, selectedExpanded: true },
      {
        sourceUpdatedAt: 1000,
        now: 1000,
        byOccurrence: { 1: { status: 'eta', etaSeconds: 240 }, 2: { status: 'eta', etaSeconds: 45 } },
      },
      'zh-Hant',
    );
    expect(withArrivals).toContain('4 分');
    expect(withArrivals).toContain('即將進站');
    expect(withArrivals).toContain('下一班 4 分');
    const noClock = renderRouteSheetHtml(
      detail(),
      { direction: 0, selectedOccurrence: 1 },
      {
        byOccurrence: { 1: { status: 'eta', etaSeconds: 240 } },
      },
    );
    expect(noClock).not.toContain('4 分');
  });

  it('says the same as a stop does when a direction never has times, and otherwise that there are none now', () => {
    const peek = (lang: 'zh-Hant' | 'en', noTimes = true) =>
      renderRouteSheetHtml(
        detail(),
        { direction: 0, selectedOccurrence: 1 },
        { sourceUpdatedAt: 1000, now: 1000, byOccurrence: {}, noTimes },
        lang,
      );
    expect(peek('zh-Hant', false)).toContain('<span class="rd-pin-status">無資料</span>');
    expect(peek('en', false)).toContain('<span class="rd-pin-status">No data</span>');
    expect(peek('zh-Hant')).toContain('<span class="rd-pin-status">無到站資訊</span>');
    expect(peek('en')).toContain('<span class="rd-pin-status">No times</span>');
  });

  it('a direction with neither a live feed nor a timetable says so, and blames no update time', () => {
    const page = (lang: 'zh-Hant' | 'en') =>
      renderRouteSheetHtml(
        detail(),
        { direction: 0, selectedOccurrence: 1 },
        { sourceUpdatedAt: null, now: 1000, byOccurrence: {}, noTimes: true },
        lang,
      );
    expect(page('zh-Hant')).toContain('此方向無到站資訊');
    expect(page('zh-Hant')).not.toContain('更新時間未知');
    expect(page('en')).toContain('No arrival times for this direction');
  });

  it('shows the selected stop ETA in peek without an open-stop button or redundant labels', () => {
    const html = renderRouteSheetHtml(
      detail(),
      { direction: 0, contextOccurrence: 0, selectedOccurrence: 1 },
      {
        sourceUpdatedAt: 1000,
        now: 1000,
        byOccurrence: { 0: { status: 'eta', etaSeconds: 20 }, 1: { status: 'eta', etaSeconds: 240 } },
      },
    );
    expect(html).toMatch(/class="rd-pin" data-occurrence="1">[\s\S]*?<span class="rd-eta minutes major">4 分<i class="tier tier-high"/);
    expect(html).not.toContain('rd-pin-open');
    expect(html).not.toContain('rd-badge-dir');
  });

  it('labels a single source variant as a sequence, not plural branches', () => {
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': lineRoute({ variants: ['唯一序列'] }) } }), 'tpe:R1')!;
    expect(d.branchNote).toBeNull();
    const zh = renderRouteSheetHtml(d, { direction: 0 });
    expect(zh).toContain('來源序列');
    expect(zh).not.toContain('來源分支');
    const en = renderRouteSheetHtml(d, { direction: 0 }, null, 'en');
    expect(en).toContain('Source sequence');
    expect(en).not.toContain('Source branches');
  });

  it('uses truthful missing-destination copy without adding a direction badge', () => {
    const r = lineRoute({ destination: '', destinationEn: '', departure: '起點', departureEn: 'Depot' });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r } }), 'tpe:R1')!;
    const zh = renderRouteSheetHtml(d, { direction: 0 }, null, 'zh-Hant');
    expect(zh).toContain('<h2 id="rd-title" tabindex="-1">目的地未提供</h2>');
    expect(zh).not.toContain('去程 ·');
    expect(zh).not.toContain('方向未提供');
    const en = renderRouteSheetHtml(d, { direction: 0 }, null, 'en');
    expect(en).toContain('<h2 id="rd-title" tabindex="-1">Destination not provided</h2>');
    expect(en).not.toContain('Outbound ·');
    expect(en).not.toContain('Direction not provided');
  });

  it('labels the exact context and uses sequence endpoint wording', () => {
    const d = buildRouteDetail(index(), 'tpe:R1')!;
    const zh = renderRouteSheetHtml(d, { direction: 0, contextOccurrence: 0, selectedOccurrence: 0 });
    expect(zh).toContain('class="rd-tag ctx-tag">你的站牌');
    expect(zh).not.toContain('側');
    expect(zh).toContain('首站');
    expect(zh).toContain('末站');
    expect(zh).not.toContain('起點</span>');
    expect(zh).not.toContain('終點</span>');
    const en = renderRouteSheetHtml(d, { direction: 0, contextOccurrence: 0, selectedOccurrence: 0 }, null, 'en');
    expect(en).toContain('class="rd-tag ctx-tag">Your stop');
    expect(en).not.toMatch(/\bside\b/i);
    expect(en).toContain('First stop');
    expect(en).toContain('Last stop');
    expect(en).not.toContain('Origin</span>');
    expect(en).not.toContain('Terminus</span>');
  });

  it('does not duplicate an English destination that already starts with "to", and pins both roles', () => {
    const r = lineRoute({ destination: '內湖', destinationEn: 'to Neihu', departure: '起點', departureEn: 'to Taipei Main Station' });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r } }), 'tpe:R1', 'en')!;
    const html = renderRouteSheetHtml(d, { direction: 0, contextOccurrence: 0, selectedOccurrence: 0 }, null, 'en');
    expect(html).toContain('to Neihu');
    expect(html).not.toMatch(/to\s+to\s+/i);
    expect(html).toContain('Your stop · Selected');
    expect(html).toContain('Some segments are approximate; stop sequences may be incomplete.');
    expect(html).toMatch(/<header class="rd-head">\s*<button[^>]*id="routeback"[^>]*>‹<\/button>/);
  });

  it('keeps a stable snapshot for one deterministic route-sheet state', () => {
    const html = renderRouteSheetHtml(
      detail(),
      {
        direction: 0,
        contextOccurrence: 1,
        selectedOccurrence: 2,
        selectedExpanded: true,
        homeLocationId: 'tpe:L3',
      },
      {
        sourceUpdatedAt: 1000,
        now: 1300,
        byOccurrence: { 1: { status: 'eta', etaSeconds: 240 }, 2: { status: 'eta', etaSeconds: 45 } },
      },
      'zh-Hant',
    );
    expect(html).toMatchSnapshot();
    // Each stop row's hidden name says every word the row shows (WCAG 2.5.3; ui/button-name).
    const en = renderRouteSheetHtml(
      detail(),
      { direction: 0, contextOccurrence: 1, selectedOccurrence: 2, selectedExpanded: true, nextBus: '4 min' },
      { sourceUpdatedAt: 1000, now: 1300, byOccurrence: { 1: { status: 'eta', etaSeconds: 240 }, 2: { status: 'eta', etaSeconds: 45 } } },
      'en',
    );
    for (const sheet of [html, en]) {
      const rows = sheet.match(/<button type="button" class="rd-stop[\s\S]*?<\/button>/g)!;
      expect(rows.length).toBeGreaterThan(2);
      for (const row of labelNotInName(rows.join(''))) expect(row.missing, row.name).toEqual([]);
    }
    expect(html).not.toContain('data-report-entry');
    // Feedback is a text link at the end of the scroll region, not a header action.
    const reporting = renderRouteSheetHtml(detail(), { direction: 0, reportEnabled: true }, null, 'en');
    expect(reporting).toMatch(/<button[^>]+data-report-entry="route"[^>]*>Report a problem<\/button><\/div>/);
    expect(reporting.indexOf('data-report-entry')).toBeGreaterThan(reporting.indexOf('data-route-info'));
    expect(reporting.slice(0, reporting.indexOf('</header>'))).not.toContain('data-report-entry');
  });

  it('gives the selected row a next-bus slot whether or not a bus is picked, and no other row one', () => {
    const at = (nextBus?: string) =>
      renderRouteSheetHtml(detail(), { direction: 0, contextOccurrence: 1, selectedOccurrence: 2, nextBus }, null, 'en');
    for (const html of [at(), at('3 stops · 1.2 km')]) {
      expect(html.match(/class="rd-next-bus"/g)).toHaveLength(1);
      expect(html).toMatch(/<li class="rd-li sel"[\s\S]*?class="rd-next-bus"/);
    }
    expect(at()).toContain('<span class="rd-next-bus"><span class="rd-nb"></span></span>');
    expect(at('3 stops · 1.2 km')).toContain('<span class="rd-nb">3 stops · 1.2 km</span>');
    expect(at('3 stops · 1.2 km')).toContain('Next bus: 3 stops · 1.2 km'); // the row's name
    expect(renderRouteSheetHtml(detail(), { direction: 0, contextOccurrence: 1, selectedOccurrence: null }, null, 'en')).not.toContain(
      'rd-next-bus',
    );
  });

  it('orders the next-bus line by what a rider acts on, and shows the equipment as marks, not words', () => {
    const bus = { stopsAway: 3, distanceM: 1234, lowFloor: true, liftRamp: true };
    const en = nextBusText(bus, 'en', 'Comfortable (reported <1 min ago)');
    expect(en).toBe('3 stops · 1.2 km · Comfortable (reported <1 min ago) · Low-floor · Ramp or lift');
    expect(nextBusLineHtml(en, 'en')).toBe(
      '<span class="rd-next-bus"><span class="rd-nb">3 stops · 1.2 km · Comfortable (reported &lt;1 min ago)</span><i class="rd-a11y a0"></i><i class="rd-a11y a1"></i></span>',
    );
    const zh = nextBusText({ ...bus, lowFloor: false }, 'zh-Hant', '擁擠（1 分鐘內回報）');
    expect(zh).toBe('3 站 · 1.2 km · 擁擠（1 分鐘內回報） · 斜坡或升降設備');
    expect(nextBusLineHtml(zh, 'zh-Hant')).toBe(
      '<span class="rd-next-bus"><span class="rd-nb">3 站 · 1.2 km · 擁擠（1 分鐘內回報）</span><i class="rd-a11y a1"></i></span>',
    );
    // No equipment and no crowding report: the distance alone, no marks.
    // Without the row's 'Next bus:' lead, the English says whose 'at the stop' it is; the Chinese reads the same either way.
    expect(nextBusLineHtml(nextBusText({ stopsAway: 0, distanceM: 5 }, 'en'), 'en')).toBe(
      '<span class="rd-next-bus"><span class="rd-nb">Bus at the stop</span></span>',
    );
    expect(nextBusLineHtml(nextBusText({ stopsAway: 0, distanceM: 5 }, 'zh-Hant'), 'zh-Hant')).toContain('>進站中<');
  });

  it("spells the marks' words once on the opened row's line, after its next ETA", () => {
    const opened = (lang: 'en' | 'zh-Hant') =>
      renderRouteSheetHtml(
        detail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          nextBus: nextBusText({ stopsAway: 3, distanceM: 900, lowFloor: true, liftRamp: true }, lang),
        },
        { sourceUpdatedAt: 1000, now: 1000, byOccurrence: { 1: { status: 'eta', etaSeconds: 480 } } },
        lang,
      )
        .match(/<p class="rd-expand-meta">(.*?)<\/p>/)![1]!
        .replace(/<[^>]*>/g, '');
    expect(opened('en')).toBe('Next 8 min · Low-floor · Ramp or lift');
    expect(opened('zh-Hant')).toBe('下一班 8 分 · 低地板 · 斜坡或升降設備');
  });

  it.each(['samePlace', 'nearby'] as const)('shows no banner for a %s stop in the other direction, only a short peek label', kind => {
    const state = {
      direction: 0 as const,
      directionMatch: { occurrence: 1, kind, distanceM: 117 },
      contextOccurrence: null,
      selectedOccurrence: null,
    };
    const html = renderRouteSheetHtml(detail(), state, null, 'en');
    expect(html).not.toContain('rd-direction-notice');
    expect(html).not.toContain('rd-notices');
    expect(html).toContain(kind === 'samePlace' ? 'Across the street · 117 m' : 'Nearby candidate · 117 m');
    expect(renderRouteSheetHtml(detail(), { ...state, selectedOccurrence: 1 }, null, 'en')).not.toContain('117 m');
  });
});

describe('route sheet favorites use membership and toggle semantics', () => {
  const favDetail = () =>
    buildRouteDetail(
      index({
        sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '甲'), visit(1, 'tpe:L2', '乙'), visit(2, 'tpe:L3', '丙')] },
      }),
      'tpe:R1',
    )!;
  const homeRow = (html: string) => html.match(/<button type="button" class="rd-home"[\s\S]*?<\/button>/)?.[0] ?? '';

  it('pressed state comes from favoriteLocationIds membership and a saved row stays a live remove toggle', () => {
    const saved = homeRow(
      renderRouteSheetHtml(
        favDetail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          favoriteLocationIds: ['tpe:L2', 'tpe:L3'],
        },
        null,
        'zh-Hant',
      ),
    );
    expect(saved).toContain('data-home-location-id="tpe:L2"');
    expect(saved).toContain('aria-pressed="true"');
    expect(saved).toContain('★ 移除星號');
    expect(saved).not.toContain('disabled'); // membership keeps the row tappable (toggle off), unlike the legacy one-slot row
    const unsaved = homeRow(
      renderRouteSheetHtml(
        favDetail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          favoriteLocationIds: ['tpe:L3'],
        },
        null,
        'zh-Hant',
      ),
    );
    expect(unsaved).toContain('aria-pressed="false"');
    expect(unsaved).toContain('☆ 加星號');
    const en = homeRow(
      renderRouteSheetHtml(
        favDetail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          favoriteLocationIds: ['tpe:L2'],
        },
        null,
        'en',
      ),
    );
    expect(en).toContain('★ Remove star');
  });

  it('multi-favorites regression: saving A then B in route mode keeps both; toggling B off leaves A', () => {
    const store = new HomeStore(null);
    // The route-row action toggles exactly one saved stop (bootstrap.ts .rd-home → HomeStore.toggleFavorite).
    const rowAction = (locationId: string) => store.toggleFavorite(locationId);
    expect(rowAction('tpe:L1')).toBe(true); // save A from its route row
    expect(rowAction('tpe:L2')).toBe(true); // save B from its route row: appends, never replaces A
    expect(store.favorites()).toEqual(['tpe:L1', 'tpe:L2']);
    const both = homeRow(
      renderRouteSheetHtml(
        favDetail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          favoriteLocationIds: store.favorites(),
        },
        null,
        'zh-Hant',
      ),
    );
    expect(both).toContain('aria-pressed="true"'); // B renders as saved while A stays saved too
    expect(rowAction('tpe:L2')).toBe(false); // toggle B off from its route row
    expect(store.favorites()).toEqual(['tpe:L1']); // A remains saved
    expect(store.isFavorite('tpe:L1')).toBe(true);
    expect(store.isFavorite('tpe:L2')).toBe(false);
    const after = homeRow(
      renderRouteSheetHtml(
        favDetail(),
        {
          direction: 0,
          selectedOccurrence: 1,
          selectedExpanded: true,
          favoriteLocationIds: store.favorites(),
        },
        null,
        'zh-Hant',
      ),
    );
    expect(after).toContain('aria-pressed="false"');
    expect(after).toContain('☆ 加星號');
  });
});

describe('route detail renderer safety and semantics', () => {
  it('escapes source text, uses semantic controls, and disables unavailable direction', () => {
    const r = lineRoute({ name: '<script>alert(1)</script>', operator: '" onclick="x', variants: ['a&b', 'c<d'] });
    const d = buildRouteDetail(index({ routes: { 'tpe:R1': r }, sequences: { 'tpe:R1:0': [visit(0, 'tpe:L1', '<b>甲</b>')] } }), 'tpe:R1')!;
    const html = renderRouteDetailHtml(d, 1);
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('data-route-id="tpe:R1"');
    expect(html).toContain('role="group"');
    expect(html).toContain('class="rd-dir"');
    expect(html).not.toMatch(/class="rd-dir"[^>]*aria-pressed/);
    const noSequence = renderRouteDetailHtml(d, 0);
    expect(noSequence).toContain('disabled aria-disabled="true"'); // the other direction has no sequence
    expect(noSequence).toContain('另一個方向沒有站序資料');
    const stopHtml = renderRouteDetailHtml(d, 0);
    expect(stopHtml).not.toContain('<b>甲</b>');
    expect(stopHtml).toContain('&lt;b&gt;甲&lt;/b&gt;');
    expect(stopHtml).toContain('class="rd-stop"');
  });

  it('formats headway tokens and leaves unknown tokens as the source wrote them', () => {
    expect(formatHeadway('0508')).toBe('5–8 分');
    expect(formatHeadway('1520')).toBe('15–20 分');
    expect(formatHeadway('20')).toBe('約 20 分');
    expect(formatHeadway('as needed')).toBe('as needed');
    expect(formatHeadway('')).toBeNull();
  });
});

describe('real fixture route detail', () => {
  const f = <T>(n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')) as Feed<T>;
  const ix = parseStatic(f<RawLoc>('GetStopLocation'), f<RawStop>('GetStop'), f<RawRoute>('GetRoute'), 0);

  it('299 keeps both directions, its variants, operator and ordered service data', () => {
    const d = buildRouteDetail(ix, 'tpe:R11411')!;
    expect(d.name).toBe('299');
    expect(d.operator).toBe('三重客運');
    expect(d.directions[0].destination).toBe('永春高中');
    expect(d.directions[1].destination).toBe('新莊');
    expect(d.directions[0].stops.length).toBeGreaterThan(10);
    expect(d.directions[1].stops.length).toBeGreaterThan(10);
    expect(d.variants.length).toBeGreaterThan(1);
    expect(d.mergedBranches).toBe(true);
    expect(d.directions[0].service.first).toBe('05:00');
    expect(d.directions[1].service.first).toBe('05:00');
  });

  it('shows the real Chinese headwayDesc as labelled source text in English', () => {
    const note = '平日22:00後15~20分一班車';
    const d = buildRouteDetail(ix, 'tpe:R11411', 'en')!;
    expect(d.directions[0].service.note).toBe(note);
    const html = renderRouteDetailHtml(d, 0, 'en');
    expect(html).toContain(ROUTE_SOURCE_NOTE_LABEL_EN);
    expect(html).toContain(note);
  });

  it('search returns the exact route id and detail opens the matching direction', () => {
    const si = buildSearchIndex(ix, groupPlaces(Object.values(ix.locations)));
    const hit = search(si, '299').find(h => h.kind === 'route');
    expect(hit?.kind).toBe('route');
    if (hit?.kind !== 'route') return;
    expect(hit.routeIds).toEqual([hit.routeId]);
    const d = buildRouteDetail(ix, hit.routeId)!;
    expect(d.directions[1].destination).toBe('新莊');
  });
});

describe('route sheet freshness note with a fast device clock (#263)', () => {
  const t0 = Date.UTC(2026, 11, 3, 4);
  const d = () => buildRouteDetail(index(), 'tpe:R1')!;
  const MIN = 60_000;
  // The device clock reads 12 min fast: the feed published 20 s ago by trusted time reads 12 min old on the device.
  const fast = {
    now: t0 + 12 * MIN,
    sourceUpdatedAt: t0 - 20_000,
    fetchedAt: t0,
    byOccurrence: { 1: { status: 'eta' as const, etaSeconds: 600 } },
  };
  const clock = { offsetMs: 12 * MIN, errorMs: 300, at: t0 + 12 * MIN };
  const notice = (html: string) => html.match(/<p class="rd-note rd-arrivals-stale">(.*?)<\/p>/)?.[1] ?? '';

  it('without a trusted-time estimate the device clock alone says the arrivals have not updated', () => {
    expect(notice(renderRouteSheetHtml(d(), { direction: 0 }, fast, 'zh-Hant'))).toBe('到站時間已 12 分鐘未更新');
  });
  it('with an estimate showing the clock fast, it says to check the device clock and still hides the times', () => {
    const html = renderRouteSheetHtml(d(), { direction: 0, deviceClock: clock }, fast, 'zh-Hant');
    expect(notice(html)).toBe('到站時間暫無法確認（裝置時間快了約 12 分鐘，請檢查裝置時間）');
    expect(html).not.toContain('rd-eta');
    expect(notice(renderRouteSheetHtml(d(), { direction: 0, deviceClock: clock }, fast, 'en'))).toBe(
      'Arrival times unavailable (the device clock is about 12 min fast; check the device clock)',
    );
  });
  it('arrivals stale even by trusted time stay stale', () => {
    const stuck = { ...fast, sourceUpdatedAt: t0 - 20 * MIN };
    expect(notice(renderRouteSheetHtml(d(), { direction: 0, deviceClock: clock }, stuck, 'zh-Hant'))).toBe('到站時間已 20 分鐘未更新'); // by trusted time, not the fast clock's 32
  });
  it('a source clock ahead of the device: the same advice as the stop sheet, naming the cause when trusted time can tell (#264)', () => {
    const now = t0 + 12 * MIN;
    const ahead = { ...fast, sourceUpdatedAt: now + 5 * MIN };
    const at = (deviceClock: typeof clock | null) => notice(renderRouteSheetHtml(d(), { direction: 0, deviceClock }, ahead, 'zh-Hant'));
    expect(at(null)).toBe('到站時間暫無法確認（請檢查裝置時間）');
    expect(at({ offsetMs: 0, errorMs: 300, at: now })).toBe('到站時間暫無法確認（來源資料時間超前實際時間，非裝置問題）');
    expect(at({ offsetMs: -5 * MIN, errorMs: 300, at: now })).toBe('到站時間暫無法確認（裝置時間慢了約 5 分鐘，請檢查裝置時間）');
    expect(at({ offsetMs: 10 * MIN, errorMs: 300, at: now })).toBe('到站時間暫無法確認（裝置時間快了約 10 分鐘，請檢查裝置時間）');
    expect(renderRouteSheetHtml(d(), { direction: 0, deviceClock: null }, ahead, 'zh-Hant')).not.toContain('rd-eta');
  });
});

describe('route sheet failure note', () => {
  const t0 = Date.UTC(2026, 11, 3, 4);
  const d = () => buildRouteDetail(index(), 'tpe:R1')!;
  const kept = { now: t0 + 42_000, sourceUpdatedAt: t0, fetchedAt: t0, byOccurrence: { 1: { status: 'eta' as const, etaSeconds: 600 } } };
  const note = (html: string) => html.match(/<p class="rd-note rd-fallback">.*?<\/p>/)?.[0] ?? '';

  it('says how old the kept rows are and counts down to the automatic retry, like the stop sheet', () => {
    const retryAt = t0 + 42_000 + 24_200;
    const zh = note(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'error', retryAt }, kept, 'zh-Hant'));
    expect(zh).toContain('<span role="status">更新失敗</span><span class="rd-fetched-age">，顯示 42 秒前取得的資料</span>');
    expect(zh).toContain('<span class="rd-retry-countdown">約 25 秒後自動重試</span>');
    expect(zh).toContain('class="rd-arrival-retry"');
    const en = note(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'error', retryAt }, kept, 'en'));
    expect(en).toContain(
      '<span role="status">Update failed</span><span class="rd-fetched-age">; showing data fetched 42 seconds ago</span>',
    );
    expect(en).toContain('Retrying automatically in about 25 seconds');
  });

  it('keeps the rows on screen while the note is shown', () => {
    const html = renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'error', retryAt: t0 + 60_000 }, kept, 'zh-Hant');
    expect(html).toContain('rd-eta');
    expect(html).not.toContain('rd-arrivals-stale'); // the failure note, not a second freshness notice
  });

  it('without rows says arrival times could not be updated, still with the countdown', () => {
    const html = note(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'error', retryAt: t0 + 9_000 }, { now: t0 }, 'zh-Hant'));
    expect(html).toContain('<span role="status">無法更新到站時間</span>');
    expect(html).toContain('約 9 秒後自動重試');
    expect(html).not.toContain('秒前取得');
  });

  it('a retry that is running says so, beside the age, and keeps the Retry button (the list does not move, focus stays); a passed deadline says it will retry', () => {
    const retrying = note(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'retrying', retryAt: null }, kept, 'zh-Hant'));
    expect(retrying).toMatch(/前取得的資料/);
    expect(retrying).toContain('更新中…');
    expect(retrying).toContain('rd-arrival-retry');
    const due = note(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'error', retryAt: t0 }, kept, 'en'));
    expect(due).toContain('<span class="rd-retry-countdown">Retrying automatically</span>');
  });

  it('offline, a stop without a time says so only where the timetable is on the phone', () => {
    const none = { ...kept, byOccurrence: {} };
    const at = (routeId: string) => renderRouteSheetHtml({ ...d(), routeId }, { direction: 0, arrivalPhase: 'offline' }, none, 'zh-Hant');
    expect(at('hsz:R1')).toContain('<span class="rd-eta status">無資料</span>');
    expect(at('tpe:R1')).not.toContain('無資料');
    const page = (routeId: string, arrivals: RouteSheetArrivals) =>
      renderRouteSheetHtml({ ...d(), routeId }, { direction: 0, contextOccurrence: 0, arrivalPhase: 'offline' }, arrivals, 'en');
    // The bar over the map says the same of its stop.
    expect(page('hsz:R1', none)).toContain('<span class="rd-pin-status">No data</span>');
    // The timetable's own code is not here yet: nothing is known of it.
    expect(page('hsz:R1', { ...none, pending: true })).not.toContain('No data');
  });
  it('offline, says when the times are the timetable’s, and why there are none', () => {
    const said = (routeId: string, arrivals: RouteSheetArrivals | null) =>
      /rd-fallback" role="status">([^<]*)</.exec(
        renderRouteSheetHtml({ ...d(), routeId }, { direction: 0, arrivalPhase: 'offline' }, arrivals, 'en'),
      )?.[1];
    const row = (tier: 'mid' | 'scheduled') => ({ status: 'eta' as const, etaSeconds: 300, sourceUpdatedAt: t0, tier });
    expect(said('hsz:R1', { ...kept, byOccurrence: { 0: row('scheduled'), 1: row('scheduled') } })).toBe(
      'Offline · showing timetable times',
    );
    expect(said('hsz:R1', { ...kept, byOccurrence: { 0: row('scheduled'), 1: row('mid') } })).toBe('Offline');
    // Not running today: no time shows.
    expect(said('hsz:R1', { ...kept, byOccurrence: { 0: { ...row('scheduled'), status: 'not_in_service', etaSeconds: null } } })).toBe(
      'Offline',
    );
    expect(said('hsz:R1', null)).toBe('Offline');
    expect(said('tpe:R1', kept)).toBe('Offline');
    expect(said('tpe:R1', null)).toBe('Offline. Can’t get arrival times');
  });

  it('offline and healthy states carry no failure note', () => {
    expect(renderRouteSheetHtml(d(), { direction: 0, arrivalPhase: 'offline' }, kept, 'zh-Hant')).toContain('離線中');
    const ok = renderRouteSheetHtml(d(), { direction: 0 }, { ...kept, now: t0 + 1000 }, 'zh-Hant');
    expect(ok).not.toContain('rd-fallback');
    expect(ok).not.toContain('自動重試');
  });
});

describe("route detail: today's timetable", () => {
  it("renders the closed timetable section for the cities' routes only", () => {
    const html = renderRouteSheetHtml(buildRouteDetail(index(), 'tpe:R1')!, { direction: 0 }, null, 'en');
    expect(html).toContain('data-route-timetable="tpe:R1"');
    expect(html).toContain("Today's timetable");
    expect(html).not.toMatch(/<details[^>]*data-route-timetable[^>]*open/);
    const kl = index({
      routes: { 'kl:R1': lineRoute({ id: 'kl:R1' }) },
      sequences: { 'kl:R1:0': [{ ...visit(0, 'tpe:L1', '甲'), routeId: 'kl:R1' }] },
    });
    expect(renderRouteSheetHtml(buildRouteDetail(kl, 'kl:R1')!, { direction: 0 }, null, 'en')).not.toContain('data-route-timetable');
  });
});

describe('route detail: the stop nearest to the rider', () => {
  const html = (state: object, lang: 'zh-Hant' | 'en' = 'zh-Hant') =>
    renderRouteSheetHtml(buildRouteDetail(index(), 'tpe:R1')!, { direction: 0, ...state }, null, lang);
  it('is tagged and spoken, in the list and at peek, and never passes for the stop the route was opened from', () => {
    const zh = html({ nearestOccurrence: 1, selectedOccurrence: 1 });
    expect(zh.match(/<span class="rd-tag near-tag">離你最近<\/span>/g)).toHaveLength(1);
    expect(zh).toContain('離你最近 · 已選取');
    expect(zh).not.toContain('你的站牌');
    expect(html({ nearestOccurrence: 1 }, 'en')).toMatch(/Stop 2, [^<]*, nearest to you/);
    // The rider's own stop keeps its tag alone.
    expect(html({ nearestOccurrence: 1, contextOccurrence: 1 })).not.toContain('離你最近');
  });
});

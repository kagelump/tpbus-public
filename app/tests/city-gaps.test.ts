// core/city-gaps: which city a place is in, and what the app leaves out there; and how the plan sheet and search say it.
import { describe, expect, it } from 'vitest';
import { cityAt, noPlacesIn, planGaps } from '../src/core/city-gaps';
import { leaveAt } from '../src/core/planner/arrive-by';
import { plan, type BusLeg } from '../src/core/planner/router';
import { buildTransitNetwork } from '../src/core/planner/network';
import { liveWait } from '../src/core/planner/live';
import { headwayWait } from '../src/core/planner/timing';
import type { RouteService, RouteVisit, StaticIndex } from '../src/core/types';
import { closingWords, presentPlan, optionSteps } from '../src/features/plan/model';
import { renderSearchResultsHtml, searchResultsStatus } from '../src/ui/search';

const loc = (id: string, lat: number, lon: number) => ({ id, lat, lon });
const LOCS = Object.fromEntries(
  [
    loc('khh:L1', 22.6874, 120.3075),
    loc('thb:L2', 22.6203, 120.2817), // a coach stop beside a city one
    loc('khh:L3', 22.6203, 120.2837),
    loc('tpe:L4', 25.0478, 121.517),
    loc('tao:L5', 24.99, 121.3),
    loc('thb:L6', 23.0, 121.0),
  ].map(l => [l.id, l]),
);

describe('core/city-gaps', () => {
  it('reads the city off the nearest city bus stop, never a coach stop', () => {
    expect(cityAt(LOCS, { lat: 22.6203, lon: 120.2817 })).toBe('khh');
    expect(cityAt(LOCS, { lat: 25.05, lon: 121.52 })).toBe('tpe');
    expect(cityAt(LOCS, { lat: 23.0, lon: 121.0 })).toBeNull(); // only a coach stop
    expect(cityAt(LOCS, { lat: 22.72, lon: 120.3075 })).toBeNull(); // over 3 km from any stop
  });
  it('names a missing metro at either end, and says "bus" only where neither end has a metro the app knows', () => {
    expect(planGaps('khh', 'pif')).toEqual({ metro: 'khh', busOnly: true });
    expect(planGaps('cha', 'txg')).toEqual({ metro: 'txg', busOnly: true });
    expect(planGaps('tpe', 'khh')).toEqual({ metro: 'khh', busOnly: false });
    expect(planGaps('hua', 'hua')).toEqual({ metro: null, busOnly: true });
    expect(planGaps('tpe', 'tao')).toEqual({ metro: null, busOnly: false });
    expect(planGaps(null, null)).toEqual({ metro: null, busOnly: false });
  });
  it('place search covers Taipei and New Taipei; an unknown city says nothing', () => {
    expect(['tpe', 'ntpc', 'tao', 'khh', null].map(noPlacesIn)).toEqual([false, false, true, true, false]);
  });
});

describe('search where places cannot be searched', () => {
  const hit = { kind: 'place' as const, placeId: 'p', label: '公園二路口', sub: '', score: 1 } as never;
  it('with no results says what can be searched, also to a screen reader', () => {
    const none = { q: 'Gongyuan', noPlaces: true };
    expect(renderSearchResultsHtml([], 'en', undefined, none)).toContain('only in Taipei and New Taipei so far. Try a stop name');
    expect(searchResultsStatus([], 'en', 0, 0, none)).toMatch(/^No results for "Gongyuan"\. Places and addresses/);
    expect(renderSearchResultsHtml([], 'zh-Hant', undefined, { q: 'x' })).toContain('試試路線號碼');
  });
  it('under some results adds one quiet line; while cities load, only that line', () => {
    const line = "Places and addresses can't be searched here yet";
    expect(renderSearchResultsHtml([hit], 'en', undefined, { q: 'x', noPlaces: true })).toContain('here yet</li>');
    expect(searchResultsStatus([hit], 'en', 0, 0, { q: 'x', noPlaces: true })).toBe(`1 result found. ${line}`);
    const loading = renderSearchResultsHtml([hit], 'en', undefined, { q: 'x', noPlaces: true, loading: true });
    expect(loading).toContain('Other cities are still loading');
    expect(loading).not.toContain('here yet');
  });
});

/** Route `id` along the equator-ish line of stops `at` (metres east), with these hours. */
function net(routes: Record<string, { at: number[]; service: RouteService }>) {
  const index = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: {},
    routes: {},
    sequences: {},
    visitsByLocation: {},
  } as never as StaticIndex;
  for (const [name, r] of Object.entries(routes)) {
    const id = `khh:${name}`;
    index.routes[id] = { id, name, departure: '', destination: '', operator: '', service: { 0: r.service } };
    index.sequences[`${id}:0`] = r.at.map((x, seq) => {
      const l = `khh:S${x}`;
      index.locations[l] ??= { id: l, name: l, address: '', bearing: '', lat: 22.6, lon: 120.3 + x / 102_600 };
      const v: RouteVisit = { routeId: id, direction: 0, stopId: `${id}:${seq}`, seq, locationId: l, name: l };
      (index.visitsByLocation[l] ??= []).push(v);
      return v;
    });
  }
  return { index, net: buildTransitNetwork(index) };
}
const hours = (first: string, last: string): RouteService => ({ first, last, peakHeadway: null, offPeakHeadway: null, note: null });
const taipei = (hhmm: string) => Date.parse(`2026-12-24T${hhmm}:00+08:00`);

describe('a last bus that may have passed, with no timetable to go by', () => {
  const at = [0, 2000, 4000, 8000];
  const one = net({ 92: { at, service: hours('05:40', '22:45') } });
  const wait = (n: typeof one, hhmm: string, pos = 0, ctx = {}) => headwayWait(n.net.patterns[0]!, pos, taipei(hhmm), ctx);

  it('is told from 15 minutes before it is due at the stop, and as maybe gone only once it has left its first stop', () => {
    expect(wait(one, '22:20')?.closing).toBeUndefined();
    expect(wait(one, '22:35')?.closing).toEqual({ at: taipei('22:45'), gone: false });
    // Further along it is due later.
    const ride = one.net.patterns[0]!.at[2]! / 60;
    expect(ride).toBeGreaterThan(10);
    expect(wait(one, '22:30', 2)?.closing).toBeUndefined();
    expect(wait(one, '22:46', 2)?.closing).toEqual({ at: taipei('22:45'), gone: true });
  });
  it('is not gone while the feed says that it has still to leave', () => {
    const now = taipei('22:46');
    const row = { routeId: 'khh:92', stopId: 'khh:92:2', status: 'not_departed', etaSeconds: null, sourceUpdatedAt: now } as never;
    expect(liveWait([row], now)(one.net.patterns[0]!, 2, now)?.closing).toEqual({ at: taipei('22:45'), gone: false });
    // Before 22:45 the same row says nothing of a rider who gets there after.
    const early = taipei('22:38');
    const still = { routeId: 'khh:92', stopId: 'khh:92:2', status: 'not_departed', etaSeconds: null, sourceUpdatedAt: early } as never;
    expect(liveWait([still], early)(one.net.patterns[0]!, 2, taipei('22:49'))?.closing?.gone).toBe(true);
  });
  it('says nothing on a route that runs all night, and keeps the clock right past midnight', () => {
    expect(wait(net({ 90: { at, service: hours('00:01', '23:59') } }), '23:50')?.closing).toBeUndefined();
    expect(wait(net({ 88: { at, service: hours('05:40', '00:20') } }), '00:10')?.closing?.at).toBe(taipei('00:20'));
  });

  // From the stop 4 km along to one 8 km on: the bus is there about a quarter of an hour after it leaves its first stop.
  const far = [...at, 12_000];
  const lonOf = (x: number) => ({ lat: 22.6, lon: 120.3 + x / 102_600 });
  const trip = (n: typeof one, hhmm: string) => plan(n.net, { from: lonOf(4000), to: lonOf(12_000), departAt: taipei(hhmm) });
  const closing = (first = '05:40') => ({ at: far, service: hours(first, '22:45') });
  const routes = (rows: { itinerary: { legs: readonly { kind: string }[] } }[]) =>
    rows.map(o => (o.itinerary.legs.find(l => l.kind === 'bus') as BusLeg | undefined)?.routeId);

  it('its card and its step say so, and it is never "Best"', () => {
    const n = net({ 92: closing() });
    const [o] = presentPlan(trip(n, '22:46'), n.index, 'en').options;
    expect(o!.row.closingText).toBe("92's last bus was due to leave at 22:45. It may have passed.");
    expect(o!.row.aria).toContain('It may have passed.');
    expect(o!.row.best).toBeUndefined();
    const step = optionSteps(o!.itinerary, n.index, 'zh-Hant', { origin: '', originYou: true, destination: '' }).find(
      s => s.kind === 'ride',
    );
    expect(step).toMatchObject({ closing: '92 末班 22:45 發車，可能已經過站' });
  });
  it('leaving before the rider is there, it may have passed by then', () => {
    const l = { ...trip(net({ 92: closing() }), '22:46').itineraries[0]!.legs.find(x => x.kind === 'bus') } as BusLeg;
    expect(closingWords(l, one.index, 'en', taipei('22:38'))).toBe(
      "92's last bus leaves at 22:45. It may have passed by the time you get there.",
    );
  });
  it('before it leaves its first stop, only when the last one is due at the stop', () => {
    const [o] = presentPlan(plan(one.net, { from: lonOf(0), to: lonOf(8000), departAt: taipei('22:35') }), one.index, 'en').options;
    expect(o!.row.closingText).toBeUndefined();
    expect(o!.row.seq.find(i => i.kind === 'ride')).toMatchObject({ ride: { when: { kind: 'lastBus', clock: '22:45' } } });
  });
  it('goes below a way without one that arrives up to half an hour later, which it does not hide', () => {
    // From a stop 300 m off, a longer way, with its last bus still far off.
    const both = net({ 92: closing(), slow: { at: [3700, 2500, 12_100], service: hours('05:40', '23:07') } });
    const rows = presentPlan(trip(both, '22:46'), both.index, 'en').options;
    expect(routes(rows)).toEqual(['khh:slow', 'khh:92']);
    expect(rows.map(o => !!o.row.closingText)).toEqual([false, true]);
  });
  it('is not said where another route that runs on does the same ride, but is where that one closes too', () => {
    const both = net({ 92: closing(), 93: { at: far, service: hours('05:40', '23:59') } });
    expect(presentPlan(trip(both, '22:46'), both.index, 'en').options.some(o => o.row.closingText)).toBe(false);
    const two = net({ 92: closing(), 93: closing('06:00') });
    const p = trip(two, '22:46');
    expect(presentPlan(p, two.index, 'en').options[0]!.row.closingText).toContain('may have passed');
    // The same with a time to be there by.
    const again = leaveAt(p.itineraries[0]!, taipei('22:46'), two.net, headwayWait)!;
    expect(again.legs.find(l => l.kind === 'bus')).toMatchObject({ closing: { at: taipei('22:45'), gone: true } });
  });
});

// Points a bus only drives past (core/pass-by): in the route's sequence, but never a stop to riders.
import { describe, expect, it } from 'vitest';
import { groupPlaces } from '../src/core/group';
import { directionPhrase, nextStopLabel } from '../src/core/label';
import { isPassBy } from '../src/core/pass-by';
import { buildTransitNetwork } from '../src/core/planner/network';
import { buildRouteDetail } from '../src/core/route-detail';
import { routeMapFeatures } from '../src/core/route-map';
import type { RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { plan } from '../src/core/planner/router';
import { startTrip, stopsLeft, tripBoarded, tripFix } from '../src/core/trip/trip';
import { optionSteps } from '../src/features/plan/model';
import { renderRouteSheetHtml } from '../src/ui/route-detail';

const STOPS = [
  ['L0', '臺大醫院', 'NTU Hospital', 24.99],
  ['L1', '高公局', 'Freeway Bureau', 25.0],
  ['L2', '國道3號42Km(虛擬站不停靠)', 'Virtual Stop', 25.05],
  ['L3', '國道3號50Km(虛擬站不停靠)', 'Virtual Stop', 25.1],
  ['L4', '恩主公醫院', 'En Chu Kong Hospital', 25.15],
] as const;
const locations = Object.fromEntries(
  STOPS.map(([id, name, nameEn, lat]) => [
    `ntpc:${id}`,
    { id: `ntpc:${id}`, name, nameEn, address: '', lat, lon: 121.5, bearing: 'N' } as StopLocation,
  ]),
);
const SERVICE: RouteService = { first: '00:00', last: '23:59', peakHeadway: '0810', offPeakHeadway: '0810', note: null };
const visits = STOPS.map(([id, name, nameEn], seq): RouteVisit => ({
  routeId: 'ntpc:R1',
  stopId: `ntpc:S${id}`,
  direction: 0,
  seq,
  locationId: `ntpc:${id}`,
  name,
  nameEn,
}));
const index = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: { 'ntpc:R1': { id: 'ntpc:R1', name: '939', departure: '高公局', destination: '恩主公醫院' } },
  visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v]])),
  sequences: { 'ntpc:R1:0': visits, 'ntpc:R1:1': [] },
  stats: { visits: 5, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;

describe('points a bus only drives past', () => {
  it('are told by the feed’s own words', () => {
    expect(STOPS.map(([, name]) => isPassBy({ name }))).toEqual([false, false, true, true, false]);
    expect(isPassBy({ name: null })).toBe(false);
  });
  it('are no place: no pin, search row or nearby stop', () => {
    expect(groupPlaces(Object.values(locations)).map(p => p.name)).toEqual(['臺大醫院', '高公局', '恩主公醫院']);
  });
  it('never name the way a bus goes: the next real stop does', () => {
    const lab = nextStopLabel(index, 'ntpc:L1');
    expect(directionPhrase(lab.short, lab, 'zh-Hant')).toBe('往 恩主公醫院');
    expect(directionPhrase(lab.shortEn, lab, 'en')).toBe('to En Chu Kong Hospital');
  });
  it('cannot be walked to, boarded at or left at in a planned trip, and do not add a stop’s wait', () => {
    const net = buildTransitNetwork(index);
    expect(net.ids).toEqual(['ntpc:L0', 'ntpc:L1', 'ntpc:L4']);
    const [p] = net.patterns;
    expect([...p!.stops]).toEqual([0, 1, -1, -1, 2]); // positions stay the source's
    expect(p!.at[2]).toBe(p!.at[1]);
    expect(p!.at[3]).toBe(p!.at[1]);
    expect(p!.at[4]! - p!.at[1]!).toBeGreaterThan(600); // 16.7 km is still driven
  });
  it('are left out of the route view’s list and count, while occurrences stay the source’s', () => {
    const d = buildRouteDetail(index, 'ntpc:R1', 'en')!;
    expect(d.directions[0].stops.map(s => s.occurrence)).toEqual([0, 1, 2, 3, 4]);
    const html = renderRouteSheetHtml(d, { direction: 0, contextOccurrence: 0, selectedOccurrence: null }, null, 'en');
    expect(html).not.toContain('Virtual Stop');
    expect(html).toContain('3 stops');
    expect(html).toContain('Stop 3, En Chu Kong Hospital');
    expect([...html.matchAll(/class="rd-li[^>]*data-occurrence="(\d)"/g)].map(m => m[1])).toEqual(['0', '1', '4']);
  });
  it('get no marker on the route map, but the line still runs through them', () => {
    const f = routeMapFeatures({ sequence: visits, locations, direction: 0 });
    expect(f.stops.features.map(x => x.properties?.name)).toEqual(['臺大醫院', '高公局', '恩主公醫院']);
    expect(f.pairs).toHaveLength(4);
  });
  it('are not counted as stops of a planned ride, and "get off next" comes at the last real stop before the rider’s', () => {
    const net = buildTransitNetwork({ ...index, routes: { 'ntpc:R1': { ...index.routes['ntpc:R1']!, service: { 0: SERVICE } } } });
    const at = Date.UTC(2026, 11, 11, 3, 0);
    const from = { lat: 24.99, lon: 121.5 },
      to = { lat: 25.15, lon: 121.5 };
    const it0 = plan(net, { from, to, departAt: at }).itineraries.find(i => i.legs.some(l => l.kind === 'bus'))!;
    const ride = optionSteps(it0, index, 'en', { origin: 'A', originYou: false, destination: 'B' }).find(s => s.kind === 'ride');
    expect(ride).toMatchObject({ stops: 2 });
    let s = tripFix(startTrip({ name: 'B', ...to }, it0, null), { ...from, at, accuracy: 8 }, net);
    s = tripBoarded(s, { routeId: 'ntpc:R1', direction: 0, boarding: 0, alighting: 4, vehicle: null });
    expect(s.stage).toBe('ride');
    s = tripFix(s, { lat: 25.0, lon: 121.5, at: at + 120_000, accuracy: 8 }, net);
    expect([s.stage, stopsLeft(s)]).toEqual(['getOff', 1]);
  });
});

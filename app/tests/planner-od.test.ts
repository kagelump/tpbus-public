// The planner's origin–destination set: the fixture is well formed and covers the issue's cases, and the scorer
// (scripts/planner-od.ts) judges plans as intended on a small synthetic network. The real scores come from scripts/score-planner.ts,
// which needs the live feeds.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fareRegistry } from '../src/core/fares/engine';
import { greaterTaipeiScheme } from '../src/core/fares/greater-taipei';
import { buildTransitNetwork } from '../src/core/planner/network';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { OD_CATEGORIES, passed, scoreCase, type OdCase, type OdSet } from '../scripts/planner-od';

const SET = JSON.parse(readFileSync(new URL('./fixtures/planner-od/od-set.json', import.meta.url), 'utf8')) as OdSet;

describe('od-set.json', () => {
  it('has unique ids, valid places and times, and a source for every answer', () => {
    expect(new Set(SET.cases.map(c => c.id)).size).toBe(SET.cases.length);
    for (const c of SET.cases) {
      for (const p of [c.from, c.to]) {
        expect(p.lat, c.id).toBeGreaterThan(24.5);
        expect(p.lat, c.id).toBeLessThan(25.6);
        expect(p.lon, c.id).toBeGreaterThan(121);
        expect(p.lon, c.id).toBeLessThan(122.1);
      }
      expect(c.departAt, c.id).toMatch(/^2026-12-16T\d\d:\d\d:00\+08:00$/);
      expect(c.source.length, c.id).toBeGreaterThan(10);
      for (const k of c.categories) expect(OD_CATEGORIES, c.id).toContain(k);
      const r = c.expect.reference;
      if (r) {
        expect(r.routeId, c.id).toMatch(/^(tpe|ntpc):R\d+$/);
        expect(r.boardStopId.split(':')[0], c.id).toBe(r.routeId.split(':')[0]);
        expect(r.alightStopId, c.id).toMatch(/^(tpe|ntpc):S\d+$/);
      }
      if (c.expect.fare) expect(r, `${c.id}: a fare needs a reference ride`).toBeDefined();
    }
  });
  it('covers the cases the planner quality benchmark asks for', () => {
    const seen = new Set(SET.cases.flatMap(c => c.categories));
    for (const k of ['direct', 'busBus', 'busMetro', 'sameNameStops', 'dividedRoad', 'lastBus', 'headway', 'fareBuffer'] as const)
      expect(seen).toContain(k);
    expect(SET.manual.map(m => m.id)).toEqual(expect.arrayContaining(['offline', 'location-denied', 'missed-transfer']));
  });
});

// One route A→E going east (direction 0) and back (direction 1) on the other side of the road, 40 m north.
const STOPS = 'ABCDE'.split('');
const loc = (id: string, x: number, y: number): StopLocation => ({
  id,
  name: id,
  address: '',
  bearing: '',
  lat: 25 + y / 111_195,
  lon: 121.5 + x / 100_900,
});
const locations: Record<string, StopLocation> = {};
const visits = (dir: 0 | 1): RouteVisit[] =>
  (dir ? [...STOPS].reverse() : STOPS).map((s, i) => {
    const id = `tpe:L${s}${dir}`;
    locations[id] = loc(id, STOPS.indexOf(s) * 800, dir * 40);
    return { routeId: 'tpe:R1', direction: dir, stopId: `tpe:S${s}${dir}`, seq: i, locationId: id, name: s };
  });
const seq0 = visits(0),
  seq1 = visits(1);
const INDEX: StaticIndex = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: 'A', destination: 'E', operator: '', fareNotes: ['兩段票'] } },
  sequences: { 'tpe:R1:0': seq0, 'tpe:R1:1': seq1 },
  visitsByLocation: Object.fromEntries([...seq0, ...seq1].map(v => [v.locationId, [v]])),
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
};
const NET = buildTransitNetwork(INDEX);
const FARES = fareRegistry([
  greaterTaipeiScheme({
    feeds: [
      {
        authority: 'tpe',
        routes: {
          'tpe:R1': {
            routeId: 'tpe:R1',
            branches: [
              {
                branchId: 'tpe:P1',
                free: false,
                prices: { adult: { cash: 15, card: 15 } },
                zones: [{ direction: 0, seq: 1, from: 'tpe:SC0', to: 'tpe:SC0' }],
              },
            ],
          },
        },
        source: { name: 'synthetic' },
      },
    ],
    notes: id => INDEX.routes[id]?.fareNotes,
  }),
]);
const P = (id: string) => ({ name: id, lat: locations[id]!.lat, lon: locations[id]!.lon });
const base = (o: Partial<OdCase>): OdCase => ({
  id: 'x',
  categories: ['direct'],
  title: '',
  from: P('tpe:LA0'),
  to: P('tpe:LE0'),
  departAt: '2026-12-16T10:00:00+08:00',
  expect: {},
  source: 'synthetic',
  ...o,
});
const REF = { routeId: 'tpe:R1', routeName: '1', direction: 0 as const, boardStopId: 'tpe:SA0', alightStopId: 'tpe:SE0' };

describe('scoreCase', () => {
  it('passes a direct trip on the reference ride, with its fare across the boundary', () => {
    const r = scoreCase(
      NET,
      base({ expect: { feasible: true, maxTransfers: 0, reference: REF, fare: { status: 'exact', amount: 30, sections: 2 } } }),
      { fares: FARES },
    );
    expect(r.checks.filter(c => !c.ok)).toEqual([]);
    expect(passed(r)).toBe(true);
    expect(r.best).toMatchObject({ transfers: 0 });
  });
  it('fails a wrong fare, a wrong direction and a forbidden route', () => {
    const r = scoreCase(
      NET,
      base({
        categories: ['sameNameStops'],
        expect: { reference: { ...REF, direction: 1 }, fare: { status: 'exact', amount: 15 }, notRoutes: ['tpe:R1'] },
      }),
      { fares: FARES },
    );
    expect(Object.fromEntries(r.checks.map(c => [c.check, c.ok]))).toEqual({
      referenceRoute: false,
      referenceDirection: false,
      fare: false,
      notRoutes: false,
    });
    expect(passed(r)).toBe(false);
  });
  it('reports a wrong-direction reference ride without failing, outside same-name cases', () => {
    const r = scoreCase(NET, base({ expect: { reference: { ...REF, direction: 1 } } }));
    expect(r.checks.find(c => c.check === 'referenceDirection')).toMatchObject({ ok: false, soft: true });
    expect(passed(r)).toBe(true);
  });
  it('reports a missing reference route without failing, outside same-name cases', () => {
    const r = scoreCase(NET, base({ expect: { reference: { ...REF, routeId: 'tpe:R2' } } }));
    expect(r.checks).toEqual([{ check: 'referenceRoute', ok: false, detail: 'not offered', soft: true }]);
    expect(passed(r)).toBe(true);
  });
  it('skips cases that need data the planner lacks, and checks empty plans', () => {
    expect(scoreCase(NET, base({ expect: { requires: ['metro'] } })).skipped).toMatch(/metro/);
    const far = { name: 'sea', lat: 25.3, lon: 121.9 };
    const r = scoreCase(NET, base({ from: far, expect: { feasible: false, empty: 'noStopsNearOrigin' } }));
    expect(passed(r)).toBe(true);
  });
});

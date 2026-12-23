// core/fares: section counting at buffer zones, the Greater Taipei scheme's statuses, trip-level discounts and eligibility,
// a third, synthetic scheme with different rules, and the planner adapter (core/planner/fares.ts).
import { describe, expect, it } from 'vitest';
import { fareRegistry, tripFare } from '../src/core/fares/engine';
import { greaterTaipeiScheme, parseFareNote } from '../src/core/fares/greater-taipei';
import type { FareScheme } from '../src/core/fares/scheme';
import { sectionsCrossed, type BranchFare, type SectionFareData, type SectionPrices } from '../src/core/fares/section-fare';
import { DEFAULT_RIDER, type FareLegInput, type RiderProfile } from '../src/core/fares/types';
import { buildTransitNetwork } from '../src/core/planner/network';
import { fareLegs, itineraryFare } from '../src/core/planner/fares';
import type { BusLeg, Itinerary } from '../src/core/planner/router';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

// The city feeds' prices today (every Taipei and paying New Taipei route has these).
const CITY: SectionPrices = {
  adult: { cash: 15, card: 15 },
  student: { cash: 15, card: 12 },
  child: { cash: 8, card: 8 },
  senior: { cash: 8, card: 8 },
  disabled: { cash: 8, card: 8 },
  companion: { cash: 15, card: 8 },
  militaryPolice: { cash: 15, card: 12 },
};
const FREE: SectionPrices = Object.fromEntries(Object.keys(CITY).map(k => [k, { cash: 0, card: 0 }]));

// A route A→J (positions 0–9) with one buffer zone D–F (positions 3–5) going, and the same stops back.
const STOPS = 'ABCDEFGHIJ'.split('').map(c => `tpe:S${c}`);
const branch = (id: string, zones: BranchFare['zones'], o: Partial<BranchFare> = {}): BranchFare => ({
  branchId: `tpe:P${id}`,
  free: false,
  prices: CITY,
  zones,
  ...o,
});
const ZONE_DF = { direction: 0 as const, seq: 1, from: 'tpe:SD', to: 'tpe:SF' };
const feed = (authority: 'tpe' | 'ntpc', routes: Record<string, BranchFare[]>): SectionFareData => ({
  authority,
  routes: Object.fromEntries(Object.entries(routes).map(([id, branches]) => [id, { routeId: id, branches }])),
  source: { name: `${authority} GetBusRouteFareList.gz`, updatedAt: '2026-12-11T01:05:10+08:00' },
});
const TPE = feed('tpe', {
  'tpe:R1': [branch('1', [ZONE_DF])],
  'tpe:R2': [branch('2a', [ZONE_DF]), branch('2b', [])], // branches disagree on the boundary
  'tpe:R3': [branch('3', [{ direction: 0, seq: 1, from: 'tpe:SX', to: 'tpe:SY' }])], // zone not on the sequence
  'tpe:R1717': [branch('1717', [])],
  'tpe:R212': [branch('212', [])],
  'tpe:R4': [branch('4', [])],
  'tpe:R5': [branch('5', [])],
});
const NTPC = feed('ntpc', { 'ntpc:R9': [branch('9', [], { free: true, prices: FREE, branchId: 'ntpc:P9' })] });
const NOTES: Record<string, string[]> = {
  'tpe:R1': ['兩段票'],
  'tpe:R2': ['兩段票'],
  'tpe:R3': ['兩段票'],
  'tpe:R1717': ['依里程計費'],
  'tpe:R212': ['一段票乘以一點五倍'],
  'tpe:R4': ['免費'], // the fare feed says NT$15; the route says free (懷恩專車)
  'ntpc:R9': ['免費'],
};
const GTP = greaterTaipeiScheme({ feeds: [TPE, NTPC], notes: id => NOTES[id] });

const T0 = Date.UTC(2026, 11, 9, 2); // Wed 10:00 Taipei
const ride = (routeId: string, boarding: number, alighting: number, o: Partial<FareLegInput> = {}): FareLegInput => ({
  mode: 'bus',
  authority: routeId.slice(0, routeId.indexOf(':')),
  routeId,
  direction: 0,
  stopIds: STOPS,
  boarding,
  alighting,
  boardAt: T0,
  alightAt: T0 + 20 * 60_000,
  ...o,
});
const rider = (o: Partial<RiderProfile> = {}): RiderProfile => ({ ...DEFAULT_RIDER, ...o });

describe('sectionsCrossed: buffer zones', () => {
  const s = (b: number, a: number) => sectionsCrossed([ZONE_DF], 0, STOPS, b, a).sections;
  it('charges a second section only for boarding before the zone and getting off after it', () => {
    expect(s(0, 2)).toEqual({ min: 1, max: 1 }); // before → before
    expect(s(0, 4)).toEqual({ min: 1, max: 1 }); // before → inside
    expect(s(0, 5)).toEqual({ min: 1, max: 1 }); // before → the zone's last stop
    expect(s(0, 6)).toEqual({ min: 2, max: 2 }); // before → after
    expect(s(3, 9)).toEqual({ min: 1, max: 1 }); // the zone's first stop → after
    expect(s(4, 9)).toEqual({ min: 1, max: 1 }); // inside → after
    expect(s(6, 9)).toEqual({ min: 1, max: 1 }); // after → after
  });
  it('ignores the other direction’s zones', () => {
    expect(sectionsCrossed([ZONE_DF], 1, STOPS, 0, 9).sections).toEqual({ min: 1, max: 1 });
  });
  it('gives a range when a zone is not on the stop sequence', () => {
    const c = sectionsCrossed([{ direction: 0, seq: 1, from: 'tpe:SX', to: 'tpe:SY' }], 0, STOPS, 0, 9);
    expect(c).toEqual({ sections: { min: 1, max: 2 }, unplaced: 1 });
  });
});

describe('parseFareNote', () => {
  it('reads the route fare notes the feeds use', () => {
    expect(parseFareNote('兩段票')).toEqual({ kind: 'sections', n: 2 });
    expect(parseFareNote('二段票')).toEqual({ kind: 'sections', n: 2 });
    expect(parseFareNote('八段票')).toEqual({ kind: 'sections', n: 8 });
    expect(parseFareNote('免費')).toEqual({ kind: 'free' });
    expect(parseFareNote('免費公車')).toEqual({ kind: 'free' });
    expect(parseFareNote('依里程計費')).toEqual({ kind: 'distance' });
    expect(parseFareNote('一段票乘以一點五倍')).toEqual({ kind: 'special' });
    expect(parseFareNote('詳票價表')).toEqual({ kind: 'special' });
    expect(parseFareNote('看站牌')).toEqual({ kind: 'other' });
  });
});

describe('Greater Taipei scheme: one ride', () => {
  const fare = (leg: FareLegInput, r = rider()) => GTP.legFare(leg, r);
  it('prices a ride across a boundary as two sections, exactly, with provenance', () => {
    const f = fare(ride('tpe:R1', 0, 9));
    expect(f).toMatchObject({ status: 'exact', price: { min: 30, max: 30 }, sections: { min: 2, max: 2 }, reasons: [] });
    expect(f.provenance).toEqual({
      scheme: 'greater-taipei-city-bus',
      schemeVersion: expect.stringMatching(/^gtp-/),
      sources: [TPE.source],
    });
    expect(fare(ride('tpe:R1', 4, 9)).price).toEqual({ min: 15, max: 15 });
  });
  it('uses the ticket class and payment’s price', () => {
    expect(fare(ride('tpe:R1', 0, 9), rider({ fareClass: 'student' })).price).toEqual({ min: 24, max: 24 });
    expect(fare(ride('tpe:R1', 0, 9), rider({ fareClass: 'student', payment: 'cash' })).price).toEqual({ min: 30, max: 30 });
    expect(fare(ride('tpe:R1', 0, 9), rider({ fareClass: 'child' })).price).toEqual({ min: 16, max: 16 });
  });
  it('is an estimate when there is no fare note to check against', () => {
    const g = greaterTaipeiScheme({ feeds: [TPE], notes: () => undefined });
    expect(g.legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({
      status: 'estimated',
      price: { min: 30, max: 30 },
      reasons: ['noCrossCheck'],
    });
  });
  it('is an estimate when the note checks nothing (neither free nor a number of sections)', () => {
    const g = greaterTaipeiScheme({ feeds: [TPE], notes: () => ['分段收費'] });
    expect(g.legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({ status: 'estimated', reasons: ['noCrossCheck'] });
  });
  it('accepts the note when any branch and direction matches it, counting turnaround zones for a through ride', () => {
    const dirs = feed('tpe', { 'tpe:R1': [branch('1', [ZONE_DF, { direction: 0, seq: 2, from: 'tpe:SG', to: 'tpe:SH' }])] }); // 3 going, 1 back
    const g = greaterTaipeiScheme({ feeds: [dirs], notes: () => ['三段票'] });
    expect(g.legFare(ride('tpe:R1', 4, 9), rider()).status).toBe('exact');
    // Coming back, the feed lists none of the note's boundaries: up to three sections.
    expect(g.legFare(ride('tpe:R1', 0, 9, { direction: 1 }), rider())).toMatchObject({ status: 'estimated', price: { min: 15, max: 45 } });
    const loop = feed('tpe', { 'tpe:R1': [branch('1', [ZONE_DF], { loopZones: 1 })] }); // at most 2 one way, 3 through the turnaround
    expect(greaterTaipeiScheme({ feeds: [loop], notes: () => ['三段票'] }).legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({
      status: 'exact',
      reasons: [],
    });
  });
  it('does not price a branch the feed prices other than by section', () => {
    const od = feed('tpe', { 'tpe:R1': [branch('1', [], { pricing: 'ODFare' })] });
    const g = greaterTaipeiScheme({ feeds: [od], notes: () => ['一段票'] });
    expect(g.legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({ status: 'unknown', reasons: ['specialFare'] });
  });
  it('is an estimate when the note’s section count disagrees with the feed’s boundaries', () => {
    const g = greaterTaipeiScheme({ feeds: [TPE], notes: () => ['三段票'] });
    expect(g.legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({ price: { min: 30, max: 45 }, reasons: ['sourcesDisagree'] });
    // Fewer sections in the note than in the feed: the feed's boundaries stand.
    const fewer = greaterTaipeiScheme({ feeds: [TPE], notes: () => ['一段票'] });
    expect(fewer.legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({ price: { min: 30, max: 30 } });
  });
  it('runs up to the note’s sections on a route whose boundaries the feed does not list (968, 969)', () => {
    // As the feeds had them on 2026-12-23: section fares, <BufferZones/> empty on both branches, 六段票 and 五段票.
    const freeway = feed('ntpc', {
      'ntpc:R19812': [branch('162661', []), branch('162662', [])],
      'ntpc:R19813': [branch('162663', []), branch('162664', [])],
    });
    const g = greaterTaipeiScheme({ feeds: [freeway], notes: id => (id === 'ntpc:R19812' ? ['六段票'] : ['五段票']) });
    // 市政府(松壽) → 坪林茶業博物館, and 坪林國中 → 礁溪轉運站: one hop between served stops, four boundaries in it.
    const S968 = [226346, 226347, 226348, 226349, 226350, 226351, 226352, 226374, 226375, 226353, 226354].map(n => `ntpc:S${n}`);
    const S969 = [226364, 226365, 226370, 226371, 226366].map(n => `ntpc:S${n}`);
    expect(g.legFare(ride('ntpc:R19812', 4, 10, { stopIds: S968 }), rider())).toMatchObject({
      status: 'estimated',
      price: { min: 15, max: 90 },
      sections: { min: 1, max: 6 },
      reasons: ['sourcesDisagree'],
    });
    expect(g.legFare(ride('ntpc:R19813', 1, 4, { stopIds: S969 }), rider()).price).toEqual({ min: 15, max: 75 });
  });
  it('counts a zone the feed cut into pieces once, when that gives the note’s sections (675, 299, 小8)', () => {
    const z = (seq: number, from: string, to: string) => ({ direction: 0 as const, seq, from: `tpe:S${from}`, to: `tpe:S${to}` });
    const g = (zones: BranchFare['zones'], note: string) =>
      greaterTaipeiScheme({ feeds: [feed('tpe', { 'tpe:R1': [branch('1', zones)] })], notes: () => [note] });
    const price = (zones: BranchFare['zones'], note: string, from: number, to: number) =>
      g(zones, note).legFare(ride('tpe:R1', from, to), rider()).price;
    const cut = [z(1, 'C', 'D'), z(2, 'F', 'F')]; // one stop (E) left out between the pieces: positions 2–3 and 5
    expect(price(cut, '兩段票', 0, 9)).toEqual({ min: 30, max: 30 });
    expect(price(cut, '兩段票', 0, 4)).toEqual({ min: 15, max: 15 }); // to the stop left out: still inside
    expect(price(cut, '兩段票', 4, 9)).toEqual({ min: 15, max: 15 });
    expect(price([z(2, 'E', 'E'), z(1, 'D', 'D')], '兩段票', 0, 9)).toEqual({ min: 30, max: 30 }); // side by side, any order
    expect(price([z(1, 'B', 'B'), z(2, 'D', 'E'), z(3, 'G', 'G')], '兩段票', 0, 9)).toEqual({ min: 30, max: 30 }); // three pieces
    expect(g(cut, '兩段票').legFare(ride('tpe:R1', 0, 9), rider())).toMatchObject({ status: 'estimated', reasons: ['sourcesDisagree'] });
    // Left as the feed has them: zones the note counts, zones too far apart to be one, and a one-section note.
    expect(price(cut, '三段票', 0, 9)).toEqual({ min: 45, max: 45 });
    expect(price([z(1, 'B', 'B'), z(2, 'E', 'E')], '兩段票', 0, 9)).toEqual({ min: 45, max: 45 });
    expect(price([ZONE_DF], '一段票', 0, 9)).toEqual({ min: 30, max: 30 });
  });
  it('gives a range when branches disagree or a boundary is not on the sequence', () => {
    expect(fare(ride('tpe:R2', 0, 9))).toMatchObject({ status: 'estimated', price: { min: 15, max: 30 }, reasons: ['branchesDisagree'] });
    expect(fare(ride('tpe:R3', 0, 9))).toMatchObject({ status: 'estimated', price: { min: 15, max: 30 }, reasons: ['zoneNotOnPattern'] });
  });
  it('never prices distance-based or special fares from the section price', () => {
    expect(fare(ride('tpe:R1717', 0, 9))).toMatchObject({ status: 'unknown', reasons: ['distanceBased'] });
    expect(fare(ride('tpe:R212', 0, 9))).toMatchObject({ status: 'unknown', reasons: ['specialFare'] });
    expect(fare(ride('tpe:R212', 0, 9)).price).toBeUndefined();
  });
  it('trusts a free bus only when the feed and the note agree', () => {
    expect(fare(ride('ntpc:R9', 0, 9))).toMatchObject({ status: 'exact', price: { min: 0, max: 0 }, reasons: ['freeBus'] });
    expect(fare(ride('tpe:R4', 0, 9))).toMatchObject({ status: 'unknown', reasons: ['freeBus', 'sourcesDisagree'] });
  });
  it('says so when it has no record of the route', () => {
    expect(fare(ride('tpe:R404', 0, 9))).toMatchObject({ status: 'unknown', reasons: ['noFareData'] });
    expect(fare(ride('tpe:R5', 0, 9), rider({ fareClass: 'student' }))).toMatchObject({ status: 'estimated' }); // no note
  });
});

// A third region with different rules, synthetic (geographic extensibility): distance-priced buses, free bus-to-bus changes
// within 30 minutes on the same authority, no TPASS rule of its own.
const SYNTHETIC: FareScheme = {
  id: 'synthetic-distance',
  version: 'syn-1',
  authorities: ['syn'],
  legFare: (leg, r) =>
    r.fareClass === 'adult'
      ? {
          status: 'exact',
          price: { min: 20 + 2 * (leg.alighting - leg.boarding), max: 20 + 2 * (leg.alighting - leg.boarding) },
          reasons: [],
          provenance: null,
        }
      : { status: 'unknown', reasons: ['noPriceForClass'], provenance: null },
  transfers: [
    {
      id: 'syn-bus-bus',
      from: { mode: 'bus', authorities: ['syn'] },
      to: { mode: 'bus', authorities: ['syn'] },
      withinMin: 30,
      payment: 'card',
      discount: { adult: 20 },
    },
  ],
  passes: [],
};
const REG = fareRegistry([GTP, SYNTHETIC]);
const after = (prev: FareLegInput, gapMin: number, leg: FareLegInput): FareLegInput => ({
  ...leg,
  boardAt: prev.alightAt + gapMin * 60_000,
  alightAt: prev.alightAt + (gapMin + 20) * 60_000,
});

describe('tripFare', () => {
  it('adds priced rides; a ride with no price makes the total partial, never a total', () => {
    const a = ride('tpe:R1', 0, 9);
    expect(tripFare(REG, [a, after(a, 5, ride('tpe:R1', 0, 2))], rider()).total).toEqual({
      status: 'exact',
      amount: { min: 45, max: 45 },
      known: { min: 45, max: 45 },
      unknownLegs: 0,
    });
    const t = tripFare(REG, [a, after(a, 5, ride('tpe:R1717', 0, 9))], rider());
    expect(t.total).toEqual({ status: 'partial', amount: undefined, known: { min: 30, max: 30 }, unknownLegs: 1 });
    expect(tripFare(REG, [ride('tpe:R1717', 0, 9)], rider()).total.status).toBe('unknown');
  });
  it('prices a ride that several routes serve over all of them (也可搭)', () => {
    const alt = (routeId: string) => ({ authority: 'tpe', routeId, direction: 0 as const, stopIds: STOPS, boarding: 0, alighting: 9 });
    // R1 crosses its boundary (NT$30); R5 has none (NT$15, but no note: estimated).
    expect(tripFare(REG, [{ ...ride('tpe:R1', 0, 9), alternatives: [alt('tpe:R5')] }], rider()).legs[0]!.fare).toMatchObject({
      status: 'estimated',
      price: { min: 15, max: 30 },
      reasons: ['noCrossCheck', 'routesDiffer'],
      sections: { min: 1, max: 2 },
    });
    expect(tripFare(REG, [{ ...ride('tpe:R1', 0, 9), alternatives: [alt('tpe:R1717')] }], rider()).legs[0]!.fare.status).toBe('unknown');
    expect(tripFare(REG, [{ ...ride('tpe:R1', 0, 9), alternatives: [alt('tpe:R1')] }], rider()).legs[0]!.fare).toMatchObject({
      status: 'exact',
      price: { min: 30, max: 30 },
    });
  });
  it('lets TPASS cover city buses, for riders who hold it', () => {
    const t = tripFare(REG, [ride('tpe:R1', 0, 9), ride('ntpc:R9', 0, 3)], rider({ passes: ['tpass-kbnt'] }));
    expect(t.total.amount).toEqual({ min: 0, max: 0 });
    expect(t.applied).toEqual([
      { kind: 'pass', leg: 0, amount: 30, rule: 'tpass-kbnt' },
      { kind: 'pass', leg: 1, amount: 0, rule: 'tpass-kbnt' },
    ]);
    // Even a ride we cannot price costs a pass holder nothing.
    expect(tripFare(REG, [ride('tpe:R1717', 0, 9)], rider({ passes: ['tpass-kbnt'] })).total).toMatchObject({
      status: 'exact',
      amount: { min: 0, max: 0 },
    });
    // A pass is a card product: a cash rider pays.
    expect(tripFare(REG, [ride('tpe:R1', 0, 9)], rider({ passes: ['tpass-kbnt'], payment: 'cash' })).total.amount).toEqual({
      min: 30,
      max: 30,
    });
    // An estimated list price costs a pass holder exactly NT$0.
    expect(tripFare(REG, [ride('tpe:R2', 0, 9)], rider({ passes: ['tpass-kbnt'] })).total).toMatchObject({
      status: 'exact',
      amount: { min: 0, max: 0 },
    });
    // The synthetic region is not in the pass.
    expect(tripFare(REG, [ride('syn:R1', 0, 5)], rider({ passes: ['tpass-kbnt'] })).total.amount).toEqual({ min: 30, max: 30 });
  });
  it('pays a welfare-card holder’s own city with points; the other city is only possible', () => {
    const senior = rider({ fareClass: 'senior', welfareCard: 'tpe' });
    const t = tripFare(REG, [ride('tpe:R1', 0, 9), ride('ntpc:R9', 0, 3), ride('syn:R1', 0, 1)], senior);
    expect(t.applied).toEqual([{ kind: 'welfarePoints', leg: 0, amount: 16, rule: 'welfare-tpe' }]);
    expect(t.possible).toContainEqual({ kind: 'welfarePoints', leg: 1, rule: 'welfare-tpe-on-ntpc', upTo: 0 });
    expect(t.legs[0]!.pays).toEqual({ min: 0, max: 0 });
    // A ride of the card's own city with no price: the points may pay it, but by how much is unknown.
    expect(tripFare(REG, [ride('tpe:R1717', 0, 9)], senior).possible).toEqual([{ kind: 'welfarePoints', leg: 0, rule: 'welfare-tpe' }]);
    // Without the card, a senior pays the concession fare.
    expect(tripFare(REG, [ride('tpe:R1', 0, 9)], rider({ fareClass: 'senior' })).total.amount).toEqual({ min: 16, max: 16 });
  });
  it('applies the MRT–bus transfer discount on a card within 60 minutes only', () => {
    const mrt: FareLegInput = { ...ride('trtc:BL', 0, 5), mode: 'metro', authority: 'trtc' };
    const bus = ride('tpe:R1', 0, 9);
    const t = tripFare(REG, [mrt, after(mrt, 10, bus)], rider());
    expect(t.applied).toEqual([{ kind: 'transfer', leg: 1, amount: 8, rule: 'gtp-mrt-bus-transfer' }]);
    expect(t.legs[1]!.pays).toEqual({ min: 22, max: 22 });
    expect(t.total.status).toBe('partial'); // no metro fare scheme in this registry
    expect(tripFare(REG, [mrt, after(mrt, 61, bus)], rider()).applied).toEqual([]);
    expect(tripFare(REG, [mrt, after(mrt, 10, bus)], rider({ payment: 'cash' })).applied).toEqual([]);
    expect(tripFare(REG, [mrt, after(mrt, 10, bus)], rider({ fareClass: 'student' })).applied[0]!.amount).toBe(6);
    expect(tripFare(REG, [mrt, after(mrt, 10, bus)], rider({ fareClass: 'senior' })).applied).toEqual([]);
    // Bus → MRT is the bus scheme's rule; without a metro scheme the MRT ride has no price, so the discount is possible, not applied.
    const bus2 = ride('tpe:R1', 0, 9);
    expect(tripFare(REG, [bus2, after(bus2, 10, mrt)], rider()).possible).toEqual([
      { kind: 'transfer', leg: 1, rule: 'gtp-bus-mrt-transfer', upTo: 8 },
    ]);
    // Nothing to take off a free ride: no NT$0 entry.
    expect(tripFare(REG, [mrt, after(mrt, 10, ride('ntpc:R9', 0, 3))], rider()).applied).toEqual([]);
  });
  it('lists the designated bus–bus transfer as possible, never applied', () => {
    const a = ride('ntpc:R9', 0, 3);
    const t = tripFare(REG, [a, after(a, 5, ride('tpe:R1', 0, 9))], rider());
    expect(t.applied).toEqual([]);
    expect(t.possible).toEqual([{ kind: 'transfer', leg: 1, rule: 'tpe-designated-bus-bus-transfer', upTo: undefined }]);
    expect(t.total.amount).toEqual({ min: 30, max: 30 });
    // Not on a ride the rider's welfare points already pay.
    const senior = rider({ fareClass: 'senior', welfareCard: 'tpe' });
    expect(tripFare(REG, [a, after(a, 5, ride('tpe:R1', 0, 9))], senior).possible).toEqual([
      { kind: 'welfarePoints', leg: 0, rule: 'welfare-tpe-on-ntpc', upTo: 0 },
    ]);
  });
  it('applies a third scheme’s own rules, and none across authorities', () => {
    const a = ride('syn:R1', 0, 5);
    const t = tripFare(REG, [a, after(a, 10, ride('syn:R2', 0, 2))], rider());
    expect(t.total.amount).toEqual({ min: 30 + 4, max: 30 + 4 });
    expect(t.applied).toEqual([{ kind: 'transfer', leg: 1, amount: 20, rule: 'syn-bus-bus' }]);
    const cross = tripFare(REG, [a, after(a, 10, ride('tpe:R1', 0, 9))], rider());
    expect(cross.applied).toEqual([]);
    expect(cross.total.amount).toEqual({ min: 60, max: 60 });
    expect(tripFare(REG, [ride('zzz:R1', 0, 2)], rider()).legs[0]!.fare.reasons).toEqual(['noScheme']);
  });
  it('refuses two schemes for one authority', () => {
    expect(() => fareRegistry([GTP, { ...SYNTHETIC, authorities: ['tpe'] }])).toThrow(/two schemes/);
  });
});

describe('planner fares (core/planner/fares.ts)', () => {
  const loc = (id: string, x: number): StopLocation => ({ id, name: id, address: '', bearing: '', lat: 25, lon: 121.5 + x / 100_000 });
  const visits: RouteVisit[] = STOPS.map((stopId, i) => ({
    routeId: 'tpe:R1',
    direction: 0,
    stopId,
    seq: i,
    locationId: `tpe:L${i}`,
    name: `${i}`,
  }));
  // Route 6 serves the same stops from the second one on: the planner offers it as 也可搭 for a ride on route 1.
  const alsoVisits: RouteVisit[] = visits.slice(1).map((v, i) => ({ ...v, routeId: 'tpe:R6', stopId: `tpe:S6${i}`, seq: i }));
  const index: StaticIndex = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(visits.map((v, i) => [v.locationId, loc(v.locationId, i * 400)])),
    routes: {
      'tpe:R1': { id: 'tpe:R1', name: '1', departure: '', destination: '', operator: '', fareNotes: ['兩段票'] },
      'tpe:R6': { id: 'tpe:R6', name: '6', departure: '', destination: '', operator: '' },
    },
    sequences: { 'tpe:R1:0': visits, 'tpe:R6:0': alsoVisits },
    visitsByLocation: Object.fromEntries(visits.map((v, i) => [v.locationId, i >= 1 ? [v, alsoVisits[i - 1]!] : [v]])),
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
  const net = buildTransitNetwork(index);
  const it0: Itinerary = {
    departAt: T0,
    arriveAt: T0 + 30 * 60_000,
    transfers: 0,
    walkS: 0,
    waitS: 0,
    rideS: 0,
    legs: [
      {
        kind: 'walk',
        from: { kind: 'origin', lat: 25, lon: 121.5 },
        to: { kind: 'stop', locationId: 'tpe:L1', lat: 25, lon: 121.5 },
        straightM: 50,
        departAt: T0,
        arriveAt: T0,
      },
      {
        kind: 'bus',
        routeId: 'tpe:R1',
        direction: 0,
        boarding: 1,
        alighting: 8,
        from: { kind: 'stop', locationId: 'tpe:L1', lat: 25, lon: 121.5 },
        to: { kind: 'stop', locationId: 'tpe:L8', lat: 25, lon: 121.5 },
        readyAt: T0,
        departAt: T0,
        arriveAt: T0 + 20 * 60_000,
        wait: 'headway',
      },
    ],
  };
  it('turns bus legs into rides on the route direction’s stop sequence', () => {
    const legs = fareLegs(net, it0);
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ mode: 'bus', authority: 'tpe', routeId: 'tpe:R1', boarding: 1, alighting: 8, stopIds: STOPS });
  });
  it('carries the leg’s other routes as alternatives on their own stop sequences, and prices over them', () => {
    const bus = { ...(it0.legs[1] as BusLeg), alsoRoutes: ['tpe:R6'] };
    const it1 = { ...it0, legs: [it0.legs[0]!, bus] };
    const [leg] = fareLegs(net, it1);
    expect(leg!.alternatives).toEqual([
      { authority: 'tpe', routeId: 'tpe:R6', direction: 0, stopIds: alsoVisits.map(v => v.stopId), boarding: 0, alighting: 7 },
    ]);
    const g = greaterTaipeiScheme({ feeds: [TPE], notes: id => index.routes[id]?.fareNotes });
    // Route 6 has no fare record: the ride's fare is unknown, not route 1's NT$30.
    expect(itineraryFare(fareRegistry([g]), net, it1, DEFAULT_RIDER).legs[0]!.fare).toMatchObject({
      status: 'unknown',
      reasons: ['noFareData', 'routesDiffer'],
    });
  });
  it('prices the itinerary', () => {
    const g = greaterTaipeiScheme({ feeds: [TPE], notes: id => index.routes[id]?.fareNotes });
    expect(itineraryFare(fareRegistry([g]), net, it0, DEFAULT_RIDER).total).toMatchObject({
      status: 'exact',
      amount: { min: 30, max: 30 },
    });
  });
});

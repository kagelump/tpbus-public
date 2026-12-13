// core/route-fares.ts and ui/route-fares.ts: what a city route's "Route info" says about its fare, from the fare feed checked against the
// route's fare note, and nothing the two do not both support.
import { describe, expect, it } from 'vitest';
import type { BranchFare, BufferZone, RouteFareTable } from '../src/core/fares/section-fare';
import type { RouteDirectionDetail, RouteStopVisit } from '../src/core/route-detail';
import { routeFareSummary } from '../src/core/route-fares';
import type { Direction } from '../src/core/types';
import { fareKindText, renderRouteFares } from '../src/ui/route-fares';

const visit = (stopId: string, occurrence: number): RouteStopVisit =>
  ({ occurrence, seq: occurrence + 1, stopId, name: `站${stopId.slice(5)}`, nameZh: `站${stopId.slice(5)}` }) as RouteStopVisit;
const dir = (direction: Direction, ids: number[]): RouteDirectionDetail =>
  ({ direction, available: ids.length > 0, stops: ids.map((n, i) => visit(`tpe:S${n}`, i)) }) as RouteDirectionDetail;
const DIRS: [RouteDirectionDetail, RouteDirectionDetail] = [dir(0, [1, 2, 3, 4, 5, 6]), dir(1, [16, 15, 14, 13, 12, 11])];
const zone = (direction: Direction, seq: number, from: number, to: number): BufferZone => ({
  direction,
  seq,
  from: `tpe:S${from}`,
  to: `tpe:S${to}`,
});
const PRICES = { adult: { cash: 15, card: 15 }, student: { cash: 15, card: 12 } };
const branch = (zones: BufferZone[], over: Partial<BranchFare> = {}): BranchFare => ({
  branchId: 'tpe:P1',
  free: false,
  prices: PRICES,
  zones,
  ...over,
});
const table = (...branches: BranchFare[]): RouteFareTable => ({ routeId: 'tpe:R1', branches });
const TWO = [zone(0, 1, 3, 4), zone(1, 1, 14, 13)];

describe('routeFareSummary', () => {
  it('shows a one-section route with its adult price and no boundaries', () => {
    expect(routeFareSummary(table(branch([])), ['一段票'], DIRS)).toEqual({
      kind: 'sections',
      sections: 1,
      adult: 15,
      boundaries: [[], []],
    });
  });

  it('places each direction’s buffer zone on that direction’s stop list', () => {
    const s = routeFareSummary(table(branch(TWO), branch(TWO, { branchId: 'tpe:P2' })), ['兩段票'], DIRS);
    expect(s?.kind).toBe('sections');
    if (s?.kind !== 'sections') return;
    expect(s.sections).toBe(2);
    expect(s.boundaries[0]!.map(b => [b.from.stopId, b.to.stopId])).toEqual([['tpe:S3', 'tpe:S4']]);
    expect(s.boundaries[1]!.map(b => [b.from.stopId, b.to.stopId])).toEqual([['tpe:S14', 'tpe:S13']]);
  });

  it('keeps zones in travel order for three sections', () => {
    const s = routeFareSummary(table(branch([zone(0, 2, 5, 5), zone(0, 1, 2, 3)])), ['三段票'], DIRS);
    expect(s?.kind === 'sections' && s.boundaries[0]!.map(b => b.from.stopId)).toEqual(['tpe:S2', 'tpe:S5']);
    expect(s?.kind === 'sections' && s.boundaries[1]).toBeNull(); // the feed lists none for direction 1
  });

  it('hides one direction’s boundaries when the branches list different ones, or a zone is not on the stop list', () => {
    const differ = routeFareSummary(table(branch(TWO), branch([zone(0, 1, 2, 3), TWO[1]!])), ['兩段票'], DIRS);
    expect(differ?.kind === 'sections' && differ.boundaries[0]).toBeNull();
    expect(differ?.kind === 'sections' && differ.boundaries[1]).not.toBeNull();
    const missing = routeFareSummary(table(branch([zone(0, 1, 3, 99), TWO[1]!])), ['兩段票'], DIRS);
    expect(missing?.kind === 'sections' && missing.boundaries[0]).toBeNull();
    const backwards = routeFareSummary(table(branch([zone(0, 1, 4, 3), TWO[1]!])), ['兩段票'], DIRS);
    expect(backwards?.kind === 'sections' && backwards.boundaries[0]).toBeNull();
  });

  it('is free only when every branch is free and the note does not say otherwise', () => {
    const free = branch([], { free: true, prices: { adult: { cash: 0, card: 0 } } });
    expect(routeFareSummary(table(free), ['免費'], DIRS)).toEqual({ kind: 'free' });
    expect(routeFareSummary(table(free), [], DIRS)).toEqual({ kind: 'free' }); // New Taipei's F routes carry no note
    expect(routeFareSummary(table(free), ['一段票'], DIRS)).toBeNull();
    expect(routeFareSummary(table(free, branch([])), ['免費'], DIRS)).toBeNull();
    expect(routeFareSummary(table(branch([])), ['免費'], DIRS)).toBeNull(); // the note says free, the feed prices it
  });

  it('shows nothing the sources do not both support', () => {
    const one = table(branch([]));
    expect(routeFareSummary(undefined, ['一段票'], DIRS)).toBeNull();
    expect(routeFareSummary(one, undefined, DIRS)).toBeNull(); // no note to check a paid route against
    expect(routeFareSummary(one, ['一段票乘以一點五倍'], DIRS)).toBeNull(); // night bus
    expect(routeFareSummary(one, ['依里程計費'], DIRS)).toBeNull();
    expect(routeFareSummary(one, ['分段收費'], DIRS)).toBeNull();
    expect(routeFareSummary(one, ['一段票', '兩段票'], DIRS)).toBeNull();
    expect(routeFareSummary(one, ['兩段票'], DIRS)).toBeNull(); // the feed has no boundary for a second section
    expect(routeFareSummary(table(branch(TWO)), ['一段票'], DIRS)).toBeNull();
    expect(routeFareSummary(table(branch([], { pricing: 'ODFare' })), ['一段票'], DIRS)).toBeNull();
    expect(routeFareSummary(table(branch([]), branch([], { prices: { adult: { cash: 20, card: 20 } } })), ['一段票'], DIRS)).toBeNull();
    expect(routeFareSummary(table(branch([], { prices: { adult: { cash: 15, card: 12 } } })), ['一段票'], DIRS)).toBeNull();
  });

  it('shows no boundary on a stop the direction visits twice (which visit the feed means is a guess)', () => {
    const loop: [RouteDirectionDetail, RouteDirectionDetail] = [dir(0, [1, 2, 3, 4, 3, 5]), DIRS[1]];
    const s = routeFareSummary(table(branch(TWO)), ['兩段票'], loop);
    expect(s?.kind === 'sections' && s.boundaries[0]).toBeNull();
    expect(s?.kind === 'sections' && s.boundaries[1]).not.toBeNull();
  });

  it('counts a turnaround zone toward the note’s sections, but shows no one-direction boundary for it', () => {
    const s = routeFareSummary(table(branch([], { loopZones: 1 })), ['兩段票'], DIRS);
    expect(s).toEqual({ kind: 'sections', sections: 2, adult: 15, boundaries: [null, null] });
  });
});

describe('renderRouteFares', () => {
  const two = routeFareSummary(table(branch([zone(0, 1, 3, 4), zone(1, 1, 14, 14)])), ['兩段票'], DIRS)!;
  it('says the fare type and adult price in both languages', () => {
    expect(fareKindText(two, 'zh-Hant')).toBe('兩段票 · 全票每段 NT$15');
    expect(fareKindText(two, 'en')).toBe('2-section fare · NT$15 per section (adult)');
    const one = routeFareSummary(table(branch([])), ['一段票'], DIRS)!;
    expect(fareKindText(one, 'zh-Hant')).toBe('一段票 · 全票 NT$15');
    expect(fareKindText(one, 'en')).toBe('1-section fare · NT$15 (adult)');
    expect(fareKindText({ kind: 'free' }, 'en')).toBe('Free');
  });
  it('lists the shown direction’s zone with the rule, a one-stop zone by its one name', () => {
    const h0 = renderRouteFares(two, 0, 'zh-Hant');
    expect(h0).toContain('<span class="rd-fare-zone"><span class="rd-fare-stop">站3</span> – <span class="rd-fare-stop">站4</span></span>');
    expect(h0).toContain('才多收一段');
    const h1 = renderRouteFares(two, 1, 'en');
    expect(h1).toContain('<span class="rd-fare-zone"><span class="rd-fare-stop">站14</span></span>');
    expect(h1).toContain('<dt>Buffer zone</dt>');
    expect(h1).toContain('only if you board before the buffer zone');
  });
  it('says each zone crossed adds a section where a direction has several', () => {
    const three = routeFareSummary(table(branch([zone(0, 1, 2, 2), zone(0, 2, 5, 5)])), ['三段票'], DIRS)!;
    const en = renderRouteFares(three, 0, 'en');
    expect(en).toContain('<dt>Buffer zones</dt>');
    expect(en).toContain('Each buffer zone you ride across');
    expect(en.match(/class="rd-fare-zone"/g)).toHaveLength(2);
    expect(en).toContain('<span class="sr-only">, </span>');
    expect(renderRouteFares(three, 0, 'zh-Hant')).toContain('每跨越一個緩衝區');
  });
  it('shows the fare alone where a direction has no boundary to show, and nothing without a summary', () => {
    const noZones = routeFareSummary(table(branch([], { loopZones: 1 })), ['兩段票'], DIRS)!;
    const h = renderRouteFares(noZones, 0, 'en');
    expect(h).toContain('2-section fare');
    expect(h).not.toContain('rd-fare-zone');
    expect(h).not.toContain('rd-fare-note');
    expect(renderRouteFares(null, 0, 'en')).toBe('');
  });
});

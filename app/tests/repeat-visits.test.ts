import { describe, expect, it } from 'vitest';
import { repeatVisitHints, visitHintText, visitKey } from '../src/core/repeat-visits';
import { presentLocation } from '../src/core/present';
import { renderCardsHtml } from '../src/ui/cards';
import type { Arrival, ArrivalsResult, RouteVisit, StaticIndex } from '../src/core/types';

const R = 'ntpc:R1';
const v = (stopId: string, locationId: string, seq: number, name: string, nameEn?: string): RouteVisit => ({
  routeId: R,
  stopId,
  direction: 0,
  seq,
  locationId,
  name,
  ...(nameEn ? { nameEn } : {}),
});
/** A route direction from its visits' (stop id, location, name, English) tuples, in order. */
const indexOf = (stops: [string, string, string, string?][]) =>
  ({
    locations: {},
    sequences: { [`${R}:0`]: stops.map(([s, l, n, en], i) => v(s, l, i + 1, n, en)) },
  }) as unknown as Pick<StaticIndex, 'sequences' | 'locations'>;
const row = (stopId: string, locationId = 'H') => ({ routeId: R, direction: 0 as const, locationId, stopId });

describe('repeat visit hints', () => {
  it('gives no hint to a route that passes the location once', () => {
    const index = indexOf([
      ['s1', 'A', '甲'],
      ['s2', 'H', '和平社區'],
      ['s3', 'B', '乙'],
    ]);
    expect(repeatVisitHints(index, [row('s2')]).size).toBe(0);
  });
  it('names the next stop when it tells the visits apart', () => {
    const index = indexOf([
      ['s1', 'H', '國興路口一'],
      ['s2', 'A', '古亭國中', 'Guting Junior High'],
      ['s3', 'B', '乙'],
      ['s4', 'H', '國興路口一'],
      ['s5', 'C', '國興路口(二)', 'Guoxing Rd. Intersection'],
    ]);
    const h = repeatVisitHints(index, [row('s4'), row('s1')]);
    expect(h.get(visitKey(row('s1')))).toEqual({ kind: 'via', name: '古亭國中', nameEn: 'Guting Junior High' });
    expect(visitHintText(h.get(visitKey(row('s4')))!, 'zh-Hant')).toBe('經 國興路口');
    expect(visitHintText(h.get(visitKey(row('s4')))!, 'en')).toBe('via Guoxing Rd. Intersection');
  });
  it('names the stop after next when the next stop is the same for both visits', () => {
    // A loop through 和平社區 → 斯馨祠 twice, branching only after 斯馨祠.
    const index = indexOf([
      ['s1', 'H', '和平社區'],
      ['s2', 'X', '斯馨祠'],
      ['s3', 'A', '甲'],
      ['s4', 'H', '和平社區'],
      ['s5', 'X', '斯馨祠'],
      ['s6', 'B', '乙'],
    ]);
    const h = repeatVisitHints(index, [row('s1'), row('s4')]);
    expect(visitHintText(h.get(visitKey(row('s1')))!, 'zh-Hant')).toBe('經 甲');
    expect(visitHintText(h.get(visitKey(row('s4')))!, 'zh-Hant')).toBe('經 乙');
    // No English name anywhere: the Chinese name stands in.
    expect(visitHintText(h.get(visitKey(row('s4')))!, 'en')).toBe('via 乙');
  });
  it('falls back to visit order when the next two stops are the same, or the route ends first', () => {
    const same = indexOf([
      ['s1', 'H', '日月光社區'],
      ['s2', 'X', '丙'],
      ['s3', 'Y', '丁'],
      ['s4', 'H', '日月光社區'],
      ['s5', 'X', '丙'],
      ['s6', 'Y', '丁'],
    ]);
    const h = repeatVisitHints(same, [row('s4'), row('s1')]);
    expect(h.get(visitKey(row('s1')))).toEqual({ kind: 'pass', n: 1 });
    expect(h.get(visitKey(row('s4')))).toEqual({ kind: 'pass', n: 2 });
    expect(visitHintText({ kind: 'pass', n: 1 }, 'zh-Hant')).toBe('第1次經過');
    expect(visitHintText({ kind: 'pass', n: 2 }, 'en')).toBe('2nd pass');
    expect(visitHintText({ kind: 'pass', n: 3 }, 'en')).toBe('3rd pass');
    expect(visitHintText({ kind: 'pass', n: 11 }, 'en')).toBe('11th pass');
    const ends = indexOf([
      ['s1', 'H', '湯泉'],
      ['s2', 'X', '甲'],
      ['s3', 'H', '湯泉'],
    ]);
    const e = repeatVisitHints(ends, [row('s1'), row('s3')]);
    expect(e.get(visitKey(row('s3')))).toEqual({ kind: 'pass', n: 2 });
  });
  it('does not count names that read alike on the card, in either language', () => {
    // Next stops differ only in brackets (both show 「經 捷運站」); the stop after next tells the visits apart.
    const brackets = indexOf([
      ['s1', 'H', '站'],
      ['s2', 'X', '捷運站(甲)'],
      ['s3', 'A', '甲'],
      ['s4', 'H', '站'],
      ['s5', 'Y', '捷運站(乙)'],
      ['s6', 'B', '乙'],
    ]);
    const h = repeatVisitHints(brackets, [row('s1'), row('s4')]);
    expect(visitHintText(h.get(visitKey(row('s1')))!, 'zh-Hant')).toBe('經 甲');
    // Chinese names differ but the English ones are the same: neither offset tells the visits apart in English.
    const english = indexOf([
      ['s1', 'H', '站'],
      ['s2', 'X', '甲站', 'Station'],
      ['s3', 'A', '乙站', 'Stop'],
      ['s4', 'H', '站'],
      ['s5', 'Y', '丙站', 'Station'],
      ['s6', 'B', '丁站', 'Stop'],
    ]);
    expect(repeatVisitHints(english, [row('s1'), row('s4')]).get(visitKey(row('s4')))).toEqual({ kind: 'pass', n: 2 });
  });
  it('labels three visits only by a stop that tells all three apart', () => {
    const index = indexOf([
      ['s1', 'H', '站'],
      ['s2', 'X', '甲'],
      ['s3', 'H', '站'],
      ['s4', 'X', '甲'],
      ['s5', 'H', '站'],
      ['s6', 'Y', '乙'],
      ['s7', 'Z', '丙'],
    ]);
    const h = repeatVisitHints(index, [row('s1'), row('s3'), row('s5')]);
    expect([...h.values()]).toEqual([
      { kind: 'pass', n: 1 },
      { kind: 'pass', n: 2 },
      { kind: 'pass', n: 3 },
    ]);
  });
  it('leaves alone a group the index cannot place', () => {
    const index = indexOf([['s1', 'H', '站']]);
    expect(repeatVisitHints(index, [row('s1'), row('s9')]).size).toBe(0);
  });
});

describe('repeat visit cards', () => {
  const index = indexOf([
    ['s1', 'H', '和平社區'],
    ['s2', 'X', '斯馨祠'],
    ['s3', 'A', '甲'],
    ['s4', 'H', '和平社區'],
    ['s5', 'X', '斯馨祠'],
    ['s6', 'B', '乙'],
  ]);
  const t0 = 1_000_000_000;
  const arrival = (stopId: string, etaSeconds: number): Arrival => ({
    key: stopId,
    routeId: R,
    stopId,
    routeName: '湯泉-大坪林-湯泉',
    destination: '湯泉',
    nextStop: null,
    locationId: 'H',
    direction: 0,
    status: 'eta',
    etaSeconds,
  });
  const result: ArrivalsResult = {
    provider: 'ntpc',
    simulated: false,
    arrivals: [arrival('s1', 300), arrival('s4', 1500)],
    sourceUpdatedAt: t0,
    fetchedAt: t0,
  };
  it('shows each visit its hint on the card and in its accessible name', () => {
    const view = presentLocation({ result, locationId: 'H', now: t0, lang: 'zh-Hant', index });
    expect(view.timed.map(r => r.visit)).toEqual(['經 甲', '經 乙']);
    const html = renderCardsHtml(view, 'zh-Hant');
    expect(html).toContain('<span class="visit">經 甲</span>');
    expect(html).toContain('<span class="visit">經 乙</span>');
    expect(html).toContain('往 湯泉 · 經 乙');
    const en = renderCardsHtml(presentLocation({ result, locationId: 'H', now: t0, lang: 'en', index }), 'en');
    expect(en).toContain('via 乙');
  });
  it('keeps the hint on a 剛離站 card', () => {
    const departed = {
      key: 's1',
      routeId: R,
      stopId: 's1',
      locationId: 'H',
      direction: 0 as const,
      departedAt: t0,
      expiresAt: t0 + 100_000,
      evidence: 'rollover' as const,
      nextImminent: false,
    };
    const departures = { last: new Map(), departed: new Map([['s1', departed]]) };
    const html = renderCardsHtml(
      presentLocation({ result, locationId: 'H', now: t0 + 1000, lang: 'zh-Hant', index, departures }),
      'zh-Hant',
    );
    expect(html).toMatch(/class="bus departed"[^>]*>.*?<span class="visit">經 甲<\/span>/);
  });
  it('keeps a lone visit unchanged, and shows no hint without the index', () => {
    const lone = { ...result, arrivals: [arrival('s1', 300)] };
    expect(presentLocation({ result: lone, locationId: 'H', now: t0, index }).timed[0]!.visit).toBeUndefined();
    expect(presentLocation({ result, locationId: 'H', now: t0 }).timed.every(r => r.visit === undefined)).toBe(true);
  });
});

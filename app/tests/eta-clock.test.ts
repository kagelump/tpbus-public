// core/eta-clock: the one future-clock rule and the per-city ingest policy (step 4.5). The policy table is pinned
// (docs/data-failure-scenarios.md U4): changing it is a product decision, not a refactor.
import { describe, expect, it } from 'vitest';
import {
  FEED_CLOCK_POLICY,
  SKEW_TOLERANCE_MS,
  aheadClockCause,
  cityOfLocations,
  feedClockAction,
  feedClocksOf,
  judgeFeedClock,
} from '../src/core/eta-clock';
import { freshness } from '../src/core/status';
import { cityClocks } from '../src/core/present';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';

const NOW = Date.UTC(2026, 11, 8, 1, 0, 0);
const arrival = (routeId: string, sourceUpdatedAt?: number | null): Arrival => ({
  key: `p|${routeId}|s`,
  routeId,
  stopId: 's',
  routeName: routeId,
  destination: '',
  nextStop: null,
  locationId: 'L',
  direction: 0,
  status: 'eta',
  etaSeconds: 120,
  ...(sourceUpdatedAt !== undefined ? { sourceUpdatedAt } : {}),
});
const result = (arrivals: Arrival[], o: Partial<ArrivalsResult> = {}): ArrivalsResult => ({
  provider: 'p',
  simulated: false,
  arrivals,
  sourceUpdatedAt: NOW - 10_000,
  fetchedAt: NOW,
  ...o,
});

describe('judgeFeedClock', () => {
  it('reads a clock up to the skew tolerance ahead as ok, and further ahead as ahead', () => {
    expect(judgeFeedClock(NOW - 600_000, NOW)).toBe('ok');
    expect(judgeFeedClock(NOW + SKEW_TOLERANCE_MS, NOW)).toBe('ok');
    expect(judgeFeedClock(NOW + SKEW_TOLERANCE_MS + 1, NOW)).toBe('ahead');
  });
  it('reads no clock, or one that is not a finite number, as missing', () => {
    for (const c of [null, undefined, NaN, Infinity]) expect(judgeFeedClock(c, NOW)).toBe('missing');
  });
  it('is the rule display freshness uses: anything but ok is unknown', () => {
    for (const c of [null, NaN, NOW + SKEW_TOLERANCE_MS + 1]) expect(freshness(c, NOW)).toBe('unknown');
    expect(freshness(NOW + SKEW_TOLERANCE_MS, NOW)).toBe('fresh');
  });
});

describe('FEED_CLOCK_POLICY', () => {
  it('shows an unverifiable clock as unknown in both cities, and rejects it in neither', () => {
    expect(FEED_CLOCK_POLICY).toEqual({
      tpe: { ok: 'accept', missing: 'display-only', ahead: 'display-only' },
      ntpc: { ok: 'accept', missing: 'display-only', ahead: 'display-only' },
    });
    expect(feedClockAction('tpe', NOW + 60_000, NOW)).toBe('display-only');
    expect(feedClockAction('ntpc', NOW + 60_000, NOW)).toBe('display-only');
    expect(feedClockAction('ntpc', null, NOW)).toBe('display-only');
    expect(feedClockAction('ntpc', NOW, NOW)).toBe('accept');
  });
});

describe('feedClocksOf', () => {
  it("gives each serving city its own clock, received at the result's fetch time", () => {
    const r = result([arrival('tpe:1'), arrival('ntpc:2')], { ntpcSourceUpdatedAt: NOW + 120_000 });
    expect(feedClocksOf(r)).toEqual([
      { city: 'tpe', sourceUpdatedAt: NOW - 10_000, receivedAt: NOW, verdict: 'ok' },
      { city: 'ntpc', sourceUpdatedAt: NOW + 120_000, receivedAt: NOW, verdict: 'ahead' },
    ]);
  });
  it("falls back to the result's clock for New Taipei when no snapshot clock was given, and marks an unusable clock missing", () => {
    expect(feedClocksOf(result([arrival('ntpc:2')]))).toEqual([
      { city: 'ntpc', sourceUpdatedAt: NOW - 10_000, receivedAt: NOW, verdict: 'ok' },
    ]);
    expect(feedClocksOf(result([arrival('tpe:1')], { sourceUpdatedAt: null }))[0]).toMatchObject({
      sourceUpdatedAt: null,
      verdict: 'missing',
    });
  });
  it("with no rows, is the given city's clock (Taipei's when none): New Taipei's own clock when the result has it", () => {
    expect(feedClocksOf(result([]))).toEqual([{ city: 'tpe', sourceUpdatedAt: NOW - 10_000, receivedAt: NOW, verdict: 'ok' }]);
    // `sourceUpdatedAt` may be Taipei's (an unscoped request): without New Taipei's own clock, New Taipei's is missing, never Taipei's.
    expect(feedClocksOf(result([]), [], 'ntpc')).toEqual([{ city: 'ntpc', sourceUpdatedAt: null, receivedAt: NOW, verdict: 'missing' }]);
    expect(feedClocksOf(result([], { ntpcSourceUpdatedAt: NOW - 50_000 }), [], 'ntpc')).toEqual([
      { city: 'ntpc', sourceUpdatedAt: NOW - 50_000, receivedAt: NOW, verdict: 'ok' },
    ]);
  });
  it("with no rows for a Taipei side, a result whose rows are all New Taipei's has no Taipei clock (it carries New Taipei's)", () => {
    const r = result([arrival('ntpc:1')], { sourceUpdatedAt: NOW - 20_000, ntpcSourceUpdatedAt: NOW - 20_000 });
    expect(feedClocksOf(r, [], 'tpe')).toEqual([{ city: 'tpe', sourceUpdatedAt: null, receivedAt: NOW, verdict: 'missing' }]);
    expect(feedClocksOf(r, [])).toEqual([{ city: 'tpe', sourceUpdatedAt: null, receivedAt: NOW, verdict: 'missing' }]);
    const mixed = result([arrival('ntpc:1'), arrival('tpe:2')]);
    expect(feedClocksOf(mixed, [], 'tpe')[0]!.sourceUpdatedAt).toBe(NOW - 10_000);
  });
  it('is what cityClocks gives, as numbers', () => {
    const r = result([arrival('tpe:1'), arrival('ntpc:2')], { ntpcSourceUpdatedAt: null });
    expect(cityClocks(r)).toEqual([NOW - 10_000, null]);
    expect(cityClocks(r, [r.arrivals[1]!])).toEqual([null]);
    expect(cityClocks(result([]))).toEqual([NOW - 10_000]);
    expect(cityClocks(result([], { sourceUpdatedAt: NaN }))).toEqual([null]); // never a NaN clock, which no schedule could use
  });
});

describe('cityOfLocations', () => {
  const visit = (routeId: string) => ({ routeId }) as StaticIndex['visitsByLocation'][string][number];
  const index = { visitsByLocation: { A: [visit('ntpc:1'), visit('ntpc:2')], B: [visit('ntpc:3')], C: [visit('tpe:1')] } };
  it('is the one city serving every visit at the locations, else undefined', () => {
    expect(cityOfLocations(index, ['A', 'B'])).toBe('ntpc');
    expect(cityOfLocations(index, ['C'])).toBe('tpe');
    expect(cityOfLocations(index, ['A', 'C'])).toBeUndefined();
    expect(cityOfLocations(index, ['X'])).toBeUndefined();
  });
});

describe('aheadClockCause (#264): device skew or a feed error, when trusted time can tell', () => {
  const NOW = Date.UTC(2026, 11, 10, 2, 0, 0); // device time
  const est = (offsetMs: number, errorMs = 200) => ({ offsetMs, errorMs, at: NOW });
  it('says nothing for a clock that is not ahead, or without an estimate', () => {
    expect(aheadClockCause(NOW, NOW, est(0))).toBeNull();
    expect(aheadClockCause(null, NOW, est(0))).toBeNull();
    expect(aheadClockCause(NOW + 5 * 60_000, NOW, null)).toBeNull();
  });
  it('blames the source when its clock is ahead of trusted time too (the device clock is right)', () => {
    expect(aheadClockCause(NOW + 5 * 60_000, NOW, est(0))).toBe('source');
    // A fast device makes it worse, not better: still the source.
    expect(aheadClockCause(NOW + 60_000, NOW, est(10 * 60_000))).toBe('source');
  });
  it('blames the device when it is clearly slow and the stamp agrees with trusted time', () => {
    expect(aheadClockCause(NOW + 5 * 60_000, NOW, est(-5 * 60_000))).toBe('device');
    expect(aheadClockCause(NOW + 5 * 60_000 + 20_000, NOW, est(-5 * 60_000))).toBe('device'); // within the skew tolerance of trusted time
  });
  it('cannot tell when the estimate is too loose, or the device only slightly slow', () => {
    expect(aheadClockCause(NOW + 5 * 60_000, NOW, est(0, 5 * 60_000))).toBeNull();
    expect(aheadClockCause(NOW + 40_000, NOW, est(-40_000))).toBeNull();
  });
});

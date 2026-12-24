// core/fares/route-range: coaches and other cities' buses by the range of their route's published fares, beside the schemes that price a ride.
import { describe, expect, it } from 'vitest';
import { fareRegistry, tripFare } from '../src/core/fares/engine';
import { metroFareScheme, METRO_AUTHORITY } from '../src/core/fares/metro';
import { routeRangeScheme } from '../src/core/fares/route-range';
import { DEFAULT_RIDER, type FareLegInput } from '../src/core/fares/types';
import { fareQuote, fareRowText, fareSummaryText } from '../src/features/plan/model';

const FARES: Record<string, { min: number; max: number }> = {
  'kl:R1571': { min: 110, max: 136 },
  'hsz:R1': { min: 15, max: 15 },
  'tao:R9': { min: 0, max: 0 },
};
const metro = metroFareScheme({
  snapshot: '2026-12-10',
  operators: [{ id: 'XOP', updatedAt: '2026-08-06', stations: ['X1', 'X2'], fares: [20] }],
});
const reg = fareRegistry(
  [metro],
  routeRangeScheme(id => FARES[id]),
);
const ride = (routeId: string, more: Partial<FareLegInput> = {}): FareLegInput => ({
  mode: 'bus',
  authority: routeId.slice(0, routeId.indexOf(':')),
  routeId,
  direction: 1,
  stopIds: ['a', 'b'],
  boarding: 0,
  alighting: 1,
  boardAt: 0,
  alightAt: 3600_000,
  ...more,
});
const train = ride('metro:X-1:0', { mode: 'metro', authority: METRO_AUTHORITY, stopIds: ['X1', 'X2'] });
const quote = (...legs: FareLegInput[]) => fareQuote(tripFare(reg, legs, DEFAULT_RIDER));

describe('fares by the route’s published range', () => {
  it('a coach costs its range, the train before it added, and the line says that it depends on the distance', () => {
    const q = quote(train, ride('kl:R1571'));
    expect(q).toEqual({ kind: 'range', min: 130, max: 156, byDistance: true });
    expect(fareRowText(q, 'en')).toBe('NT$130–156');
    expect(fareSummaryText(q, 'en')).toBe('NT$130–156 · depends on distance · adult, card · other tickets differ');
    expect(fareSummaryText(q, 'zh-Hant')).toBe('$130–156 · 依搭乘距離 · 全票・電子票證 · 其他票種票價不同');
  });
  it('one published fare is one figure, and a free bus is free', () => {
    expect(quote(ride('hsz:R1'))).toEqual({ kind: 'known', total: 15 });
    expect(quote(ride('tao:R9'))).toEqual({ kind: 'known', total: 0 });
  });
  it('is unknown with no published fare, for another ticket class, and for a train', () => {
    expect(quote(ride('kl:R1'))).toEqual({ kind: 'unknown' });
    expect(tripFare(reg, [ride('kl:R1571')], { fareClass: 'student', payment: 'card' }).total.status).toBe('unknown');
    const noMetro = fareRegistry(
      [],
      routeRangeScheme(id => FARES[id]),
    );
    expect(tripFare(noMetro, [train], DEFAULT_RIDER).legs[0]!.fare.reasons).toEqual(['noScheme']);
  });
  it('covers every route the rider may take', () => {
    const other = { ...ride('kl:R1572') };
    expect(quote(ride('kl:R1571', { alternatives: [other] }))).toEqual({ kind: 'unknown' });
    const both = fareRegistry(
      [],
      routeRangeScheme(id => (id === 'kl:R1572' ? { min: 83, max: 136 } : FARES[id])),
    );
    expect(fareQuote(tripFare(both, [ride('kl:R1571', { alternatives: [other] })], DEFAULT_RIDER))).toMatchObject({ min: 83, max: 136 });
  });
});

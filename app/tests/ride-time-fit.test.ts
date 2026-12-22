// scripts/ride-time-fit: the planner's ride times from observed trips, on one straight route of evenly spaced stops.
import { describe, expect, it } from 'vitest';
import { fitRideTimes, RIDE_SPAN_S, shapedS, spans } from '../scripts/ride-time-fit';
import type { Trip } from '../scripts/planner-replay';
import type { TransitNetwork } from '../src/core/planner/network';

/** Patterns by their hops' estimated seconds. */
const network = (...hops: number[][]): TransitNetwork =>
  ({
    patterns: hops.map((h, r) => ({
      routeId: `tpe:R${r}`,
      direction: 0,
      at: Float64Array.from([0, ...h.map((_, i) => h.slice(0, i + 1).reduce((a, b) => a + b))]),
    })),
  }) as unknown as TransitNetwork;
const WED_10 = Date.parse('2026-12-16T10:00+08:00') / 1000;
/** A trip whose hops took the given seconds. */
function trip(pattern: number, hopS: number[], t0 = WED_10): Trip {
  const at = Float64Array.from([0, ...hopS]);
  at[0] = t0;
  for (let i = 1; i < at.length; i++) at[i] = at[i - 1]! + at[i]!;
  return { pattern, busId: 'b', first: 0, firstObserved: 0, last: hopS.length, at, observed: at.length };
}
const repeat = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

describe('ride-time fit', () => {
  it('cuts a trip into stretches of at least the asked length', () => {
    const net = network([50, 100, 30, 40, 20]);
    expect(spans(net, [trip(0, [50, 100, 30, 40, 20])], 60).map(s => [s.a, s.b])).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });

  it('gives a slow first hop its own time, not the average with the hops after it', () => {
    const net = network([90, 90, 90, 90, 90, 90, 90, 90]);
    const obs = [270, 90, 90, 90, 90, 90, 90, 90];
    const f = fitRideTimes(
      net,
      repeat(5, () => trip(0, obs)),
      0.7,
    );
    const hop = (i: number) => shapedS(net, f.shape, { pattern: 0, a: i, b: i + 1 }) * f.ratio.of(0, 2);
    expect(hop(0)).toBeCloseTo(270, 0);
    expect(hop(3)).toBeCloseTo(90, 0);
  });

  it('measures the quantile over whole rides, whose delays average out, not over each stretch', () => {
    // Every trip takes the same 1,500 s, but which 4 of its 10 hops are held at a red light changes: a quarter over the estimate each way.
    const net = network(repeat(10, () => 120));
    const trips = repeat(10, k =>
      trip(
        0,
        repeat(10, i => ((i + k) % 5 < 2 ? 240 : 90)),
      ),
    );
    const f = fitRideTimes(net, trips, 0.7);
    const whole = shapedS(net, f.shape, { pattern: 0, a: 0, b: 10 }) * f.ratio.of(0, 2);
    expect(whole).toBeGreaterThan(1400);
    expect(whole).toBeLessThan(1600); // the 0.7 quantile of single hops is 240 s: 2,400 s for the ride
  });

  it('measures a route shorter than a long ride over the rides it has', () => {
    const net = network([100, 100], [300, 300, 300, 300]);
    expect(200).toBeLessThan(RIDE_SPAN_S);
    const f = fitRideTimes(net, [...repeat(4, () => trip(0, [200, 200])), ...repeat(4, () => trip(1, [300, 300, 300, 300]))]);
    expect(f.ratio.of(0, 2) * f.shape.get('0|0')!).toBeCloseTo(2);
    expect(f.ratio.of(1, 2)).toBeCloseTo(1);
    // Fewer than three rides: no value of its own.
    expect(fitRideTimes(net, [trip(0, [200, 200])]).ratio.routeAny.size).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { DirLane } from '../src/core/signals/direction-lane';
import { directionState, type DirBundle, type DirController } from '../src/core/signals/direction';

// DIRECTION_LANE_PERF=1 npx vitest run tests/direction-lane.perf.test.ts : red-heavy lookups (state + release scan with a 3 s clock guard), uncompiled vs compiled.
const c: DirController = {
  id: 'B',
  n: 'bench',
  la: 25,
  lo: 121.5,
  s: [[[1, 2, 3, 4, 5, 6, 7], [[0, '1']]]],
  p: { '1': ['A', 120, 0, [20, 3, 2, 20, 3, 2, 10, 3, 2, 25, 3, 2, 10, 3, 2, 5, 3, 2]] },
  o: {
    A: [
      [[0, 2, 0]],
      [[90, 2, 0]],
      [[180, 2, 0]],
      [[270, 2, 0]],
      [
        [0, 1, 0],
        [180, 1, 0],
      ],
      [[90, 1, 0]],
    ],
  },
  a: { '0': 'v', '90': 'v', '180': 'v', '270': 'v' },
};
const b: DirBundle = { v: 1, timezone: 'Asia/Taipei', eps: 0, transitionCycles: 1, controllers: [c] };
const T0 = Date.parse('2026-11-16T03:00:00Z');
const lane = new DirLane(b, c, 90, 'S');
let i = 0;
const verdictSlow = (t: number) => {
  const u = (x: number) => directionState(b, c, x, 90, 'S').state;
  const eff = (x: number) => (u(x) !== 'red' ? u(x) : u(x - 3000) === 'red' && u(x + 3000) === 'red' ? 'red' : 'unknown');
  if (eff(t) !== 'red') return 0;
  for (let k = 1; k <= 150; k++) if (eff(t + k * 1000) !== 'red') return k;
  return null;
};
const time = (f: (t: number) => unknown, n: number) => {
  const ts: number[] = [];
  for (let r = 0; r < 20; r++) {
    const a = performance.now();
    for (let k = 0; k < n; k++) f(T0 + (i++ % 3600) * 1000);
    ts.push(((performance.now() - a) * 1000) / n); // us per call
  }
  ts.sort((x, y) => x - y);
  return { p50: ts[10]!, p95: ts[18]! };
};
describe('signal verdict (red-heavy, whole-second queries)', () => {
  it('equal results, and the speed-up when DIRECTION_LANE_PERF is set', () => {
    for (let k = 0; k < 3600; k++) expect(lane.release(T0 + k * 1000, 3, 150)).toBe(verdictSlow(T0 + k * 1000));
    if (!process.env.DIRECTION_LANE_PERF) return;
    console.log(
      'uncompiled us/call',
      time(verdictSlow, 200),
      'compiled',
      time(t => lane.release(t, 3, 150), 20000),
    );
  });
});

import { describe, expect, it } from 'vitest';
import { DirLane } from '../src/core/signals/direction-lane';
import { type DirBundle, type DirController, type Ind, type Move, type Tier } from '../src/core/signals/direction';

// Differential tests: a compiled lane must equal the uncompiled model (directionState) everywhere, including timestamps near plan changes.
const MOVES: Move[] = ['L', 'S', 'R', 'U', '*'];
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
const T0 = Date.parse('2026-11-16T00:00:00+08:00'); // a Monday, local midnight

function controller(r: () => number, id: string): DirController {
  const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
  const plans: DirController['p'] = {};
  const orders: DirController['o'] = {};
  for (let i = 0; i < 3; i++) {
    const n = 2 + Math.floor(r() * 3),
      heads = [0, 90, 180, 270];
    orders['O' + i] = Array.from({ length: n }, () =>
      heads.filter(() => r() < 0.5).map((h): Ind => [h, 1 + Math.floor(r() * 15), pick([0, 0, 0, 1, 2, 3])]),
    );
    const gyr: number[] = [];
    for (let k = 0; k < n; k++) gyr.push(5 + Math.floor(r() * 40), Math.floor(r() * 4), Math.floor(r() * 4));
    // i=2 is all-red-ish: a cycle in which the chosen movement never gets green
    plans['P' + i] = ['O' + i, gyr.reduce((a, b) => a + b, 0), Math.floor(r() * 80), gyr];
  }
  const day = (): Array<[number, string]> => [
    [0, 'P0'],
    [6 * 60 + Math.floor(r() * 90), 'P1'],
    [10 * 60, 'P1'], // same plan: no transition at this entry
    [17 * 60 + Math.floor(r() * 60), 'P2'],
  ];
  return {
    id,
    n: id,
    la: 25,
    lo: 121.5,
    s: [
      [[1, 2, 3, 4, 5], day()],
      [[6], [[0, 'P2']]], // Saturday: one plan; Sunday has no schedule (no-plan)
    ],
    p: plans,
    o: orders,
    a: { '0': pick<Tier>(['v', 'w', 'u']), '90': 'v', '180': pick<Tier>(['v', 'x']), '270': 'u' },
  };
}
const bundle = (c: DirController, extra: Partial<DirBundle> = {}): DirBundle => ({
  v: 1,
  timezone: 'Asia/Taipei',
  eps: 0,
  transitionCycles: 1,
  controllers: [c],
  nonStandardDays: ['2026-11-18'],
  calendarThrough: '2026-11-22',
  ...extra,
});

describe('DirLane equals the uncompiled model', { timeout: 60_000 }, () => {
  for (let seed = 1; seed <= 12; seed++)
    it(`random controller ${seed}`, () => {
      const r = rng(seed);
      const c = controller(r, 'C' + seed);
      const b = bundle(c, { eps: seed % 3, transitionCycles: seed % 4 });
      const heading = [2, 358, 91, 180, 272, 200][seed % 6]!;
      const move = MOVES[seed % 5]!;
      const opt = { ignoreEvidence: seed % 2 === 0 };
      const lane = new DirLane(b, c, heading, move, opt);
      // hot spots: every plan change and midnight, plus a spread of random instants over a whole week (past calendarThrough too)
      const times: number[] = [];
      for (let d = 0; d < 8; d++)
        for (const m of [0, 6 * 60, 7 * 60, 7 * 60 + 30, 10 * 60, 17 * 60, 18 * 60, 24 * 60 - 1])
          for (let ds = -5; ds <= 5; ds++) times.push(T0 + d * 86400_000 + m * 60_000 + ds * 1000 + (ds % 2) * 500);
      for (let i = 0; i < 1500; i++) times.push(T0 + Math.floor(r() * 8 * 86400_000));
      for (const t of times) {
        expect(lane.state(t), `state @${t}`).toBe(lane.slow(t));
        for (const g of [0, 3, 20]) {
          expect(lane.light(t, g), `light g${g} @${t}`).toBe(lane.slowEffective(t, g));
          for (const maxS of [150, 8]) {
            const ref = lane.slowRelease(t, g, maxS);
            expect(lane.release(t, g, maxS), `release g${g} max${maxS} @${t}`).toBe(ref);
          }
        }
      }
    });

  it('every second of a cycle, whole and fractional, in a stable window', () => {
    const c = controller(rng(99), 'X');
    const b = bundle(c, { transitionCycles: 1 });
    const lane = new DirLane(b, c, 2, 'S');
    const start = T0 + 11 * 3600_000; // Monday 11:00, plan P1
    for (let k = 0; k < 600; k++)
      for (const f of [0, 250, 999]) {
        const t = start + k * 1000 + f;
        expect(lane.state(t)).toBe(lane.slow(t));
        expect(lane.release(t, 2, 150)).toBe(lane.slowRelease(t, 2, 150));
      }
  });
});

describe('DirLane fast path', () => {
  it('answers a stable window from tables, not by calling the model', () => {
    const c = controller(rng(5), 'F');
    const lane = new DirLane(bundle(c), c, 90, 'S');
    let slow = 0;
    const real = lane.slow.bind(lane);
    lane.slow = (t: number) => (slow++, real(t));
    const t = T0 + 11 * 3600_000 + 1234; // Monday 11:00, plan P1 past its transition
    for (let k = 0; k < 500; k++) {
      lane.state(t + k * 1000);
      lane.light(t + k * 1000, 3);
      lane.release(t + k * 1000, 3, 150);
    }
    expect(slow).toBe(0);
  });
});

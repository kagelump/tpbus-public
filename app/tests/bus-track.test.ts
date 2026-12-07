import { describe, expect, it } from 'vitest';
import { planTrack, sampleTrack, thinTrack, trackAt, wirePath } from '../src/core/bus-track';
import { busAt, busPlan, pathThrough, planMs } from '../src/core/synthetic-fleet';

describe('trackAt', () => {
  // The same track and values are in native/BusOverlay/Tests (BusTrackTests.swift): the Swift port must agree with this reference.
  const golden = { t: [0, 4000, 10_000, 14_000, 20_000], s: [0, 8, 50, 58, 58], v: [0, 4, 4, 0, 0] };
  it('joins knots with cubic Hermite curves and holds outside them', () => {
    const at = 1_000_000;
    expect(trackAt(golden, at, at - 5)).toEqual({ s: 0, v: 0 });
    expect(trackAt(golden, at, at + 2000).s).toBeCloseTo(2, 9); // a quadratic speed-up from rest: 0.5 * 1 m/s² * 2² = 2
    expect(trackAt(golden, at, at + 2000).v).toBeCloseTo(2, 9);
    expect(trackAt(golden, at, at + 7000).s).toBeCloseTo(29, 9); // cruising at 4 m/s
    expect(trackAt(golden, at, at + 13_000).s).toBeCloseTo(57.5, 9); // slowing down: 1 s of braking left
    expect(trackAt(golden, at, at + 16_000)).toEqual({ s: 58, v: 0 }); // dwelling
    expect(trackAt(golden, at, at + 25_000)).toEqual({ s: 58, v: 0 }); // past the last knot: held
  });
  it('holds before a break and jumps at it', () => {
    const tr = { t: [0, 1000, 1000, 2000], s: [100, 110, 0, 10], v: [10, 10, 10, 10], brk: [2] };
    expect(trackAt(tr, 0, 500).s).toBeCloseTo(105, 9);
    expect(trackAt(tr, 0, 1000).s).toBe(0);
    expect(trackAt(tr, 0, 1500).s).toBeCloseTo(5, 9);
    const gap = { t: [0, 1000, 3000], s: [0, 10, 500], v: [10, 10, 10], brk: [2] };
    expect(trackAt(gap, 0, 2000)).toEqual({ s: 10, v: 0 });
    expect(trackAt({ t: [], s: [], v: [] }, 0, 5)).toEqual({ s: 0, v: 0 });
  });
});

describe('planTrack', () => {
  const path = pathThrough([0, 1, 2, 3, 4, 5].map(i => ({ lat: 25 + i * 0.003, lon: 121.5 + (i % 2) * 0.001 })));
  const plan = busPlan({ startS: 0, endS: path.cum.at(-1)!, stops: path.cum.slice(1, -1), cruise: 9, dwellMs: 15_000 });
  const loopMs = planMs(plan) + 15_000;
  it('reproduces the synthetic bus exactly, restarts included', () => {
    const startMs = 1_700_000_000_000,
      offsetMs = Math.round(loopMs / 3),
      fromMs = startMs + 5000,
      toMs = fromMs + 2 * loopMs,
      at = fromMs;
    const tr = planTrack(plan, { startMs, at, fromMs, toMs, loopMs, offsetMs });
    expect(tr.brk?.length).toBeGreaterThanOrEqual(2); // two restarts in two loops
    for (let t = fromMs; t <= toMs; t += 337) {
      const want = busAt(plan, (t - startMs + offsetMs) % loopMs);
      const got = trackAt(tr, at, t);
      // whole-ms knot times: at 9 m/s half a millisecond is under a centimetre; the wire rounds to centimetres
      expect(Math.abs(got.s - want.s)).toBeLessThan(0.03);
      expect(Math.abs(got.v - want.v)).toBeLessThan(0.03);
    }
  });
  it('keeps only the knots around the window', () => {
    const startMs = 0,
      tr = planTrack(plan, { startMs, at: 0, fromMs: 60_000, toMs: 120_000, loopMs });
    expect(tr.t[0]).toBeLessThanOrEqual(60_000);
    expect(tr.t[1]).toBeGreaterThan(60_000);
    expect(tr.t.at(-1)).toBeGreaterThanOrEqual(120_000);
    expect(tr.t.at(-2)).toBeLessThan(120_000);
  });
  it('a bus with nowhere to go stands still', () => {
    const still = busPlan({ startS: 40, endS: 40 });
    const tr = planTrack(still, { startMs: 0, at: 0, fromMs: 0, toMs: 10_000 });
    expect(trackAt(tr, 0, 5000)).toEqual({ s: 40, v: 0 });
  });
});

describe('sampleTrack', () => {
  it('samples until the position function gives out, then the bus holds', () => {
    const tr = sampleTrack(t => (t <= 5000 ? { s: t / 100, v: 10 } : null), { msgAt: 1000, fromMs: 1000, toMs: 60_000 })!;
    expect(tr.t).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(tr.s).toEqual([10, 20, 30, 40, 50]);
    expect(tr.brk).toBeUndefined();
    expect(trackAt(tr, 1000, 4500).s).toBeCloseTo(45, 6);
    expect(trackAt(tr, 1000, 30_000)).toEqual({ s: 50, v: 0 });
    expect(sampleTrack(() => null, { msgAt: 0, fromMs: 0, toMs: 1000 })).toBeNull();
  });
  it('marks a backwards step or a jump as a re-placement', () => {
    const s = [0, 10, 5, 15, 600, 610];
    const tr = sampleTrack(t => ({ s: s[t / 1000]!, v: 10 }), { msgAt: 0, fromMs: 0, toMs: 5000 })!;
    expect(tr.brk).toEqual([2, 4]);
  });
});

it('wirePath rounds a path for the wire', () => {
  const p = wirePath('a', { lon: [121.12345678], lat: [25.98765432], cum: [12.3456] });
  expect(p).toEqual({ id: 'a', lon: [121.123457], lat: [25.987654], cum: [12.35] });
});

describe('thinTrack', () => {
  /** Largest position difference between two tracks over [from, to] on a 10 ms grid. */
  const worst = (a: Parameters<typeof trackAt>[0], b: Parameters<typeof trackAt>[0], from: number, to: number) => {
    let m = 0;
    for (let u = from; u <= to; u += 10) m = Math.max(m, Math.abs(trackAt(a, 0, u).s - trackAt(b, 0, u).s));
    return m;
  };
  const second = (f: (i: number) => { s: number; v: number }, n: number) => {
    const t: number[] = [],
      s: number[] = [],
      v: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = f(i);
      t.push(i * 1000);
      s.push(p.s);
      v.push(p.v);
    }
    return { t, s, v };
  };

  it('keeps only the ends of a cruise and of a dwell', () => {
    const cruise = second(i => ({ s: 100 + 9 * i, v: 9 }), 31);
    expect(thinTrack(cruise)).toEqual({ t: [0, 30_000], s: [100, 370], v: [9, 9] });
    const dwell = second(() => ({ s: 50, v: 0 }), 31);
    expect(thinTrack(dwell).t).toEqual([0, 30_000]);
  });

  it('stays within the tolerance through a stop: slow down, dwell, speed up', () => {
    // 10 m/s, braking at 1.25 m/s² to a 6 s dwell, then 1 m/s² back up: a quadratic per phase, like the predictor's legs.
    const motion = (sec: number) => {
      if (sec < 8) return { s: 10 * sec, v: 10 };
      if (sec < 16) {
        const u = sec - 8;
        return { s: 80 + 10 * u - 0.625 * u * u, v: 10 - 1.25 * u };
      }
      if (sec < 22) return { s: 120, v: 0 };
      const u = sec - 22;
      return { s: 120 + 0.5 * u * u, v: u };
    };
    const full = second(motion, 31);
    const thin = thinTrack(full);
    expect(thin.t.length).toBeLessThan(12);
    expect(worst(full, thin, 0, 30_000)).toBeLessThanOrEqual(0.5);
    expect(thin.t[0]).toBe(0);
    expect(thin.t.at(-1)).toBe(30_000);
  });

  it('keeps every break and the knot before it, and re-indexes them', () => {
    const t = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000];
    const s = [0, 9, 18, 27, 500, 509, 518, 527];
    const v = [9, 9, 9, 9, 9, 9, 9, 9];
    const thin = thinTrack({ t, s, v, brk: [4] });
    expect(thin).toEqual({ t: [0, 3000, 4000, 7000], s: [0, 27, 500, 527], v: [9, 9, 9, 9], brk: [2] });
    expect(worst({ t, s, v, brk: [4] }, thin, 0, 7000)).toBeLessThan(1e-9);
  });

  it('returns short tracks unchanged', () => {
    const two = { t: [0, 1000], s: [0, 5], v: [5, 5] };
    expect(thinTrack(two)).toBe(two);
  });

  it('matches a sampled synthetic bus within the tolerance with far fewer knots', () => {
    const path = pathThrough([0, 1, 2, 3].map(i => ({ lat: 25 + i * 0.002, lon: 121.5 + (i % 2) * 0.001 })));
    const plan = busPlan({ startS: 0, endS: path.cum.at(-1)!, stops: path.cum.slice(1, -1), cruise: 9, dwellMs: 15_000 });
    const full = sampleTrack(ms => busAt(plan, ms), { msgAt: 0, fromMs: 0, toMs: 60_000, stepMs: 1000 })!;
    const thin = thinTrack(full);
    expect(thin.t.length).toBeLessThan(full.t.length / 2);
    expect(worst(full, thin, 0, 60_000)).toBeLessThanOrEqual(0.5);
  });
});

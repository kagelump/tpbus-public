import { describe, expect, it } from 'vitest';
import {
  buildOcc,
  placeLabels,
  rectOcc,
  DEFAULTS,
  type LabelIn,
  type Rect,
  type Scene,
  type Stroke,
  type Vec,
} from '../src/core/labelplace';

const band: Rect = { x0: 6, y0: 70, x1: 387, y1: 560 };
const scene = (o: Partial<Scene> = {}): Scene => ({ band, strokes: [], softDots: [], hardRects: [], hardDots: [], ...o });
const lab = (id: string, x: number, y: number, o: Partial<LabelIn> = {}): LabelIn => ({ id, w: 130, h: 30, pin: { x, y }, ...o });
const rectOf = (p: { x: number; y: number }, l: LabelIn): Rect => ({
  x0: p.x - l.w / 2,
  y0: p.y - l.h / 2,
  x1: p.x + l.w / 2,
  y1: p.y + l.h / 2,
});
const hit = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const road = (y: number, halfW = 16, w = 1): Stroke => ({
  pts: [
    { x: -20, y },
    { x: 200, y },
    { x: 420, y },
  ],
  halfW: [halfW, halfW, halfW],
  w: [w, w, w],
});
const RIGHT: Vec = { x: 1, y: 0 };

/**
 * Timing tests must not depend on how fast the machine is or how busy it is (this suite runs on laptops, CI and shared boxes alongside headless browsers). So the
 * cost of placement is measured as a RATIO to a fixed reference workload timed immediately beside it: noise that slows both cancels out, and a real algorithmic
 * slowdown raises the ratio in every round. The best (lowest) round is kept, like best-of-N for absolute time.
 */
const REF = Float64Array.from({ length: 4096 }, (_, i) => Math.sin(i * 0.37) * 100);
function refPass(): number {
  // ms for a fixed amount of mixed float work
  let acc = 0;
  const t0 = performance.now();
  for (let r = 0; r < 60; r++)
    for (let i = 1; i < REF.length; i++) {
      const dx = REF[i]! - REF[i - 1]!,
        dy = REF[i]! * 0.5;
      acc += Math.sqrt(dx * dx + dy * dy) + Math.max(0, dx - dy);
    }
  const t = performance.now() - t0;
  if (acc === 0.5) throw new Error('unreachable: keeps the loop from being optimised away');
  return t;
}
function costRatio(work: () => void, rounds = 15): { ratio: number; ms: number } {
  work();
  refPass(); // warm the JIT
  let best = { ratio: Infinity, ms: 0 };
  for (let r = 0; r < rounds; r++) {
    const a = refPass(),
      t0 = performance.now();
    for (let k = 0; k < 5; k++) work();
    const ms = (performance.now() - t0) / 5,
      ref = Math.min(a, refPass());
    if (ms / ref < best.ratio) best = { ratio: ms / ref, ms };
  }
  return best;
}

describe('label placement', () => {
  it('occupancy grid: rectOcc sees a road, and is zero off it', () => {
    const g = buildOcc(scene({ strokes: [road(300)] }), DEFAULTS.cell);
    expect(rectOcc(g, { x0: 50, y0: 290, x1: 150, y1: 310 })).toBeGreaterThan(0.9);
    expect(rectOcc(g, { x0: 50, y0: 400, x1: 150, y1: 420 })).toBe(0);
    expect(rectOcc(g, { x0: 600, y0: 0, x1: 700, y1: 30 })).toBe(0); // outside the band
  });
  it('an empty band: the label sits on its preferred side, close to its pin', () => {
    const l = lab('a', 150, 300, { prefer: RIGHT }),
      [p] = placeLabels([l], scene());
    expect(p!.x).toBeGreaterThan(l.pin.x + l.w / 2);
    expect(Math.abs(p!.y - l.pin.y)).toBeLessThan(8);
    expect(p!.feasible).toBe(true);
    expect(rectOf(p!, l).x0 - l.pin.x).toBeLessThanOrEqual(DEFAULTS.gaps[0]! + 1); // nearest ring
  });
  it('a road under the preferred side: the label moves off it', () => {
    const l = lab('a', 120, 300, { prefer: { x: 0, y: -1 } }),
      s = scene({ strokes: [road(262, 18)] }); // road sits right above the pin, on the preferred side
    const [p] = placeLabels([l], s);
    expect(rectOcc(buildOcc(s, 8), rectOf(p!, l))).toBe(0);
  });
  it('two close pins: no overlap, at least the minimum gap, no crossing leaders', () => {
    const a = lab('a', 150, 300, { prefer: RIGHT }),
      b = lab('b', 170, 322, { prefer: RIGHT }),
      [pa, pb] = placeLabels([a, b], scene());
    const ra = rectOf(pa!, a),
      rb = rectOf(pb!, b);
    expect(hit(ra, rb)).toBe(false);
    const gap = Math.hypot(Math.max(0, ra.x0 - rb.x1, rb.x0 - ra.x1), Math.max(0, ra.y0 - rb.y1, rb.y0 - ra.y1));
    expect(gap).toBeGreaterThanOrEqual(DEFAULTS.minGap - 0.5);
  });
  it('hard obstacles (compass, you-dot) are avoided; a boxed-in label is reported infeasible but stays inside the band', () => {
    const l = lab('a', 330, 100, { prefer: RIGHT });
    const compass: Rect = { x0: 330, y0: 76, x1: 386, y1: 132 },
      [p] = placeLabels([l], scene({ hardRects: [compass] }));
    expect(hit(rectOf(p!, l), compass)).toBe(false);
    expect(p!.feasible).toBe(true);
    const wall: Rect = { x0: band.x0, y0: band.y0, x1: band.x1, y1: band.y1 },
      [q] = placeLabels([l], scene({ hardRects: [wall] }));
    expect(q!.feasible).toBe(false);
    const r = rectOf(q!, l);
    expect(r.x0).toBeGreaterThanOrEqual(band.x0 - 1e-6);
    expect(r.y1).toBeLessThanOrEqual(band.y1 + 1e-6);
    const dot = { x: 200, y: 300, r: 14 },
      m = lab('m', 200, 300),
      [d] = placeLabels([m], scene({ hardDots: [dot] }));
    const rr = rectOf(d!, m);
    expect(Math.hypot(Math.max(rr.x0 - dot.x, 0, dot.x - rr.x1), Math.max(rr.y0 - dot.y, 0, dot.y - rr.y1))).toBeGreaterThanOrEqual(
      dot.r - 1,
    );
  });
  it('a pin right above the sheet edge keeps its label inside the band', () => {
    const l = lab('a', 200, band.y1 - 8, { prefer: { x: 0, y: 1 } }),
      [p] = placeLabels([l], scene());
    expect(rectOf(p!, l).y1).toBeLessThanOrEqual(band.y1 + 1e-6);
  });
  it('is deterministic and independent of input order', () => {
    const ls = [
        lab('c', 220, 330, { prefer: RIGHT }),
        lab('a', 100, 200, { prefer: RIGHT }),
        lab('b', 230, 350, { prefer: { x: -1, y: 0 } }),
      ],
      s = scene({ strokes: [road(300)] });
    const a = placeLabels(ls, s),
      b = placeLabels([...ls].reverse(), s),
      c = placeLabels(ls, s);
    expect(a).toEqual(c);
    const byId = (r: typeof a) => Object.fromEntries(r.map(p => [p.id, [p.x, p.y]]));
    expect(byId(b)).toEqual(byId(a));
  });
  it('is stable: a pan keeps identical offsets with prev set, and ±4 px obstacle jitter does not make labels hop', () => {
    const ls = [lab('a', 150, 300, { prefer: RIGHT }), lab('b', 160, 400, { prefer: RIGHT })],
      s0 = scene({ strokes: [road(340)] });
    const first = placeLabels(ls, s0),
      prev = new Map(first.map((p, i) => [p.id, { x: p.x - ls[i]!.pin.x, y: p.y - ls[i]!.pin.y }]));
    const moved = ls.map(l => ({ ...l, pin: { x: l.pin.x + 3, y: l.pin.y - 2 } })),
      again = placeLabels(moved, scene({ strokes: [road(338)] }), prev);
    again.forEach((p, i) => {
      expect(p.x - moved[i]!.pin.x).toBeCloseTo(prev.get(p.id)!.x, 5);
      expect(p.y - moved[i]!.pin.y).toBeCloseTo(prev.get(p.id)!.y, 5);
    });
    let cur = prev;
    for (let k = 0; k < 50; k++) {
      // jitter the road by ±4 px each run, feeding the output back in
      const r = placeLabels(ls, scene({ strokes: [road(340 + ((k * 7) % 9) - 4)] }), cur);
      r.forEach((p, i) => expect(Math.hypot(p.x - first[i]!.x, p.y - first[i]!.y)).toBeLessThan(1));
      cur = new Map(r.map((p, i) => [p.id, { x: p.x - ls[i]!.pin.x, y: p.y - ls[i]!.pin.y }]));
    }
  });
  it('keeps a dense three-pill layout for 100 fixed-point iterations and avoids a new GPS conflict', () => {
    const labels = [
      lab('a', 136, 217, { w: 138, h: 31, prefer: { x: 0, y: -1 } }),
      lab('b', 144, 196, { w: 99, h: 32, prefer: RIGHT }),
      lab('c', 160, 198, { w: 106, h: 30, prefer: { x: -1, y: 0 } }),
    ];
    const ends = [
      { x: 53, y: 223 },
      { x: 230, y: 200 },
      { x: 52, y: 206 },
    ];
    const strokes = labels.map((l, i) => ({ pts: [l.pin, ends[i]!], halfW: [14, 6], w: [0.8, 0.25] }));
    const dot = { x: 214, y: 163, r: 14 };
    const s = scene({
      band: { ...band, y1: 420 },
      strokes,
      softDots: labels.map(l => ({ ...l.pin, r: 8 })),
      hardRects: [{ x0: 332, y0: 80, x1: 375, y1: 137 }],
      hardDots: [dot],
    });
    const offsets = (placed: ReturnType<typeof placeLabels>) =>
      new Map(placed.map((p, i) => [p.id, { x: p.x - labels[i]!.pin.x, y: p.y - labels[i]!.pin.y }]));
    const positions = (placed: ReturnType<typeof placeLabels>) => placed.map(({ x, y }) => ({ x, y }));
    const first = placeLabels(labels, s);
    expect(first.every(p => p.feasible)).toBe(true);
    let placed = first;
    for (let i = 0; i < 100; i++) {
      placed = placeLabels(labels, s, offsets(placed));
      expect(placed).toEqual(first);
    }
    for (const delta of [-5, -2, 2, 5]) {
      const s1 = { ...s, hardDots: [{ ...dot, x: dot.x + delta }] };
      placed = placeLabels(labels, s1, offsets(placed));
      expect(positions(placed)).toEqual(positions(first));
    }
    const conflict = { ...s, hardDots: [{ ...first[1]!, r: 14 }] };
    const moved = placeLabels(labels, conflict, offsets(placed));
    expect(moved.every(p => p.feasible)).toBe(true);
    expect(positions(moved)[1]).not.toEqual(positions(first)[1]);
    expect(positions(moved)[0]).toEqual(positions(first)[0]);
    expect(positions(moved)[2]).toEqual(positions(first)[2]);
    expect(placeLabels(labels, conflict, offsets(moved))).toEqual(moved);
  });

  it('prefers a lightly occupied spot on its own side to a clean spot across the road', () => {
    const l = lab('a', 120, 300, { prefer: RIGHT }),
      s = scene({ strokes: [road(300, 9, 0.25)] }); // faint, thin road through the pin
    const [p] = placeLabels([l], s);
    expect(p!.x).toBeGreaterThan(l.pin.x); // stays on the kerb side
  });
  it('property: 300 random scenes keep every label in the band with no hard overlap when feasible', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let t = 0; t < 300; t++) {
      const n = 1 + Math.floor(rnd() * 5),
        ls = Array.from({ length: n }, (_, i) =>
          lab(`l${i}`, 40 + rnd() * 310, 90 + rnd() * 450, { w: 80 + rnd() * 90, prefer: rnd() < 0.7 ? RIGHT : undefined }),
        );
      const hardRects: Rect[] = rnd() < 0.5 ? [{ x0: 330, y0: 76, x1: 386, y1: 132 }] : [],
        hardDots = rnd() < 0.5 ? [{ x: 60 + rnd() * 260, y: 120 + rnd() * 400, r: 14 }] : [];
      const out = placeLabels(ls, scene({ strokes: rnd() < 0.7 ? [road(150 + rnd() * 350)] : [], hardRects, hardDots }));
      out.forEach((p, i) => {
        const r = rectOf(p, ls[i]!);
        expect(r.x0).toBeGreaterThanOrEqual(band.x0 - 1e-6);
        expect(r.x1).toBeLessThanOrEqual(band.x1 + 1e-6);
        expect(r.y0).toBeGreaterThanOrEqual(band.y0 - 1e-6);
        expect(r.y1).toBeLessThanOrEqual(band.y1 + 1e-6);
        if (p.feasible) for (const h of hardRects) expect(hit(r, h)).toBe(false);
      });
    }
  });
  it('is cheap: 8 labels, 40 strokes of 10 vertices, well under a frame', () => {
    const strokes: Stroke[] = Array.from({ length: 40 }, (_, i) => ({
      pts: Array.from({ length: 10 }, (_, k) => ({ x: 20 + k * 38, y: 100 + ((i * 37 + k * 11) % 440) })),
      halfW: new Array(10).fill(10),
      w: new Array(10).fill(0.8),
    }));
    const ls = Array.from({ length: 8 }, (_, i) => lab(`l${i}`, 50 + i * 40, 150 + (i % 4) * 90, { prefer: RIGHT })),
      s = scene({ strokes });
    // Measured 2.4-3.8x the reference workload (4.5-8 ms here, 2.6-3.3 ms on the author's laptop) on a loaded shared machine; fail at ~2.7x that, as the old 8 ms limit did.
    const { ratio, ms } = costRatio(() => placeLabels(ls, s));
    expect(ratio).toBeLessThan(8);
    expect(ms).toBeLessThan(50); // and a loose absolute backstop against something catastrophic
  });
});

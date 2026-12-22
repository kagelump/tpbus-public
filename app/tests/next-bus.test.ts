import { describe, expect, it } from 'vitest';
import { pickNextBus, type NextBusEvidence } from '../src/core/prediction/next-bus';
import { nextBusText } from '../src/core/next-bus';
import type { NextBusOpts } from '../src/core/prediction/contract';
import { Frame } from '../src/core/geometry/frame';
import { RouteShape } from '../src/core/geometry/route-shape';
import type { PatternKey, Prediction } from '../src/core/prediction/types';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

// Synthetic: route R1 runs north along x = 0 with stops every 500 m (y = 0..2000), then turns round 100 m east and runs back south.
const F = new Frame(25, 121.5);
const at = (x: number, y: number) => ({ lat: F.lat(y), lon: F.lon(x) });
const YS = [0, 500, 1000, 1500, 2000];
const loc = (id: string, x: number, y: number): StopLocation => ({ id, name: id, address: '', bearing: '', ...at(x, y) });
const locations: Record<string, StopLocation> = {};
const visits = (dir: 0 | 1, x: number, ys: number[], seq0: number): RouteVisit[] =>
  ys.map((y, i) => {
    const id = `L${dir}${i}`;
    locations[id] = loc(id, x, y);
    return { routeId: 'tpe:R1', stopId: `S${dir}${i}`, direction: dir, seq: seq0 + i, locationId: id, name: id };
  });
const seq0 = visits(0, 0, YS, 1),
  seq1 = visits(1, 100, [...YS].reverse(), 6); // seq 6 follows 5: one continuous trip split at the turnaround
const index = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: { 'tpe:R1': { id: 'tpe:R1', name: 'R1', departure: '', destination: '', operator: '' } },
  routeIdByPath: { 'tpe:P1': 'tpe:R1', 'tpe:P9': 'tpe:R9' },
  visitsByLocation: {},
  stats: { visits: 10, droppedVisits: 0, syntheticLocations: 0 },
  sequences: { 'tpe:R1:0': seq0, 'tpe:R1:1': seq1 },
} as unknown as StaticIndex;
const shapes: Record<string, RouteShape> = {
  'tpe:R1:0': new RouteShape(
    'tpe:R1:0',
    YS.map(y => at(0, y)),
    [0, 1, 2, 3, 4],
  ),
  'tpe:R1:1': new RouteShape(
    'tpe:R1:1',
    [...YS].reverse().map(y => at(100, y)),
    [0, 1, 2, 3, 4],
  ),
};

const NOW = 1_700_000_000_000;
interface Bus {
  vehicle: string;
  pattern: PatternKey;
  s: number | null;
  x?: number;
  y?: number;
  pathId?: string;
}
function evidence(buses: Bus[]): NextBusEvidence {
  const pos = (b: Bus) => {
    if (b.s === null) return at(b.x!, b.y!);
    const sh = shapes[b.pattern]!,
      p = sh.pointAt(b.s); // metres in the shape's own frame
    return { lat: sh.frame.lat(p.y), lon: sh.frame.lon(p.x) };
  };
  return {
    index,
    shapeFor: p => shapes[p] ?? null,
    sourceNow: () => NOW,
    routeBuses: p =>
      buses
        .filter(b => b.pattern === p)
        .map(b => ({ vehicle: b.vehicle, pathId: b.pathId ?? 'tpe:P1', pattern: p, s: b.s, ...pos(b) }) as unknown as Prediction),
    reports: v => {
      const b = buses.find(x => x.vehicle === v);
      return b
        ? {
            newest: { t: NOW, ...pos(b), azDeg: null, speedMps: null },
            pattern: b.pattern,
            lastMatch: b.s !== null ? { t: NOW, s: b.s } : undefined,
          }
        : undefined;
    },
  };
}
const eta = (etaSeconds: number, ageS = 0) => ({ etaSeconds, sourceUpdatedAt: NOW - ageS * 1000 });

describe('pickNextBus (the shared next-bus policy)', () => {
  it('picks the nearest bus yet to reach the stop, with its stops away', () => {
    const r = pickNextBus(
      evidence([
        { vehicle: 'far', pattern: 'tpe:R1:0', s: 100 },
        { vehicle: 'near', pattern: 'tpe:R1:0', s: 1100 },
      ]),
      'tpe:R1:0',
      4,
      eta(120),
    );
    expect(r.next).toMatchObject({ vehicle: 'near', reason: 'approaching', stopsAway: 2 });
    expect(r.next!.distanceM).toBeCloseTo(900, 6);
    expect(r.candidates.map(c => c.vehicle)).toEqual(['far', 'near']);
  });

  it('only vetoes: no current estimate holds the pick (no-eta), a stale one too', () => {
    const ev = evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 1100 }]);
    expect(pickNextBus(ev, 'tpe:R1:0', 4, null)).toMatchObject({ next: null, held: 'no-eta' });
    expect(pickNextBus(ev, 'tpe:R1:0', 4, eta(60, 181))).toMatchObject({ next: null, held: 'no-eta' });
  });

  it('holds a bus too far away to make the estimate (too-far-for-eta)', () => {
    // 2000 m out; an estimate of 0 s allows 400 + 60 * 14 = 1240 m
    const r = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 0 }]), 'tpe:R1:0', 4, eta(0));
    expect(r).toMatchObject({ next: null, held: 'too-far-for-eta' });
  });

  it('counts a bus just past the stop as at it, unless the estimate is well out (then it means a later bus)', () => {
    const ev = evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 1020 }]);
    expect(pickNextBus(ev, 'tpe:R1:0', 2, eta(10)).next).toMatchObject({ vehicle: 'a', stopsAway: 0, distanceM: 0 });
    const later = pickNextBus(ev, 'tpe:R1:0', 2, eta(300));
    expect(later).toMatchObject({ next: null, held: 'none-approaching' });
    expect(later.candidates[0]!.reason).toBe('passed');
  });

  it('leaves out a bus of another route on a shared branch id', () => {
    const r = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 1100, pathId: 'tpe:P9' }]), 'tpe:R1:0', 4, eta(60));
    expect(r.candidates[0]!.reason).toBe('unrelated');
    expect(r.next).toBeNull();
  });

  it('a bus reported leaving takes itself out, and the pick holds while the estimate may still mean it (eta-before-departure)', () => {
    const ev = evidence([
      { vehicle: 'tpe:left', pattern: 'tpe:R1:0', s: 990 },
      { vehicle: 'tpe:next', pattern: 'tpe:R1:0', s: 200 },
    ]);
    const reportedPast: NextBusOpts['reportedPast'] = v => (v === 'tpe:left' ? { kind: 'left', at: NOW - 5_000 } : null);
    const held = pickNextBus(ev, 'tpe:R1:0', 2, eta(20, 30), undefined, { reportedPast });
    expect(held).toMatchObject({ next: null, held: 'eta-before-departure' });
    const moved = pickNextBus(ev, 'tpe:R1:0', 2, eta(200, 0), undefined, { reportedPast });
    expect(moved.next).toMatchObject({ vehicle: 'tpe:next' });
  });

  it('with none on this direction, a bus at the end of the earlier leg of the same trip carries on into it', () => {
    // the northbound leg (seq 1-5) carries on into the southbound one (seq 6-10)
    const r = pickNextBus(evidence([{ vehicle: 'b', pattern: 'tpe:R1:0', s: 1950 }]), 'tpe:R1:1', 1, eta(240));
    expect(r.next).toMatchObject({ vehicle: 'b', reason: 'previous-leg', stopsAway: 2 });
    // in the turnaround: straight from its report to the southbound first stop (~112 m), then 500 m on to the stop
    expect(r.next!.distanceM).toBeCloseTo(500 + Math.hypot(100, 50), 0);
  });

  it('answers none-approaching for a stop it cannot place', () => {
    expect(pickNextBus(evidence([]), 'tpe:R1:0', 9, eta(60))).toEqual({ next: null, held: 'none-approaching', candidates: [] });
    expect(pickNextBus(evidence([]), 'tpe:R2:0', 0, eta(60))).toEqual({ next: null, held: 'none-approaching', candidates: [] });
  });

  it('places a bus where it is drawn, when the caller draws it', () => {
    const drawn: NextBusOpts['drawn'] = () => ({ ...at(0, 1100), s: 1100 });
    const r = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 100 }]), 'tpe:R1:0', 4, eta(120), undefined, { drawn });
    expect(r.next!.distanceM).toBeCloseTo(900, 6);
  });

  it('judges an unmatched bus by its newest report against the route: near it counts, far off it is off route', () => {
    const near = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: null, x: 20, y: 800 }]), 'tpe:R1:0', 4, eta(120));
    expect(near.next).toMatchObject({ vehicle: 'a', reason: 'approaching' });
    expect(near.next!.distanceM).toBeCloseTo(1200, 0);
    const far = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: null, x: 500, y: 800 }]), 'tpe:R1:0', 4, eta(120));
    expect(far).toMatchObject({ next: null, held: 'none-approaching' });
    expect(far.candidates[0]!.reason).toBe('off-route');
  });

  it('a bus already on this direction but in the turnaround (off both legs, near the first stop) is on its way', () => {
    const r = pickNextBus(evidence([{ vehicle: 'a', pattern: 'tpe:R1:1', s: null, x: 100, y: 2200 }]), 'tpe:R1:1', 1, eta(240));
    expect(r.next).toMatchObject({ vehicle: 'a', reason: 'previous-leg', stopsAway: 2 });
    expect(r.next!.distanceM).toBeCloseTo(700, 0);
  });

  it('on a route with half-route branches, an earlier-leg bus far from its end may turn back short (may-short-turn)', () => {
    const route = index.routes['tpe:R1']! as { variants?: unknown[] };
    route.variants = [{}, {}];
    try {
      const r = pickNextBus(evidence([{ vehicle: 'b', pattern: 'tpe:R1:0', s: 500 }]), 'tpe:R1:1', 1, eta(240));
      expect(r.next).toBeNull();
      expect(r.candidates[0]!.reason).toBe('may-short-turn');
    } finally {
      delete route.variants;
    }
  });

  it("carries an approaching bus's newest report when that report is matched to this direction, never a guess (#290)", () => {
    const ev = evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: 1900 }]);
    const r = pickNextBus(ev, 'tpe:R1:0', 4, null);
    expect(r.candidates[0]).toMatchObject({ reason: 'approaching', report: { t: NOW } });
    expect(r.candidates[0]!.report!.toStopM).toBeCloseTo(100, 6);
    // Drawn elsewhere: the report still says where the bus reported, not where it is drawn.
    const drawn: NextBusOpts['drawn'] = () => ({ ...at(0, 1990), s: 1990 });
    expect(pickNextBus(ev, 'tpe:R1:0', 4, null, undefined, { drawn }).candidates[0]!.report!.toStopM).toBeCloseTo(100, 6);
    // A newer report not matched to the route (it may have left it): no report.
    const newer: NextBusEvidence = {
      ...ev,
      reports: v => {
        const x = ev.reports(v)!;
        return { ...x, newest: { ...x.newest, t: NOW + 20_000 } };
      },
    };
    expect(pickNextBus(newer, 'tpe:R1:0', 4, null).candidates[0]!.report).toBeUndefined();
    // A bus on the earlier leg of the trip is not before this stop on this direction.
    const leg = pickNextBus(evidence([{ vehicle: 'b', pattern: 'tpe:R1:0', s: 1950 }]), 'tpe:R1:1', 1, eta(240));
    expect(leg.next!.report).toBeUndefined();
  });

  it('a predictor with no report of a listed bus does not throw: the bus is judged off route', () => {
    const ev = { ...evidence([{ vehicle: 'a', pattern: 'tpe:R1:0', s: null, x: 0, y: 800 }]), reports: () => undefined };
    expect(pickNextBus(ev, 'tpe:R1:0', 4, eta(120)).candidates[0]!.reason).toBe('off-route');
  });
});

describe('nextBusText (core/next-bus)', () => {
  it('says how far off the bus is, in both languages', () => {
    expect(nextBusText({ stopsAway: 3, distanceM: 1234 }, 'en')).toBe('3 stops · 1.2 km');
    expect(nextBusText({ stopsAway: 1, distanceM: 84 }, 'zh-Hant')).toBe('1 站 · 80 m');
    expect(nextBusText({ stopsAway: 0, distanceM: 5 }, 'en')).toBe('At the stop');
  });
  it('adds low-floor only when the bus reports it; an ordinary or unreported bus adds nothing', () => {
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: true }, 'en')).toBe('3 stops · 1.2 km · Low-floor');
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: true }, 'zh-Hant')).toBe('3 站 · 1.2 km · 低地板');
    expect(nextBusText({ stopsAway: 0, distanceM: 5, lowFloor: true }, 'en')).toBe('At the stop · Low-floor');
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: false }, 'en')).toBe('3 stops · 1.2 km');
  });

  it('puts a crowding report after the distance and before the equipment', () => {
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: true }, 'en', 'Crowded (reported ~1 min ago)')).toBe(
      '3 stops · 1.2 km · Crowded (reported ~1 min ago) · Low-floor',
    );
    expect(nextBusText({ stopsAway: 0, distanceM: 5, liftRamp: true }, 'zh-Hant', '舒適（1 分鐘內回報）')).toBe(
      '進站中 · 舒適（1 分鐘內回報） · 斜坡或升降設備',
    );
    expect(nextBusText({ stopsAway: 3, distanceM: 1234 }, 'en', '')).toBe('3 stops · 1.2 km');
  });

  it('adds ramp or lift only when the registry lists a lift or ramp, after low-floor', () => {
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: true, liftRamp: true }, 'en')).toBe(
      '3 stops · 1.2 km · Low-floor · Ramp or lift',
    );
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: true, liftRamp: true }, 'zh-Hant')).toBe(
      '3 站 · 1.2 km · 低地板 · 斜坡或升降設備',
    );
    expect(nextBusText({ stopsAway: 0, distanceM: 5, liftRamp: true }, 'en')).toBe('At the stop · Ramp or lift');
    expect(nextBusText({ stopsAway: 3, distanceM: 1234, lowFloor: false }, 'zh-Hant')).toBe('3 站 · 1.2 km');
  });
});

describe('points the bus only drives past', () => {
  const named = (seq: RouteVisit[], at: number[]) => seq.map((v, i) => (at.includes(i) ? { ...v, name: '國道3號42Km(虛擬站不停靠)' } : v));
  const eta = { etaSeconds: 200, sourceUpdatedAt: NOW } as Parameters<typeof pickNextBus>[3];
  const away = (sequences: StaticIndex['sequences'], bus: Bus, pattern: PatternKey, occurrence: number) =>
    pickNextBus({ ...evidence([bus]), index: { ...index, sequences } }, pattern, occurrence, eta).next?.stopsAway;
  it('are not counted in the stops left, on this leg or from the earlier one', () => {
    const out: Bus = { vehicle: 'tpe:A', pattern: 'tpe:R1:0', s: 600 }; // past stop 1, bound for stop 4
    expect(away(index.sequences, out, 'tpe:R1:0', 4)).toBe(3);
    expect(away({ ...index.sequences, 'tpe:R1:0': named(seq0, [2, 3]) }, out, 'tpe:R1:0', 4)).toBe(1);
    const earlier: Bus = { ...out, s: 1600 }; // past stop 3 of the earlier leg, then stops 0 to 2 of this one
    expect(away(index.sequences, earlier, 'tpe:R1:1', 2)).toBe(4);
    expect(away({ ...index.sequences, 'tpe:R1:1': named(seq1, [1]) }, earlier, 'tpe:R1:1', 2)).toBe(3);
  });
});

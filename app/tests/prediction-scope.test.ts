// core/prediction/scope.ts: a silent bus's hide limit, and the shared View (core/prediction/view.ts) hiding a bus once it is silent past it,
// except the ridden (pinned) one. Product north star, "Single silent bus"; renderer contract §7.
import { describe, expect, it } from 'vitest';
import { NO_GEO } from '../src/core/prediction/contract';
import { createPredictor, type ReferencePredictor } from '../src/core/prediction/reference';
import { HIDE, hideLimitS, silentPastLimit } from '../src/core/prediction/scope';
import { VIEW } from '../src/core/prediction/view';
import type { Batch, BusFix } from '../src/core/prediction/types';
import { at, syntheticIndex, TestClock } from './contracts/prediction-conformance';

const T0 = Date.parse('2026-12-01T02:00:00Z');
const S = 1000;
const times = (...offsetsS: number[]) => offsetsS.map(o => ({ t: T0 + o * S }));

describe('hideLimitS', () => {
  it('no gap history: 90 s', () => {
    expect(hideLimitS([])).toBe(90);
    expect(hideLimitS(times(0))).toBe(90);
  });
  it('a fast reporter: 1.5 × its gaps is under 90 s, so 90 s', () => {
    expect(hideLimitS(times(0, 15, 30, 45, 60))).toBe(90);
    expect(hideLimitS(times(0, 20, 60))).toBe(90); // 1.5 × 40 s
  });
  it('a 90 s cadence: 135 s, so the bus stays between two reports', () => {
    expect(hideLimitS(times(0, 90, 180, 270))).toBe(135);
    expect(hideLimitS(times(0, 90))).toBe(135);
  });
  it('a slow reporter: capped at 150 s', () => {
    expect(hideLimitS(times(0, 120, 240))).toBe(HIDE.maxS);
    expect(hideLimitS(times(0, 300))).toBe(150);
  });
  it('the longest of the last 3 gaps only; the silence since the newest report is not a gap', () => {
    expect(hideLimitS(times(0, 200, 215, 230, 245))).toBe(90); // the 200 s gap is 4 back
    expect(hideLimitS(times(0, 15, 115, 130, 145))).toBe(150); // 100 s is among the last 3
    expect(hideLimitS(times(0, 15, 105, 120))).toBe(135);
  });
  it('silentPastLimit: strictly past the limit, from the newest report', () => {
    const f = times(0, 90, 180);
    expect(silentPastLimit(f, T0 + 180 * S, T0 + (180 + 135) * S)).toBe(false);
    expect(silentPastLimit(f, T0 + 180 * S, T0 + (180 + 135) * S + 1)).toBe(true);
  });
});

const fix = (t: number, y: number): BusFix => ({
  vehicle: 'tpe:A',
  source: 'tpe',
  routeId: 'tpe:R1',
  pathId: 'tpe:PR1',
  dir: 0,
  ...at(0, y),
  speedMps: null,
  azDeg: null,
  t,
  status: 'normal',
});
const batch = (fixes: BusFix[], t: number): Batch => ({ source: 'tpe', publishedAt: t, receivedAt: t, fixes, dropped: {} });

/** A route view of the reference predictor, live (no playback delay), fed reports at these offsets (seconds from T0). */
function routeView(reportsS: number[]) {
  const clock = new TestClock(T0);
  const pr = createPredictor({ simEnabled: false, log: () => {}, geo: NO_GEO }).create({
    clock,
    index: syntheticIndex(),
  }) as ReferencePredictor;
  const report = (o: number) => {
    clock.t = T0 + o * S;
    pr.ingest(batch([fix(clock.t, 200 + o)], clock.t));
  };
  for (const o of reportsS) report(o);
  const view = pr.view({ scope: { kind: 'route', routeId: 'tpe:R1' }, delay: 0 });
  /** The bus as drawn at `o` seconds from T0, stepping the view every 100 ms from where it last was. */
  let last = clock.t;
  const drawnAt = (o: number) => {
    const to = T0 + o * S;
    let out = view.frame(last);
    for (let t = last + 100; t <= to; t += 100) out = view.frame(t);
    last = to;
    return out.find(b => b.vehicle === 'tpe:A') ?? null;
  };
  return { view, report, drawnAt };
}

describe('the View hides a silent bus at its hide limit', () => {
  it('a bus with a 90 s cadence stays until 135 s of silence, with its limit on the drawn bus, then is hidden within 250 ms', () => {
    const { drawnAt } = routeView([0, 90, 180]);
    const b = drawnAt(180 + 134.9)!;
    expect(b).toMatchObject({ hideAfterS: 135, fade: 1 });
    expect(b.liveAgeS).toBeCloseTo(134.9, 6);
    const leaving = drawnAt(180 + 135.1);
    expect(leaving?.fade ?? 0).toBeLessThan(1); // fading out where it was, at VIEW.hideFadeMs
    expect(drawnAt(180 + 135.1 + VIEW.hideFadeMs / 1000)).toBeNull();
    expect(VIEW.hideFadeMs).toBeLessThanOrEqual(250);
  });

  it('a bus with no gap history is hidden after 90 s', () => {
    const { drawnAt } = routeView([0]);
    expect(drawnAt(89.9)?.hideAfterS).toBe(90);
    expect(drawnAt(90.5)).toBeNull();
  });

  it('a hidden bus that reports again fades back in within 250 ms', () => {
    const { drawnAt, report } = routeView([0, 20]);
    expect(drawnAt(111)).toBeNull();
    expect(drawnAt(199.9)).toBeNull();
    report(200);
    const back = drawnAt(200);
    expect(back?.fade ?? 1).toBeLessThan(1);
    expect(drawnAt(200 + VIEW.hideFadeMs / 1000)?.fade).toBe(1);
  });

  it('the ridden (pinned) bus is never hidden, however long it is silent', () => {
    const { view, drawnAt } = routeView([0, 90, 180]);
    view.pin('tpe:A');
    expect(drawnAt(180 + 136)).toMatchObject({ vehicle: 'tpe:A', fade: 1, hideAfterS: 135 });
    expect(drawnAt(180 + 400)).toMatchObject({ vehicle: 'tpe:A', fade: 1 });
    view.pin(null); // the ride ended: hidden as any other silent bus
    expect(drawnAt(180 + 401)).toBeNull();
  });
});

describe('each bus is judged on its own source clock', () => {
  it('a bus on a feed whose clock runs 40 s behind is not hidden 40 s early', () => {
    const clock = new TestClock(T0);
    const pr = createPredictor({ simEnabled: false, log: () => {}, geo: NO_GEO }).create({
      clock,
      index: syntheticIndex(),
    }) as ReferencePredictor;
    // The Taipei clock (the playback reference) matches the device; New Taipei's runs 40 s behind it.
    pr.ingest(batch([fix(T0, 200)], T0));
    const lag = 40 * S;
    pr.ingest({
      source: 'ntpc',
      publishedAt: T0 - lag,
      receivedAt: T0,
      fixes: [{ ...fix(T0 - lag, 600), vehicle: 'ntpc:B', source: 'ntpc' }],
      dropped: {},
    });
    expect(pr.sourceAtDevice(T0, 'ntpc')).toBe(T0 - lag);
    const view = pr.view({ scope: { kind: 'route', routeId: 'tpe:R1' }, delay: 0 });
    const drawn = (o: number) => view.frame(T0 + o * S).find(b => b.vehicle === 'ntpc:B');
    // 60 s on: 60 s old on its own clock (100 s on the Taipei clock, which would be past its 90 s limit).
    const b = drawn(60)!;
    expect(b.liveAgeS).toBeCloseTo(60, 6);
    expect(b.hideAfterS).toBe(90);
    expect(drawn(89)).toBeDefined();
    drawn(90.5);
    expect(drawn(91)).toBeUndefined();
  });
});

describe('the pinned bus stays in every kind of scope', () => {
  it('a box view whose cap leaves it out, and a stop view it is not approaching, still draw the pinned bus', () => {
    const clock = new TestClock(T0);
    const pr = createPredictor({ simEnabled: false, log: () => {}, geo: NO_GEO }).create({
      clock,
      index: syntheticIndex(),
    }) as ReferencePredictor;
    pr.ingest(batch([fix(T0, 200)], T0));
    const world = { south: -90, west: -180, north: 90, east: 180 };
    const box = pr.view({ scope: { kind: 'bbox', bounds: () => world, limit: () => ({ max: 0, lat: 0, lon: 0 }) }, delay: 0 });
    const stop = pr.view({ scope: { kind: 'stop', locationIds: ['nowhere'] }, delay: 0 });
    for (const view of [box, stop]) {
      expect(view.frame(T0).map(b => b.vehicle)).toEqual([]);
      view.pin('tpe:A');
      expect(view.frame(T0 + 100).map(b => b.vehicle)).toEqual(['tpe:A']);
    }
  });
});

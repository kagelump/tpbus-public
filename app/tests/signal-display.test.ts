import { describe, it, expect } from 'vitest';
import {
  liveFeatures,
  staticFeatures,
  liveSet,
  isVerified,
  signalMode,
  metresToPx,
  ARM_M,
  LATERAL_M,
  siteName,
} from '../src/core/signals/display';
import { evaluate, type SignalIntersection, type SignalStateBundle } from '../src/core/signals/state';

const plan = {
  days: 'all' as const,
  fromMinute: 0,
  toMinute: 1440,
  cycleSeconds: 100,
  cycleEpochUtcSeconds: 0,
  phaseA: { start: 0, duration: 50 },
  phaseB: { start: 50, duration: 50 },
  clearances: [3, 3] as [number, number],
  boundaryUncertaintySeconds: 2,
};
const gps = (over: Partial<SignalIntersection> = {}): SignalIntersection => ({
  id: 'g',
  lat: 25,
  lon: 121.5,
  axisDeg: 0,
  quality: 'experimental',
  plans: [plan],
  ...over,
});
const official = (axes: { A: boolean; B: boolean }, over: Partial<SignalIntersection> = {}): SignalIntersection => ({
  id: 'o',
  lat: 25,
  lon: 121.5,
  axisDeg: 90,
  quality: 'official',
  plans: [],
  controller: { deviceId: 'S1', match: 'high' },
  official: {
    deviceId: 'S1',
    schedule: [{ days: [1, 2, 3, 4, 5, 6, 7], segs: [[0, '1']] }],
    plans: {
      '1': {
        c: 100,
        o: 0,
        a: [
          [0, 1],
          [50, 0],
        ],
        b: [
          [0, 0],
          [50, 1],
        ],
      },
    },
    eps: 0,
    u: 1,
    anchor: 'individual',
    transitionCycles: 1,
    conf: { axes, heldout: { '0': { compatSupported: 0.95, coverage: 0.9 }, '1': { compatSupported: 0.8, coverage: 0.9 } } },
  },
  ...over,
});
const bundle = (its: SignalIntersection[], extra: Partial<SignalStateBundle> = {}): SignalStateBundle => ({
  v: 3,
  timezone: 'Asia/Taipei',
  intersections: its,
  ...extra,
});

describe('signal display data', () => {
  it('a verified intersection gets one junction pin and four heads, one per approach, each out on its own arm', () => {
    const it = gps(),
      f = liveFeatures(it, evaluate(it, 30_000, 0)),
      heads = f.filter(x => x.k === 'a');
    expect(f.filter(x => x.k === 'j')).toHaveLength(1);
    expect(heads.map(x => x.icon)).toEqual(['sig-g-m', 'sig-g-m', 'sig-r-m', 'sig-r-m']);
    expect(heads[0]!.lat).toBeGreaterThan(it.lat);
    expect(heads[1]!.lat).toBeLessThan(it.lat);
    expect(heads[2]!.lon).toBeGreaterThan(it.lon);
    expect(heads[3]!.lon).toBeLessThan(it.lon);
    const m = 111_320,
      d = (h: (typeof heads)[0]) => Math.hypot((h.lat - it.lat) * m, (h.lon - it.lon) * m * Math.cos((it.lat * Math.PI) / 180));
    for (const h of heads) expect(d(h)).toBeCloseTo(Math.hypot(ARM_M, LATERAL_M), 0);
    expect(heads[0]!.hd).toBe(180); // the north arm's traffic heads south
    expect(heads[0]!.lon).toBeLessThan(it.lon); // right of southbound traffic is west
  });
  it('an unverified axis of a verified intersection is an unlit plan-tier head; colour comes only from resolved axes', () => {
    const it = official({ A: true, B: false }),
      f = liveFeatures(it, { modelled: true, axisA: 'green', axisB: 'red' });
    expect(f.filter(x => x.k === 'a').map(x => x.icon)).toEqual(['sig-g-h', 'sig-g-h', 'sig-u-p', 'sig-u-p']);
  });
  it('plan-only and no-data intersections and sites are unlit pins, never a colour', () => {
    const b = bundle(
      [official({ A: false, B: false }), gps({ id: 'v' }), { ...gps({ id: 'n', quality: 'unsupported', plans: [] }), controller: null }],
      {
        sites: [
          ['S9', 25.05, 121.52, '甲 × 乙'],
          [['S7', 'S8'], 25.06, 121.53],
        ],
      },
    );
    const f = staticFeatures(b);
    expect(f.map(x => x.id)).toEqual(['o', 'n', 'site:0', 'site:1']);
    expect(f.map(x => x.icon)).toEqual(['sig-j-p', 'sig-none', 'sig-j-p', 'sig-j-p']);
    for (const x of f) expect(x.icon).not.toMatch(/^sig-[gr]-/);
    expect(f[3]!.dev).toEqual(['S7', 'S8']);
    expect(siteName(b, 'site:0')).toBe('甲 × 乙');
    expect(siteName(b, 'site:1')).toBeUndefined();
  });
  it('verified detection and the live set', () => {
    expect(isVerified(gps())).toBe(true);
    expect(isVerified(official({ A: false, B: false }))).toBe(false);
    expect(isVerified(official({ A: false, B: true }))).toBe(true);
    const b = bundle([gps(), official({ A: false, B: false })]),
      s = liveSet(b, 30_000, 0, undefined);
    expect(s.features).toHaveLength(5);
    expect(s.sig).toContain('sig-g-m');
    expect(s.next).not.toBeNull();
  });
  it('keeps timed legacy approaches while dropping unlit sites and unknown approaches in the route view', () => {
    const b = bundle([gps(), official({ A: false, B: false })]);
    const { features } = liveSet(b, 30_000, 0, undefined, undefined, true);
    expect(features).toHaveLength(4);
    expect(features.every(f => f.k === 'a' && /^sig-[gr]-/.test(f.icon))).toBe(true);
  });
  it('approach mode: thresholds by pitch, hysteresis, no flapping', () => {
    const enter = (pitch: number) => {
      for (let z = 14; z < 22; z += 0.01) if (signalMode(z, pitch, false)) return z;
      return 99;
    };
    expect(enter(0)).toBeCloseTo(17.25, 1);
    expect(enter(60)).toBeCloseTo(18.25, 1);
    expect(enter(45)).toBeGreaterThan(17.5);
    expect(enter(45)).toBeLessThan(18);
    expect(signalMode(17.0, 0, true)).toBe(true);
    expect(signalMode(16.9, 0, true)).toBe(false); // exit threshold is lower than the enter threshold
    expect(signalMode(17.0, 0, false)).toBe(false);
    expect(metresToPx(18, 17)).toBeGreaterThan(30);
    expect(LATERAL_M).toBeLessThan(ARM_M);
  });
});

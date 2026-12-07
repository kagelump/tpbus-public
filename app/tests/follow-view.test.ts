import { describe, it, expect } from 'vitest';
import {
  applyFollow,
  followMode,
  FOLLOW_RECOVER_MS,
  gestureEnd,
  gestureVerdict,
  holdFlight,
  legCut,
  lookEnd,
  nativeLegCut,
  pauseFollow,
  resumeFollow,
  returnToBus,
  type FollowViewState,
} from '../src/core/follow/follow-view';
import { RIDE, rideZoomOffset } from '../src/core/ride';
import type { Camera } from '../src/core/scene';
import type { SmartLeg } from '../src/core/smart-follow';

// The pre-2.3 main.ts transitions, as they mutated `ride`: the reducer must leave a ride exactly as they did.
const cam = (zoom: number, lon = 121.5, pitch = 50): Camera => ({ center: [lon, 25.05], zoom, bearing: 10, pitch });
const leg = { from: 0, at: 10, end: 400, occurrence: null } as unknown as SmartLeg;
function ride(over: Partial<FollowViewState> = {}): FollowViewState {
  return {
    flight: { at: 1000, from: cam(15), fromTop: 80, ms: RIDE.flightMs },
    touched: true,
    lookUntil: 0,
    applied: cam(17.5),
    paused: false,
    zoomOffset: 0.4,
    smart: { reframe: false, lastCut: 500, leg, zoomOffset: 0.4, target: cam(17.5), next: null, halfway: 120 },
    ...over,
  };
}
const clone = (r: FollowViewState): FollowViewState => structuredClone(r);
const padTop = () => 42;

function oldGestureEnd(r: FollowViewState, c: Camera, now: number, g: 'follow' | 'look') {
  const before = r.applied;
  if (before) r.zoomOffset = rideZoomOffset(RIDE.zoom + r.zoomOffset + c.zoom - before.zoom);
  if (g === 'follow') {
    r.smart.target = c;
    r.smart.next = null;
    r.smart.halfway = undefined;
    r.smart.zoomOffset = r.zoomOffset;
    r.flight.fromTop = null;
    r.applied = c;
    r.flight.at = now - r.flight.ms;
    return;
  }
  r.smart.reframe = true;
  const fromTop = r.flight.fromTop === null ? null : padTop();
  r.flight = { at: now, from: c, fromTop, ms: RIDE.look.returnMs };
  r.applied = null;
  r.lookUntil = g === 'look' ? now + RIDE.look.holdMs : 0;
}
function oldVerdict(c: Camera, before: Camera | null, outOfBand: boolean) {
  const zoomedInPlace =
    before && Math.abs(c.zoom - before.zoom) >= 0.01 && Math.hypot(c.center[0] - before.center[0], c.center[1] - before.center[1]) < 1e-6;
  return outOfBand ? 'paused' : zoomedInPlace ? 'follow' : 'look';
}

const rides = [
  ride(),
  ride({ applied: null }),
  ride({ flight: { at: 1000, from: cam(15), fromTop: null, ms: 450 } }),
  ride({ zoomOffset: -2.6 }),
];
const cameras = [cam(17.5), cam(18.2), cam(16.9), cam(17.5, 121.51), cam(19.9), cam(13), cam(17.505)];

describe('follow view transitions (pre-2.3 main.ts)', () => {
  it('judges a gesture as the old code did', () => {
    for (const r of rides)
      for (const c of cameras)
        for (const out of [false, true]) expect(gestureVerdict(c, r.applied, out)).toBe(oldVerdict(c, r.applied, out));
  });

  it('ends a gesture (follow or look) as the old code did', () => {
    for (const r of rides)
      for (const c of cameras)
        for (const g of ['follow', 'look'] as const) {
          const a = clone(r),
            b = clone(r);
          oldGestureEnd(a, c, 5000, g);
          applyFollow(b, gestureEnd(b, { camera: c, now: 5000, verdict: g, padTop }));
          expect(b).toEqual(a);
        }
  });

  it('pauses and resumes', () => {
    const a = clone(ride({ lookUntil: 9000 }));
    applyFollow(a, pauseFollow());
    expect([a.paused, a.lookUntil]).toEqual([true, 0]);
    applyFollow(a, resumeFollow(7000, cam(16)));
    expect(a).toEqual({
      ...ride(),
      paused: false,
      zoomOffset: 0,
      flight: { at: 7000, from: cam(16), fromTop: null, ms: RIDE.flightMs },
      touched: false,
      lookUntil: 0,
      applied: null,
      smart: { ...ride().smart, reframe: true },
    });
  });

  it('returns to the bus, keeping the entry flight padding from where it is', () => {
    for (const r of rides) {
      const a = clone(r);
      applyFollow(a, returnToBus(a, { camera: cam(16), now: 6000, padTop }));
      expect(a).toEqual({
        ...r,
        zoomOffset: 0,
        smart: { ...r.smart, reframe: true },
        lookUntil: 0,
        flight: { at: 6000, from: cam(16), fromTop: r.flight.fromTop === null ? null : 42, ms: RIDE.look.returnMs },
        applied: null,
      });
    }
  });

  it('holds while looking, then flies back (the native map fits the leg again)', () => {
    const r = ride({ lookUntil: 4000 });
    let read = 0;
    const camera = () => (read++, cam(16));
    expect(lookEnd(r, { now: 3999, camera, native: false })).toBeNull();
    expect(read).toBe(0);
    for (const native of [false, true]) {
      const a = clone(r);
      applyFollow(a, lookEnd(a, { now: 4000, camera, native })!);
      expect(a).toEqual({
        ...r,
        lookUntil: 0,
        flight: { at: 4000, from: cam(16), fromTop: null, ms: RIDE.look.returnMs },
        applied: null,
        smart: { ...r.smart, reframe: native },
      });
    }
  });

  it("holds a running flight's clock during a gesture, never a finished one's", () => {
    const r = ride();
    expect(holdFlight(r, 1000 + RIDE.flightMs - 1, 16)).toEqual({ flight: { ...r.flight, at: 1016 } });
    expect(holdFlight(r, 1000 + RIDE.flightMs, 16)).toBeNull();
  });

  it('cuts a native leg on the old conditions', () => {
    for (const legNow of [null, leg])
      for (const reframe of [false, true])
        for (const zoomChanged of [false, true])
          for (const change of [null, 'advance', 'halfway', 'recover'] as const)
            for (const now of [500 + FOLLOW_RECOVER_MS, 501 + FOLLOW_RECOVER_MS]) {
              const recover = now - 500 > 850;
              const old =
                !legNow || reframe || zoomChanged || change === 'advance' || change === 'halfway' || (change === 'recover' && recover);
              expect(nativeLegCut({ leg: legNow, reframe, lastCut: 500 }, { zoomChanged, change, now })).toBe(old);
            }
    const a = ride({ smart: { ...ride().smart, reframe: true } });
    applyFollow(a, legCut(a.smart, null, 1.2, 9000));
    expect(a.smart).toEqual({ ...ride().smart, leg, zoomOffset: 1.2, reframe: false, lastCut: 9000 });
  });

  it('derives the mode from the flags and the flight clock', () => {
    const settled = { at: 0, from: cam(15), fromTop: null, ms: 900 };
    expect(followMode({ paused: true, lookUntil: 5000, flight: settled }, 1000)).toBe('paused');
    expect(followMode({ paused: false, lookUntil: 5000, flight: settled }, 1000)).toBe('looking');
    expect(followMode({ paused: false, lookUntil: 5000, flight: settled }, 5000)).toBe('following');
    expect(followMode({ paused: false, lookUntil: 0, flight: { ...settled, at: 500 } }, 1000)).toBe('flying');
    expect(followMode({ paused: false, lookUntil: 0, flight: { ...settled, fromTop: 80 } }, 9000)).toBe('flying');
  });
});

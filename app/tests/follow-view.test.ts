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
  needsLegCut,
  pauseFollow,
  resumeFollow,
  returnToBus,
  type FollowViewState,
} from '../src/core/follow/follow-view';
import { RIDE, rideZoomOffset } from '../src/core/ride';
import { CameraDirector } from '../src/presentation/camera-director';
import type { Camera } from '../src/core/scene';
import type { SmartLeg } from '../src/core/smart-follow';

// The follow view's transitions on the one Smart Follow loop (step 3.6d): a leg is fitted by the renderer, so a flight is a clock only
// (no blend from a camera, no band padding easing in), and a reframe asks for a new fit. The sticky zoom is the camera director's (3.5e).
const cam = (zoom: number, lon = 121.5, pitch = 50): Camera => ({ center: [lon, 25.05], zoom, bearing: 10, pitch });
const leg = { from: 0, at: 10, end: 400, occurrence: null } as unknown as SmartLeg;
function ride(over: Partial<FollowViewState> = {}): FollowViewState {
  return {
    flight: { at: 1000, ms: RIDE.flightMs },
    touched: true,
    lookUntil: 0,
    applied: cam(17.5),
    paused: false,
    smart: { reframe: false, lastCut: 500, leg, zoomOffset: 0.4 },
    ...over,
  };
}
const clone = (r: FollowViewState): FollowViewState => structuredClone(r);

/** Each ride with the sticky zoom it has. */
const rides: [FollowViewState, number][] = [
  [ride(), 0.4],
  [ride({ applied: null }), 0.4],
  [ride({ flight: { at: 1000, ms: 450 } }), 0.4],
  [ride(), -2.6],
];
/** A director holding the sticky zoom `offset`. */
const director = (offset: number) => {
  const d = new CameraDirector({ port: () => null });
  d.restoreSticky({ followZoomOffset: offset });
  return d;
};
const cameras = [cam(17.5), cam(18.2), cam(16.9), cam(17.5, 121.51), cam(19.9), cam(13), cam(17.505)];

describe('follow view transitions', () => {
  it('judges a gesture: out of the band pauses, a zoom in place keeps following, anything else looks around', () => {
    for (const [r] of rides)
      for (const c of cameras) {
        expect(gestureVerdict(c, r.applied, true)).toBe('paused');
        const inPlace =
          !!r.applied &&
          Math.abs(c.zoom - r.applied.zoom) >= 0.01 &&
          Math.hypot(c.center[0] - r.applied.center[0], c.center[1] - r.applied.center[1]) < 1e-6;
        expect(gestureVerdict(c, r.applied, false)).toBe(inPlace ? 'follow' : 'look');
      }
  });

  it('keeps following at the gesture camera, its zoom the new baseline (no refit), or looks around then returns', () => {
    for (const [r, offset] of rides)
      for (const c of cameras) {
        const d = director(offset);
        d.onGesture({ kind: 'end', camera: c, from: r.applied });
        const zoomOffset = d.sticky.followZoomOffset;
        if (r.applied) expect(zoomOffset).toBeCloseTo(rideZoomOffset(RIDE.zoom + offset + c.zoom - r.applied.zoom));
        else expect(zoomOffset).toBe(offset);
        const follow = clone(r);
        applyFollow(follow, gestureEnd(follow, { camera: c, now: 5000, verdict: 'follow', zoomOffset }));
        expect(follow).toEqual({
          ...r,
          flight: { ...r.flight, at: 5000 - r.flight.ms },
          applied: c,
          smart: { ...r.smart, zoomOffset },
        });
        expect(followMode(follow, 5000)).toBe('following');
        const look = clone(r);
        applyFollow(look, gestureEnd(look, { camera: c, now: 5000, verdict: 'look', zoomOffset }));
        expect(look).toEqual({
          ...r,
          flight: { at: 5000, ms: RIDE.look.returnMs },
          applied: null,
          lookUntil: 5000 + RIDE.look.holdMs,
          smart: { ...r.smart, reframe: true },
        });
      }
  });

  it('pauses and resumes in a new entry flight', () => {
    const a = clone(ride({ lookUntil: 9000 }));
    applyFollow(a, pauseFollow());
    expect([a.paused, a.lookUntil]).toEqual([true, 0]);
    const d = director(0.4);
    d.onGesture({ kind: 'recenter' }); // beside the patch: back to the ride's own zoom
    applyFollow(a, resumeFollow(7000));
    expect(d.sticky.followZoomOffset).toBe(0);
    expect(a).toEqual({
      ...ride(),
      paused: false,
      flight: { at: 7000, ms: RIDE.flightMs },
      touched: false,
      lookUntil: 0,
      applied: null,
      smart: { ...ride().smart, reframe: true },
    });
  });

  it('returns to the bus in a return flight, with a new fit', () => {
    for (const [r, offset] of rides) {
      const a = clone(r),
        d = director(offset);
      d.onGesture({ kind: 'recenter' }); // beside the patch: back to the ride's own zoom
      applyFollow(a, returnToBus(6000));
      expect(d.sticky.followZoomOffset).toBe(0);
      expect(a).toEqual({
        ...r,
        smart: { ...r.smart, reframe: true },
        lookUntil: 0,
        flight: { at: 6000, ms: RIDE.look.returnMs },
        applied: null,
      });
    }
  });

  it('holds while looking, then flies back and fits the leg again', () => {
    const r = ride({ lookUntil: 4000 });
    expect(lookEnd(r, 3999)).toBeNull();
    const a = clone(r);
    applyFollow(a, lookEnd(a, 4000)!);
    expect(a).toEqual({
      ...r,
      lookUntil: 0,
      flight: { at: 4000, ms: RIDE.look.returnMs },
      applied: null,
      smart: { ...r.smart, reframe: true },
    });
  });

  it("holds a running flight's clock during a gesture, never a finished one's", () => {
    const r = ride();
    expect(holdFlight(r, 1000 + RIDE.flightMs - 1, 16)).toEqual({ flight: { ...r.flight, at: 1016 } });
    expect(holdFlight(r, 1000 + RIDE.flightMs, 16)).toBeNull();
  });

  it('cuts a leg with none yet, on a reframe or zoom change, at its end or halfway, and recovers no more often than allowed', () => {
    for (const legNow of [null, leg])
      for (const reframe of [false, true])
        for (const zoomChanged of [false, true])
          for (const change of [null, 'advance', 'halfway', 'recover'] as const)
            for (const now of [500 + FOLLOW_RECOVER_MS, 501 + FOLLOW_RECOVER_MS])
              for (const onRoute of [false, true])
                for (const lastCut of [-Infinity, 500]) {
                  const recover = now - lastCut > 850;
                  // off the route (no leg can be planned) the bus's fit holds until it leaves the band: no refit on every step
                  const want =
                    (!legNow && (onRoute || lastCut === -Infinity)) ||
                    reframe ||
                    zoomChanged ||
                    change === 'advance' ||
                    change === 'halfway' ||
                    (change === 'recover' && recover);
                  expect(needsLegCut({ leg: legNow, reframe, lastCut }, { zoomChanged, change, now, onRoute })).toBe(want);
                }
    const a = ride({ smart: { ...ride().smart, reframe: true } });
    applyFollow(a, legCut(a.smart, null, 1.2, 9000));
    expect(a.smart).toEqual({ ...ride().smart, leg, zoomOffset: 1.2, reframe: false, lastCut: 9000 });
  });

  it('derives the mode from the flags and the flight clock', () => {
    const settled = { at: 0, ms: 900 };
    expect(followMode({ paused: true, lookUntil: 5000, flight: settled }, 1000)).toBe('paused');
    expect(followMode({ paused: false, lookUntil: 5000, flight: settled }, 1000)).toBe('looking');
    expect(followMode({ paused: false, lookUntil: 5000, flight: settled }, 5000)).toBe('following');
    expect(followMode({ paused: false, lookUntil: 0, flight: { ...settled, at: 500 } }, 1000)).toBe('flying');
    expect(followMode({ paused: false, lookUntil: 0, flight: settled }, 9000)).toBe('following');
  });
});

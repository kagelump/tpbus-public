import { describe, it, expect } from 'vitest';
import {
  RIDE,
  SmoothPath,
  rideDistanceText,
  RIDE_MIN_STEP,
  rideCameraMoved,
  blendCamera,
  flightEase,
  rideZoomOffset,
  rideZoomed,
  turn,
} from '../src/core/ride';

describe('turn', () => {
  it('turns the short way round', () => {
    expect(turn(350, 10)).toBe(20);
    expect(turn(10, 350)).toBe(-20);
    expect(turn(90, 90)).toBe(0);
  });
});

describe('blendCamera', () => {
  it('blends position and turns the short way', () => {
    const a = { center: [0, 0] as [number, number], zoom: 14, pitch: 0, bearing: 350 },
      b = { center: [2, 4] as [number, number], zoom: 18, pitch: 60, bearing: 30 };
    const m = blendCamera(a, b, 0.5);
    expect(m.center).toEqual([1, 2]);
    expect(m.zoom).toBe(16);
    expect(m.pitch).toBe(30);
    expect(m.bearing).toBeCloseTo(10);
    expect(blendCamera(a, b, 1)).toEqual({ ...b, bearing: 30 });
  });
  it('eases the flight to a stop', () => {
    expect(flightEase(0)).toBe(0);
    expect(flightEase(RIDE.flightMs)).toBe(1);
    expect(flightEase(RIDE.flightMs / 2)).toBeGreaterThan(0.5);
  });
});

describe('rideCameraMoved', () => {
  const at = (lon: number, bearing = 0, zoom = 17.5) => ({ center: [lon, 25] as [number, number], zoom, pitch: 60, bearing });
  // Ground metres per screen pixel at the ride zoom, latitude 25.
  const mpp = (156543.03392 * Math.cos((25 * Math.PI) / 180)) / 2 ** 17.5,
    degPerPx = mpp / (111320 * Math.cos((25 * Math.PI) / 180));
  it('applies the first camera and any zoom or pitch change', () => {
    expect(rideCameraMoved(null, at(121.5))).toBe(true);
    expect(rideCameraMoved(at(121.5), at(121.5, 0, 17.6))).toBe(true);
  });
  it('skips sub-pixel moves and tiny turns', () => {
    expect(rideCameraMoved(at(121.5), at(121.5 + degPerPx * 0.2))).toBe(false);
    expect(rideCameraMoved(at(121.5), at(121.5, RIDE_MIN_STEP.turnDeg / 2))).toBe(false);
  });
  it('applies a move of a pixel or a visible turn', () => {
    expect(rideCameraMoved(at(121.5), at(121.5 + degPerPx))).toBe(true);
    expect(rideCameraMoved(at(121.5, 359.9), at(121.5, 0.1))).toBe(true);
  });
});

describe('SmoothPath', () => {
  // A straight road north whose learned line weaves 3 m left and right every 20 m, as a GPS-learned shape can.
  const weave = { length: 400, pointAt: (s: number) => ({ x: 3 * Math.sin((s / 20) * Math.PI), y: s }) };
  it('takes the weave out of a learned line', () => {
    const p = new SmoothPath(weave);
    for (const s of [60, 100, 200, 300]) expect(Math.abs(p.pointAt(s).x)).toBeLessThan(0.6);
    expect(p.pointAt(200).y).toBeCloseTo(200, 0);
    expect(Math.abs(turn(0, p.pointAt(200).heading))).toBeLessThan(3); // heading north, not swinging with the weave
  });
  it('keeps its ends and the distance along the route', () => {
    const p = new SmoothPath({ length: 100, pointAt: s => ({ x: 0, y: s }) });
    expect(p.pointAt(0)).toMatchObject({ x: 0, y: 0 });
    expect(p.pointAt(100).y).toBeCloseTo(100);
    const line = p.between(12, 33);
    expect(line[0]!.y).toBeCloseTo(12);
    expect(line[line.length - 1]!.y).toBeCloseTo(33);
    expect(line.length).toBe(6); // 12, then 15 20 25 30, then 33
    expect(p.between(50, 50)).toEqual([]);
  });
  it('cuts a right-angle corner by only a few metres', () => {
    const corner = { length: 400, pointAt: (s: number) => (s <= 200 ? { x: 0, y: s } : { x: s - 200, y: 200 }) };
    const c = new SmoothPath(corner).pointAt(200);
    expect(Math.hypot(c.x - 0, c.y - 200)).toBeLessThan(10);
  });
});

describe('rideDistanceText', () => {
  it('matches the next-bus text style', () => {
    expect(rideDistanceText(320)).toBe('300 m');
    expect(rideDistanceText(40)).toBe('100 m');
    expect(rideDistanceText(1240)).toBe('1.2 km');
  });
});

describe('looking around while riding', () => {
  it('keeps a pinched zoom inside the ride range', () => {
    expect(rideZoomOffset(RIDE.zoom + 1)).toBeCloseTo(1);
    expect(rideZoomOffset(30)).toBeCloseTo(RIDE.maxZoom - RIDE.zoom);
    expect(rideZoomOffset(3)).toBeCloseTo(RIDE.minZoom - RIDE.zoom);
  });
  it("counts a zoom as the user's own until it is back at the ride zoom", () => {
    expect(rideZoomed(0)).toBe(false);
    expect(rideZoomed(0.01)).toBe(false); // float noise from a round trip
    expect(rideZoomed(-2)).toBe(true); // zoomed out to look at more of the route
    expect(rideZoomed(0.5)).toBe(true);
  });
  it('eases a return flight over its own duration', () => {
    expect(flightEase(RIDE.look.returnMs, RIDE.look.returnMs)).toBe(1);
    expect(flightEase(RIDE.look.returnMs)).toBeLessThan(1); // the entry flight is longer
    expect(flightEase(0, RIDE.look.returnMs)).toBe(0);
  });
});

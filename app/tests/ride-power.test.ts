import { describe, expect, it } from 'vitest';
import {
  rideMaySleep,
  rideProfile,
  rideSettleMs,
  rideStepMs,
  screenMoved,
  rideOverlaySig,
  RIDE_HIDDEN_SYMBOLS,
} from '../src/core/ride-power';
import { RIDE_MIN_STEP, rideCameraMoved } from '../src/core/ride';
import type { Camera } from '../src/core/scene';

describe('rideProfile', () => {
  it('defaults to pitched Smart Follow with bounded overlay updates', () => {
    const p = rideProfile(false);
    expect(p).toMatchObject({ lowPower: false, pitch: 55, buildings: '3d', buses: 'solid', maxOverlayHz: 12, tileLod: null });
    expect(p.minStep).toBe(RIDE_MIN_STEP);
    expect(p.maxPixelRatio).toBeNull();
    expect(p.idleSleep).toBeNull();
    expect(rideStepMs(p, true)).toBeCloseTo(1000 / 30);
    expect(rideStepMs(p, false)).toBeCloseTo(1000 / 60);
    expect(rideSettleMs(p, true, 50)).toBe(50);
    expect(rideSettleMs(p, false, 50)).toBe(50);
  });
  it('turns everything down in low power: flat, slower, less tilted, with a far-bus LOD', () => {
    const p = rideProfile(true);
    expect(p).toMatchObject({ lowPower: true, buildings: 'flat', buses: 'flat', poiLabels: false });
    expect(p.pitch).toBe(0); // straight top down, still heading-up and following the bus
    expect(rideStepMs(p, true)).toBeGreaterThanOrEqual(1000 / 15);
    expect(p.minStep.px).toBeGreaterThan(RIDE_MIN_STEP.px);
    expect(p.maxPixelRatio).toBe(2);
    expect(p.farBusM).toBeLessThan(Infinity);
    expect(p.tileLod).toBeNull(); // top down: nothing for a pitch-based tile LOD to do
    expect(p.maxOverlayHz).toBeLessThan(rideProfile(false).maxOverlayHz);
    expect(RIDE_HIDDEN_SYMBOLS).not.toContain('highway-name-major'); // street names stay
  });
  it('never lets the camera settle between two low-power steps', () => {
    const p = rideProfile(true),
      step = rideStepMs(p, true);
    expect(rideSettleMs(p, true, 50)).toBeGreaterThanOrEqual(2 * step);
  });
});

describe('the low-power camera', () => {
  const at = (lon: number, bearing = 0): Camera => ({ center: [lon, 25.05], zoom: 17.5, pitch: 0, bearing });
  const degPerPx = (156543.03392 * Math.cos((25.05 * Math.PI) / 180)) / 2 ** 17.5 / (111320 * Math.cos((25.05 * Math.PI) / 180));
  it('skips steps under a pixel that the normal ride would apply', () => {
    const low = rideProfile(true).minStep;
    expect(rideCameraMoved(at(121.5), at(121.5 + degPerPx * 0.6))).toBe(true);
    expect(rideCameraMoved(at(121.5), at(121.5 + degPerPx * 0.6), low)).toBe(false);
    expect(rideCameraMoved(at(121.5), at(121.5, 0.1), low)).toBe(false);
    expect(rideCameraMoved(at(121.5), at(121.5 + degPerPx * 1.2), low)).toBe(true);
  });
});

describe('rideMaySleep', () => {
  it('sleeps only in low power, and only after a quiet second', () => {
    expect(rideMaySleep(rideProfile(false), 0, 60_000)).toBe(false);
    expect(rideMaySleep(rideProfile(true), 1000, 1500)).toBe(false);
    expect(rideMaySleep(rideProfile(true), 1000, 2000)).toBe(true);
  });
});

describe('screenMoved', () => {
  const m = (...e: [string, number[]][]) => new Map(e);
  it('ignores sub-threshold changes and catches visible ones, arrivals and departures', () => {
    expect(screenMoved(m(['a', [10, 10, 5]]), m(['a', [10.2, 10.3, 5.1]]))).toBe(false);
    expect(screenMoved(m(['a', [10, 10, 5]]), m(['a', [10.6, 10, 5]]))).toBe(true);
    expect(screenMoved(m(['a', [10, 10, 5]]), m(['a', [10, 10, 6]]))).toBe(true);
    expect(screenMoved(m(['a', [10, 10]]), m(['b', [10, 10]]))).toBe(true);
    expect(screenMoved(m(['a', [10, 10]]), m(['a', [10, 10]], ['b', [0, 0]]))).toBe(true);
  });
});

describe('rideOverlaySig', () => {
  const cam = { zoom: 17.5, pitch: 0, bearing: 30 },
    bus = { key: 'tpe:1', x: 200, y: 600, heading: 30, alpha: 1, grey: false, passed: false };
  const sig = (c = cam, b = bus, badges: { x: number; y: number }[] = []) => rideOverlaySig(c, [b], badges);
  it('a still frame of a standing bus is not redrawn', () => {
    expect(screenMoved(sig(), sig())).toBe(false);
  });
  it('a pinch around a standing bus redraws: the footprint changes size though its centre stays', () => {
    expect(screenMoved(sig(), sig({ ...cam, zoom: 17.6 }))).toBe(true);
    expect(screenMoved(sig(), sig({ ...cam, zoom: 17.51 }))).toBe(false); // under a pixel on the footprint
    expect(screenMoved(sig(), sig({ ...cam, pitch: 2 }))).toBe(true);
  });
  it('redraws when the bus turns on screen, fades, goes grey or passes the stop, or a badge moves', () => {
    expect(screenMoved(sig(), sig({ ...cam, bearing: 33 }))).toBe(true);
    expect(screenMoved(sig(), sig(cam, { ...bus, alpha: 0.9 }))).toBe(true);
    expect(screenMoved(sig(), sig(cam, { ...bus, grey: true }))).toBe(true);
    expect(screenMoved(sig(), sig(cam, { ...bus, passed: true }))).toBe(true);
    expect(screenMoved(sig(cam, bus, [{ x: 10, y: 10 }]), sig(cam, bus, [{ x: 10, y: 11 }]))).toBe(true);
    expect(screenMoved(sig(cam, bus, [{ x: 10, y: 10 }]), sig(cam, bus))).toBe(true);
  });
});

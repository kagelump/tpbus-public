import { describe, it, expect } from 'vitest';
import { busMode, dotInterval, DOT_MAX_MS, DOT_MIN_MS, DOT_STEP_PX, metersPerPixel, type BusBands } from '../src/ui/bus-bands';

// The hand-over between the canvas overlay and the map layers (PR #99 review, P1): the renderer must change in the same frame the
// camera crosses a band (or `?nooverlay` is set), so a screen-space dot can never be left on screen by a band that no longer owns it.
const B: BusBands = { min: 12, mid: 15.5 };
const mode = (z: number, fleet = true, overlayOff = false) => busMode(z, fleet, overlayOff, B);

describe('bus renderer hand-over', () => {
  it('draws nothing below busMinZoom', () => {
    expect(mode(11.99)).toMatchObject({ show: false, overlay: false });
  });

  it('refreshes slowly below busMidZoom and quickly above it', () => {
    expect(mode(15.49)).toMatchObject({ show: true, far: true, overlay: true });
    expect(mode(15.5)).toMatchObject({ show: true, far: false, overlay: true });
  });

  it('keeps the canvas at every zoom above the threshold', () => {
    for (const z of [12, 15.5, 16.5, 17.25, 18.2, 19]) expect(mode(z).overlay).toBe(true);
  });

  it('draws with the map layers when the canvas is switched off', () => {
    for (const z of [13, 15.5, 16.5, 18.2]) expect(mode(z, true, true)).toMatchObject({ show: true, overlay: false });
  });

  it('keeps a single-stop view on the map layers at every zoom', () => {
    for (const z of [10, 15.5, 18]) expect(mode(z, false, true)).toMatchObject({ show: true, overlay: false });
  });

  it('follows bands moved by the tune panel', () => {
    const moved: BusBands = { min: 10, mid: 13 };
    expect(busMode(9.9, true, false, moved).show).toBe(false);
    expect(busMode(12.9, true, false, moved).far).toBe(true);
    expect(busMode(13, true, false, moved).far).toBe(false);
  });
});

// Far-zoom cadence (PR #101 review, P2): stepping straight from 12 fps to 1 fps at `busMidZoom` made a bus at z15.25 jump ~3 px per update.
// The interval is now sized from how far a fast bus actually travels on screen, so the hand-over at the band edge is a small step.
describe('far-zoom refresh interval', () => {
  const TAIPEI = 25.03;

  it('never refreshes slower than the old once-a-second far band, nor faster than 4 fps', () => {
    for (const z of [10, 12, 13, 14, 18, 19]) {
      expect(dotInterval(z, TAIPEI)).toBeGreaterThanOrEqual(DOT_MIN_MS);
      expect(dotInterval(z, TAIPEI)).toBeLessThanOrEqual(DOT_MAX_MS);
    }
    expect(dotInterval(10, TAIPEI)).toBe(DOT_MAX_MS);
  });

  it('shortens the interval as the map zooms in, and only a little at the band edge', () => {
    const zooms = [12, 13, 14, 15, 15.25, 15.49];
    const intervals = zooms.map(z => dotInterval(z, TAIPEI));
    for (let i = 1; i < intervals.length; i++) expect(intervals[i]!).toBeLessThanOrEqual(intervals[i - 1]!);
    // z13 -> z15.49 must not collapse to the display-rate 83 ms the near band uses, and must be well under the 1000 ms far cap.
    const near = dotInterval(15.49, TAIPEI);
    expect(near).toBeGreaterThan(DOT_MIN_MS);
    expect(near).toBeLessThan(DOT_MAX_MS / 2);
  });

  it('keeps a fast bus under the target step at every far zoom', () => {
    for (const z of [13, 14, 15, 15.25, 15.49]) {
      // px a 12 m/s bus covers in one interval, i.e. what a rider sees the dot jump
      const step = (12 / metersPerPixel(z, TAIPEI)) * (dotInterval(z, TAIPEI) / 1000);
      expect(step).toBeLessThanOrEqual(DOT_STEP_PX + 0.35);
    }
  });

  it('refreshes faster nearer the pole, where a pixel is fewer metres', () => {
    expect(dotInterval(15.4, 60)).toBeLessThan(dotInterval(15.4, 0));
  });
});

describe('3D buses', () => {
  it('draws boxes from the solid zoom, which the stop view opens above', async () => {
    const { busSolid, BUS_SOLID_ZOOM } = await import('../src/ui/bus-bands');
    expect(busSolid(BUS_SOLID_ZOOM - 0.01)).toBe(false);
    expect(busSolid(BUS_SOLID_ZOOM)).toBe(true);
    expect(busSolid(16.75)).toBe(true);
  });
});

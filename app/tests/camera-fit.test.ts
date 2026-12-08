import { describe, expect, it } from 'vitest';
import { FOV_DEG, projectOffset, rotate } from '../src/core/fit';
import type { CameraAxes, FitConstraints, LonLat } from '../src/renderer-api';
import { TILTED_PITCH_DEG, fitCamera, fitPoints, type FitViewport } from '../src/renderers/camera-fit';

const VIEW: FitViewport = { widthPt: 375, heightPt: 812, insets: { top: 90, right: 0, bottom: 160, left: 0 } };
const BAND = { w: 375, h: 812 - 90 - 160 };
const CUR: CameraAxes = { center: [121.5171, 25.0478], zoom: 15, bearingDeg: 0, tilt: 'flat' };
const ALL: FitConstraints = { mutableAxes: ['center', 'zoom', 'bearing', 'tilt'], preferredZoom: 17, zoomRange: { min: 8, max: 18 } };
const WEST: LonLat = [121.5171, 25.0478];
const EAST: LonLat = [121.532, 25.0478]; // about 1.5 km east
const NORTH: LonLat = [121.5171, 25.0628]; // about 1.7 km north

/** Screen offset (pt, y down) of a point from the band's centre under a camera: Web Mercator, 512-pt tiles, pinhole at the pitch. */
function screen(p: LonLat, cam: CameraAxes, H = VIEW.heightPt, fov = FOV_DEG): [number, number] {
  const world = ([lon, lat]: LonLat): [number, number] => {
    const s = Math.sin((lat * Math.PI) / 180);
    return [((lon + 180) / 360) * 512, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 512];
  };
  const [x, y] = world(p),
    [cx, cy] = world(cam.center);
  const [rx, ry] = rotate(x - cx, cy - y, cam.bearingDeg);
  return projectOffset(rx, ry, 2 ** cam.zoom, cam.tilt === 'tilted' ? TILTED_PITCH_DEG : 0, H, fov);
}
function box(points: readonly LonLat[], cam: CameraAxes, fov = FOV_DEG) {
  const s = points.map(p => screen(p, cam, VIEW.heightPt, fov));
  const xs = s.map(q => q[0]),
    ys = s.map(q => q[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

describe('fitPoints', () => {
  it('fits two points tightly and centred on a flat, north-up map', () => {
    const { center, zoom } = fitPoints([WEST, EAST], BAND, { heightPt: 812, bearingDeg: 0, pitchDeg: 0, fovDeg: FOV_DEG });
    const b = box([WEST, EAST], { center, zoom, bearingDeg: 0, tilt: 'flat' });
    expect(b.x1 - b.x0).toBeCloseTo(BAND.w, 3);
    expect((b.x0 + b.x1) / 2).toBeCloseTo(0, 3);
    expect((b.y0 + b.y1) / 2).toBeCloseTo(0, 3);
  });

  it('turns the frame with the bearing', () => {
    const view = { heightPt: 812, bearingDeg: 90, pitchDeg: 0, fovDeg: FOV_DEG };
    const { center, zoom } = fitPoints([WEST, EAST], BAND, view);
    const b = box([WEST, EAST], { center, zoom, bearingDeg: 90, tilt: 'flat' });
    // East-west now runs along the band's height, the tighter side.
    expect(b.y1 - b.y0).toBeCloseTo(BAND.h, 3);
    expect(Math.abs(b.x1 - b.x0)).toBeLessThan(1e-6);
    expect(zoom).toBeGreaterThan(fitPoints([WEST, EAST], BAND, { ...view, bearingDeg: 0 }).zoom);
  });

  it('under tilt, centres the projected box (not the ground midpoint) and keeps every point in the band', () => {
    const view = { heightPt: 812, bearingDeg: 0, pitchDeg: TILTED_PITCH_DEG, fovDeg: FOV_DEG };
    const pts = [WEST, NORTH, EAST];
    const { center, zoom } = fitPoints(pts, BAND, view);
    const b = box(pts, { center, zoom, bearingDeg: 0, tilt: 'tilted' });
    expect((b.x0 + b.x1) / 2).toBeCloseTo(0, 3);
    expect((b.y0 + b.y1) / 2).toBeCloseTo(0, 3);
    expect(b.x1 - b.x0).toBeLessThanOrEqual(BAND.w + 1e-3);
    expect(b.y1 - b.y0).toBeLessThanOrEqual(BAND.h + 1e-3);
    // Tight on one side.
    expect(Math.max((b.x1 - b.x0) / BAND.w, (b.y1 - b.y0) / BAND.h)).toBeCloseTo(1, 3);
    // The far side shrinks with distance and the near side grows, so the centre sits nearer the camera (south) than the ground
    // box's middle.
    expect(center[1]).toBeLessThan((WEST[1] + NORTH[1]) / 2);
  });

  it('follows the field of view', () => {
    const view = { heightPt: 812, bearingDeg: 0, pitchDeg: TILTED_PITCH_DEG, fovDeg: 60 };
    const pts = [WEST, NORTH];
    const { center, zoom } = fitPoints(pts, BAND, view);
    const b = box(pts, { center, zoom, bearingDeg: 0, tilt: 'tilted' }, 60);
    expect((b.y0 + b.y1) / 2).toBeCloseTo(0, 3);
    expect(b.y1 - b.y0).toBeLessThanOrEqual(BAND.h + 1e-3);
  });
});

describe('fitCamera', () => {
  it('fits the targets inside the band less the margin, below preferredZoom', () => {
    const cam = fitCamera([{ points: [WEST, EAST], priority: 'required' }], { ...ALL, marginPt: 30 }, CUR, VIEW);
    const b = box([WEST, EAST], cam);
    expect(b.x1 - b.x0).toBeCloseTo(BAND.w - 60, 2);
    expect(cam.zoom).toBeLessThan(17);
    expect(cam).toMatchObject({ bearingDeg: 0, tilt: 'flat' });
  });

  it('clamps the margin to a quarter of the band', () => {
    const huge = fitCamera([{ points: [WEST, EAST], priority: 'required' }], { ...ALL, marginPt: 10_000 }, CUR, VIEW);
    const quarter = fitCamera([{ points: [WEST, EAST], priority: 'required' }], { ...ALL, marginPt: BAND.w / 4 }, CUR, VIEW);
    expect(huge.zoom).toBeCloseTo(quarter.zoom, 9);
    expect(box([WEST, EAST], huge).x1 - box([WEST, EAST], huge).x0).toBeCloseTo(BAND.w / 2, 2);
  });

  it('uses the framing insets as the band (MapLibre padding semantics)', () => {
    const wide = fitCamera([{ points: [WEST, NORTH], priority: 'required' }], ALL, CUR, VIEW);
    const narrow = fitCamera([{ points: [WEST, NORTH], priority: 'required' }], ALL, CUR, {
      ...VIEW,
      insets: { ...VIEW.insets, bottom: 400 },
    });
    expect(box([WEST, NORTH], wide).y1 - box([WEST, NORTH], wide).y0).toBeCloseTo(BAND.h, 2);
    expect(box([WEST, NORTH], narrow).y1 - box([WEST, NORTH], narrow).y0).toBeCloseTo(812 - 90 - 400, 2);
  });

  it('never zooms past preferredZoom, and centres a single point at it (clamped to the range)', () => {
    const close = fitCamera([{ points: [WEST, [121.5172, 25.0478]], priority: 'required' }], ALL, CUR, VIEW);
    expect(close.zoom).toBe(17);
    expect(fitCamera([{ points: [EAST], priority: 'required' }], ALL, CUR, VIEW)).toEqual({
      center: EAST,
      zoom: 17,
      bearingDeg: 0,
      tilt: 'flat',
    });
    expect(fitCamera([{ points: [EAST], priority: 'required' }], { ...ALL, preferredZoom: 20 }, CUR, VIEW).zoom).toBe(18);
  });

  it('stops at the floor (preferredZoom - maxAutoZoomOut, never under zoomRange.min) when even the required targets do not fit', () => {
    const far: LonLat = [130, 25.0478];
    expect(fitCamera([{ points: [WEST, far], priority: 'required' }], { ...ALL, maxAutoZoomOut: 2 }, CUR, VIEW).zoom).toBe(15);
    expect(fitCamera([{ points: [WEST, far], priority: 'required' }], ALL, CUR, VIEW).zoom).toBe(8);
  });

  it('drops preferred targets that would need more than maxAutoZoomOut', () => {
    const far: LonLat = [121.6171, 25.0478];
    const targets = [
      { points: [WEST, EAST], priority: 'required' as const },
      { points: [far], priority: 'preferred' as const },
    ];
    const kept = fitCamera(targets, { ...ALL, maxAutoZoomOut: 6 }, CUR, VIEW);
    expect(box([WEST, far], kept).x1 - box([WEST, far], kept).x0).toBeCloseTo(BAND.w, 2);
    const shed = fitCamera(targets, { ...ALL, maxAutoZoomOut: 3 }, CUR, VIEW);
    expect(shed).toEqual(fitCamera([targets[0]!], { ...ALL, maxAutoZoomOut: 3 }, CUR, VIEW));
    expect(shed.zoom).toBeGreaterThan(kept.zoom);
  });

  it('applies the bearing and tilt it asks for, but stays flat in Low Power', () => {
    const c = { ...ALL, bearingDeg: 45, tilt: 'tilted' as const };
    expect(fitCamera([{ points: [WEST, NORTH], priority: 'required' }], c, CUR, VIEW)).toMatchObject({ bearingDeg: 45, tilt: 'tilted' });
    const flat = fitCamera([{ points: [WEST, NORTH], priority: 'required' }], c, CUR, VIEW, { forceFlat: true });
    expect(flat).toMatchObject({ bearingDeg: 45, tilt: 'flat' });
    expect(flat).toEqual(fitCamera([{ points: [WEST, NORTH], priority: 'required' }], { ...c, tilt: 'flat' }, CUR, VIEW));
  });

  it('keeps every axis the command does not claim', () => {
    const tilted: CameraAxes = { ...CUR, bearingDeg: 30, tilt: 'tilted' };
    const cam = fitCamera(
      [{ points: [WEST, EAST], priority: 'required' }],
      { ...ALL, mutableAxes: ['zoom'], bearingDeg: 90, tilt: 'flat' },
      tilted,
      VIEW,
    );
    expect(cam.center).toEqual(tilted.center);
    expect(cam).toMatchObject({ bearingDeg: 30, tilt: 'tilted' });
    expect(cam.zoom).not.toBe(CUR.zoom);
    expect(fitCamera([{ points: [WEST, EAST], priority: 'required' }], { ...ALL, mutableAxes: ['center'] }, CUR, VIEW).zoom).toBe(CUR.zoom);
  });

  it('fits the zoom about the current centre when the command does not claim the centre', () => {
    const atWest: CameraAxes = { ...CUR, center: WEST };
    const cam = fitCamera([{ points: [WEST, EAST], priority: 'required' }], { ...ALL, mutableAxes: ['zoom'] }, atWest, VIEW);
    expect(cam.center).toEqual(WEST);
    // EAST sits on the band's right edge, half a band from the centre.
    const [x] = screen(EAST, cam);
    expect(x).toBeCloseTo(BAND.w / 2, 2);
  });

  it('centres a tilted fit at the zoom it ends at, when the floor or the cap moves the zoom', () => {
    const tilted = { ...ALL, tilt: 'tilted' as const };
    const floored = fitCamera(
      [{ points: [WEST, NORTH], priority: 'required' }],
      { ...tilted, preferredZoom: 18, maxAutoZoomOut: 0.3 },
      CUR,
      VIEW,
    );
    expect(floored.zoom).toBeCloseTo(17.7, 9);
    const capped = fitCamera([{ points: [WEST, NORTH], priority: 'required' }], { ...tilted, preferredZoom: 13 }, CUR, VIEW);
    expect(capped.zoom).toBe(13);
    for (const cam of [floored, capped]) {
      const b = box([WEST, NORTH], cam);
      expect((b.y0 + b.y1) / 2).toBeCloseTo(0, 3);
      expect((b.x0 + b.x1) / 2).toBeCloseTo(0, 3);
    }
  });

  it('keeps preferredZoom, centred on the targets, when the band has no room', () => {
    const cam = fitCamera([{ points: [WEST, EAST], priority: 'required' }], ALL, CUR, { ...VIEW, insets: { ...VIEW.insets, bottom: 812 } });
    expect(cam.zoom).toBe(17);
    expect(cam.center[0]).toBeCloseTo((WEST[0] + EAST[0]) / 2, 9);
  });

  it('without maxAutoZoomOut, lets the zoom fall the whole range below preferredZoom (as the iOS renderer)', () => {
    const far: LonLat = [130, 25.0478];
    const c = { ...ALL, preferredZoom: 20 }; // floor: max(8, 20 - 10) = 10
    const targets = [
      { points: [WEST], priority: 'required' as const },
      { points: [far], priority: 'preferred' as const },
    ];
    expect(fitCamera(targets, c, CUR, VIEW)).toMatchObject({ center: WEST, zoom: 18 });
  });

  it('keeps the current centre and zoom when there is nothing to fit', () => {
    expect(fitCamera([{ points: [], priority: 'required' }], ALL, CUR, VIEW)).toEqual(CUR);
  });
});

import { describe, expect, it } from 'vitest';
import { boxContains, cellKey, cellOf, cellsAround, footprint, standsInFront, CELL_M, M_PER_DEG } from '../src/core/building-grid';

const LAT = 25.05,
  LON = 121.52,
  KX = M_PER_DEG * Math.cos((LAT * Math.PI) / 180);
/** lon/lat of a point `e` m east and `n` m north of (LON, LAT). */
const at = (e: number, n: number): [number, number] => [LON + e / KX, LAT + n / M_PER_DEG];
/** A square footprint of side `s` m centred `e` m east and `n` m north. */
const square = (e: number, n: number, s: number) => [
  at(e - s / 2, n - s / 2),
  at(e + s / 2, n - s / 2),
  at(e + s / 2, n + s / 2),
  at(e - s / 2, n + s / 2),
];

describe('building grid', () => {
  it('puts points 50 m apart in neighbouring cells', () => {
    const [gx, gy] = cellOf(...at(0, 0), KX),
      [gx2] = cellOf(...at(CELL_M, 0), KX),
      [, gy2] = cellOf(...at(0, CELL_M), KX);
    expect(gx2 - gx).toBe(1);
    expect(gy2 - gy).toBe(1);
    expect(cellKey(gx, gy)).not.toBe(cellKey(gx + 1, gy));
    expect(cellKey(gx, gy)).not.toBe(cellKey(gx, gy + 1));
  });

  it('reaches every cell a circle of the given radius can touch', () => {
    expect(cellsAround(0, 0, 100)).toHaveLength(25); // 2 cells each way
    expect(cellsAround(0, 0, 101)).toHaveLength(49); // a third ring once the reach passes a cell edge
    expect(cellsAround(3, 4, 50)).toContain(cellKey(2, 5));
  });

  it('measures a footprint: centre, radius to the far corner, cells covered', () => {
    const f = footprint(square(30, 0, 40), KX);
    expect((f.cx - LON) * KX).toBeCloseTo(30, 3);
    expect((f.cy - LAT) * M_PER_DEG).toBeCloseTo(0, 3);
    expect(f.r).toBeCloseTo(Math.hypot(20, 20), 3);
    expect(f.gx1 - f.gx0).toBeGreaterThanOrEqual(1); // 10..50 m east straddles a cell edge
  });

  it('counts a building between a point and the camera, not one behind it or off to the side', () => {
    // Bearing 0: the camera looks north, so it sits to the south of everything.
    const south = footprint(square(0, -30, 20), KX),
      north = footprint(square(0, 30, 20), KX),
      aside = footprint(square(60, -30, 20), KX);
    expect(standsInFront(south, ...at(0, 0), 0, 6, KX)).toBe(true);
    expect(standsInFront(north, ...at(0, 0), 0, 6, KX)).toBe(false);
    expect(standsInFront(aside, ...at(0, 0), 0, 6, KX)).toBe(false);
    // Turned round (bearing 180) the camera is to the north, so the building to the north is the one in front.
    expect(standsInFront(north, ...at(0, 0), 180, 6, KX)).toBe(true);
    expect(standsInFront(south, ...at(0, 0), 180, 6, KX)).toBe(false);
    // A building the point stands beside still counts: it reaches past the point towards the camera.
    expect(standsInFront(footprint(square(0, 5, 20), KX), ...at(0, 0), 0, 6, KX)).toBe(true);
  });

  it('knows when a view stays inside the area seen at the last index', () => {
    const seen = { west: 121.5, south: 25.0, east: 121.6, north: 25.1 };
    expect(boxContains(seen, { west: 121.52, south: 25.02, east: 121.55, north: 25.05 })).toBe(true);
    expect(boxContains(seen, { west: 121.58, south: 25.02, east: 121.61, north: 25.05 })).toBe(false);
    expect(boxContains(null, seen)).toBe(false);
  });
});

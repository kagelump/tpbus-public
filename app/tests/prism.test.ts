import { describe, expect, it } from 'vitest';
import { prismFaces, signedArea, windPositive, type ProjectAlt } from '../src/core/prism';

// Oblique view: x = lon, y = -lat - 0.5 * metres (a building leans "up" the screen as it rises); depth grows with lat (away from us).
const project: ProjectAlt = (lon, lat, m, out) => {
  out[0] = lon;
  out[1] = -lat - 0.5 * m;
  out[2] = 100 + lat;
  return true;
};
const prismPolygons = (...a: Parameters<typeof prismFaces>) => prismFaces(...a).map(f => f.xy);
const square = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
  [0, 0],
];

describe('prism silhouette', () => {
  it('winds every polygon positive', () => {
    expect(signedArea(windPositive([0, 0, 0, 1, 1, 0]))).toBeGreaterThan(0);
    for (const p of prismPolygons(square, 0, 8, project)) expect(signedArea(p)).toBeGreaterThanOrEqual(0);
  });

  it('gives base ring, top ring and one quad per wall, dropping the closing vertex', () => {
    const ps = prismPolygons(square, 0, 8, project);
    expect(ps).toHaveLength(2 + 4);
    expect(ps[0]).toHaveLength(8);
    // the top ring is the base shifted up by 0.5 * 8 px
    const top = ps[1]!,
      ys = top.filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys)).toBe(-4);
    expect(Math.min(...ys)).toBe(-14);
  });

  it('covers the whole swept area: base, walls and roof', () => {
    const ps = prismPolygons(square, 0, 8, project),
      area = ps.reduce((s, p) => s + signedArea(p), 0);
    expect(area).toBeGreaterThanOrEqual(100 + 100); // two 100 px² rings, plus walls
  });

  it('drops a building with a corner behind the camera', () => {
    expect(prismFaces(square, 0, 8, (lon, lat, m, out) => ((out[0] = lon), (out[1] = lat), (out[2] = 1), lon < 10))).toEqual([]);
  });
});

describe('face depth', () => {
  it('gives each face the depth of its nearest corner, so a caller can keep the faces in front of an object', () => {
    const fs = prismFaces(square, 0, 8, project);
    expect(fs[0]!.near).toBe(100); // base ring: nearest corner at lat 0
    const walls = fs.slice(2).map(f => f.near);
    expect(walls).toEqual([100, 100, 110, 100]); // south, east, north, west walls
    // An object at depth 105 is hidden only by faces starting nearer than it: the far (north) wall is behind it.
    expect(fs.filter(f => f.near < 105)).toHaveLength(5);
  });
});

describe('buildingExtent', () => {
  it('matches the squat 3D style: 0.3 x height, capped at 26 m, 10 m default', async () => {
    const { buildingExtent } = await import('../src/core/theme');
    expect(buildingExtent({ render_height: 20 })).toEqual([0, 6]);
    expect(buildingExtent({ render_height: 200, render_min_height: 10 })).toEqual([3, 26]);
    expect(buildingExtent({})).toEqual([0, 3]);
  });
});

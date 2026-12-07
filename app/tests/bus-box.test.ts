import { describe, expect, it } from 'vitest';
import { busFootprint, busParts, partCorners, partFaces, shadeHex, BUS_LEN_M, BUS_WIDTH_M } from '../src/core/bus-box';
import type { ProjectAlt } from '../src/core/prism';

const LAT = 25,
  KX = 111195 * Math.cos((LAT * Math.PI) / 180),
  KY = 111195;
/** A camera south of the bus looking north and down, slightly from the east: x = east m + 0.3 * north m, y = -north m - 0.5 * height. */
const fromSouth: ProjectAlt = (lon, lat, h, out) => {
  const e = (lon - 121.5) * KX,
    n = (lat - LAT) * KY;
  out[0] = e + 0.3 * n;
  out[1] = -n - 0.5 * h;
  out[2] = 100 + n;
  return true;
};
const body = busParts(1, false).find(p => p.paint === 'body')!;

describe('bus box', () => {
  it('keeps the old shape: 12 m long, stripe only when asked, parts bottom to top', () => {
    expect(body.f1 - body.f0).toBeCloseTo(BUS_LEN_M);
    expect(busParts(1, false).some(p => p.paint === 'stripe')).toBe(false);
    expect(busParts(1, true).some(p => p.paint === 'stripe')).toBe(true);
    expect(busParts(2, false).find(p => p.paint === 'body')!.h).toBeCloseTo(6.4);
  });

  it('lays the footprint along the heading, counter-clockwise from above', () => {
    const north = partCorners(121.5, LAT, 0, body),
      east = partCorners(121.5, LAT, 90, body);
    const m = (c: [number, number]) => [(c[0] - 121.5) * KX, (c[1] - LAT) * KY];
    // heading north: front corners (1, 2) are 6 m north of the centre
    expect(m(north[1]!)[1]).toBeCloseTo(6, 3);
    expect(m(north[0]!)[1]).toBeCloseTo(-6, 3);
    // heading east: front corners are 6 m east
    expect(m(east[1]!)[0]).toBeCloseTo(6, 3);
  });

  it('shows the roof and only the sides facing the camera', () => {
    // Heading north, camera to the south: the rear and the right (east) side face it; the front and left do not.
    const faces = partFaces(partCorners(121.5, LAT, 0, body), body, 0, fromSouth)!;
    expect(faces).toHaveLength(3); // two sides + roof
    const ys = faces.slice(0, 2).map(f => Math.max(...f.xy.filter((_, i) => i % 2 === 1)));
    expect(Math.max(...ys)).toBeCloseTo(6 - 0.5 * 1, 1); // the rear face's bottom edge is the lowest point on screen
    // Turned round (heading south), the camera sees its front instead of its rear, and its left side.
    expect(partFaces(partCorners(121.5, LAT, 180, body), body, 180, fromSouth)).toHaveLength(3);
  });

  it('gives up when a corner is behind the camera', () => {
    expect(partFaces(partCorners(121.5, LAT, 0, body), body, 0, (lon, lat, h, out) => ((out[0] = out[1] = out[2] = 0), false))).toBeNull();
  });

  it('shades colours and clamps', () => {
    expect(shadeHex('#808080', 1)).toBe('rgb(128,128,128)');
    expect(shadeHex('#808080', 0.5)).toBe('rgb(64,64,64)');
    expect(shadeHex('#ffffff', 1.1)).toBe('rgb(255,255,255)');
  });
});

describe('busFootprint', () => {
  const metres = ([lon, lat]: [number, number]) => [(lon - 121.5) * KX, (lat - LAT) * KY] as const;
  it('is the bus outline on the ground, scaled, heading along its travel, with the windscreen at the front', () => {
    const { body, front } = busFootprint(121.5, LAT, 0, 2); // heading north, twice life size
    const [r1, f1, f2, r2] = body.map(metres);
    expect(f1![1] - r1![1]).toBeCloseTo(BUS_LEN_M * 2, 1); // length along north
    expect(Math.abs(f1![0] - f2![0])).toBeCloseTo(BUS_WIDTH_M * 2, 1); // width across
    expect(r2![1]).toBeCloseTo(r1![1], 6);
    for (const c of front.map(metres)) expect(c[1]).toBeGreaterThan(BUS_LEN_M - 2 * 2 - 0.01); // the front band is at the front
  });
  it('turns with the heading', () => {
    const [rl, fl] = busFootprint(121.5, LAT, 90, 1).body.map(metres);
    expect(fl![0] - rl![0]).toBeCloseTo(BUS_LEN_M, 1); // heading east: length along east
    expect(fl![1] - rl![1]).toBeCloseTo(0, 6);
  });
});

import { describe, it, expect } from 'vitest';
import { roundedSquareDistance, roundedSquareSdf, SDF_EDGE, SDF_PER_PX } from '../src/core/sdf-icon';

const SPEC = { side: 10, radius: 3, margin: 5, pixelRatio: 6 };
const alphaAt = (img: { width: number; data: Uint8Array }, i: number, j: number) => img.data[(j * img.width + i) * 4 + 3]!;

describe('roundedSquareDistance', () => {
  it('is 0 on the flat edge and on the rounded corner, negative inside, positive outside', () => {
    expect(roundedSquareDistance(5, 0, 5, 3)).toBeCloseTo(0);
    expect(roundedSquareDistance(0, -5, 5, 3)).toBeCloseTo(0);
    const k = 2 + 3 / Math.SQRT2; // the corner arc's point on the diagonal
    expect(roundedSquareDistance(k, k, 5, 3)).toBeCloseTo(0);
    expect(roundedSquareDistance(0, 0, 5, 3)).toBeCloseTo(-5);
    expect(roundedSquareDistance(7, 0, 5, 3)).toBeCloseTo(2);
    expect(roundedSquareDistance(5, 5, 5, 3)).toBeCloseTo(3 * Math.SQRT2 - 3); // the square's sharp corner lies outside the rounded one
  });
});

describe('roundedSquareSdf', () => {
  const img = roundedSquareSdf(SPEC);
  it('is (side + 2 margin) icon px at pixelRatio texels each, alpha only', () => {
    expect(img.width).toBe(120);
    expect(img.height).toBe(120);
    expect(img.data.length).toBe(120 * 120 * 4);
    for (let k = 0; k < img.data.length; k += 4) expect(img.data[k]! | img.data[k + 1]! | img.data[k + 2]!).toBe(0);
  });
  it("puts MapLibre's edge value (0.75) on the square's edge", () => {
    // the edge is at x = 60 + 5 * 6 = 90 texels from the left; texel centres 89.5 and 90.5 straddle it by 1/12 icon px each way
    const mid = 60,
      a = alphaAt(img, 89, mid),
      b = alphaAt(img, 90, mid);
    expect((a + b) / 2).toBeCloseTo(255 * SDF_EDGE, 0);
    expect(a).toBeGreaterThan(255 * SDF_EDGE);
    expect(b).toBeLessThan(255 * SDF_EDGE);
  });
  it('falls by 1/8 per icon px outside the edge (pixelRatio texels), so icon-halo-width means px', () => {
    const mid = 60,
      perTexel = (255 * SDF_PER_PX) / SPEC.pixelRatio;
    for (let i = 91; i < 118; i++) expect(Math.abs(alphaAt(img, i, mid) - alphaAt(img, i + 1, mid) - perTexel)).toBeLessThanOrEqual(1); // byte rounding
    expect((alphaAt(img, 91, mid) - alphaAt(img, 91 + 24, mid)) / 24).toBeCloseTo(perTexel, 1); // 4 px of distance: 1/8 each
    // 2.5 px out (a search match's halo at icon-size 1) is still above 0, so the halo is drawn there and not clipped
    expect(alphaAt(img, 90 + 2.5 * 6, mid)).toBeCloseTo(255 * (SDF_EDGE - 2.5 * SDF_PER_PX), -1);
  });
  it('is symmetric and saturates inside', () => {
    expect(alphaAt(img, 60, 60)).toBe(255);
    for (const [i, j] of [
      [10, 60],
      [60, 10],
      [5, 5],
      [100, 33],
    ] as const) {
      expect(alphaAt(img, i, j)).toBe(alphaAt(img, 119 - i, j));
      expect(alphaAt(img, i, j)).toBe(alphaAt(img, j, i));
    }
  });
  it('keeps falling to the image border, so a halo ends inside the image rather than at the quad edge', () => {
    // the outermost texel centre is margin - 1/12 icon px from the edge
    expect(alphaAt(img, 0, 60)).toBeCloseTo(255 * (SDF_EDGE - (SPEC.margin - 0.5 / SPEC.pixelRatio) * SDF_PER_PX), 0);
    expect(alphaAt(img, 0, 0)).toBe(0);
  });
});

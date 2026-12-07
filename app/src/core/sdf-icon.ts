// Distance-field icons for MapLibre's SDF path (addImage with `sdf: true`). Pure: returns raw RGBA bytes, no canvas.
//
// MapLibre does not turn an image into a distance field; its SDF shader reads the alpha channel AS the distance. Its convention
// (the same as the glyphs it draws text with): alpha 0.75 on the shape's edge, falling by 1/8 per icon px (one px of the image at
// icon-size 1, i.e. `pixelRatio` texels), so `icon-halo-width` w at icon-size s reaches alpha 0.75 - w / (8 s). Alpha cannot go below 0,
// so a halo (plus its ~1 device px of antialiasing) can reach at most 6 icon px out, and the image must leave that much room around the shape.

/** Alpha of the shape's edge, and how much alpha one icon px of distance is worth (MapLibre's symbol SDF shader). */
export const SDF_EDGE = 0.75,
  SDF_PER_PX = 1 / 8;

export interface RoundedSquareSdf {
  /** Side of the square, icon px. */
  side: number;
  /** Corner radius, icon px. */
  radius: number;
  /** Room around the square for the halo, icon px (at most 6 is ever used). */
  margin: number;
  /** Texels per icon px. */
  pixelRatio: number;
}

/** Signed distance (icon px) from a point to a centred rounded square of half-side `h` and corner radius `r`: negative inside. */
export function roundedSquareDistance(x: number, y: number, h: number, r: number): number {
  const qx = Math.abs(x) - (h - r),
    qy = Math.abs(y) - (h - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** A rounded square as a distance field, centred in a (side + 2 margin) icon px image. Only alpha carries data; RGB is 0. */
export function roundedSquareSdf({ side, radius, margin, pixelRatio }: RoundedSquareSdf): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const n = Math.round((side + 2 * margin) * pixelRatio),
    c = n / 2,
    data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      // sample at the texel's centre, in icon px from the image centre
      const d = roundedSquareDistance((i + 0.5 - c) / pixelRatio, (j + 0.5 - c) / pixelRatio, side / 2, radius);
      data[(j * n + i) * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, SDF_EDGE - d * SDF_PER_PX)));
    }
  return { width: n, height: n, data };
}

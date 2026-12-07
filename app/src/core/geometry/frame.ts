/** Local east/north metres around a reference point (equirectangular). Plenty accurate over a few km. */
export class Frame {
  private kx: number;
  private ky = 111_320;
  constructor(
    readonly lat0: number,
    readonly lon0: number,
  ) {
    this.kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  }
  x(lon: number) {
    return (lon - this.lon0) * this.kx;
  }
  y(lat: number) {
    return (lat - this.lat0) * this.ky;
  }
  lon(x: number) {
    return this.lon0 + x / this.kx;
  }
  lat(y: number) {
    return this.lat0 + y / this.ky;
  }
}
export const TO_RAD = Math.PI / 180;
/** Signed shortest turn from a to b, degrees in [-180, 180). */
export const angDiff = (a: number, b: number) => ((b - a + 540) % 360) - 180;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

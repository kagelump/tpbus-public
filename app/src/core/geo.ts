export function distM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371008.8,
    r = Math.PI / 180,
    dLat = (bLat - aLat) * r,
    dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
const B: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
export const bearingDeg = (b: string): number | null => (b in B ? B[b]! : null);
/** `(向東北)` style address suffix -> 8-way compass string; '' when absent. */
const ZH: Record<string, string> = { 東: 'E', 西: 'W', 南: 'S', 北: 'N', 東北: 'NE', 東南: 'SE', 西北: 'NW', 西南: 'SW' };
export function parseBearingFromAddress(addr: string): string {
  const m = /\(向([東西南北]{1,2})\)/.exec(addr ?? '');
  return (m && ZH[m[1]!]) || '';
}
/** The first `maxM` metres of a [lon, lat] polyline (the last point interpolated); the whole line when it is shorter. */
export function lineHead(coords: [number, number][], maxM: number): [number, number][] {
  const out: [number, number][] = coords.length ? [coords[0]!] : [];
  let left = maxM;
  for (let i = 1; i < coords.length && left > 0; i++) {
    const a = coords[i - 1]!,
      b = coords[i]!,
      d = distM(a[1], a[0], b[1], b[0]);
    if (d <= left) {
      out.push(b);
      left -= d;
      continue;
    }
    const t = left / d;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    break;
  }
  return out;
}
/** Cumulative metres at each vertex of a [lon, lat] polyline. */
export function cumLen(coords: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]!,
      b = coords[i]!;
    out.push(out[i - 1]! + distM(a[1], a[0], b[1], b[0]));
  }
  return out;
}
/** Point `s` metres along a polyline and the compass bearing of its segment there; null past either end. */
export function pointAlong(coords: [number, number][], cum: number[], s: number): { p: [number, number]; deg: number } | null {
  if (coords.length < 2 || s < 0 || s > cum[cum.length - 1]!) return null;
  let i = 1;
  while (i < cum.length - 1 && cum[i]! < s) i++;
  const a = coords[i - 1]!,
    b = coords[i]!,
    seg = cum[i]! - cum[i - 1]!,
    t = seg > 0 ? (s - cum[i - 1]!) / seg : 0;
  const dx = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180),
    dy = b[1] - a[1];
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], deg: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 };
}

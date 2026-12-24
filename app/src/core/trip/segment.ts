// How near a point is to a straight stretch of a way (the active trip's placing of the rider). Pure.
/** Metres from a point to a segment of [lon, lat] points, and how far along it the nearest point is (0 to 1). */
export function toSegment(
  p: { lat: number; lon: number },
  a: readonly [number, number],
  b: readonly [number, number],
): { m: number; t: number } {
  const kx = 111_195 * Math.cos((p.lat * Math.PI) / 180);
  const [ax, ay, bx, by] = [(a[0] - p.lon) * kx, (a[1] - p.lat) * 111_195, (b[0] - p.lon) * kx, (b[1] - p.lat) * 111_195];
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return { m: Math.hypot(ax + t * dx, ay + t * dy), t };
}

// The compass view cone: a ground wedge from the "you" dot along the phone's heading. Pure; the map layer lives in backends/gl-js/map-adapter.ts.

/**
 * On-screen length of the cone from the dot, in CSS pixels. The wedge is sized from this at the current zoom, so it stays legible at any map zoom.
 * Half of the earlier 48 px. Tilted, perspective shortens it further, so it stays small beside the dot.
 */
export const CONE_PX = 24;
/** Half the wedge's opening angle, in degrees. */
export const CONE_HALF_DEG = 30;
/** The fade: the cone is split into this many sector bands from the dot to the tip, each with its own opacity. */
export const CONE_STEPS = 8;
/** Opacity of the band next to the dot. It falls linearly to zero at the tip. */
export const CONE_ALPHA = 0.55;
const ARC_STEP_DEG = 5;

/** Metres covered by one CSS pixel at this latitude and zoom (Web Mercator). */
export function metresPerPx(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

/** Ground length of the cone at this latitude and zoom, so that it spans CONE_PX on screen. */
export function coneLengthM(lat: number, zoom: number): number {
  return CONE_PX * metresPerPx(lat, zoom);
}

/**
 * Wedge polygon from `pos` = [lon, lat] along `heading` (degrees clockwise from north), `lengthM` metres long, ±CONE_HALF_DEG wide.
 * The ring is closed and counter-clockwise (GeoJSON right-hand rule). The heading wraps: 0 and 360 give the same wedge, and a negative heading is read modulo 360.
 */
export function coneFeature(pos: [number, number], heading: number, lengthM: number): GeoJSON.Feature {
  const [lon, lat] = pos,
    mLat = 111195,
    mLon = mLat * Math.cos((lat * Math.PI) / 180);
  const ring: [number, number][] = [pos];
  for (let a = CONE_HALF_DEG; a >= -CONE_HALF_DEG - 1e-9; a -= ARC_STEP_DEG) {
    // clockwise-bearing edge first, so the ring runs counter-clockwise
    const r = ((heading + a) * Math.PI) / 180;
    ring.push([lon + (lengthM * Math.sin(r)) / mLon, lat + (lengthM * Math.cos(r)) / mLat]);
  }
  ring.push(pos);
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}

/**
 * The faded cone as non-overlapping sectors. Band i covers radii [i, i+1) / CONE_STEPS of `lengthM` and carries `a`, its fill opacity, which
 * falls linearly from CONE_ALPHA (next to the dot) toward the tip. The first band starts at the dot, so its inner edge is a single point.
 */
export function coneBands(pos: [number, number], heading: number, lengthM: number): GeoJSON.Feature[] {
  const [lon, lat] = pos,
    mLat = 111195,
    mLon = mLat * Math.cos((lat * Math.PI) / 180);
  const at = (radiusM: number, a: number): [number, number] => {
    const r = ((heading + a) * Math.PI) / 180;
    return [lon + (radiusM * Math.sin(r)) / mLon, lat + (radiusM * Math.cos(r)) / mLat];
  };
  const feats: GeoJSON.Feature[] = [];
  for (let i = 0; i < CONE_STEPS; i++) {
    const rLo = (lengthM * i) / CONE_STEPS,
      rHi = (lengthM * (i + 1)) / CONE_STEPS;
    const ring: [number, number][] = [];
    for (let a = CONE_HALF_DEG; a >= -CONE_HALF_DEG - 1e-9; a -= ARC_STEP_DEG) ring.push(at(rHi, a)); // outer arc, counter-clockwise
    if (rLo > 0)
      for (let a = -CONE_HALF_DEG; a <= CONE_HALF_DEG + 1e-9; a += ARC_STEP_DEG) ring.push(at(rLo, a)); // inner arc back
    else ring.push(pos);
    ring.push(ring[0]!);
    feats.push({
      type: 'Feature',
      properties: { a: CONE_ALPHA * (1 - (i + 0.5) / CONE_STEPS) },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
  }
  return feats;
}

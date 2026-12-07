// Phone compass heading from DeviceOrientation events. Pure: the browser/native wiring lives in data/heading.ts.
export interface OrientationLike {
  /** iOS: degrees clockwise from magnetic north, already tilt-compensated. */
  webkitCompassHeading?: number | null;
  /** Android `deviceorientationabsolute`: rotation about z, counter-clockwise from north. Relative events (absolute === false) have no north. */
  alpha?: number | null;
  absolute?: boolean;
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const normDeg = (d: number): number => ((d % 360) + 360) % 360;

/** Degrees clockwise from north the top of the phone points to, or null when the event carries no usable north. */
export function compassHeading(e: OrientationLike): number | null {
  if (finite(e.webkitCompassHeading)) return normDeg(e.webkitCompassHeading);
  if (finite(e.alpha) && e.absolute === true) return normDeg(360 - e.alpha);
  return null;
}
/** Signed shortest turn from a to b in (-180, 180]. */
export const angleDelta = (a: number, b: number): number => {
  const d = normDeg(b - a);
  return d > 180 ? d - 360 : d;
};

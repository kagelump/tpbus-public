// Which renderer owns the buses, and how often it refreshes them, in one place: the canvas draws a dot per bus at every zoom, and the map's
// own layers draw the same dots where the canvas is switched off. Kept pure and separate from BusLayer so both can be tested without a map.
import { tune } from '../../ui/tune';

/** The zoom thresholds: below `min` nothing is drawn; below `mid` the dots are refreshed on a zoom-dependent interval (see `dotInterval`). */
export interface BusBands {
  min: number;
  mid: number;
}
/** The bands from the tune panel, read at call time (the sliders can move them under a running layer). */
export const busBands = (): BusBands => ({ min: tune.busMinZoom!, mid: tune.busMidZoom! });

export interface BusMode {
  /** False below `busMinZoom`: a whole city of buses is not worth drawing. */
  show: boolean;
  /** Far out: one dot per bus, refreshed on `dotInterval`, with no labels and no report dots. */
  far: boolean;
  /** The screen-space canvas owns this frame. */
  overlay: boolean;
}

/** Which renderer draws the buses at this camera. The canvas and the map layers must hand over in the same frame, so the decision is made once, before any cadence check. */
export function busMode(z: number, fleet: boolean, overlayOff: boolean, b: BusBands = busBands()): BusMode {
  const show = !fleet || z >= b.min;
  return { show, far: fleet && z < b.mid, overlay: show && !overlayOff };
}

/** From this zoom the canvas draws each bus as a 3D box (BUS_SCALE times real size) instead of a dot: closer in, a dot hides which way
 *  a bus faces and how it sits among the 3D buildings. The stop view opens at about 16.75. */
export const BUS_SOLID_ZOOM = 16.5,
  BUS_SCALE = 2;
export const busSolid = (z: number) => z >= BUS_SOLID_ZOOM;

/** A city bus is this fast: the speed the far-zoom cadence is sized for (m/s). */
export const BUS_MPS = 12;
/** A dot may move this far between two refreshes before the step is worth a repaint (screen px). */
export const DOT_STEP_PX = 1.5;
/** The refresh interval is clamped to this range (ms): never slower than the old once-a-second far band, never faster than 4 fps. */
export const DOT_MIN_MS = 250,
  DOT_MAX_MS = 1000;

/** Ground metres per screen pixel at a zoom and latitude (the Web Mercator equirectangular approximation, good enough for a cadence). */
export const metersPerPixel = (z: number, lat: number) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);

/**
 * How often to refresh the dots that are too far out for display frames. Sizing this by zoom instead of stepping straight from 12 fps to
 * 1 fps keeps a fast bus from jumping: a dot is repainted once it would have moved `DOT_STEP_PX`, so just below `busMidZoom` (where a bus
 * covers ~3 px a second) the refresh is ~2.5 fps and the step stays under two pixels.
 */
export function dotInterval(z: number, lat: number): number {
  const ms = ((DOT_STEP_PX * metersPerPixel(z, lat)) / BUS_MPS) * 1000;
  return Math.round(Math.min(DOT_MAX_MS, Math.max(DOT_MIN_MS, ms)));
}

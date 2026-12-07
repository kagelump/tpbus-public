// Where the map opens at launch, before any location fix: the free-map view you last left, so the first screen (and its tiles, usually still
// cached) is already about right. It opens flat and north up whatever the saved tilt and turn: a launch is a fresh look at the map, and the
// 3D view (the compass-following one) comes back only through ◎ when you prefer it (settings.map3d). Pure; times are epoch ms.
import type { Camera } from './scene';
import { inCoverage } from './nearby';

export const VIEW_KEY = 'tpbus.launchView.v1';
/** Older than this, a saved view says little about where you are now. */
export const VIEW_MAX_AGE_MS = 30 * 24 * 3600_000;

export interface SavedView {
  camera: Camera;
  at: number;
}

function validCamera(c: unknown): c is Camera {
  if (!c || typeof c !== 'object') return false;
  const { center, zoom, pitch, bearing } = c as Partial<Camera>;
  return (
    Array.isArray(center) &&
    center.length === 2 &&
    center.every(Number.isFinite) &&
    [zoom, pitch, bearing].every(Number.isFinite) &&
    inCoverage(center[1], center[0]) &&
    zoom! >= 10 &&
    zoom! <= 20 &&
    pitch! >= 0 &&
    pitch! <= 70
  );
}

/** A stored view that is still worth opening at (its place and zoom, flat and north up), or null. */
export function readSavedView(raw: string | null, now: number): SavedView | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SavedView>;
    if (!validCamera(v.camera) || !Number.isFinite(v.at) || now - v.at! > VIEW_MAX_AGE_MS || v.at! > now + 60_000) return null;
    return { camera: { center: v.camera.center, zoom: v.camera.zoom, pitch: 0, bearing: 0 }, at: v.at! };
  } catch {
    return null;
  }
}

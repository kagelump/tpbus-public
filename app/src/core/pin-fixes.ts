// Stop pins moved to the kerb where the city's coordinate is clearly in the road (public/geo/pin-fixes.json, built offline by
// scripts/build-pin-fixes.mjs; the rule is in scripts/stop-pin-snap.mjs). A fix names the coordinate it corrects: when the city moves the
// stop, its new coordinate no longer matches and the fix is ignored, so a stale fix can never move a stop the city has already fixed.
import type { StaticIndex } from './types';

type LL = [number, number];
/** One moved pin: the source's own coordinate (`from`, exact) and where the pin goes (`to`), both [lon, lat]. */
export interface PinFix {
  id: string;
  from: LL;
  to: LL;
}
export interface PinFixFile {
  fixes: PinFix[];
}

/** About 1 cm: the source's coordinate must be the one the fix was made for. */
const SAME = 1e-7;

/** The index with each fixed location's pin moved, when the location still has the coordinate the fix corrects. Returns the same object when nothing moves. */
export function applyPinFixes(index: StaticIndex, fixes: readonly PinFix[] | null | undefined): StaticIndex {
  if (!fixes?.length) return index;
  let locations: StaticIndex['locations'] | null = null;
  for (const f of fixes) {
    const l = index.locations[f.id];
    if (!l || Math.abs(l.lon - f.from[0]) > SAME || Math.abs(l.lat - f.from[1]) > SAME) continue;
    locations ??= { ...index.locations };
    locations[f.id] = { ...l, lon: f.to[0], lat: f.to[1] };
  }
  return locations ? { ...index, locations } : index;
}

/** The fixes in a pin-fixes.json body, or [] when it is not one (a missing or broken file must never stop the index loading). */
export function readPinFixes(body: unknown): PinFix[] {
  const list = (body as PinFixFile | null)?.fixes;
  if (!Array.isArray(list)) return [];
  const ll = (v: unknown): v is LL => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n));
  return list.filter((f): f is PinFix => !!f && typeof f.id === 'string' && ll(f.from) && ll(f.to));
}

// The stop catalog a native map renderer ships with: every boarding side in the city, as the app groups them into places. The renderer
// draws the city's stops from it, so the page sends only the few sides whose look depends on what is open (renderer contract §17, #270).
// Pure: built from a StaticIndex by scripts/build-stop-catalog.mjs (and build-seed.mjs) into the iOS app bundle.
import { groupPlaces } from './group';
import type { Place, StaticIndex } from './types';

/** One boarding side: `[placeId, locationId, lon, lat, name, nameEn, weight]` (nameEn '' when the feed has none). */
export type StopCatalogRow = [placeId: string, locationId: string, lon: number, lat: number, name: string, nameEn: string, weight: number];

export interface StopCatalogFile {
  /** FNV-1a (32-bit, hex) of the sides: equal version, equal sides. */
  version: string;
  /** When the source index was built (ms epoch). */
  builtAt: number;
  sides: StopCatalogRow[];
}

/** A place's label priority: the route visits across its sides (a busy intersection outranks a single-side stop). */
export function placeVisitWeight(index: Pick<StaticIndex, 'visitsByLocation'>, p: Place): number {
  return p.locations.reduce((s, l) => s + (index.visitsByLocation[l.id]?.length ?? 0), 0);
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function buildStopCatalog(index: StaticIndex): StopCatalogFile {
  const sides: StopCatalogRow[] = [];
  for (const p of groupPlaces(Object.values(index.locations))) {
    const w = placeVisitWeight(index, p);
    for (const l of p.locations) sides.push([p.id, l.id, round6(l.lon), round6(l.lat), p.name, p.nameEn ?? '', w]);
  }
  return { version: fnv1a(JSON.stringify(sides)), builtAt: index.builtAt, sides };
}

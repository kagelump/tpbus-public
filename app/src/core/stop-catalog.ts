// The stop catalog a native map renderer ships with: every boarding side in the city, as the app groups them into places. The renderer
// draws the city's stops from it, so the page sends only the few sides whose look depends on what is open (renderer contract §17).
// Pure: built from a StaticIndex by scripts/build-stop-catalog.mjs (and build-seed.mjs) into the iOS app bundle. The scheduled regions'
// stops are catalogs of their own, one file a region, made from the web bundle when it is copied into the iOS app
// (scripts/build-region-stops.mjs).
import { groupPlaces, mapPlaces } from './group';
import { INTERCITY_SOURCE, withScheduled, type IntercityBundle } from './intercity';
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

function catalogOf(index: StaticIndex, places: readonly Place[], builtAt: number): StopCatalogFile {
  const sides: StopCatalogRow[] = [];
  for (const p of mapPlaces(places)) {
    const w = placeVisitWeight(index, p);
    for (const l of p.locations) sides.push([p.id, l.id, round6(l.lon), round6(l.lat), p.name, p.nameEn ?? '', w]);
  }
  return { version: fnv1a(JSON.stringify(sides)), builtAt, sides };
}

export function buildStopCatalog(index: StaticIndex): StopCatalogFile {
  return catalogOf(index, groupPlaces(Object.values(index.locations)), index.builtAt);
}

/** The catalog files beside the scheduled bundles, by region (`kl`: the boot bundle's coach stops). Swift: `StopRegions.file(of:)`. */
export const regionCatalogFile = (region: string): string => `stops-${region}.json`;

/**
 * What a scheduled bundle adds to the map: every side of every place the bundle has a kerb of, grouped as the page groups them with the
 * bundle laid over the city index and the boot bundle. A side the city's catalog also has comes again, as its place may have grown or
 * got busier: the renderer takes the region's row for it (`StopCatalog.merged`).
 */
export function buildRegionCatalog(city: StaticIndex, boot: IntercityBundle | null, bundle: IntercityBundle): StopCatalogFile {
  const index = withScheduled(city, boot && boot !== bundle ? [boot, bundle] : [bundle]);
  const places = groupPlaces(Object.values(index.locations)).filter(p => p.locations.some(l => Object.hasOwn(bundle.locations, l.id)));
  return catalogOf(index, places, Date.parse(bundle.builtAt) || 0);
}

/**
 * Every region catalog the bundles give, by region: the boot bundle's as `kl`, then each manifest region whose file reads (`read` returns
 * null for a region without one).
 */
export function* regionCatalogs(
  city: StaticIndex,
  boot: IntercityBundle | null,
  regions: readonly { id: string }[],
  read: (region: string) => IntercityBundle | null,
): Generator<[region: string, catalog: StopCatalogFile]> {
  if (boot) yield [INTERCITY_SOURCE, buildRegionCatalog(city, null, boot)];
  for (const { id } of regions) {
    const bundle = read(id);
    if (bundle) yield [id, buildRegionCatalog(city, boot, bundle)];
  }
}

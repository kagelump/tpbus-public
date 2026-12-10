// The scheduled layer's regions (docs/architecture/data-services.md, "Scheduled regions on demand"): the manifest
// `geo/sched/regions.json` names each region's bundle file, its bounding box and the id sources it owns. The page asks the data core
// for the regions in view and for those that own the ids it is about to show (favourites, a deep link); the core keeps at most
// MAX_REGIONS of them loaded. A region that is not loaded is "not loaded", never "no service". Pure.
import { isScheduledId, sourceOfId } from './intercity';

export const REGIONS_FORMAT = 'sched-regions/1';
/** The manifest's path, next to the seed. */
export const REGIONS_MANIFEST = 'geo/sched/regions.json';
/** Regions kept loaded at once besides the boot bundle (`kl`); the least recently asked for is dropped first. */
export const MAX_REGIONS = 6;
/** Below this zoom the map shows too much of the island to load what it shows. */
export const REGION_MIN_ZOOM = 8;

export interface SchedRegion {
  id: string;
  name: string;
  nameEn: string;
  /** [west, south, east, north], degrees. */
  bbox: [number, number, number, number];
  /** The bundle, relative to the seed's URL. */
  file: string;
  /** The id sources (prefixes) this region owns. A source several regions list (`thb`, the island's coaches) is owned by none. */
  sources: string[];
}
export interface RegionManifest {
  format: typeof REGIONS_FORMAT;
  regions: SchedRegion[];
}
export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

const isRegion = (r: unknown): r is SchedRegion => {
  const x = r as Partial<SchedRegion> | null;
  return (
    !!x &&
    typeof x.id === 'string' &&
    !!x.id &&
    typeof x.file === 'string' &&
    Array.isArray(x.bbox) &&
    x.bbox.length === 4 &&
    x.bbox.every(n => typeof n === 'number' && Number.isFinite(n)) &&
    Array.isArray(x.sources) &&
    x.sources.every(s => typeof s === 'string')
  );
};

/** The manifest's regions, or none (a missing file, the dev server's index.html, an unknown format). A malformed row is left out. */
export function regionManifest(raw: unknown): SchedRegion[] {
  const m = raw as Partial<RegionManifest> | null;
  if (!m || typeof m !== 'object' || m.format !== REGIONS_FORMAT || !Array.isArray(m.regions)) return [];
  return m.regions.filter(isRegion).map(r => ({ ...r, name: String(r.name ?? r.id), nameEn: String(r.nameEn ?? r.name ?? r.id) }));
}

/** The regions whose box meets the visible bounds; none below REGION_MIN_ZOOM. */
export function regionsInView(regions: readonly SchedRegion[], b: Bounds | null, zoom: number): string[] {
  if (!b || zoom < REGION_MIN_ZOOM) return [];
  return regions.filter(({ bbox: [w, s, e, n] }) => w <= b.east && e >= b.west && s <= b.north && n >= b.south).map(r => r.id);
}

/**
 * The regions owning these ids' sources (route, stop and location ids, or `place:` ids): only scheduled-layer ids, and only a source
 * exactly one region lists. A shared source (`thb`) names no region: which counties carry that coach is not in the manifest.
 */
export function regionsOfIds(regions: readonly SchedRegion[], ids: readonly string[]): string[] {
  const owner = new Map<string, string | null>();
  for (const r of regions) for (const s of r.sources) owner.set(s, owner.has(s) ? null : r.id);
  const out = new Set<string>();
  for (const raw of ids) {
    const id = raw.startsWith('place:') ? raw.slice('place:'.length) : raw;
    if (!isScheduledId(id)) continue;
    const region = owner.get(sourceOfId(id));
    if (region) out.add(region);
  }
  return [...out];
}

/**
 * Least-recently-ensured bookkeeping: `order` (oldest first) with `asked` moved to the end, and the regions to drop so at most `max`
 * remain. A region in `asked` is never dropped, even when `asked` alone is more than `max`.
 */
export function touchRegions(
  order: readonly string[],
  asked: readonly string[],
  max = MAX_REGIONS,
): { order: string[]; evicted: string[] } {
  const keep = new Set(asked);
  const next = [...order.filter(id => !keep.has(id)), ...keep];
  const evicted: string[] = [];
  for (const id of next) {
    if (next.length - evicted.length <= max) break;
    if (!keep.has(id)) evicted.push(id);
  }
  return { order: next.filter(id => !evicted.includes(id)), evicted };
}

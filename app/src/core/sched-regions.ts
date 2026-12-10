// The scheduled layer's regions (docs/architecture/data-services.md, "Scheduled regions on demand"): the manifest
// `geo/sched/regions.json` names each region's bundle file, its bounding box and the id sources it owns. The page asks the data core
// for the regions in view and for those that own the ids it shows (favourites, the open route or stop, a deep link); the core keeps at
// most MAX_REGIONS of them loaded. A region that is not loaded is "not loaded", never "no service". Pure.
import { isScheduledId, sourceOfId } from './intercity';

export const REGIONS_FORMAT = 'sched-regions/1';
/** The manifest's path, next to the seed. */
export const REGIONS_MANIFEST = 'geo/sched/regions.json';
/** Regions kept loaded at once besides the boot bundle (`kl`); the least recently asked for is dropped first. */
export const MAX_REGIONS = 6;
/** Below this zoom the map shows too much of the island to load what it shows. */
export const REGION_MIN_ZOOM = 8;
/** At most this many regions are asked for the view at once (the one under the view's centre first, then the most overlapped). */
export const REGION_VIEW_MAX = 3;
/** A region not under the view's centre is asked for the view only when its box covers at least this fraction of the view. */
export const REGION_VIEW_MIN_OVERLAP = 0.2;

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
/**
 * A source several regions carry (`thb`, the island's coaches, copied into every county they stop in): for each id, the regions that
 * carry it, keyed by the id without its source (`thb:R1818` → `R1818`; a stop `thb:T123.0` → `T123.0`, else `T123`; a location
 * `thb:L5` → `L5`). Any one of them serves; the first is loaded unless another is already.
 */
export type SharedIds = Record<string, string[]>;
export interface RegionManifest {
  format: typeof REGIONS_FORMAT;
  regions: SchedRegion[];
  /** By source (`thb`). Absent: no shared source. */
  shared?: Record<string, SharedIds>;
}
/** The manifest as read: its valid regions, and the shared sources' id → regions maps. */
export interface Regions {
  regions: SchedRegion[];
  shared: Record<string, SharedIds>;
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

export const NO_REGIONS: Regions = { regions: [], shared: {} };

/**
 * The manifest's regions and shared ids, or none (a missing file, the dev server's index.html, an unknown format). A malformed row is
 * left out, and so is a shared entry that is not a list of region ids.
 */
export function regionManifest(raw: unknown): Regions {
  const m = raw as Partial<RegionManifest> | null;
  if (!m || typeof m !== 'object' || m.format !== REGIONS_FORMAT || !Array.isArray(m.regions)) return NO_REGIONS;
  const regions = m.regions.filter(isRegion).map(r => ({ ...r, name: String(r.name ?? r.id), nameEn: String(r.nameEn ?? r.name ?? r.id) }));
  const shared: Record<string, SharedIds> = {};
  if (m.shared && typeof m.shared === 'object')
    for (const [source, ids] of Object.entries(m.shared)) {
      if (!ids || typeof ids !== 'object') continue;
      const map: SharedIds = {};
      for (const [id, rs] of Object.entries(ids))
        if (Array.isArray(rs) && rs.length && rs.every(r => typeof r === 'string')) map[id] = rs as string[];
      shared[source] = map;
    }
  return { regions, shared };
}

/**
 * The regions to load for the view, at most `max`: none below REGION_MIN_ZOOM; first the region whose box holds the view's centre, then
 * those whose box covers at least REGION_VIEW_MIN_OVERLAP of the view, the most overlapped first. At zoom 8 a phone's view can meet a
 * dozen county boxes; this keeps the ask to the ones the rider is looking at.
 */
export function regionsInView(regions: readonly SchedRegion[], b: Bounds | null, zoom: number, max = REGION_VIEW_MAX): string[] {
  if (!b || zoom < REGION_MIN_ZOOM || max <= 0) return [];
  const cx = (b.west + b.east) / 2,
    cy = (b.south + b.north) / 2,
    area = Math.max((b.east - b.west) * (b.north - b.south), 1e-12);
  return regions
    .map(({ id, bbox: [w, s, e, n] }) => {
      const ow = Math.min(e, b.east) - Math.max(w, b.west),
        oh = Math.min(n, b.north) - Math.max(s, b.south);
      const overlap = ow > 0 && oh > 0 ? (ow * oh) / area : 0;
      return { id, centre: w <= cx && cx <= e && s <= cy && cy <= n, overlap };
    })
    .filter(r => r.centre || r.overlap >= REGION_VIEW_MIN_OVERLAP)
    .sort((a, b) => Number(b.centre) - Number(a.centre) || b.overlap - a.overlap)
    .slice(0, max)
    .map(r => r.id);
}

/**
 * The regions that serve these ids (route, stop and location ids, or `place:` ids; city ids name none). A source exactly one region
 * lists is that region's. A shared source (`thb`) is looked up in the manifest's `shared` map (a stop id with a direction suffix, `T123.0`,
 * also as `T123`): of the regions listed, one already in `prefer` (loaded), else the first. An id found nowhere names no region.
 */
export function regionsOfIds({ regions, shared }: Regions, ids: readonly string[], prefer: readonly string[] = []): string[] {
  const owner = new Map<string, string | null>();
  for (const r of regions) for (const s of r.sources) owner.set(s, owner.has(s) ? null : r.id);
  const known = new Set(regions.map(r => r.id));
  const out = new Set<string>();
  for (const raw of ids) {
    const id = raw.startsWith('place:') ? raw.slice('place:'.length) : raw;
    if (!isScheduledId(id)) continue;
    const source = sourceOfId(id);
    const region = owner.get(source);
    if (region) {
      out.add(region);
      continue;
    }
    const map = shared[source];
    if (!map) continue;
    const local = id.slice(source.length + 1);
    const listed = (map[local] ?? map[local.replace(/\.[^.]*$/, '')] ?? []).filter(r => known.has(r));
    const pick = listed.find(r => out.has(r) || prefer.includes(r)) ?? listed[0];
    if (pick) out.add(pick);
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

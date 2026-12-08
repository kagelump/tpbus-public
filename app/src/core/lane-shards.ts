// Stop lanes ship as LANE_SHARDS small files (public/geo/lanes/<n>.json) so opening a stop fetches and keeps only the shard its boarding
// locations fall in, not the whole 8 MB bundle. Shared by the app (services/geo-bundles.ts) and the build (scripts/build-lane-shards.mjs): changing
// the hash or the count changes which file a stop's lanes are in, so rebuild the shards with the script after any change here.

/** Shard count: about 100–140 KB of JSON per shard for the two cities' ~11,500 locations. */
export const LANE_SHARDS = 64;

/** Shard of a location id (`tpe:L6017`, `ntpc:...`): FNV-1a (32-bit) over its UTF-16 code units, modulo `n`. Stable across builds and runtimes. */
export function laneShard(lid: string, n = LANE_SHARDS): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < lid.length; i++) h = Math.imul(h ^ lid.charCodeAt(i), 0x01000193);
  return (h >>> 0) % n;
}

/** One lane as the app draws it (services/geo-bundles `lanesFor`). `w`: highlight width in metres; set for second-pass lanes on narrow
 *  service roads / links (else the fixed wash width applies). */
export interface LaneBranch {
  k: 'in' | 'out';
  coords: [number, number][];
  w?: number;
}
/** One lane feature as shipped: `lid` is the location id, `w` the highlight width in metres for second-pass lanes (see LaneBranch). */
export interface LaneFeature {
  lid: string;
  k: 'in' | 'out';
  w?: number;
  /** Metres the lane was moved sideways (left of travel) to centre it on the route lines serving the stop (scripts/align-stop-lanes.mjs). */
  a?: number;
  /** The exact translation applied for `a`, metres [east, north]: the alignment step undoes it before realigning. */
  d?: [number, number];
  coords: [number, number][];
}
/** The lanes bundle: licence / snapshot / assumption header (ODbL attribution travels with every file) plus the features. */
export interface LaneDoc {
  license: string;
  snapshot?: string;
  assumption?: string;
  features: LaneFeature[];
  [k: string]: unknown;
}

/** Split a lanes bundle into `n` shard documents (index = shard number; every shard exists, possibly empty). Each keeps the bundle's header,
 *  adds `shard` / `shards`, and keeps its features in their original order. */
export function splitLaneShards(doc: LaneDoc, n = LANE_SHARDS): LaneDoc[] {
  const { features, ...header } = doc;
  const out: LaneDoc[] = Array.from({ length: n }, (_, shard) => ({ ...header, shard, shards: n, features: [] }));
  for (const f of features) out[laneShard(f.lid, n)]!.features.push(f);
  return out;
}

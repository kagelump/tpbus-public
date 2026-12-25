// Measured bus ride times for the journey planner. The network's own estimate (network.ts: straight-line distance, a detour factor and
// a flat speed) is off by a third of the ride at the median; observed GPS (scripts/build-ride-times.ts, from the observatory's passes)
// does better. The pack the app ships (public/geo/ride-times.json) holds, per route direction:
// - a shape: each stop-to-stop hop's observed ÷ estimated time over the day (a slow stretch through a market, a fast expressway);
// - a ratio per time bucket (weekday or weekend, by hour band): how the whole route runs then (peak traffic, an empty late evening);
// - the observed headway per bucket, for routes that publish none.
// A hop's time is the estimate × its shape × the bucket's ratio. Route directions the pack does not know take the bucket's citywide
// ratio. Pure: the caller loads the file.
import type { Pattern, TransitNetwork } from './network';

/** Weekday hour bands [from, to) (local hours); the same bands again for weekends. Must match the pack's `bands`. */
export const RIDE_BANDS: readonly (readonly [number, number])[] = [
  [0, 7],
  [7, 9],
  [9, 16],
  [16, 19],
  [19, 22],
  [22, 24],
];
export const RIDE_BUCKETS = RIDE_BANDS.length * 2;
/** Ratios are stored as bytes: value ÷ RATIO_SCALE (1 … 255 → 0.016 … 3.98; 0: not measured). */
export const RATIO_SCALE = 64;

/** The bucket of a time (epoch ms): weekday bands 0…5, weekend 6…11. Public holidays count as weekdays: how fast buses run then is not measured. */
export function rideBucket(ms: number): number {
  // Taipei local time (UTC+8 all year), as timing.ts taipeiLocal; not imported from there, so this module (lazy, with the planner's
  // ride-time pack) does not pull timing.ts into its chunk and that chunk into the launch.
  const local = Math.floor(ms / 1000) + 8 * 3600;
  const days = Math.floor(local / 86400);
  const h = (local - days * 86400) / 3600;
  const weekday = (days + 4) % 7; // 1970-01-01 was a Thursday
  const band = Math.max(
    0,
    RIDE_BANDS.findIndex(([a, b]) => h >= a && h < b),
  );
  return (weekday === 0 || weekday === 6 ? RIDE_BANDS.length : 0) + band;
}

/** The file as stored. `p`: route direction (`<routeId>:<direction>`) → [positions, shape, bucket ratios, headway minutes]. */
export interface RideTimesFile {
  v: 1;
  bands: [number, number][];
  /** Citywide ratio per bucket, × RATIO_SCALE. */
  global: number[];
  /**
   * Hex bytes (two digits each; hex, not base64, which secret scanners take for keys): shape (positions − 1), ratios (RIDE_BUCKETS),
   * headways (RIDE_BUCKETS, minutes; 0: none seen).
   * A 0 shape byte is a hop not measured: its ratio alone applies. A change to the network's estimate of a hop needs a new fit, or each
   * byte scaled by old ÷ new estimate, as the packs of December 2026 were (their first hops had been fitted against a flat minute).
   */
  p: Record<string, [n: number, shape: string, ratios: string, headways: string]>;
}

export interface RideTimes {
  global: Float64Array;
  routes: Map<string, { shape: Uint8Array; ratios: Uint8Array; headways: Uint8Array }>;
}

function bytes(hex: string): Uint8Array {
  if (hex.length % 2 || /[^0-9a-f]/.test(hex)) throw new Error('not hex bytes');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** The pack in a parsed ride-times.json, or null when it is not one (another version, other bands). Malformed rows are skipped. */
export function parseRideTimes(json: unknown): RideTimes | null {
  const f = json as Partial<RideTimesFile> | null;
  if (!f || f.v !== 1 || !Array.isArray(f.global) || f.global.length !== RIDE_BUCKETS || !f.p) return null;
  if (JSON.stringify(f.bands) !== JSON.stringify(RIDE_BANDS)) return null;
  const routes: RideTimes['routes'] = new Map();
  for (const [key, row] of Object.entries(f.p)) {
    try {
      const [n, s, r, h] = row;
      const shape = bytes(s),
        ratios = bytes(r),
        headways = bytes(h);
      if (shape.length !== n - 1 || ratios.length !== RIDE_BUCKETS || headways.length !== RIDE_BUCKETS) continue;
      routes.set(key, { shape, ratios, headways });
    } catch {
      continue;
    }
  }
  return { global: Float64Array.from(f.global, x => x / RATIO_SCALE), routes };
}

/** One pack from several files (one per city): their route directions together, the first file's citywide ratios. */
export function mergeRideTimes(packs: readonly (RideTimes | null)[]): RideTimes | null {
  const got = packs.filter((p): p is RideTimes => !!p);
  if (!got.length) return null;
  const routes: RideTimes['routes'] = new Map();
  for (const p of got) for (const [k, v] of p.routes) routes.set(k, v);
  return { global: got[0]!.global, routes };
}

/**
 * The network with each bus pattern's times as measured for `bucket` (rail and unknown route directions keep theirs, scaled by the
 * citywide ratio for buses). A new network sharing everything but the patterns; the caller keeps one per bucket it plans in.
 */
export function timedNetwork(net: TransitNetwork, rt: RideTimes, bucket: number): TransitNetwork {
  const global = rt.global[bucket]! || 1;
  const patterns = net.patterns.map((p): Pattern => {
    if (p.rail) return p;
    const m = rt.routes.get(`${p.routeId}:${p.direction}`);
    const at = new Float64Array(p.at.length);
    const ratio = m && m.ratios[bucket] ? m.ratios[bucket]! / RATIO_SCALE : global;
    const ok = m && m.shape.length === p.at.length - 1;
    for (let i = 1; i < at.length; i++) {
      const shape = ok && m.shape[i - 1] ? m.shape[i - 1]! / RATIO_SCALE : 1;
      at[i] = at[i - 1]! + (p.at[i]! - p.at[i - 1]!) * (p.published?.[i] ? 1 : shape * ratio);
    }
    const h = m?.headways[bucket];
    return { ...p, at, ...(h ? { measuredHeadwayMin: h } : {}) };
  });
  return { ...net, patterns };
}

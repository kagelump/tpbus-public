// MRT and light-rail fares: each operator's station-to-station table (public/geo/metro-fares.json, built by scripts/build-metro-fares.mjs
// from TDX Rail/Metro/ODFare), as a fare scheme for the planner's train rides. Pure.
//
// Rules:
// - A train ride is priced by where the rider enters and leaves the fare gates: a change of line inside the paid area is the same ride
//   (core/planner/fares.ts joins them), so 頂埔 → 台北車站 → 淡水 is one 頂埔 → 淡水 fare.
// - Only adult fares by stored-value card ship (the planner's default rider). Other ticket classes are unknown (`noPriceForClass`).
//   Taipei Metro lists only single-journey fares; an adult pays the same by card (the build script says why).
// - A ride that stays inside the gates from one operator's line to another's (Taipei Metro ↔ the Circular or Sanying line at 板橋, 大坪林,
//   頂埔 …) pays one through fare that no table holds: unknown (`throughFare`), never the sum of two fares.
// - The bus ↔ MRT transfer discount is the bus scheme's rule (greater-taipei.ts); this scheme adds no trip-level rules.
import type { FareScheme } from './scheme';
import { provenanceOf } from './scheme';
import type { FareLegInput, FareReason, FareSource, LegFare, RiderProfile } from './types';
import { one } from './types';

/** The planner's authority for every train ride (core/planner/fares.ts). */
export const METRO_AUTHORITY = 'metro';
/** Bump when the rules above change (not when the tables do). */
export const METRO_FARE_VERSION = 'metro-2026-12-19';

/** One operator's table: adult card fares between its stations, the same both ways. */
export interface MetroOperatorFares {
  id: string;
  /** The source's own update date (YYYY-MM-DD). */
  updatedAt: string;
  stations: readonly string[];
  /** The upper triangle, row by row: the fare between stations i < j at `tri(i, j)`; 0 where the operator lists none. */
  fares: ArrayLike<number>;
}

export interface MetroFareData {
  snapshot: string;
  operators: readonly MetroOperatorFares[];
}

/** The fare data in a parsed metro-fares.json, or null when the file is not one. A table whose size does not match is skipped. */
export function parseMetroFares(json: unknown): MetroFareData | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as { version?: unknown; snapshot?: unknown; operators?: unknown };
  if (j.version !== 1 || !Array.isArray(j.operators)) return null;
  const operators: MetroOperatorFares[] = [];
  for (const row of j.operators) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const [id, updatedAt, stations, fares] = row as unknown[];
    if (typeof id !== 'string' || !Array.isArray(stations) || !stations.every(s => typeof s === 'string')) continue;
    if (!Array.isArray(fares) || !fares.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) continue;
    const n = stations.length;
    if (fares.length !== (n * (n - 1)) / 2) continue;
    operators.push({
      id,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
      stations: stations as string[],
      fares: Int16Array.from(fares as number[]),
    });
  }
  return { snapshot: typeof j.snapshot === 'string' ? j.snapshot : '', operators };
}

/** Index of the pair i < j in an n-station triangle. */
const tri = (n: number, i: number, j: number): number => i * n - (i * (i + 1)) / 2 + (j - i - 1);

/** The scheme for the planner's train rides. A ride's stations are its `stopIds` from `boarding` to `alighting` (TDX StationIDs): the
 *  stations it enters and leaves by, and on a ride joined across a change of line, the stations it changed at. */
export function metroFareScheme(data: MetroFareData): FareScheme {
  const where = new Map<string, { op: MetroOperatorFares; ix: number }>();
  for (const op of data.operators)
    op.stations.forEach((s, ix) => {
      if (!where.has(s)) where.set(s, { op, ix });
    });
  const source = (op: MetroOperatorFares): FareSource => ({
    name: `TDX Rail/Metro/ODFare/${op.id} (snapshot ${data.snapshot})`,
    updatedAt: op.updatedAt,
  });

  const scheme: FareScheme = {
    id: 'greater-taipei-metro',
    version: METRO_FARE_VERSION,
    authorities: [METRO_AUTHORITY],
    legFare: (leg, rider) => legFare(leg, rider),
    transfers: [],
    passes: [],
  };

  function legFare(leg: FareLegInput, rider: RiderProfile): LegFare {
    const unknown = (reasons: FareReason[], op?: MetroOperatorFares): LegFare => ({
      status: 'unknown',
      reasons,
      provenance: provenanceOf(scheme, op ? [source(op)] : []),
    });
    if (leg.mode !== 'metro') return unknown(['noScheme']);
    const ids = leg.stopIds.slice(leg.boarding, leg.alighting + 1);
    const from = where.get(ids[0] ?? ''),
      to = where.get(ids[ids.length - 1] ?? '');
    if (!from || !to || ids.length < 2) return unknown(['noFareData']);
    // Every station the ride enters, changes at or leaves by must be one operator's: else it pays a through fare.
    if (ids.some(s => where.get(s)?.op !== from.op)) return unknown(['throughFare'], from.op);
    if (rider.fareClass !== 'adult' || rider.payment !== 'card') return unknown(['noPriceForClass'], from.op);
    if (from.ix === to.ix) return unknown(['noFareData'], from.op);
    const [i, j] = from.ix < to.ix ? [from.ix, to.ix] : [to.ix, from.ix];
    const price = from.op.fares[tri(from.op.stations.length, i, j)] ?? 0;
    if (!price) return unknown(['noFareData'], from.op);
    return { status: 'exact', price: one(price), reasons: [], provenance: provenanceOf(scheme, [source(from.op)]) };
  }
  return scheme;
}

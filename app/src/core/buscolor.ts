/** Exterior livery of a bus by operator (artifact: public/geo/bus-colors.json, built by scripts/build-bus-colors.mjs). Entries are [body] or [body, stripe]. */
export type Livery = readonly [body: string, stripe?: string];
export interface BusColors {
  v: number;
  operators: Record<string, Livery>;
  routes: Record<string, Livery>;
}
/** A route's livery: its own exception first, else its operator's, else null (the caller falls back to the default palette). */
export const busColorOf = (c: BusColors | null, operator: string | undefined, routeName: string | undefined): Livery | null =>
  !c || !operator ? null : ((routeName ? c.routes[`${operator}|${routeName}`] : undefined) ?? c.operators[operator] ?? null);

type Point = [number, number];
export const LANE_W: number;
export function lanesFor(tags: Record<string, string>, forward: boolean): 'busway' | { c: number[]; d: number } | null;
/** `l` entries: [first vertex, last vertex, signed carriageway chain id (negative = against the ways), designated lane index or -1, ...lane centres (m left of travel)]. */
export function laneConstraints(roads: { id: number; tags: Record<string, string>; geometry: Point[] }[]): (points: Point[]) => {
  b: [number, number][];
  l: number[][];
};
export function carriagewayChains(roads: { id: number; tags: Record<string, string>; geometry: Point[] }[]): Map<number, number>;
export function staleLaneKeys(
  oldLanes: Record<string, unknown>,
  newLanes: Record<string, unknown>,
  overlay: { patterns: Record<string, unknown> } | null,
): string[];
export function geometryFingerprint(p: number[]): number;

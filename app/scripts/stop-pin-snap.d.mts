type LL = [number, number];
export const SNAP: Record<string, number>;
export function hasBusLane(t: Record<string, string>): boolean;
export function planPinFixes(input: {
  roads: { id: number; tags: Record<string, string>; geometry: LL[] }[];
  sidewalks: { id?: number; tags?: Record<string, string>; geometry: LL[] }[];
  index: {
    locations: Record<string, { id: string; name: string; lon: number; lat: number; bearing: string }>;
    sequences: Record<string, { locationId: string }[]>;
  };
  platformLocs: Set<string>;
  shapes: Record<string, unknown>;
}): { fixes: { id: string; from: LL; to: LL; moveM: number; wrongSide: boolean }[]; why: Record<string, number> };

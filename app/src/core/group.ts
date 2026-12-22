import { englishName } from './i18n';
import type { Place, StopLocation } from './types';
import { distM, bearingDeg } from './geo';
import { isPassBy } from './pass-by';

/** One shared collator: `a.localeCompare(b, 'en', { numeric: true })` builds a new one per call, which dominated grouping on a phone. Same ordering. */
const idCollator = new Intl.Collator('en', { numeric: true }),
  cmpId = (a: string, b: string) => idCollator.compare(a, b);
export const LINK_RADIUS_M = 150,
  MAX_DIAMETER_M = 250;
/**
 * Cluster same-named boarding places into an intersection: components linked at LINK_RADIUS_M, then any component whose
 * diameter exceeds MAX_DIAMETER_M is split deterministically (greedy, seeded by lowest id) so long roads/large stations don't chain.
 * Place id = `place:` + smallest member location id. Ordered by compass bearing; unknown bearings last. Drop-off-only kerbs
 * (StopLocation.dropOffOnly) group only with each other, into places marked `dropOffOnly`: a stop riders can board at never shows
 * a side where nobody can, and the map can leave the drop-off places out (`mapPlaces`). Points buses
 * only drive past (`isPassBy`) are no place at all.
 */
export function groupPlaces(locations: StopLocation[]): Place[] {
  const byName = new Map<string, StopLocation[]>();
  for (const l of locations) {
    if (isPassBy(l)) continue;
    const key = l.dropOffOnly ? `${l.name}\u0000drop-off` : l.name;
    const a = byName.get(key);
    if (a) a.push(l);
    else byName.set(key, [l]);
  }
  const places: Place[] = [];
  const idKey = (l: StopLocation) => l.id;
  for (const all of byName.values()) {
    const name = all[0]!.name,
      dropOffOnly = !!all[0]!.dropOffOnly;
    const ls = [...all].sort((a, b) => cmpId(idKey(a), idKey(b)));
    const parent = ls.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    for (let i = 0; i < ls.length; i++)
      for (let j = i + 1; j < ls.length; j++)
        if (distM(ls[i]!.lat, ls[i]!.lon, ls[j]!.lat, ls[j]!.lon) <= LINK_RADIUS_M) parent[find(j)] = find(i);
    const comps = new Map<number, StopLocation[]>();
    ls.forEach((l, i) => {
      const r = find(i);
      const a = comps.get(r);
      if (a) a.push(l);
      else comps.set(r, [l]);
    });
    for (const comp of comps.values())
      for (const m of splitByDiameter(comp)) {
        m.sort((a, b) => (bearingDeg(a.bearing) ?? 999) - (bearingDeg(b.bearing) ?? 999) || cmpId(idKey(a), idKey(b)));
        const minId = [...m].map(idKey).sort((a, b) => cmpId(a, b))[0]!;
        const nameEn = majorityEnglish(m);
        places.push({
          id: `place:${minId}`,
          name,
          ...(nameEn ? { nameEn } : {}),
          lat: m.reduce((s, x) => s + x.lat, 0) / m.length,
          lon: m.reduce((s, x) => s + x.lon, 0) / m.length,
          locations: m,
          ...(dropOffOnly ? { dropOffOnly: true as const } : {}),
        });
      }
  }
  return places.sort((a, b) => cmpId(a.id, b.id));
}
/** The places the map draws: every place but the drop-off-only ones (Place.dropOffOnly). The same list when there are none. */
export function mapPlaces(places: readonly Place[]): readonly Place[] {
  return places.some(p => p.dropOffOnly) ? places.filter(p => !p.dropOffOnly) : places;
}
/** One deterministic English label for a place, without changing its Chinese-keyed grouping. */
function majorityEnglish(locations: StopLocation[]): string | undefined {
  const counts = new Map<string, number>();
  for (const l of locations) {
    const n = englishName(l.nameEn);
    if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))[0]?.[0];
}
function splitByDiameter(comp: StopLocation[]): StopLocation[][] {
  const out: StopLocation[][] = [];
  const rest = [...comp];
  while (rest.length) {
    const g = [rest.shift()!];
    for (let i = 0; i < rest.length;) {
      const c = rest[i]!;
      if (g.every(x => distM(x.lat, x.lon, c.lat, c.lon) <= MAX_DIAMETER_M)) {
        g.push(c);
        rest.splice(i, 1);
      } else i++;
    }
    out.push(g);
  }
  return out;
}
/**
 * GeoJSON for the map's place pills. `w` is how much service the place has (visits across its sides); the pill layer uses it as its
 * collision priority, so when two pills are too close at a zoom the busier place keeps its label instead of whichever sits lower on screen.
 * `n` (sides) is kept for the cluster/tap logic.
 */
export function placeFeatureCollection(places: readonly Place[], weightOf: (p: Place) => number = p => p.locations.length) {
  return {
    type: 'FeatureCollection' as const,
    features: places.map(p => ({
      type: 'Feature' as const,
      properties: { id: p.id, name: p.name, nameEn: p.nameEn ?? p.name, n: p.locations.length, w: weightOf(p) },
      geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] as [number, number] },
    })),
  };
}
export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const PALETTE = ['#e4572e', '#2e86ab', '#3bb273', '#f0a202', '#8e5ea2', '#d1495b', '#00798c', '#edae49'];
export const colorOf = (i: number) => PALETTE[i % PALETTE.length]!;

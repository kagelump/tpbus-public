// The real city the public app ships with: the bundled Taipei static index (public/seed-static.json.gz) grouped into places exactly as
// the app groups them (`groupPlaces`, the same places the iOS stop catalog is built from), weighted as the app weights its labels
// (`placeVisitWeight`), with every bundled route direction's real stop sequence and its real road shape (public/geo/route-shapes.json).
//
// Read, never regenerated: the bundles are generated files (AGENTS.md), so the gates that run on this city use ceilings with margin;
// a rebuild that lengthens the longest route can still trip the route rows, as it should. The synthetic production-city.ts stays the
// 12,000-side scale ceiling (Taipei and New Taipei together); this is the same interactions on the real Taipei catalog: real label
// lengths, real clusters of sides, real route lengths and road shapes. Lanes, islands and crossings near the open place keep the
// synthetic shapes (assembleCity): they are the open place's, sized per side, and do not scale with the city.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { cumLen } from '../../../src/core/geo';
import { decodePattern, encodePattern, hashIds, routeShapeToken, type RoadBundle } from '../../../src/core/geometry/roadshapes';
import { groupPlaces } from '../../../src/core/group';
import { placeVisitWeight } from '../../../src/core/stop-catalog';
import type { Direction, StaticIndex, StopLocation } from '../../../src/core/types';
import { assembleCity, type ScaleCity, type ScaleRoute } from './production-city';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url)));

let memo: BundledCity | null = null;

/**
 * The index's Taipei part: its Taipei locations, their visits of Taipei routes and the Taipei route directions. The public seed is Taipei
 * only, so this changes nothing there; a build whose seed carries more cities (the production superproject's two-city seed) measures the
 * same Taipei city, and the 12,000-side synthetic city stays the gate at two-city scale.
 */
function taipeiOnly(index: StaticIndex): StaticIndex {
  const tpe = (id: string) => id.startsWith('tpe:');
  const pick = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => tpe(k)));
  const visitsByLocation = Object.fromEntries(
    Object.entries(index.visitsByLocation)
      .filter(([k]) => tpe(k))
      .map(([k, vs]) => [k, vs.filter(v => tpe(v.routeId))]),
  );
  return { ...index, locations: pick(index.locations), visitsByLocation, sequences: pick(index.sequences) };
}

/** The bundled city, and how many of its routes drew their bundled road shape (the rest fall back to the chord). */
export type BundledCity = ScaleCity & { roadShaped: number };

/** The bundled Taipei city (memoised). */
export function bundledCity(): BundledCity {
  if (memo) return memo;
  const index = taipeiOnly(JSON.parse(gunzipSync(read('seed-static.json.gz')).toString('utf8')) as StaticIndex);
  const shapes = JSON.parse(read('geo/route-shapes.json').toString('utf8')) as RoadBundle;
  const places = groupPlaces(Object.values(index.locations));
  const routes: ScaleRoute[] = [];
  let roadShaped = 0;
  for (const [key, seq] of Object.entries(index.sequences)) {
    const stops = seq.map(v => index.locations[v.locationId]).filter((l): l is StopLocation => !!l);
    if (stops.length < 2 || stops.length !== seq.length) continue;
    const ids = seq.map(v => v.locationId);
    // The bundled road shape when it was built for this stop list, checked as RoadShapeProvider checks it; else the stops' chord.
    const bundled = shapes.patterns[key];
    const road = !!bundled && bundled.s.length === seq.length && bundled.h === hashIds(ids);
    if (road) roadShaped++;
    const pattern = road
      ? bundled
      : encodePattern(
          stops.map(l => [l.lon, l.lat]),
          stops.map((_, i) => i),
          ids,
        );
    const points = decodePattern(pattern).pts.map(p => [p.lon, p.lat] as [number, number]);
    const routeId = key.slice(0, key.lastIndexOf(':'));
    routes.push({
      key,
      routeId,
      direction: Number(key.slice(key.lastIndexOf(':') + 1)) as Direction,
      stops,
      pattern,
      points,
      metres: cumLen(points),
      token: routeShapeToken(pattern),
    });
  }
  memo = Object.assign(
    assembleCity(0, places, index.locations, routes, p => placeVisitWeight(index, p)),
    { roadShaped },
  );
  return memo;
}

// What the route sheet says about a city route's fare: free, or how many sections and the adult price of one, and where each direction's
// fare boundaries (buffer zones, 分段緩衝區) are. Built from the city's fare feed (data/fare-feed) and checked against the route's own fare
// note (`Route.fareNotes`); anything the two sources do not both support is left out rather than guessed. It never prices a ride between
// two stops: the planner does that (core/fares). Pure.
//
// Rules, conservative by design:
// - Free only when every branch of the route is free in the feed and the note says free or nothing.
// - Sections only when the note states one number of sections (一段票, 兩段票…), every branch charges the same adult price, cash and
//   card alike, and some branch's boundaries add up to that number (the fare engine's cross-check).
// - A direction's boundaries only when every branch lists the same ones for it, there are exactly sections − 1 of them, and each lies on
//   the direction's stop list as the app shows it, in order. Otherwise that direction shows the fare without boundaries.
// - Night buses (1.5 sections), distance fares, price tables, notes we cannot read and fare feeds that disagree show nothing.
import { parseFareNote } from './fares/greater-taipei';
import type { BufferZone, RouteFareTable } from './fares/section-fare';
import type { RouteDirectionDetail, RouteStopVisit } from './route-detail';
import type { Direction } from './types';

export interface FareBoundary {
  /** First and last stop of the buffer zone on the direction's stop list (the same visit when the zone is one stop). */
  from: RouteStopVisit;
  to: RouteStopVisit;
}
export type RouteFareSummary =
  | { kind: 'free' }
  | {
      kind: 'sections';
      sections: number;
      /** NT$ per section for an adult (全票), cash or card. */
      adult: number;
      /** Per direction: its boundaries in travel order (empty for a one-section route), or null when they cannot be shown. */
      boundaries: [FareBoundary[] | null, FareBoundary[] | null];
    };

const sameZones = (a: readonly BufferZone[], b: readonly BufferZone[]): boolean =>
  a.length === b.length && a.every((z, i) => z.from === b[i]!.from && z.to === b[i]!.to);

/** Places a direction's zones on its stop list, in travel order; null if any is missing or out of order, or if a zone stop is visited
 *  more than once (a loop), where which visit the feed means is a guess. */
function placeZones(zones: readonly BufferZone[], dir: RouteDirectionDetail): FareBoundary[] | null {
  const out: FareBoundary[] = [];
  const visits = (id: string) => dir.stops.filter(s => s.stopId === id).length;
  let at = 0;
  for (const z of zones) {
    if (visits(z.from) > 1 || visits(z.to) > 1) return null;
    const o = dir.stops.findIndex((s, i) => i >= at && s.stopId === z.from);
    const d = o < 0 ? -1 : dir.stops.findIndex((s, i) => i >= o && s.stopId === z.to);
    if (o < 0 || d < 0) return null;
    out.push({ from: dir.stops[o]!, to: dir.stops[d]! });
    at = d;
  }
  return out;
}

function directionBoundaries(table: RouteFareTable, sections: number, dir: RouteDirectionDetail): FareBoundary[] | null {
  if (!dir.available) return null;
  if (sections === 1) return [];
  const per = table.branches.map(b => b.zones.filter(z => z.direction === dir.direction).sort((x, y) => x.seq - y.seq));
  const first = per[0]!;
  if (first.length !== sections - 1 || !per.every(z => sameZones(z, first))) return null;
  return placeZones(first, dir);
}

/** The route's fare as the route sheet shows it, or null when the sources do not support a clear answer. */
export function routeFareSummary(
  table: RouteFareTable | undefined,
  notes: readonly string[] | undefined,
  directions: readonly [RouteDirectionDetail, RouteDirectionDetail],
): RouteFareSummary | null {
  if (!table || !table.branches.length) return null;
  if (table.branches.some(b => b.pricing && b.pricing !== 'SectionFare')) return null;
  const kinds = (notes ?? []).map(parseFareNote);
  const free = table.branches.filter(b => b.free).length;
  if (free === table.branches.length) return kinds.every(k => k.kind === 'free') ? { kind: 'free' } : null;
  if (free) return null;

  const declared = new Set(kinds.map(k => (k.kind === 'sections' ? k.n : -1)));
  if (declared.size !== 1 || declared.has(-1)) return null; // no note, or one we cannot read, or branches that disagree
  const sections = [...declared][0]!;

  const prices = new Set(table.branches.flatMap(b => [b.prices.adult?.cash, b.prices.adult?.card]));
  if (prices.size !== 1) return null;
  const adult = [...prices][0];
  if (adult === undefined || !(adult > 0)) return null;

  const counts = table.branches.flatMap(b =>
    ([0, 1] as const).flatMap(d => {
      const n = 1 + b.zones.filter(z => z.direction === d).length;
      return [n, n + (b.loopZones ?? 0)];
    }),
  );
  if (!counts.includes(sections)) return null;

  const boundaries = directions.map(dir => directionBoundaries(table, sections, dir)) as [FareBoundary[] | null, FareBoundary[] | null];
  return { kind: 'sections', sections, adult, boundaries };
}

export const boundariesFor = (s: RouteFareSummary, direction: Direction): FareBoundary[] | null =>
  s.kind === 'sections' ? s.boundaries[direction] : [];

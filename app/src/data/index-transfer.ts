// How a static index crosses from the data worker to the page (tpbus#148, tpbus-public#84). A structured clone is deserialized on the
// page's main thread when the page reads the message, all of it in one task: for the whole index (~9 MB of JSON, ~40k small objects)
// that was the longest task of a launch after the map's own setup, and a tap that landed in it waited it out.
//
// So the worker sends an index in parts, each its own message and so its own task on the page, with input and the map's tile handlers
// free to run between them:
//  - the boarding locations (`locations`), PART_LOCATIONS a part, then the stops' visit lists (`visitsByLocation`), about PART_VISITS
//    visits a part;
//  - then the head: the rest of the index (routes and the small fields), its places as the worker grouped them with each location named
//    by id, and each route direction's `sequences` as numbers, a visit's position in the parts' visits in order. The parsers put every
//    visit in both lists as one object (core/shared-visits.ts shares them again where an index lost that), so a sequence is a list of
//    references: sent as positions, it costs the page a few numbers instead of a second copy of every visit.
// The page collects the parts (IndexAssembler) and builds the index again from the head: its places hold the index's own location
// objects and its sequences the stops' own visit objects, as the worker had them.
import type { Id, Place, RouteVisit, StaticIndex, StopLocation } from '../core/types';

/** About how many visits one part carries (a stop's whole list always goes in one part). */
export const PART_VISITS = 4000;
/** How many boarding locations one part carries. */
export const PART_LOCATIONS = 1500;

/** Some boarding locations or some stops' visit lists: a part of an index on its way to the page, posted before its head. */
export interface IndexPart {
  event: 'index-part';
  /** Its number, which the page's ack echoes (data/worker-protocol.ts). */
  n?: number;
  locations?: Record<Id, StopLocation>;
  visits?: Record<Id, RouteVisit[]>;
}

/** A place on the wire: its locations by id. */
export type PlaceRef = Omit<Place, 'locations'> & { locations: Id[] };

/** The rest of an index, posted after its parts: what the page builds the index from. */
export interface IndexHead {
  /** The index without its locations, visit lists and sequences. */
  rest: Omit<StaticIndex, 'locations' | 'visitsByLocation' | 'sequences'>;
  /** How many parts came before it. */
  parts: number;
  /** Each sequence: a visit's position in the parts' visits, in order, or the visit itself where no stop lists it (a set-down stop). */
  sequences: Record<string, (number | RouteVisit)[]>;
  /** The index's places, grouped in the worker (core/group.ts), each location by id. */
  places: PlaceRef[];
}

/** An index cut for the page: its parts, then its head. `places` are its places (grouped from its own location objects). */
export function splitIndex(index: StaticIndex, places: Place[], partVisits = PART_VISITS): { parts: IndexPart[]; head: IndexHead } {
  const { locations, visitsByLocation, sequences, ...rest } = index;
  const parts: IndexPart[] = [],
    position = new Map<RouteVisit, number>();
  const locationIds = Object.keys(locations);
  for (let i = 0; i < locationIds.length; i += PART_LOCATIONS) {
    const some: Record<Id, StopLocation> = {};
    for (const id of locationIds.slice(i, i + PART_LOCATIONS)) some[id] = locations[id]!;
    parts.push({ event: 'index-part', locations: some });
  }
  let visits: Record<Id, RouteVisit[]> = {},
    inPart = 0,
    n = 0;
  for (const [id, list] of Object.entries(visitsByLocation)) {
    visits[id] = list;
    // every listing takes a position, as on the page (IndexAssembler.add); a visit listed twice is named by its first
    for (const v of list) {
      if (!position.has(v)) position.set(v, n);
      n++;
    }
    inPart += list.length;
    if (inPart >= partVisits) {
      parts.push({ event: 'index-part', visits });
      visits = {};
      inPart = 0;
    }
  }
  if (Object.keys(visits).length) parts.push({ event: 'index-part', visits });
  const refs: IndexHead['sequences'] = {};
  for (const [key, list] of Object.entries(sequences)) refs[key] = list.map(v => position.get(v) ?? v);
  const placeRefs = places.map(p => ({ ...p, locations: p.locations.map(l => l.id) }));
  return { parts, head: { rest, parts: parts.length, sequences: refs, places: placeRefs } };
}

/** Whether a message is an index part. */
export const isIndexPart = (m: unknown): m is IndexPart =>
  !!m && typeof m === 'object' && (m as { event?: unknown }).event === 'index-part';

/** The page's side: the parts as they arrive, then the index from its head. One per worker (a restarted worker starts a new one). */
export class IndexAssembler {
  private locations: Record<Id, StopLocation> = {};
  private visits: Record<Id, RouteVisit[]> = {};
  private table: RouteVisit[] = [];
  private parts = 0;

  add(part: IndexPart): void {
    Object.assign(this.locations, part.locations);
    for (const [id, list] of Object.entries(part.visits ?? {})) {
      this.visits[id] = list;
      for (const v of list) this.table.push(v);
    }
    this.parts++;
  }

  /** The index the head and the parts before it make, and its places; the assembler is then empty for the next index. */
  finish(head: IndexHead): { index: StaticIndex; places: Place[] } {
    const { parts, table, visits, locations } = this;
    this.locations = {};
    this.visits = {};
    this.table = [];
    this.parts = 0;
    if (parts !== head.parts) throw new Error(`stop data arrived in ${parts} parts, expected ${head.parts}`);
    const sequences: StaticIndex['sequences'] = {};
    for (const [key, list] of Object.entries(head.sequences))
      sequences[key] = list.map(v => {
        if (typeof v !== 'number') return v;
        const visit = table[v];
        if (!visit) throw new Error(`stop data: sequence ${key} names visit ${v} of ${table.length}`);
        return visit;
      });
    const places: Place[] = head.places.map(p => ({
      ...p,
      locations: p.locations.map(id => {
        const l = locations[id];
        if (!l) throw new Error(`stop data: place ${p.id} names location ${id}, not sent`);
        return l;
      }),
    }));
    return { index: { ...head.rest, locations, visitsByLocation: visits, sequences } as StaticIndex, places };
  }
}

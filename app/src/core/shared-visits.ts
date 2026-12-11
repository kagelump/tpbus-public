// One object per route visit (tpbus#148). The parsers put each visit in both of the index's lists, a stop's (`visitsByLocation`) and its
// route direction's (`sequences`), as the same object. An index read back from JSON (the bundled seed) has two equal copies of each
// instead, and posting it to the page clones both: the page then deserializes ~2× the objects it needs, in one task on the main thread,
// and keeps twice the memory. The data worker shares them again before it posts an index (data/worker-protocol.ts). The structured clone
// keeps the sharing, so the page receives one object per visit.
import type { RouteVisit, StaticIndex } from './types';

const visitKey = (v: RouteVisit) => `${v.routeId}|${v.direction}|${v.seq}|${v.stopId}`;
const same = (a: RouteVisit, b: RouteVisit) => a.name === b.name && a.nameEn === b.nameEn && a.alightOnly === b.alightOnly;

/**
 * `index` with each sequence visit replaced by the equal visit object of its stop's list, where there is one (a set-down-only visit is in
 * its sequence alone, and keeps its own object). Pure: the input and its lists are not changed; an index that shares already, or has
 * nothing to share, is returned as it is.
 */
export function shareVisits(index: StaticIndex): StaticIndex {
  let copies = 0;
  const byLocation = new Map<string, Map<string, RouteVisit>>();
  const atLocation = (id: string) => {
    let m = byLocation.get(id);
    if (!m) {
      m = new Map();
      for (const v of index.visitsByLocation[id] ?? []) m.set(visitKey(v), v);
      byLocation.set(id, m);
    }
    return m;
  };
  const sequences: StaticIndex['sequences'] = {};
  for (const [key, list] of Object.entries(index.sequences)) {
    sequences[key] = list.map(v => {
      const twin = atLocation(v.locationId).get(visitKey(v));
      if (!twin || twin === v || !same(twin, v)) return v;
      copies++;
      return twin;
    });
  }
  return copies ? { ...index, sequences } : index;
}

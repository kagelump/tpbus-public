// Building the static index from the tables a source publishes (Phase 4 step 4.2, docs/architecture/data-services.md#feed-sources). Pure:
// no fetch, no clock beyond the index's `builtAt` default, no log. The tables come from a `TransitFeeds` registry (data/transit-feeds.ts:
// live, fixture, later replay) or from a pipeline (scripts/build-seed.mjs), so the app and the seed build an index the same way, and a
// change to how sources join (the duplicate-side fold) is a change here and in data/ntpc.ts only.
import type { City, StaticIndex } from '../core/types';
import { repairEnglishNames } from './english-names';
import { mergeIndexes, parseNtpcStatic } from './ntpc';
import { foldSameKerbLocations } from './same-kerb';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from './taipei-parse';

/** One source's static tables, in the Taipei raw shapes (New Taipei's are the same format under its own namespace). */
export interface StaticTables {
  route: Feed<RawRoute>;
  stop: Feed<RawStop>;
  /** Taipei's boarding-location table. New Taipei has none the app uses: its locations come from its stop rows (data/ntpc.ts). */
  loc?: Feed<RawLoc>;
}

/** One source's index from its tables, in that source's id namespace. Throws when the tables are unusable (New Taipei: visibly incomplete). */
export function sourceIndex(source: City, t: StaticTables): StaticIndex {
  if (source === 'ntpc') return parseNtpcStatic(t.route.BusInfo, t.stop.BusInfo);
  if (!t.loc) throw new Error(`${source} static data: no location table`);
  return parseStatic(t.loc, t.stop, t.route);
}

/**
 * The app's index from the required source's (Taipei) and an additive one's (New Taipei), which is null when it was unavailable: the
 * index is then the required one alone, and its `sources` says so. Either way one city's two records of one kerb are folded into one
 * (data/same-kerb.ts), after the two cities are joined, and the feeds' faulty English names are repaired (data/english-names.ts). The
 * inputs are not changed.
 */
export function mergeSources(required: StaticIndex, additive: StaticIndex | null): StaticIndex {
  const index = additive ? mergeIndexes(required, additive) : structuredClone(required);
  foldSameKerbLocations(index);
  repairEnglishNames(index);
  return index;
}

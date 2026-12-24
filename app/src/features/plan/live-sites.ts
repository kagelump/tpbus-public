// features/plan/live-sites: the live sites of the other cities' buses and the coaches (services/intercity), as the planner reads them.
// The stop card asks about every direction at one stop and shows what lands; the planner has every stop within a walk, so it asks only
// about the buses that could make a trip (core/planner/live ridesToAsk) and waits for those.
import { intercityArrivals } from '../../core/intercity-arrivals';
import type { LiveArrival } from '../../core/planner/live';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import type { IntercityService } from '../../services/intercity';

export interface LiveSites {
  /** Whether a pattern (core/intercity patternKey) has a site this device can ask. */
  canAsk(key: string): boolean;
  /** Ask about these patterns; resolves when they have answered, or after `ms`. Never rejects. */
  ask(keys: string[], ms: number): Promise<void>;
  /** The rows at these stops from the answers already here (the stop card's, or `ask`'s). */
  rows(locationIds: string[]): LiveArrival[];
}

export const liveSites = (service: IntercityService, index: () => StaticIndex): LiveSites => ({
  canAsk: key => service.canAsk(index(), key),
  ask: (keys, ms) => service.ask(index(), keys, ms),
  rows: ids => service.rowsHeld(index(), ids, intercityArrivals),
});

/** How long a started trip waits for its stop's live sites at each reading. */
export const TRIP_WAIT_MS = 4000;

/**
 * A started trip's arrivals. The stop cards' `fetch` answers at once with the rows it has while a live site is still being asked; the
 * trip draws conclusions from a reading ("that bus has left"), so on a bus of such a site it waits for the answer, and `unread` says
 * when there was none.
 */
export const tripArrivals = (service: IntercityService, index: () => StaticIndex, fetch: (ids: string[]) => Promise<ArrivalsResult>) => ({
  arrivals: async (ids: string[], key: string): Promise<ArrivalsResult> => {
    if (index().intercity?.live[key]?.length) await service.settle(index(), ids, key, TRIP_WAIT_MS);
    return fetch(ids);
  },
  unread: (key: string) => service.unread(index(), key),
});

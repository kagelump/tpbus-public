// app/plan-fares: the planner's fare registry, both cities' fare feeds (data/fare-feed) and the MRT fare tables the app ships
// (public/geo/metro-fares.json). Its own chunk, loaded with the first plan, so the fare parsers stay out of the launch bundle.
import type { FareRegistry } from '../core/fares/engine';
import { parseMetroFares, type MetroFareData } from '../core/fares/metro';
import type { StaticIndex } from '../core/types';
import { loadCityFares } from '../data/fare-feed';
import { FEED_HOSTS } from '../data/transit-feeds';
import { liveGeoFetch } from '../platform/assets';

/** The MRT fare tables the app ships. Rejects when they cannot be read, so the planner keeps no registry without them and tries again
 *  with the next plan. */
async function loadMetroFares(): Promise<MetroFareData> {
  const r = await liveGeoFetch('/geo/metro-fares.json', { timeoutMs: 20_000 });
  const data = r.ok ? parseMetroFares(await r.json()) : null;
  if (!data) throw new Error(`metro fares: ${r.ok ? 'not a fare file' : `HTTP ${r.status}`}`);
  return data;
}

/** `index` is read at each pricing, for the routes' fare notes: the registry serves whichever index is current. */
export const loadPlanFares = (index: () => Pick<StaticIndex, 'routes'>): Promise<FareRegistry> =>
  loadCityFares(
    FEED_HOSTS,
    {
      get routes() {
        return index().routes;
      },
    },
    undefined,
    loadMetroFares(),
  );

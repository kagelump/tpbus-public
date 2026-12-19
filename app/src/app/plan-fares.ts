// app/plan-fares: the planner's fare registry, both cities' fare feeds (data/fare-feed) and the MRT fare tables the app ships
// (public/geo/metro-fares.json). Its own chunk, loaded with the first plan, so the fare parsers stay out of the launch bundle.
import type { FareRegistry } from '../core/fares/engine';
import { parseMetroFares, type MetroFareData } from '../core/fares/metro';
import type { StaticIndex } from '../core/types';
import { loadCityFares } from '../data/fare-feed';
import { FEED_HOSTS } from '../data/transit-feeds';
import { liveGeoFetch } from '../platform/assets';

/** The MRT fare tables, or null when they cannot be read: train rides then stay unknown and the buses are still priced. */
async function loadMetroFares(): Promise<MetroFareData | null> {
  try {
    const r = await liveGeoFetch('/geo/metro-fares.json', { timeoutMs: 20_000 });
    return r.ok ? parseMetroFares(await r.json()) : null;
  } catch {
    return null;
  }
}

export const loadPlanFares = (index: Pick<StaticIndex, 'routes'>): Promise<FareRegistry> =>
  loadCityFares(FEED_HOSTS, index, undefined, loadMetroFares());

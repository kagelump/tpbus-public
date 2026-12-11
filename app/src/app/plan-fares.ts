// app/plan-fares: the planner's fare registry, both cities' fare feeds (data/fare-feed). Its own chunk, loaded with the first plan, so
// the fare parser stays out of the launch bundle.
import type { FareRegistry } from '../core/fares/engine';
import type { StaticIndex } from '../core/types';
import { loadCityFares } from '../data/fare-feed';
import { FEED_HOSTS } from '../data/transit-feeds';

export const loadPlanFares = (index: Pick<StaticIndex, 'routes'>): Promise<FareRegistry> => loadCityFares(FEED_HOSTS, index);

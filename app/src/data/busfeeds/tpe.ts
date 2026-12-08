// Taipei City live bus positions.
import type { Batch } from '../../core/prediction/types';
import type { StaticIndex } from '../../core/types';
import { FEED_HOSTS } from '../transit-feeds';
import { fetchJsonGzTimed } from '../gunzip';
import { toBatch as toBatchFor, resolveRoute as resolveRouteFor, type BusFeed } from './parse';
export type { BusFeed, RawBus } from './parse';

type Idx = Pick<StaticIndex, 'routeIdByPath' | 'routes'>;
export const resolveRoute = (index: Idx, rid: number) => resolveRouteFor('tpe', index, rid);
export const toBatch = (feed: BusFeed, receivedAt: number, index: Idx): Batch => toBatchFor('tpe', feed, receivedAt, index);
/** `base`: the container to read (the Taipei blob; `?fixture` passes the bundled fixture feeds). */
export async function fetchTpeBatch(index: Idx, signal?: AbortSignal, base = FEED_HOSTS.tpe): Promise<Batch> {
  const { json, receivedAt } = await fetchJsonGzTimed<BusFeed>(`${base}/GetBusData.gz`, signal);
  return toBatch(json, receivedAt, index);
}

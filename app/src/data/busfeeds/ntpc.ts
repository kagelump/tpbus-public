// New Taipei City live bus positions: the same `GetBusData` format as Taipei, from the `ntpcbus` blob container (CORS-open, no proxy needed).
// Its header still says Location "台北市" (the data centre): the city comes from WHICH blob this is, never from that field.
import type { Batch } from '../../core/prediction/types';
import type { StaticIndex } from '../../core/types';
import { NTPC_BLOB } from '../providers';
import { fetchJsonGzTimed } from '../gunzip';
import { toBatch as toBatchFor, resolveRoute as resolveRouteFor, type BusFeed } from './parse';

type Idx = Pick<StaticIndex, 'routeIdByPath' | 'routes'>;
export const resolveRoute = (index: Idx, rid: number) => resolveRouteFor('ntpc', index, rid);
export const toBatch = (feed: BusFeed, receivedAt: number, index: Idx): Batch => toBatchFor('ntpc', feed, receivedAt, index);
/** `base`: the container to read (the New Taipei blob; `?fixture` passes the bundled fixture feeds). */
export async function fetchNtpcBatch(index: Idx, signal?: AbortSignal, base = NTPC_BLOB): Promise<Batch> {
  const { json, receivedAt } = await fetchJsonGzTimed<BusFeed>(`${base}/GetBusData.gz`, signal);
  return toBatch(json, receivedAt, index);
}

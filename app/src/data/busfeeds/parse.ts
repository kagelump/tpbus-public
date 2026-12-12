// Live bus positions (`GetBusData`, same format from the Taipei and New Taipei blobs) -> normalised predictor batch.
import type { Batch, BusFix, SourceId } from '../../core/prediction/types';
import type { Id, StaticIndex } from '../../core/types';
import type { FeedSource } from '../../ports';
import { parseTaipeiTime, idsFor } from '../taipei-parse';

/** Branch id of the live feed, namespaced like `StaticIndex.routeIdByPath` keys. */
export const pathKey = (source: SourceId, n: number | string): string => `${source}:P${Number(n)}`;

/** One row of `GetBusData` (every number arrives as a string). */
export interface RawBus {
  BusID: string;
  RouteID: string | number;
  GoBack: string;
  Longitude: string;
  Latitude: string;
  Speed: string;
  Azimuth: string;
  DataTime: string;
  DutyStatus?: string;
  BusStatus?: string;
  /** Vehicle kind: '0' ordinary, '1' low-floor (the API manual's documented values; other codes are not read). */
  CarType?: string;
}
export interface BusFeed {
  EssentialInfo?: { UpdateTime?: string };
  BusInfo: RawBus[];
}
/** BusStatus worth drawing: 0 normal, 1 accident, 2 breakdown, 3 jam, 4 emergency, 5 refuelling, 100 full. 90+ (unknown direction, off route, not in service) is not a bus on its route. */
export const DRAWABLE: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 100]);

/**
 * The feed's `RouteID` is a BRANCH id (GetRoute.pathAttributeId), not a route id, and only ~13% of branch ids equal their route's id. It
 * must go through `index.routeIdByPath`. An older cached index without that map falls back to the old (wrong for most routes) assumption
 * so nothing breaks, but `StaticIndex` refetches in that case.
 */
export function resolveRoute(source: SourceId, index: Pick<StaticIndex, 'routeIdByPath' | 'routes'>, rid: number): Id | null {
  const mapped = index.routeIdByPath?.[pathKey(source, rid)];
  if (mapped) return mapped;
  if (index.routeIdByPath && Object.keys(index.routeIdByPath).some(k => k.startsWith(`${source}:P`))) return null; // this source has a map and the branch is not in it
  const guess = idsFor(source).route(rid);
  return index.routes[guess] ? guess : null; // index predating the map
}

/** `CarType` as `BusFix.lowFloor`: only the two documented codes say anything; any other code or none leaves it unknown. */
function lowFloorOf(carType: string | undefined): { lowFloor?: boolean } {
  const c = String(carType ?? '').trim();
  return c === '1' ? { lowFloor: true } : c === '0' ? { lowFloor: false } : {};
}

export function toBatch(source: SourceId, feed: BusFeed, receivedAt: number, index: Pick<StaticIndex, 'routeIdByPath' | 'routes'>): Batch {
  const fixes: BusFix[] = [],
    dropped: Record<string, number> = {},
    drop = (why: string) => {
      dropped[why] = (dropped[why] ?? 0) + 1;
    };
  for (const r of feed.BusInfo ?? []) {
    const lat = Number(r.Latitude),
      lon = Number(r.Longitude),
      rid = Number(r.RouteID),
      t = parseTaipeiTime(String(r.DataTime ?? '').replace(/-/g, '/'));
    const dirS = String(r.GoBack),
      status = Number(r.BusStatus ?? 0),
      duty = Number(r.DutyStatus ?? 0);
    if (
      !r.BusID ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !Number.isFinite(t) ||
      lat < 20 ||
      lat > 27 ||
      lon < 118 ||
      lon > 124
    ) {
      drop('badRow');
      continue;
    }
    if (!DRAWABLE.has(status)) {
      drop('status');
      continue;
    }
    if (dirS !== '0' && dirS !== '1') {
      drop('direction');
      continue;
    }
    if (!Number.isFinite(rid) || rid <= 0) {
      drop('noRoute');
      continue;
    }
    const routeId = resolveRoute(source, index, rid);
    if (!routeId) drop('unmappedRoute'); // still kept: it can be drawn as raw GPS
    const sp = Number(r.Speed),
      speedMps = Number.isFinite(sp) && r.Speed !== '' ? Math.max(0, sp) / 3.6 : null,
      az = Number(r.Azimuth);
    fixes.push({
      vehicle: `${source}:${r.BusID}`,
      source,
      routeId,
      pathId: pathKey(source, rid),
      dir: dirS === '1' ? 1 : 0,
      lat,
      lon,
      speedMps,
      azDeg: speedMps === 0 || !Number.isFinite(az) ? null : ((az % 360) + 360) % 360, // a stopped bus's azimuth is meaningless
      t,
      status: duty === 2 ? 'endingDuty' : status >= 1 && status <= 5 ? 'event' : 'normal',
      ...lowFloorOf(r.CarType),
    });
  }
  const upd = feed.EssentialInfo?.UpdateTime,
    publishedAt = upd ? parseTaipeiTime(upd) : NaN;
  return { source, publishedAt: Number.isFinite(publishedAt) ? publishedAt : null, receivedAt, fixes, dropped };
}

/** One download of a source's GPS feed (data/transit-feeds.ts `gps`: live, the `?fixture` container or a recorded session) as a batch. */
export async function gpsBatch(
  source: SourceId,
  feed: FeedSource<unknown>,
  index: Pick<StaticIndex, 'routeIdByPath' | 'routes'>,
  signal?: AbortSignal,
): Promise<Batch> {
  const { body, receivedAt } = await feed.fetch(signal);
  return toBatch(source, body as BusFeed, receivedAt, index);
}

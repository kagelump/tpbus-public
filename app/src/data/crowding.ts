// Taipei's reported bus crowding (`BusSeatEvent`, CORS-open, gzip without Content-Encoding like the other blob feeds) -> a CrowdSnapshot
// (core/crowding). Polled only while the route view is open on a Taipei route (services/crowding).
import { CROWDING, isCrowdLevel, type CrowdReport, type CrowdSnapshot } from '../core/crowding';
import type { SourceId, VehicleKey } from '../core/prediction/types';
import type { StaticIndex } from '../core/types';
import { DRAWABLE, resolveRoute } from './busfeeds/parse';
import { fetchJsonGzTimed } from './gunzip';
import { parseTaipeiTime } from './taipei-parse';
import { FEED_HOSTS } from './transit-feeds';

/** One row of `BusSeatEvent` (ids arrive as strings, the level as a number; a row with no reading has no `Level`). */
export interface RawSeat {
  BusID: string;
  RouteID: string | number;
  GoBack: string | number;
  Level?: number | string | null;
  DataTime: string;
  DutyStatus?: string | number;
  BusStatus?: string | number;
}
export interface SeatFeed {
  EssentialInfo?: { UpdateTime?: string };
  BusInfo?: RawSeat[];
}

const time = (s: unknown) => parseTaipeiTime(String(s ?? '').replace(/-/g, '/'));

/**
 * Rows -> reports keyed by vehicle (`<city>:<BusID>`, the same key the GPS feed gives). A row counts only with a known level, a direction,
 * a branch id that maps to a route and a time no later than the feed's own. A bus with two such rows is dropped whole. Throws on a payload with
 * no UpdateTime: without the feed's clock no report's age can be judged.
 */
export function toCrowdSnapshot(
  source: SourceId,
  feed: SeatFeed,
  receivedAt: number,
  index: Pick<StaticIndex, 'routeIdByPath' | 'routes'>,
): CrowdSnapshot {
  const publishedAt = time(feed?.EssentialInfo?.UpdateTime);
  if (!Number.isFinite(publishedAt) || !Array.isArray(feed.BusInfo)) throw new Error(`${source} BusSeatEvent: unexpected payload`);
  const reports = new Map<VehicleKey, CrowdReport>(),
    dropped: Record<string, number> = {},
    drop = (why: string) => {
      dropped[why] = (dropped[why] ?? 0) + 1;
    };
  const valid: [string, CrowdReport][] = [],
    seen = new Map<string, number>();
  for (const r of feed.BusInfo) {
    const t = time(r?.DataTime),
      level = r?.Level === null || r?.Level === undefined || r.Level === '' ? NaN : Number(r.Level),
      dirS = String(r?.GoBack),
      rid = Number(r?.RouteID);
    if (!r?.BusID || !Number.isFinite(t)) {
      drop('badRow');
      continue;
    }
    if (!isCrowdLevel(level)) {
      drop('level');
      continue;
    }
    if (!DRAWABLE.has(Number(r.BusStatus ?? 0))) {
      drop('status');
      continue;
    }
    if (dirS !== '0' && dirS !== '1') {
      drop('direction');
      continue;
    }
    const routeId = Number.isFinite(rid) && rid > 0 ? resolveRoute(source, index, rid) : null;
    if (!routeId) {
      drop('unmappedRoute');
      continue;
    }
    if (t > publishedAt + CROWDING.futureMs) {
      drop('future');
      continue;
    }
    valid.push([r.BusID, { routeId, direction: dirS === '1' ? 1 : 0, level, t }]);
    seen.set(r.BusID, (seen.get(r.BusID) ?? 0) + 1);
  }
  // Duplicates are judged among the rows that passed, so an invalid second row does not cost a bus its good one.
  for (const [bus, report] of valid) {
    if ((seen.get(bus) ?? 0) > 1) drop('duplicateVehicle');
    else reports.set(`${source}:${bus}`, report);
  }
  return { source, publishedAt, receivedAt, reports, dropped };
}

/** One download of `source`'s crowding feed, parsed against `index`. */
export async function fetchCrowding(
  source: SourceId,
  index: Pick<StaticIndex, 'routeIdByPath' | 'routes'>,
  signal?: AbortSignal,
  hosts: Readonly<Record<SourceId, string>> = FEED_HOSTS,
): Promise<CrowdSnapshot> {
  const { json, receivedAt } = await fetchJsonGzTimed<SeatFeed>(`${hosts[source]}/BusSeatEvent.gz`, signal);
  return toCrowdSnapshot(source, json, receivedAt, index);
}

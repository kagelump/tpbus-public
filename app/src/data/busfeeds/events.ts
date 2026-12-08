// Live bus stop events ("A2", `GetBusEvent`, same format from the Taipei and New Taipei blobs, CORS-open): each bus's latest arrive or
// leave, normalised to stop occurrences of the static index (core/stop-events). The route view polls the route's city only, and only while
// a bus is near the selected stop (`StopEventFeed`). The city comes from WHICH blob this is, never from the header's Location.
import { A2, stopOccurrences, type StopEvent, type StopEventBatch } from '../../core/stop-events';
import type { SourceId } from '../../core/prediction/types';
import type { Id, StaticIndex } from '../../core/types';
import type { FeedSource } from '../../ports';
import { FEED_HOSTS, eventsFeed } from '../transit-feeds';
import { parseTaipeiTime } from '../taipei-parse';
import { DRAWABLE, resolveRoute } from './parse';

/** One row of `GetBusEvent` (numbers arrive as strings, some ids as numbers). */
export interface RawBusEvent {
  BusID: string;
  RouteID: string | number;
  GoBack: string | number;
  StopID: string | number;
  /** "1" at the stop, "0" left it. */
  CarOnStop: string | number;
  DataTime: string;
  DutyStatus?: string | number;
  BusStatus?: string | number;
}
export interface BusEventFeed {
  EssentialInfo?: { UpdateTime?: string };
  BusInfo: RawBusEvent[];
}
type Idx = Pick<StaticIndex, 'routeIdByPath' | 'routes' | 'sequences'>;
const time = (s: unknown) => parseTaipeiTime(String(s ?? '').replace(/-/g, '/'));

/**
 * Rows -> events. A row counts only when its stop id names exactly one occurrence AND its branch id maps to that occurrence's route and
 * direction (dropping a good row costs the GPS fallback; a wrong one could clear the wrong bus). Ending duty (DutyStatus 2) is kept: the
 * leave is still true. A bus listed twice is dropped whole.
 */
export function toEventBatch(source: SourceId, feed: BusEventFeed, receivedAt: number, index: Idx): StopEventBatch {
  const events: StopEvent[] = [],
    dropped: Record<string, number> = {},
    drop = (why: string) => {
      dropped[why] = (dropped[why] ?? 0) + 1;
    };
  const upd = feed.EssentialInfo?.UpdateTime,
    pub = upd ? time(upd) : NaN,
    publishedAt = Number.isFinite(pub) ? pub : null;
  const rows = feed.BusInfo ?? [],
    seen = new Map<string, number>();
  for (const r of rows) if (r.BusID) seen.set(r.BusID, (seen.get(r.BusID) ?? 0) + 1);
  const occ = stopOccurrences(index);
  for (const r of rows) {
    const t = time(r.DataTime),
      on = String(r.CarOnStop),
      dirS = String(r.GoBack),
      status = Number(r.BusStatus ?? 0);
    if (!r.BusID || !Number.isFinite(t) || (on !== '0' && on !== '1')) {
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
    const stopId: Id = `${source}:S${Number(r.StopID)}`,
      at = occ.get(stopId);
    if (!at) {
      drop('unknownStop');
      continue;
    }
    if (at === 'ambiguous') {
      drop('ambiguousStop');
      continue;
    }
    const rid = Number(r.RouteID),
      routeId = Number.isFinite(rid) && rid > 0 ? resolveRoute(source, index, rid) : null;
    if (!routeId) {
      drop('unmappedRoute');
      continue;
    }
    if (`${routeId}:` !== at.pattern.slice(0, -1)) {
      drop('routeMismatch');
      continue;
    }
    if (!at.pattern.endsWith(`:${dirS}`)) {
      drop('directionMismatch');
      continue;
    }
    if ((seen.get(r.BusID) ?? 0) > 1) {
      drop('duplicateVehicle');
      continue;
    }
    if (publishedAt !== null && t > publishedAt + A2.futureS * 1000) {
      drop('future');
      continue;
    }
    events.push({ vehicle: `${source}:${r.BusID}`, source, pattern: at.pattern, occurrence: at.occurrence, stopId, onStop: on === '1', t });
  }
  return { source, publishedAt, receivedAt, events, dropped };
}

/** Each city's container on the blob host. `?fixture` passes the bundled fixture feeds instead. */
export const EVENT_HOSTS: Record<SourceId, string> = { ...FEED_HOSTS };
export async function fetchEventBatch(source: SourceId, index: Idx, signal?: AbortSignal, hosts = EVENT_HOSTS): Promise<StopEventBatch> {
  return eventBatch(source, eventsFeed(source, hosts[source]), index, signal);
}
/** One download of a source's stop-event feed (data/transit-feeds.ts `events`: live, the `?fixture` container or a recorded session). */
export async function eventBatch(source: SourceId, feed: FeedSource<unknown>, index: Idx, signal?: AbortSignal): Promise<StopEventBatch> {
  const { body, receivedAt } = await feed.fetch(signal);
  return toEventBatch(source, body as BusEventFeed, receivedAt, index);
}

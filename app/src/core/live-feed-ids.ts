// What asking a live bus site takes (platform/kl-transport, services/intercity): each site's ids for a live direction's `path`, Taichung's
// query, and telling a TaiwanBus answer from a block page. Reading the answers is core/live-feed-parse, a chunk loaded with the first
// request, so nothing here may import the parsers (scripts/launch-budget.mjs).
import type { LiveFeed } from './intercity';

/** The site's route id for a `ty` live direction's number: 1881 → `LHY1881`. */
export const tyRouteId = (n: number): string => `LHY${n}`;

/** The site's id prefix of each Hsinchu feed. */
const PREFIX: Partial<Record<LiveFeed, string>> = { hz: 'HSZ', hq: 'HSQ', yl: 'YUN' };
/** A feed on this system (`hz`, `hq`, `yl`). */
export const isHcFeed = (feed: LiveFeed | undefined): boolean => !!feed && feed in PREFIX;
/** A TDX SubRouteID (`006101`, `0008A1`: these sites' SubRouteIDs are 6 characters of 0-9 and A-Z, which the bundle build checks) as a
 *  live direction's `path`. */
export const hcPath = (subRoute: string): number => parseInt(subRoute, 36);
/** The site's route id of a live direction: feed `hq`, path of `006101`, goback 0 → `HSQ006101_1`; path of `0008A2`, goback 1 → `…0008A2_2`. */
export const hcRouteId = (feed: LiveFeed, path: number, goback: 0 | 1): string =>
  `${PREFIX[feed] ?? ''}${path.toString(36).toUpperCase().padStart(6, '0')}_${goback + 1}`;

/** A TDX SubRouteID (6 characters of 0-9 and A-Z, which the bundle build checks) as a live direction's `path`, and back. */
export const tbPath = (subRoute: string): number => parseInt(subRoute, 36);
export const tbKey = (path: number): string => path.toString(36).toUpperCase().padStart(6, '0');

/** The GraphQL request for one route's live rows and buses (`xno` is the TDX RouteID, a whole number). */
export const tcQuery = (xno: number) => ({
  query:
    `{route(xno:${Math.trunc(xno)},lang:"zh"){estimateTimes{edges{node{sid goBack comeTime isOperationDay isSuspended ` +
    `etas{etaTime busId}}}}buses{edges{goBack node{id lat lon dataTime}}}}}`,
});
/** Whether `body` is a `getRData` answer at all (JSON with a `data` list), as against a block or error page: a page means the site
 * turned this device away, which holds every TaiwanBus direction (services/intercity FEED_LIMITS). */
export function isTbAnswer(body: unknown): boolean {
  let b = body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch {
      return false;
    }
  }
  return !!b && typeof b === 'object' && !Array.isArray(b) && Array.isArray((b as Record<string, unknown>).data);
}

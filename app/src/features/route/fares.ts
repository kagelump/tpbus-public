// features/route/fares: the route sheet's fare rows (ui/route-fares), loaded by features/route/fares-slot the first time a rider opens a
// city route's "Route info". Downloads the route's city fare feed once per session (a failed download is asked again on the next open)
// and fills the section's `[data-route-fares]` placeholder; it stays hidden when the feed or the route's sources give no clear answer.
import type { SectionFareData } from '../../core/fares/section-fare';
import type { Lang } from '../../core/i18n';
import type { RouteDetail } from '../../core/route-detail';
import { routeFareSummary } from '../../core/route-fares';
import type { City, Direction, StaticIndex } from '../../core/types';
import { renderRouteFares } from '../../ui/route-fares';
import './fares.css';

export interface FareDeps {
  index(): Pick<StaticIndex, 'routes'>;
  lang(): Lang;
  /** Each city's feed container (the live blob host, or the `?fixture` copies). */
  hosts: Readonly<Record<City, string>>;
  /** Downloads and parses one city's fare feed (data/fare-feed, imported lazily by app/route-fares). */
  fetchFeed(host: string, ns: City): Promise<SectionFareData>;
}

/** The feed updates daily; an app left open for days downloads it again after this long. */
const FEED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const feeds = new Map<City, { at: number; feed: Promise<SectionFareData> }>();
function feedFor(ns: City, d: FareDeps): Promise<SectionFareData> {
  const now = Date.now();
  let e = feeds.get(ns);
  if (!e || now - e.at > FEED_MAX_AGE_MS) {
    const feed = d.fetchFeed(d.hosts[ns], ns);
    feeds.set(ns, (e = { at: now, feed }));
    feed.catch(() => feeds.get(ns)?.feed === feed && feeds.delete(ns));
  }
  return e.feed;
}
/** Tests: forget the downloaded feeds. */
export const resetFareFeeds = (): void => feeds.clear();

export const cityOf = (routeId: string): City | null => (routeId.startsWith('tpe:') ? 'tpe' : routeId.startsWith('ntpc:') ? 'ntpc' : null);

/** Fills `el` (the sheet's `[data-route-fares]`) for `detail`, once the city's feed is here. Resolves false when the download failed
 *  (nothing shown), else true; never rejects. */
export async function mount(el: HTMLElement, detail: RouteDetail, d: FareDeps): Promise<boolean> {
  const ns = cityOf(detail.routeId);
  if (!ns) return true;
  let feed: SectionFareData;
  try {
    feed = await feedFor(ns, d);
  } catch {
    return false; // offline or a bad feed: nothing shown; asked again later
  }
  if (!el.isConnected) return true; // the sheet re-rendered meanwhile; that render mounts its own
  const summary = routeFareSummary(feed.routes[detail.routeId], d.index().routes[detail.routeId]?.fareNotes, detail.directions);
  const direction = (Number(el.dataset.routeFares) === 1 ? 1 : 0) as Direction;
  const html = renderRouteFares(summary, direction, d.lang());
  if (!html) return true;
  el.innerHTML = html;
  el.hidden = false;
  return true;
}

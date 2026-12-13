// The route sheet's fare rows (features/route/fares-slot), wired to the cities' fare feeds. bootstrap.ts makes one and calls it after
// each render of the route sheet.
import type { StaticIndex } from '../core/types';
import type { Lang } from '../core/i18n';
import type { City } from '../ports/index';
import { FEED_HOSTS } from '../data/transit-feeds';
import { routeFaresSlot } from '../features/route/fares-slot';

/** `hosts`: the `?fixture` copies of the feeds, null where fares are off (replays, native e2e), or undefined for the live feeds. */
export const routeFares = (index: () => StaticIndex, lang: () => Lang, hosts?: Readonly<Record<City, string>> | null) =>
  routeFaresSlot(
    hosts === null
      ? null
      : {
          index,
          lang,
          hosts: hosts ?? FEED_HOSTS,
          // The parser loads with the first fare download, never at launch.
          fetchFeed: (host, ns) => import('../data/fare-feed').then(m => m.fetchFareFeed(host, ns)),
        },
  );

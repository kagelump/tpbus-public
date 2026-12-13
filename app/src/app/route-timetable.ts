// The route sheet's "Today's timetable" (features/route/timetable-slot), wired to the cities' feeds. bootstrap.ts makes one and calls it
// after each render of the route sheet.
import type { StaticIndex } from '../core/types';
import type { Lang } from '../core/i18n';
import type { City } from '../ports/index';
import { FEED_HOSTS } from '../data/transit-feeds';
import { fetchJsonGz } from '../data/gunzip';
import { routeTimetableSlot } from '../features/route/timetable-slot';

/** `hosts`: the `?fixture` copies of the feeds, null where timetables are off (replays, native e2e), or undefined for the live
 *  feeds. */
export const routeTimetable = (index: () => StaticIndex, lang: () => Lang, hosts?: Readonly<Record<City, string>> | null) =>
  routeTimetableSlot({ index, lang, hosts: hosts === undefined ? FEED_HOSTS : hosts, fetch: fetchJsonGz });

// Whether a plan rests on buses whose timetable for a public holiday is not known. Taipei's and New Taipei's run their weekend one
// (core/holidays); other cities' and most coaches' timetables do not say, and the planner reads them by the weekday, so the sheet says that
// times may differ. Pure.
import { isPublicHoliday } from '../holidays';
import type { Pattern, TransitNetwork } from './network';
import type { Itinerary } from './router';
import { cityBus } from './off-today';
import { serviceDay } from './timing';

/**
 * The direction's source says what runs on the holiday `day`: a timetable that marks holidays. Tainan's
 * gives a holiday mark with every trip, and the data keeps only the ones that differ from the weekday (core/intercity `hol`).
 */
function says(p: Pattern | undefined): boolean {
  const tt = p?.timetable?.tt;
  return !!tt && [...tt.trips, ...tt.headways].some(t => p.routeId.startsWith('tnn:') || t.hol !== undefined);
}

/** What a plan says of a public holiday: some of its buses may not run as planned, or its city buses go by the weekend timetable. */
export type HolidayNote = 'unsure' | 'weekend' | null;

/** The note for these trips. `net`: timed for that day. */
export function holidayNote(its: readonly Pick<Itinerary, 'legs'>[], net: Pick<TransitNetwork, 'patterns'> | null): HolidayNote {
  if (holidayUnsure(its, net)) return 'unsure';
  const weekend = its.some(it =>
    it.legs.some(l => l.kind === 'bus' && l.wait !== 'live' && cityBus(l.routeId) && isPublicHoliday(serviceDay(l.departAt))),
  );
  return weekend ? 'weekend' : null;
}

/** Whether one of the trips rides, on a public holiday, a bus that is neither live nor known to run that day. */
export const holidayUnsure = (its: readonly Pick<Itinerary, 'legs'>[], net: Pick<TransitNetwork, 'patterns'> | null): boolean =>
  its.some(it =>
    it.legs.some(l => {
      if (l.kind !== 'bus' || l.wait === 'live' || cityBus(l.routeId)) return false;
      return (
        isPublicHoliday(serviceDay(l.departAt)) && !says(net?.patterns.find(p => p.routeId === l.routeId && p.direction === l.direction))
      );
    }),
  );

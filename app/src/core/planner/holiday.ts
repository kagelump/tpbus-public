// Whether a plan rests on buses whose timetable for a public holiday is not known. The cities publish weekly tables that do not say which
// day a weekday holiday counts as, and the planner reads them by the weekday, so the sheet says that times may differ. Pure.
import { isPublicHoliday } from '../holidays';
import { onDay, taipeiDayNumber } from '../last-bus';
import { NIGHT_END_MIN } from './departures';
import type { Pattern, TransitNetwork } from './network';
import type { Itinerary } from './router';

/** The service day of a bus leaving at `at`: before 04:00 it is still the day before's. */
const serviceDay = (at: number): number => taipeiDayNumber(at - NIGHT_END_MIN * 60_000);

/**
 * The direction's source says what runs on the holiday `day`: departures listed for that date, or a timetable that marks holidays. Tainan's
 * gives a holiday mark with every trip, and the data keeps only the ones that differ from the weekday (core/intercity `hol`).
 */
function says(p: Pattern | undefined, day: number): boolean {
  if (p?.departures?.forDate && p.departures.dayAt === onDay(day, 0)) return true;
  const tt = p?.timetable?.tt;
  return !!tt && (p.routeId.startsWith('tnn:') || [...tt.trips, ...tt.headways].some(t => t.hol !== undefined));
}

/** Whether one of the trips rides, on a public holiday, a bus that is neither live nor known to run that day. `net`: timed for that day. */
export const holidayUnsure = (its: readonly Pick<Itinerary, 'legs'>[], net: Pick<TransitNetwork, 'patterns'> | null): boolean =>
  its.some(it =>
    it.legs.some(l => {
      if (l.kind !== 'bus' || l.wait === 'live') return false;
      const day = serviceDay(l.departAt);
      return (
        isPublicHoliday(day) &&
        !says(
          net?.patterns.find(p => p.routeId === l.routeId && p.direction === l.direction),
          day,
        )
      );
    }),
  );

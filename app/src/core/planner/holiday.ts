// Whether a plan rests on buses whose timetable for a public holiday is not known. The cities publish weekly tables that do not say which
// day a weekday holiday counts as, and the planner reads them by the weekday, so the sheet says that times may differ. Pure.
import { isPublicHoliday } from '../holidays';
import { taipeiDayNumber } from '../last-bus';
import { NIGHT_END_MIN } from './departures';
import type { Pattern, TransitNetwork } from './network';
import type { Itinerary } from './router';

/** Whether a bus leaving at `at` belongs to a public holiday's service: before 04:00 it is still the day before's. */
const onHoliday = (at: number): boolean => isPublicHoliday(taipeiDayNumber(at - NIGHT_END_MIN * 60_000));

/** The direction's source says what runs on the holiday itself: departures listed for the date, or trips marked for holidays. */
const says = (p: Pattern | undefined): boolean => !!p?.departures?.forDate || !!p?.timetable?.tt.trips.some(t => t.hol !== undefined);

/** Whether one of the trips rides, on a public holiday, a bus that is neither live nor listed for that day. */
export const holidayUnsure = (its: readonly Pick<Itinerary, 'legs'>[], net: Pick<TransitNetwork, 'patterns'> | null): boolean =>
  its.some(it =>
    it.legs.some(
      l =>
        l.kind === 'bus' &&
        l.wait !== 'live' &&
        onHoliday(l.departAt) &&
        !says(net?.patterns.find(p => p.routeId === l.routeId && p.direction === l.direction)),
    ),
  );

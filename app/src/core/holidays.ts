// Taiwan's public holidays that fall on a weekday, with their substitute days off, from the government office calendar (DGPA, as TDX
// publishes it). A timetable that says what it runs on a public holiday is read by it (core/intercity-schedule.ts, core/metro.ts,
// core/planner/rail.ts). Taipei's and New Taipei's city buses run their weekend timetable on it (`restDay`; core/timetable.ts takes
// Saturday's rows). Their feeds do not say so; the buses seen on Friday 2026-12-25 did: of the routes that run differently on a Friday and
// a Saturday, 101 of 111 ran like the Saturday, and none of the 44 without weekend service ran. Every other timetable keeps its weekday.
// A holiday on a weekend counts as that weekend day. The calendar has had no make-up workdays since 2025. It comes out in the
// middle of the year before: add the next year's days then. After the last one listed, every day is an ordinary one.
const DAYS =
  '2026-12-25 2027-01-01 2027-02-04 2027-02-05 2027-02-08 2027-02-09 2027-02-10 2027-03-01 2027-04-05 2027-04-06 2027-04-30 2027-06-09 2027-09-15 2027-09-28 2027-10-11 2027-10-25 2027-12-24 2027-12-31';

const DAY_MS = 86_400_000;
const holidays = new Set(DAYS.split(' ').map(d => Date.parse(d) / DAY_MS));

/** Whether a Taipei date, as whole days since 1970-01-01, is a public holiday on a weekday. */
export const isPublicHoliday = (day: number): boolean => holidays.has(day);

/** Whether the cities' buses run their weekend (假日) timetable that day: Saturday, Sunday or a public holiday. */
export const restDay = (day: number): boolean => [2, 3].includes(day % 7) || holidays.has(day); // 1970-01-01 was a Thursday

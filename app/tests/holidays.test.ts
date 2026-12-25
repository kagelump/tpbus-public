import { describe, expect, it } from 'vitest';
import { isPublicHoliday, restDay } from '../src/core/holidays';

const day = (d: string) => Date.parse(d) / 86_400_000;

describe('public holidays', () => {
  it('knows the weekdays off in the office calendar, and no weekend', () => {
    for (const d of ['2026-12-25', '2027-01-01', '2027-02-10', '2027-12-31']) expect(isPublicHoliday(day(d)), d).toBe(true);
    for (const d of ['2026-12-24', '2026-12-26', '2027-01-04', '2027-02-03']) expect(isPublicHoliday(day(d)), d).toBe(false);
    let n = 0;
    for (let d = day('2027-01-01'); d < day('2028-01-01'); d++) {
      if (!isPublicHoliday(d)) continue;
      n++;
      expect([0, 6], String(d)).not.toContain(new Date(d * 86_400_000).getUTCDay());
    }
    expect(n).toBe(17); // of the 2027 calendar's 121 days off, the ones on a weekday
  });
  it('counts them with Saturdays and Sundays as the days of the weekend timetable', () => {
    const week = ['20', '21', '22', '23', '24', '25', '26', '27', '28'].filter(d => restDay(day(`2026-12-${d}`)));
    expect(week).toEqual(['20', '25', '26', '27']);
  });
});

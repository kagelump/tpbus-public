// core/planner/holiday: which plans rest on buses whose public-holiday timetable is not known, and what the plan sheet says then.
import { describe, expect, it } from 'vitest';
import { holidayNote, holidayUnsure } from '../src/core/planner/holiday';
import type { Pattern } from '../src/core/planner/network';
import type { BusLeg, Leg } from '../src/core/planner/router';

type WaitSource = BusLeg['wait'];
const at = (s: string) => Date.parse(`${s}:00+08:00`);
const bus = (when: string, wait: WaitSource = 'headway', routeId = 'thb:1813'): Leg =>
  ({ kind: 'bus', routeId, direction: 0, departAt: at(when), wait }) as BusLeg;
const pattern = (over: Partial<Pattern> = {}, routeId = 'thb:1813') => ({ routeId, direction: 0, ...over }) as Pattern;
const unsure = (legs: Leg[], ...patterns: Pattern[]) => holidayUnsure([{ legs }], { patterns });
const DAY = '2026-12-25T11:00'; // a Friday, public holiday

describe('holidayUnsure', () => {
  it('is for buses on a public holiday only', () => {
    expect(unsure([bus(DAY)], pattern())).toBe(true);
    expect(unsure([bus('2026-12-24T11:00')], pattern())).toBe(false);
    expect(unsure([bus('2026-12-26T11:00')], pattern())).toBe(false); // a Saturday is in the timetable
    expect(unsure([{ kind: 'rail', departAt: at(DAY) } as Leg])).toBe(false);
  });
  it("counts the small hours to the day before's service", () => {
    expect(unsure([bus('2026-12-25T01:30')], pattern())).toBe(false);
    expect(unsure([bus('2026-12-26T01:30')], pattern())).toBe(true);
    expect(unsure([bus('2026-12-25T04:00')], pattern())).toBe(true);
  });
  it('leaves out a bus that is on the road, and the city buses, which run their weekend timetable', () => {
    expect(unsure([bus(DAY, 'live')], pattern())).toBe(false);
    for (const id of ['tpe:950', 'ntpc:705']) expect(unsure([bus(DAY, 'headway', id)], pattern({}, id))).toBe(false);
  });
  it('leaves out a coach whose source marks its holiday trips', () => {
    const coach = (hol?: 0 | 1, routeId?: string) =>
      pattern(
        {
          timetable: {
            tt: { trips: [{ days: 62, at: [600], ...(hol === undefined ? {} : { hol }) }], headways: [], noService: [] },
            seq: new Int32Array(1),
          },
        } as unknown as Partial<Pattern>,
        routeId,
      );
    expect(unsure([bus(DAY, 'timetable')], coach(1))).toBe(false);
    expect(unsure([bus(DAY, 'timetable')], coach())).toBe(true);
    // Tainan's timetable speaks of holidays throughout: no mark means that the weekday already says it.
    expect(unsure([bus(DAY, 'timetable', 'tnn:R0')], coach(undefined, 'tnn:R0'))).toBe(false);
    expect(unsure([bus(DAY, 'guess' as WaitSource, 'tnn:R0')], pattern({}, 'tnn:R0'))).toBe(true);
    const tt = (headways: object[]) =>
      ({ timetable: { tt: { trips: [], headways, noService: [] }, seq: new Int32Array(1) } }) as unknown as Partial<Pattern>;
    expect(unsure([bus(DAY, 'guess' as WaitSource, 'tnn:R0')], pattern(tt([]), 'tnn:R0'))).toBe(true); // an empty timetable says nothing
    expect(unsure([bus(DAY)], pattern(tt([{ hol: 1 }])))).toBe(false);
  });
  it('is true when any ride of any option is one', () => {
    const net = { patterns: [pattern({}, 'thb:1813'), pattern({}, 'thb:2088')] };
    expect(holidayUnsure([{ legs: [bus(DAY, 'live')] }, { legs: [bus(DAY, 'live'), bus(DAY, 'headway', 'thb:2088')] }], net)).toBe(true);
  });
});

describe('holidayNote', () => {
  it('names the weekend times of city buses, unless some other bus may not run at all', () => {
    const note = (...legs: Leg[]) => holidayNote([{ legs }], { patterns: [] });
    expect(note(bus(DAY, 'headway', 'tpe:208'))).toBe('weekend');
    expect(note(bus(DAY, 'headway', 'tpe:208'), bus(DAY))).toBe('unsure');
    expect(note(bus(DAY, 'live', 'tpe:208'))).toBeNull();
    expect(note(bus('2026-12-26T11:00', 'headway', 'tpe:208'))).toBeNull();
  });
});

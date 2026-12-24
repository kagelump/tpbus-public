// core/planner/holiday: which plans rest on buses whose public-holiday timetable is not known, and what the plan sheet says then.
import { describe, expect, it } from 'vitest';
import { holidayUnsure } from '../src/core/planner/holiday';
import type { Pattern } from '../src/core/planner/network';
import type { BusLeg, Leg } from '../src/core/planner/router';

type WaitSource = BusLeg['wait'];
const at = (s: string) => Date.parse(`${s}:00+08:00`);
const bus = (when: string, wait: WaitSource = 'headway', routeId = 'tpe:950'): Leg =>
  ({ kind: 'bus', routeId, direction: 0, departAt: at(when), wait }) as BusLeg;
const pattern = (over: Partial<Pattern> = {}, routeId = 'tpe:950') => ({ routeId, direction: 0, ...over }) as Pattern;
const unsure = (legs: Leg[], ...patterns: Pattern[]) => holidayUnsure([{ legs }], { patterns });
const DAY = '2026-12-25T11:00'; // a Friday, public holiday

describe('holidayUnsure', () => {
  it('is for city buses on a public holiday only', () => {
    expect(unsure([bus(DAY)], pattern())).toBe(true);
    expect(unsure([bus('2026-12-24T11:00')], pattern())).toBe(false);
    expect(unsure([bus('2026-12-26T11:00')], pattern())).toBe(false); // the Saturday has its own weekly rows
    expect(unsure([{ kind: 'rail', departAt: at(DAY) } as Leg])).toBe(false);
  });
  it("counts the small hours to the day before's service", () => {
    expect(unsure([bus('2026-12-25T01:30')], pattern())).toBe(false);
    expect(unsure([bus('2026-12-26T01:30')], pattern())).toBe(true);
    expect(unsure([bus('2026-12-25T04:00')], pattern())).toBe(true);
  });
  it('leaves out a bus that is on the road, or listed for that day', () => {
    expect(unsure([bus(DAY, 'live')], pattern())).toBe(false);
    const departures = { dayAt: at('2026-12-25T00:00'), leave: new Float64Array(), outMin: new Float64Array(), windows: [] };
    expect(unsure([bus(DAY)], pattern({ departures }))).toBe(true);
    expect(unsure([bus(DAY)], pattern({ departures: { ...departures, forDate: true } }))).toBe(false);
    // Listed for another day: the 26th's say nothing of the 25th's last buses.
    expect(
      unsure([bus('2026-12-26T00:30')], pattern({ departures: { ...departures, dayAt: at('2026-12-26T00:00'), forDate: true } })),
    ).toBe(true);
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
    const net = { patterns: [pattern({}, 'tpe:950'), pattern({}, 'tpe:208')] };
    expect(holidayUnsure([{ legs: [bus(DAY, 'live')] }, { legs: [bus(DAY, 'live'), bus(DAY, 'headway', 'tpe:208')] }], net)).toBe(true);
  });
});

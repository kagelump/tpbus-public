// core/planner/later: the departures after a coach, and the day's last one, by the published timetable.
import { describe, expect, it } from 'vitest';
import type { IntercityTimetable, IntercityTrip } from '../src/core/intercity';
import { boardingsOf, laterDepartures } from '../src/core/planner/later';
import type { Pattern, TransitNetwork } from '../src/core/planner/network';
import type { RideLeg } from '../src/core/planner/router';
import { laterText } from '../src/features/plan/model';

const at = (clock: string, day = '2026-12-24') => Date.parse(`${day}T${clock}:00+08:00`);
const min = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const tt = (clocks: string[], more: Partial<IntercityTimetable> = {}): IntercityTimetable =>
  ({
    trips: clocks.map(c => ({ days: 127, at: [min(c), min(c) + 60] }) as unknown as IntercityTrip),
    headways: [],
    noService: [],
    ...more,
  }) as unknown as IntercityTimetable;
const route = (id: string, clocks: string[], more?: Partial<IntercityTimetable>): Pattern =>
  ({
    routeId: id,
    direction: 1,
    stops: [0, 1],
    stopIds: ['a', 'b'],
    at: [0, 3600],
    timetable: { tt: tt(clocks, more), seq: Int32Array.from([0, 1]) },
  }) as unknown as Pattern;
const COACH = route('kl:R1571', ['07:00', '20:50', '21:00', '21:10', '21:20', '23:00']);
const after = (live: boolean, shown: number, rides: Pattern[]) =>
  laterDepartures(
    (rides.length ? rides : [COACH]).map(pattern => ({ pattern, pos: 0, off: 1 })),
    shown,
    live,
  );
const later = (shown: number, ...rides: Pattern[]) => after(false, shown, rides);
const laterLive = (shown: number, ...rides: Pattern[]) => after(true, shown, rides);

describe('the departures after a coach', () => {
  it('are the next two and the last one', () => {
    expect(later(at('21:00'))).toEqual({ times: [at('21:10'), at('21:20')], last: at('23:00') });
    expect(later(at('20:50'))!.times).toEqual([at('21:00'), at('21:10')]);
  });
  it('leave out the coach shown when its live time is early or late', () => {
    // 21:00's, early: its own time is not a later one, however near 20:50 it is.
    for (const shown of ['20:53', '20:55', '20:57']) {
      const l = laterLive(at(shown));
      expect(l!.times).not.toContain(at('21:00'));
      expect(l!.last).toBe(at('23:00'));
    }
    // On time, the next one is another bus.
    expect(laterLive(at('21:01'))!.times).toEqual([at('21:10'), at('21:20')]);
  });
  it('nor when it is shown by a time its live site lists, a little ahead of the timetable', () => {
    expect(later(at('20:55'))).toMatchObject({ times: [at('21:10'), at('21:20')], last: at('23:00') });
  });
  it('never offer the last coach as a later one when it may be the one shown', () => {
    const night = route('kl:R1', ['07:00', '22:50', '23:00']);
    for (const shown of ['22:50', '22:52', '22:54', '22:58']) expect(laterLive(at(shown), night)).toBeNull();
    // By the timetable there is no doubt.
    expect(later(at('22:50'), night)).toEqual({ times: [], last: at('23:00') });
    // Another route's last one is another bus.
    expect(laterLive(at('22:54'), night, route('kl:R2', ['07:00', '23:05']))).toEqual({ times: [], last: at('23:05') });
  });
  it('name no last one when a live coach of just after midnight comes before it', () => {
    const night = route('kl:R1', ['00:00', '00:15', '23:40']);
    expect(laterLive(at('23:59'), night)).toMatchObject({ last: null });
  });
  it('name no last one that is not timed at the get-off stop when others are', () => {
    const short = route('kl:R1', ['21:00', '22:00', '23:00']);
    (short.timetable!.tt.trips[2] as unknown as { at: (number | null)[] }).at[1] = null;
    expect(later(at('21:00'), short)).toEqual({ times: [at('22:00'), at('23:00')], last: null });
  });
  it('end with the last alone, and nothing after it', () => {
    expect(later(at('21:20'))).toEqual({ times: [], last: at('23:00') });
    expect(later(at('23:00'))).toBeNull();
  });
  it('name no last one where buses run on into the morning', () => {
    const night = route('kl:R1', ['00:30', '21:00', '22:00', '23:30']);
    expect(later(at('21:00'), night)).toEqual({ times: [at('22:00'), at('23:30')], last: null });
  });
  it('count every route the rider may take, and one time a minute', () => {
    const other = route('kl:R1570', ['07:00', '21:05', '21:10', '23:30']);
    expect(later(at('21:00'), COACH, other)).toEqual({ times: [at('21:05'), at('21:10')], last: at('23:30') });
  });
  it('are not told where a route lists a frequency or no times, or the bus shown is none of the listed', () => {
    const often = route('kl:R2', ['21:00'], { headways: [{ days: 127, start: 600, end: 900, min: 10, max: 15 }] } as never);
    expect(later(at('21:00'), often)).toBeNull();
    expect(later(at('21:00'), COACH, { ...COACH, timetable: undefined })).toBeNull();
    expect(later(at('14:00'))).toBeNull();
  });
  it('are for a bus ride and the others that do it, where each is on the network', () => {
    const net = {
      patterns: [COACH, route('kl:R1570', ['21:05'])],
      indexOf: new Map([
        ['A', 0],
        ['B', 1],
      ]),
    } as unknown as TransitNetwork;
    const leg = {
      kind: 'bus',
      routeId: 'kl:R1571',
      direction: 1,
      boarding: 0,
      alighting: 1,
      from: { locationId: 'A' },
      to: { locationId: 'B' },
    };
    const of = (more: object) => boardingsOf(net, { ...leg, ...more } as unknown as RideLeg)?.map(b => [b.pattern.routeId, b.pos, b.off]);
    expect(of({})).toEqual([['kl:R1571', 0, 1]]);
    expect(of({ alsoRoutes: ['kl:R1570'] })).toEqual([
      ['kl:R1571', 0, 1],
      ['kl:R1570', 0, 1],
    ]);
    expect(of({ alsoRoutes: ['kl:R9'] })).toBeUndefined();
    expect(of({ kind: 'rail' })).toBeUndefined();
  });
  it('read as a line', () => {
    const l = { times: [at('21:10'), at('21:20')], last: at('23:00') };
    expect(laterText(l, 'en')).toBe('Then 21:10, 21:20 · last 23:00');
    expect(laterText(l, 'zh-Hant')).toBe('之後 21:10、21:20 · 末班 23:00');
    expect(laterText({ times: [], last: at('23:00') }, 'en')).toBe('Then the last, 23:00');
    expect(laterText({ times: [], last: at('23:00') }, 'zh-Hant')).toBe('之後只剩末班 23:00');
    expect(laterText({ times: [at('22:00')], last: null }, 'en')).toBe('Then 22:00');
  });
});

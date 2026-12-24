// core/planner/off-today: what the live feed says of the city buses that do not run today, and which plans it is asked about.
import { describe, expect, it } from 'vitest';
import { boardsToday, learnOff, markOff, ridesOff } from '../src/core/planner/off-today';
import type { Pattern, TransitNetwork } from '../src/core/planner/network';
import type { BusLeg } from '../src/core/planner/router';
import { headwayWait } from '../src/core/planner/timing';
import type { Arrival } from '../src/core/types';

const at = (s: string) => Date.parse(`2026-12-${s}:00+08:00`);
const NOW = at('25T09:00');
const row = (routeId: string, over: Partial<Arrival> = {}) =>
  ({ routeId, direction: 0, status: 'not_in_service', etaSeconds: null, ...over }) as Arrival;
const learn = (rows: Arrival[], now = NOW, was: Parameters<typeof learnOff>[0] = null, clock: number | null = now) =>
  learnOff(was, { arrivals: rows, sourceUpdatedAt: clock }, now);
const keys = (off: ReturnType<typeof learnOff>) => [...(off?.keys ?? [])];

describe('learnOff', () => {
  it("takes the city feeds' word for the whole route, not for one stop", () => {
    const rows = [
      row('tpe:950'),
      row('ntpc:705', { direction: 1 }),
      row('tpe:307', { routeServedToday: true }),
      row('thb:1813'),
      row('tpe:208', { status: 'eta' }),
    ];
    expect(keys(learn(rows))).toEqual(['tpe:950:0', 'ntpc:705:1']);
  });
  it('does not take an old answer', () => {
    expect(learn([row('tpe:950')], NOW, null, NOW - 10 * 60_000)).toBeNull();
    expect(learn([row('tpe:950')], NOW, null, null)).toBeNull();
  });
  it('counts what the feed says before 03:00 to the day before, and nothing while it turns to the new day', () => {
    const day = (s: string) => learn([row('tpe:950')], at(s))?.day;
    const today = day('25T09:00')!;
    expect([day('25T00:30'), day('25T02:59'), day('25T03:00'), day('25T03:14'), day('25T03:15')]).toEqual([
      today - 1,
      today - 1,
      undefined,
      undefined,
      today,
    ]);
  });
  it('keeps what it knew that day, until the feed says otherwise or the day is over', () => {
    const off = learn([row('tpe:950')]);
    expect(learn([row('tpe:208', { status: 'eta' })], NOW, off)).toBe(off);
    expect(learn([row('tpe:950', { status: 'no_data' })], NOW, off)).toBe(off);
    expect(keys(learn([row('tpe:235')], NOW, off))).toEqual(['tpe:950:0', 'tpe:235:0']);
    expect(keys(learn([row('tpe:950', { status: 'not_departed' })], NOW, off))).toEqual([]);
    expect(keys(learn([row('tpe:235')], NOW + 24 * 3600_000, off))).toEqual(['tpe:235:0']);
  });
});

describe('markOff', () => {
  it('takes the direction out of that service day only, its small hours included', () => {
    const p = {
      routeId: 'tpe:950',
      direction: 0,
      stopIds: ['a', 'b'],
      at: new Float64Array([0, 60]),
      legacyHeadway: '1010',
    } as unknown as Pattern;
    const net = { patterns: [p, { ...p, direction: 1 }] } as TransitNetwork;
    expect(markOff(net, null)).toBe(net);
    const [there, back] = markOff(net, learn([row('tpe:950')])).patterns as [Pattern, Pattern];
    const waits = (q: Pattern, when: string) => headwayWait(q, 0, at(when)) !== null;
    expect([waits(there, '25T12:00'), waits(there, '26T01:00'), waits(there, '26T12:00'), waits(back, '25T12:00')]).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});

describe('the rides to ask about', () => {
  const ride = (routeId: string, when: string, over: Partial<BusLeg> = {}) =>
    ({
      kind: 'bus',
      routeId,
      direction: 0,
      readyAt: at(when),
      departAt: at(when),
      wait: 'headway',
      from: { locationId: `at ${routeId}` },
      ...over,
    }) as BusLeg;
  it("are today's city buses that are not on the road", () => {
    const its = [
      { legs: [ride('tpe:950', '25T09:10'), ride('thb:1813', '25T09:40')] },
      { legs: [ride('tpe:1', '25T09:10', { wait: 'live' }), ride('ntpc:705', '26T00:30')] },
      { legs: [ride('tpe:2', '26T09:00')] },
    ];
    expect([...boardsToday(its, NOW)]).toEqual([
      ['tpe:950:0', 'at tpe:950'],
      ['ntpc:705:0', 'at ntpc:705'],
    ]);
    expect(boardsToday([{ legs: [ride('tpe:950', '25T06:10')] }], at('25T03:05')).size).toBe(0);
    expect(boardsToday([{ legs: [ride('tpe:950', '25T06:10')] }], at('25T01:00')).size).toBe(0);
    expect(boardsToday([{ legs: [ride('tpe:950', '25T01:10')] }], at('25T01:00')).size).toBe(1);
  });
  it('count as off by the bus ridden, and by one named as doing the same', () => {
    const off = learn([row('tpe:950')]);
    expect(ridesOff([{ legs: [ride('tpe:950', '25T09:10')] }], off)).toBe(true);
    expect(ridesOff([{ legs: [ride('tpe:208', '25T09:10', { alsoRoutes: ['tpe:950'] })] }], off)).toBe(true);
    expect(ridesOff([{ legs: [ride('tpe:208', '25T09:10')] }], off)).toBe(false);
    expect(ridesOff([{ legs: [ride('tpe:950', '26T09:10')] }], off)).toBe(false);
    expect(ridesOff([{ legs: [ride('tpe:950', '25T09:10')] }], null)).toBe(false);
  });
});

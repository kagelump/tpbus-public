import { describe, expect, it } from 'vitest';
import {
  applyOperatorPlan,
  clockOf,
  parseCityDay,
  routeTimetable,
  taipeiMinutes,
  taipeiServiceDay,
  timetableBranches,
  type RawOperatorPlan,
} from '../src/core/timetable';

// 2026-12-14 00:30 Taipei (Monday) = 2026-12-13 16:30 UTC.
const MON = Date.UTC(2026, 11, 13, 16, 30);

describe('taipeiServiceDay', () => {
  it('uses the Taipei date and numbers weekdays 1 = Sunday … 7 = Saturday', () => {
    expect(taipeiServiceDay(MON)).toEqual({ date: '2026-12-14', compact: '20261214', weekday: 2, runsAs: 2 });
    expect(taipeiServiceDay(Date.UTC(2026, 11, 13, 15, 59))).toMatchObject({ date: '2026-12-13', weekday: 1 });
    expect(taipeiServiceDay(Date.UTC(2026, 11, 19, 4))).toMatchObject({ weekday: 7, runsAs: 7 });
    // A public holiday on a Friday.
    expect(taipeiServiceDay(Date.UTC(2026, 11, 25, 4))).toMatchObject({ weekday: 6, runsAs: 7 });
    expect(taipeiMinutes(MON)).toBe(30);
  });
});

describe('clockOf', () => {
  it('reads HHmm and HH:mm, rejects anything else', () => {
    expect(clockOf('0610')).toBe('06:10');
    expect(clockOf('6:05')).toBe('06:05');
    expect(clockOf('2400')).toBeNull();
    expect(clockOf('abc')).toBeNull();
    expect(clockOf(610)).toBeNull();
  });
});

describe('parseCityDay', () => {
  const day = taipeiServiceDay(MON);
  it("takes Saturday's weekly rows on a public holiday, and still a row for the date itself first", () => {
    const row = (n: number, DateType: string, DateValue: string, DepartureTime: string) => ({
      PathAttributeId: n,
      DateType,
      DateValue,
      DepartureTime,
    });
    const rows = [row(1, '0', '6', '0600'), row(1, '0', '7', '0700'), row(1, '0', '1', '0800'), row(2, '0', '6', '0600')];
    const of = (date: string, more: typeof rows = []) =>
      Object.fromEntries(
        [...parseCityDay([...rows, ...more], [], taipeiServiceDay(Date.parse(`${date}T09:00+08:00`)))].map(([n, d]) => [
          n,
          d.flatMap(b => b.items.map(i => (i.kind === 'departure' ? i.time : ''))).join(),
        ]),
      );
    expect(of('2026-12-18')).toEqual({ 1: '06:00', 2: '06:00' });
    expect(of('2026-12-25')).toEqual({ 1: '07:00' });
    expect(of('2026-12-25', [row(1, '1', '20261225', '0900')])).toEqual({ 1: '09:00' });
  });
  it("keeps today's weekly rows per branch, in time order, with windows merged in", () => {
    const city = parseCityDay(
      [
        { PathAttributeId: 11, DateType: '0', DateValue: '2', DepartureTime: '2200', IsLastBus: '1' },
        { PathAttributeId: 11, DateType: '0', DateValue: '2', DepartureTime: '0530', IsLastBus: '0' },
        { PathAttributeId: 11, DateType: '0', DateValue: '1', DepartureTime: '0700', IsLastBus: '0' }, // Sunday
        { PathAttributeId: 11, DateType: '0', DateValue: '2', DepartureTime: '0530', IsLastBus: '0' }, // duplicate
        { PathAttributeId: 'x', DateType: '0', DateValue: '2', DepartureTime: '0600' },
        { PathAttributeId: 12, DateType: '0', DateValue: '2', DepartureTime: '99' },
      ],
      [
        { PathAttributeId: 11, DateType: '0', DateValue: '2', StartTime: '0600', EndTime: '0900', LongHeadway: '15', LowHeadway: '12' },
        { PathAttributeId: 11, DateType: '0', DateValue: '2', StartTime: '0900', EndTime: '0800', LongHeadway: '5', LowHeadway: '8' },
        { PathAttributeId: 11, DateType: '0', DateValue: '2', StartTime: '1000', EndTime: '1100', LongHeadway: '0', LowHeadway: '8' },
      ],
      day,
    );
    expect([...city.keys()]).toEqual([11]);
    expect(city.get(11)).toEqual([
      {
        source: 'weekly',
        items: [
          { kind: 'departure', time: '05:30', last: false },
          { kind: 'window', start: '06:00', end: '09:00', min: 12, max: 15 },
          { kind: 'departure', time: '22:00', last: true },
        ],
      },
    ]);
  });
  it("uses a branch's one-date rows instead of its weekly rows on that date only", () => {
    const fixed = [
      { PathAttributeId: 5, DateType: '0', DateValue: '2', DepartureTime: '0600' },
      { PathAttributeId: 6, DateType: '0', DateValue: '2', DepartureTime: '0600' },
    ];
    const windows = [
      { PathAttributeId: 5, DateType: '1', DateValue: '20261214', StartTime: '1800', EndTime: '2300', LongHeadway: '30', LowHeadway: '40' },
    ];
    const city = parseCityDay(fixed, windows, day);
    expect(city.get(5)).toEqual([{ source: 'date', items: [{ kind: 'window', start: '18:00', end: '23:00', min: 30, max: 40 }] }]);
    expect(city.get(6)?.[0]?.source).toBe('weekly');
    expect(parseCityDay(fixed, windows, taipeiServiceDay(MON + 86_400_000)).size).toBe(0); // Tuesday: no rows
  });
});

describe('applyOperatorPlan', () => {
  const day = taipeiServiceDay(MON);
  const t = (date: string, time: string, zh = '福美站', status = '1') => ({
    stopTimes: { stopTime: [{ stopSequence: 1, stopName: { zhTw: zh, en: 'Fumei' }, departureTime: time }] },
    specialDays: { specialDay: [{ dates: { date: [date] }, serviceStatus: status }] },
  });
  const plan: RawOperatorPlan = {
    specificTimeTables: {
      specificTimeTable: [
        {
          subRouteID: '11',
          timeTables: {
            timeTable: [
              t('2026-12-14', '07:00'),
              t('2026-12-14', '05:40'),
              t('2026-12-15', '06:00'),
              t('2026-12-14', '08:00', '福美站', '0'),
            ],
          },
        },
        { subRouteID: '99', timeTables: { timeTable: [t('2026-12-13', '06:00')] } },
      ],
    },
  };
  it('replaces a branch it lists for today, with its first stop, and leaves the others', () => {
    const base = parseCityDay(
      [
        { PathAttributeId: 11, DateType: '0', DateValue: '2', DepartureTime: '1900' },
        { PathAttributeId: 12, DateType: '0', DateValue: '2', DepartureTime: '0600' },
      ],
      [],
      day,
    );
    const city = applyOperatorPlan(base, plan, day);
    expect(city.get(11)).toEqual([
      {
        source: 'operator-plan',
        firstStop: { zh: '福美站', en: 'Fumei' },
        items: [
          { kind: 'departure', time: '05:40', last: false },
          { kind: 'departure', time: '07:00', last: false }, // the plan has no last-bus flag: none is claimed
        ],
      },
    ]);
    expect(city.get(12)).toBe(base.get(12));
    expect(city.has(99)).toBe(false);
    expect(applyOperatorPlan(base, null, day)).toBe(base);
  });
});

describe('routeTimetable', () => {
  it("lists the route's branches with service today, in branch order, and drops the others", () => {
    const city = parseCityDay(
      [
        { PathAttributeId: 2, DateType: '0', DateValue: '2', DepartureTime: '0600' },
        { PathAttributeId: 1, DateType: '0', DateValue: '2', DepartureTime: '0700' },
      ],
      [],
      taipeiServiceDay(MON),
    );
    const out = routeTimetable(
      [
        { key: 'tpe:P1', label: 'A' },
        { key: 'tpe:P3', label: 'C' },
        { key: 'tpe:P2', label: 'B' },
        { key: 'kl:P2', label: 'X' },
      ],
      city,
    );
    expect(out.map(b => b.label)).toEqual(['A', 'B']);
  });
});

describe('timetableBranches', () => {
  it('names branches only when there are several, falling back to Chinese on a shared English name', () => {
    expect(timetableBranches(['tpe:P1'], undefined, 'en')).toEqual([{ key: 'tpe:P1', label: null }]);
    const sp = {
      parentPageId: '0100000100',
      paths: {},
      labels: { 'tpe:P1': { zh: '1去程', en: '1' }, 'tpe:P2': { zh: '1返程', en: '1' }, 'tpe:P3': { zh: '1區', en: '1 Short' } },
    };
    const keys = ['tpe:P1', 'tpe:P2', 'tpe:P3', 'tpe:P4'];
    expect(timetableBranches(keys, sp, 'en').map(b => b.label)).toEqual(['1去程', '1返程', '1 Short', null]);
    expect(timetableBranches(keys, sp, 'zh-Hant').map(b => b.label)).toEqual(['1去程', '1返程', '1區', null]);
  });
});

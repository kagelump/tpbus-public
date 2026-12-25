// @vitest-environment happy-dom
// features/trip model and view (Ryan's v2 active-trip design, 2026-12-11): only "now", badges and times, no sentences.
import { describe, expect, it, vi } from 'vitest';
import type { BusRow } from '../src/core/trip/buses';
import type { TripState } from '../src/core/trip/trip';
import type { Itinerary } from '../src/core/planner/router';
import type { TransitNetwork } from '../src/core/planner/network';
import type { StaticIndex } from '../src/core/types';
import type { RideLeft } from '../src/core/trip/ride-left';
import { WalkNow } from '../src/core/trip/walk-now';
import { distanceText, tripView, type TripView } from '../src/features/trip/model';
import { rideNews, TripSheetView, tripAwayHtml, tripPillHtml, tripSheetHtml } from '../src/features/trip/view';
import { rideSpoken, type PlanStep } from '../src/features/plan/model';
import type { PlanSheetUi } from '../src/features/plan/view';

const T = Date.UTC(2026, 11, 11, 11, 0); // 19:00 Taipei
const stop = (id: string, lat: number) => ({ kind: 'stop' as const, locationId: id, lat, lon: 121.5 });
const IT: Itinerary = {
  departAt: T,
  arriveAt: T + 20 * 60_000,
  transfers: 0,
  walkS: 0,
  waitS: 0,
  rideS: 0,
  legs: [
    { kind: 'walk', from: { kind: 'origin', lat: 25, lon: 121.5 }, to: stop('tpe:A', 25.001), straightM: 110, departAt: T, arriveAt: T },
    {
      kind: 'bus',
      routeId: 'tpe:R1',
      direction: 0,
      boarding: 2,
      alighting: 8,
      from: stop('tpe:A', 25.001),
      to: stop('tpe:B', 25.03),
      readyAt: T,
      departAt: T,
      arriveAt: T,
      wait: 'live',
    },
    {
      kind: 'walk',
      from: stop('tpe:B', 25.03),
      to: { kind: 'destination', lat: 25.031, lon: 121.5 },
      straightM: 120,
      departAt: T,
      arriveAt: T,
    },
  ],
};
const INDEX = {
  routes: {
    'tpe:R1': { id: 'tpe:R1', name: '信義幹線', departure: '', destination: '', operator: '' },
    'tpe:R2': { id: 'tpe:R2', name: '20', departure: '', destination: '', operator: '' },
  },
  locations: {
    'tpe:A': { id: 'tpe:A', name: '捷運台北101/世貿站', address: '', bearing: '', lat: 25.001, lon: 121.5 },
    'tpe:B': { id: 'tpe:B', name: '信義敦化路口', address: '', bearing: '', lat: 25.03, lon: 121.5 },
  },
} as unknown as Pick<StaticIndex, 'routes' | 'locations'>;
const base: TripState = {
  destination: { name: '士林夜市', lat: 25.031, lon: 121.5 },
  itinerary: IT,
  bus: 1,
  stage: 'wait',
  onBus: null,
  reached: null,
  nearBoard: false,
  atGetOff: false,
  atPole: false,
  slow: null,
  last: null,
  arrivedAt: null,
};
const ROWS: BusRow[] = [
  { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, time: { kind: 'arriving' } },
  { routeId: 'tpe:R2', direction: 0, boarding: 0, alighting: 5, time: { kind: 'live', min: 6 } },
  { routeId: 'tpe:R2', direction: 1, boarding: 0, alighting: 5, time: { kind: 'every', min: 12 } },
  { routeId: 'tpe:R2', direction: 1, boarding: 0, alighting: 5, time: { kind: 'none' } },
];

const unknownBus = { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null };

describe('tripView', () => {
  it('names no arrival time while a bus still to board has an unknown wait', () => {
    const itinerary: Itinerary = { ...IT, legs: IT.legs.map(l => (l.kind === 'bus' ? { ...l, guess: true as const } : l)) };
    const v = tripView({ ...base, itinerary }, ROWS, INDEX, 'zh-Hant');
    expect(v.arrive).toBe('');
    expect(tripAwayHtml(v, 'zh-Hant')).toContain('aria-label="回到行程：士林夜市"');
    expect(tripAwayHtml(v, 'en')).not.toContain('tp-eta');
    // Over a plan, a warning says whose it is.
    const late = { ...v, late: 'You might miss the last train' };
    expect(tripAwayHtml(late, 'en')).toContain('>You might miss the last train<');
    expect(tripAwayHtml(late, 'en', true)).toContain('>Your trip: you might miss the last train<');
    expect(tripAwayHtml(late, 'en', true)).toContain('aria-label="Your trip: you might miss the last train. Back to trip, ');
    // On board too: the planned arrival still counts the guess.
    for (const stage of ['ride', 'getOff', 'finalWalk'] as const)
      expect(tripView({ ...base, itinerary, stage }, [], INDEX, 'zh-Hant').arrive).toBe('');
  });
  it('waiting: the stop and up to three buses, the planned one in its colour', () => {
    const v = tripView(base, ROWS, INDEX, 'zh-Hant');
    expect(v.place).toBe('士林夜市');
    expect(v.arrive).toBe('~19:20');
    if (v.now.kind !== 'wait') throw new Error(v.now.kind);
    expect(v.now.place).toBe('捷運台北101/世貿站');
    expect(v.now.rows.map(r => [r.badge.label, r.badge.main, r.timeText])).toEqual([
      ['信義幹線', true, '進站'],
      ['20', false, '6 分'],
      ['20', false, '每 12 分'],
    ]);
  });

  it('riding: stops left, get-off stop and the hint that a walk follows; before the bus is known, its route only where it is surely the one waited for', () => {
    const riding: TripState = {
      ...base,
      stage: 'ride',
      onBus: { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, vehicle: null },
      reached: 6,
    };
    const v = tripView(riding, [], INDEX, 'en');
    if (v.now.kind !== 'ride') throw new Error(v.now.kind);
    expect([v.now.badge?.label, v.now.stops, v.now.getOff, v.now.next]).toEqual(['信義幹線', '2 stops', '信義敦化路口', { kind: 'walk' }]);
    const unknown = tripView({ ...riding, onBus: unknownBus }, [], INDEX, 'en');
    if (unknown.now.kind !== 'ride') throw new Error(unknown.now.kind);
    expect([unknown.now.badge, unknown.now.stops, unknown.now.strip]).toEqual([null, null, []]);
    const { now: awaited } = tripView({ ...riding, onBus: unknownBus }, [], INDEX, 'en', { awaited: true });
    expect(awaited).toMatchObject({ kind: 'ride', badge: { label: '信義幹線' } });
  });

  it('the trip’s own bus is always listed, first among equal times', () => {
    const row = (routeId: string, min: number): BusRow => ({ ...ROWS[1]!, routeId, time: { kind: 'live', min } });
    const listed = (rows: BusRow[]) => {
      const { now } = tripView(base, rows, INDEX, 'en');
      return now.kind === 'wait' ? now.rows.map(r => `${r.badge.main ? 'own' : ''} ${r.timeText}`.trim()) : [];
    };
    const others = [row('tpe:R2', 5), row('tpe:R2', 5), row('tpe:R2', 5)];
    expect(listed([...others, row('tpe:R1', 5)])).toEqual(['own 5 min', '5 min', '5 min']);
    expect(listed([...others, row('tpe:R1', 9)])).toEqual(['5 min', '5 min', 'own 9 min']);
  });

  it('riding: what is left by the clock is marked so, and stops left out of the strip show', () => {
    const onBus = { routeId: 'tpe:R1', direction: 0 as const, boarding: 2, alighting: 8, vehicle: null };
    const riding: TripState = { ...base, stage: 'ride', onBus, reached: 2 };
    const now = (left: RideLeft, lang: 'en' | 'zh-Hant') => {
      const { now } = tripView(riding, [], INDEX, lang, { left });
      if (now.kind !== 'ride') throw new Error(now.kind);
      return [now.stops, now.minutes, now.strip.join(' ')];
    };
    const seen = { stops: 6, stopsAbout: false, minutes: 11, minutesAbout: false };
    expect(now(seen, 'en')).toEqual(['6 stops', '11 min', 'here ahead more ahead getOff']);
    const guess = { stops: 9, stopsAbout: true, minutes: 14, minutesAbout: true };
    expect(now(guess, 'zh-Hant')).toEqual(['約 9 站', '約 14 分', 'ahead ahead more ahead getOff']);
    expect(now({ ...guess, stops: 1 }, 'en')).toEqual(['~1 stop', '~14 min', '']);
    expect(tripSheetHtml(tripView(riding, [], INDEX, 'en', { left: seen }), 'en')).toContain('<li class="is-more"></li>');
  });

  it('riding a bus that nobody has named, its number opens the route at the next stop by the count shown', () => {
    const legs = base.itinerary.legs.map(l => (l.kind === 'bus' && l.routeId === 'tpe:R1' ? { ...l, boarding: 2, alighting: 8 } : l));
    const riding: TripState = { ...base, stage: 'ride', itinerary: { ...base.itinerary, legs }, onBus: unknownBus, reached: null };
    // Row 6 is a point the bus only drives past: nobody gets off there, and it is not counted.
    const rows = Array.from({ length: 9 }, (_, i) => ({ name: i === 6 ? '國道3號42Km(虛擬站不停靠)' : `S${i}` }));
    const index = { ...INDEX, sequences: { 'tpe:R1:0': rows } } as unknown as StaticIndex;
    const opens = (stops: number, over: Partial<TripState> = {}) => {
      const left = { stops, stopsAbout: true, minutes: 9, minutesAbout: true };
      const { now } = tripView({ ...riding, ...over }, [], index, 'en', { left, awaited: true });
      if (now.kind !== 'ride') throw new Error(now.kind);
      return now.badge?.open?.occurrence;
    };
    expect([5, 4, 3, 2, 1, 0].map(n => opens(n))).toEqual([3, 4, 5, 7, 8, 8]);
    expect(opens(9)).toBe(3);
    const onBus = { routeId: 'tpe:R1', direction: 0 as const, boarding: 2, alighting: 8, vehicle: null };
    expect(opens(3, { onBus, reached: 4 })).toBe(5);
  });

  it('an old time says its age, one on its way that it is, and a bus that left without the rider is named', () => {
    const rows: BusRow[] = [
      { ...ROWS[0]!, time: { kind: 'old', min: 15, ageMin: 5 } },
      { ...ROWS[1]!, time: { kind: 'updating' } },
    ];
    const html = (lang: 'en' | 'zh-Hant') =>
      tripSheetHtml(tripView(base, rows, INDEX, lang, { busLeft: true, side: 'Eastbound · next stop B' }), lang);
    const text = (h: string) =>
      h
        .replace(/&nbsp;|›/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ');
    expect(text(html('en'))).toContain('Eastbound · next stop B That bus has left 信義幹線 ~15 min updated 5 min ago 20 Updating…');
    expect(text(html('zh-Hant'))).toContain('上一班已離站 信義幹線 約 15 分 5 分鐘前更新 20 更新中…');
    expect(html('en')).not.toContain('tp-live');
    expect(html('en')).toContain('aria-label="信義幹線, in about 15 min, updated 5 min ago"');
    expect(html('zh-Hant')).toContain('aria-label="信義幹線，約 15 分鐘後到站，5 分鐘前更新"');
  });

  it('get off: the title says so', () => {
    const v = tripView(
      { ...base, stage: 'getOff', onBus: { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, vehicle: null }, reached: 7 },
      [],
      INDEX,
      'zh-Hant',
    );
    if (v.now.kind !== 'getOff') throw new Error(v.now.kind);
    expect(v.now.title).toBe('下一站下車');
    expect(v.now.strip.at(-1)).toBe('getOff');
  });
  it('get off: "here" once at the stop, not before it nor once it is behind', () => {
    const onBus = { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, vehicle: null } as const;
    const title = (o: Partial<TripState>, lat: number, lang: 'en' | 'zh-Hant' = 'en') => {
      const last = { lat, lon: 121.5, at: T };
      const v = tripView({ ...base, stage: 'getOff', onBus, reached: 7, last, ...o }, [], INDEX, lang).now;
      return v.kind === 'getOff' && v.title;
    };
    expect(title({}, 25.0294)).toBe('Get off next stop'); // 67 m short, at a light perhaps
    expect(title({ atPole: true }, 25.0302)).toBe('Get off here');
    expect(title({ reached: 8 }, 25.0302, 'zh-Hant')).toBe('在這站下車');
    expect(title({ atPole: true }, 25.0309)).toBe('Get off here'); // 100 m on: the end of a long stop, or a position that jumps
    expect(title({ atPole: true }, 25.032)).toBe('Get off next stop'); // a loop route came by it first
    // Came by it as the ride's end, and nothing places the bus on the route since (the route's last stop, a road off the straight line).
    expect(title({ atPole: true, by: { now: false, end: true } }, 25.034)).toBe('Get off here');
    // A train: its station's exits can be further off than that.
    const train = { ...IT.legs[1]!, kind: 'rail', line: 'R', colour: '#e3002c', toward: { zh: '淡水', en: 'Tamsui' }, path: [] };
    const itinerary = { ...IT, legs: [IT.legs[0]!, train, IT.legs[2]!] } as Itinerary;
    expect(title({ atPole: true, itinerary, onBus: null }, 25.032)).toBe('Get off here');
    expect(title({ atPole: true, past: { sure: false } }, 25.0302)).toBe('You’re past your stop');
  });

  describe('past the get-off stop', () => {
    const index = {
      ...INDEX,
      locations: { ...INDEX.locations, 'tpe:N': { id: 'tpe:N', name: '台泥大樓', address: '', bearing: '', lat: 25.034, lon: 121.5 } },
      sequences: { 'tpe:R1:0': Array.from({ length: 11 }, () => ({ locationId: 'tpe:N', name: '台泥大樓' })) },
    } as unknown as StaticIndex;
    const show = (past: TripState['past'], lang: 'en' | 'zh-Hant', lat = 25.0318) => {
      const onBus = { routeId: 'tpe:R1', direction: 0 as const, boarding: 2, alighting: 8, vehicle: null };
      const last = { lat, lon: 121.5, at: T, accuracy: 8 };
      const s: TripState = { ...base, stage: 'getOff', onBus, reached: 8, past: past!, last };
      const v = tripView(s, [], index, lang, { alert: { on: true, text: 'We’ll alert you before your stop' } });
      if (v.now.kind !== 'getOff') throw new Error(v.now.kind);
      const html = tripSheetHtml(v, lang);
      expect(html).toContain('data-act="again"');
      expect([v.arrive, v.alert ?? null, v.now.strip]).toEqual(['', null, ['passed', 'getOff', 'here']]);
      expect(html.indexOf('is-past">' + v.now.past!.note)).toBeLessThan(html.indexOf('data-act="again"'));
      return [
        v.now.title,
        v.now.past!.note.replace(/\u00a0/g, ' '),
        tripAwayHtml(v, lang).match(/tp-msg">([^<]*)/)![1],
        html.match(/tp-again"[^>]*>([^<]*)/)![1],
      ];
    };
    it('for sure: where to get off, and the walk back', () => {
      const next = { pos: 9, backM: 600 };
      expect(show({ sure: true, next }, 'zh-Hant')).toEqual([
        '已過站：信義敦化路口',
        '請在下一站「台泥大樓」下車，走回去約 10 分。',
        '已過站，請在下一站下車',
        '規劃回去的路',
      ]);
      expect(show({ sure: true, next }, 'en')).toEqual([
        'You’ve passed 信義敦化路口',
        'Get off at the next stop, 台泥大樓. About 10 min walk back.',
        'Passed your stop, get off at the next one',
        'Plan the way back',
      ]);
    });
    it('too far to walk back, or no stop left', () => {
      const far = { pos: 9, backM: 1800 };
      expect(show({ sure: true, next: far }, 'zh-Hant')[1]).toBe('請在下一站「台泥大樓」下車，離「信義敦化路口」約 1.8 公里。');
      expect(show({ sure: true, next: far }, 'en')[1]).toBe('Get off at the next stop, 台泥大樓. About 1.8 km from 信義敦化路口.');
      expect(show({ sure: true, next: null }, 'en')[1]).toBe('Get off as soon as you can.');
      expect(show({ sure: true }, 'en')[1]).toBe('Get off at the next stop.');
    });
    it('said once, not again as the distance back changes', () => {
      const news = (lat: number) =>
        rideNews(
          tripView({ ...base, stage: 'getOff', past: { sure: false }, last: { lat, lon: 121.5, at: T } } as TripState, [], index, 'en', {}),
        );
      expect(news(25.0318)).toBe('You’re past your stop · Still on the bus? Get off at the next stop.');
      expect(news(25.028)).toBe(news(25.0318));
    });
    it('one position beyond it: neither "next stop" nor "passed" until the next', () => {
      const s = { ...base, stage: 'getOff', beyond: { fix: { lat: 25.03, lon: 121.5, at: T }, m: 400, since: T, from: 400 } } as TripState;
      const v = tripView(s, [], index, 'en', { alert: { on: true, text: 'x' } });
      expect(v.now).toMatchObject({ title: 'Checking where you are…', strip: [] });
      expect(v.alert ?? null).toBeNull();
    });
    it('and none that tells for 20 s: it may be passed, never "next stop"', () => {
      const s = { ...base, stage: 'getOff', beyond: { fix: { lat: 25.03, lon: 121.5, at: T }, m: 400, since: T, from: 400 } } as TripState;
      const at = (state: TripState, lang: 'en' | 'zh-Hant') => tripView(state, [], index, lang, { now: T + 21_000 }).now;
      expect(at(s, 'en')).toMatchObject({
        title: 'You may have passed your stop',
        past: { note: 'Get off at 信義敦化路口, or at the next stop if it has gone by.' },
      });
      expect(at(s, 'zh-Hant')).toMatchObject({
        title: '可能已過站',
        past: { note: '請在「信義敦化路口」下車；若已過站，請在下一站下車。' },
      });
      expect(at({ ...s, beyond: { ...s.beyond!, end: true } }, 'en')).toMatchObject({
        past: { note: 'Get off at 信義敦化路口, or as soon as you can if it has gone by.' },
      });
    });
    it('on the bus or on foot, nobody knows: words true of both', () => {
      expect(show({ sure: false }, 'en')).toEqual([
        'You’re past your stop',
        'Still on the bus? Get off at the next stop. About 200 m back to 信義敦化路口.',
        'You’re past your stop',
        'Plan the way back',
      ]);
      expect(show({ sure: false }, 'zh-Hant').slice(0, 2)).toEqual([
        '已過下車站',
        '還在車上的話，請在下一站下車。走回「信義敦化路口」約 200 公尺。',
      ]);
    });
  });

  it('distances are approximate', () => {
    expect([distanceText(87), distanceText(312), distanceText(980), distanceText(1234)]).toEqual(['~90 m', '~300 m', '~1.0 km', '~1.2 km']);
  });
});

describe('trip view HTML', () => {
  it('a live time carries the live mark; frequency is muted; no time is blank', () => {
    const html = tripSheetHtml(tripView(base, ROWS, INDEX, 'zh-Hant'), 'zh-Hant');
    expect(html.match(/tp-live/g)?.length).toBe(2);
    expect(html).toContain('is-muted');
    expect(html).not.toContain('第'); // no step counter
  });
  it('the pill names the place and offers End', () => {
    const html = tripPillHtml(tripView(base, ROWS, INDEX, 'en'), 'en');
    expect(html).toContain('士林夜市');
    expect(html).toContain('aria-label="End trip"');
  });
});

describe('armed trip (trip detail)', () => {
  const armed: TripState = { ...base, stage: 'armed', armed: { origin: { lat: 25, lon: 121.5 }, departAt: null, inPlace: false } };
  const STEPS: PlanStep[] = [
    { kind: 'place', name: '台北車站', role: 'origin', time: null, aria: '台北車站' },
    { kind: 'walk', min: 2, maps: null, aria: '步行約 2 分' },
    {
      kind: 'ride',
      ride: { routes: ['信義幹線'], colorIndex: 0, first: true } as unknown as Extract<PlanStep, { kind: 'ride' }>['ride'],
      stops: 6,
      change: null,
      routeId: 'tpe:R1',
      direction: 0,
      boarding: 2,
      fromLocationId: 'tpe:A',
      fromStopName: '捷運台北101/世貿站',
      aria: '搭 信義幹線',
    },
    { kind: 'place', name: '士林夜市', role: 'destination', time: '約 19:20', aria: '士林夜市' },
  ];
  const UI: PlanSheetUi = { timePanel: null, maps: { target: 'apple', named: true }, now: T };

  it('from elsewhere: guidance starts at the first stop, with its live times', () => {
    const v = tripView(armed, ROWS, INDEX, 'zh-Hant', { now: T, steps: STEPS });
    if (v.now.kind !== 'armed') throw new Error(v.now.kind);
    expect([v.now.reason, v.now.status, v.now.countdown]).toEqual(['origin', '到 捷運台北101/世貿站 後開始導引', null]);
    expect(v.now.rows.map(r => r.timeText)).toEqual(['進站', '6 分', '每 12 分']);
    expect(v.steps).toBe(STEPS);
    const en = tripView(armed, ROWS, INDEX, 'en', { now: T });
    if (en.now.kind !== 'armed') throw new Error(en.now.kind);
    expect(en.now.status).toBe('Guidance starts when you reach 捷運台北101/世貿站');
  });
  it('later: leaves at the time, counting down under an hour; location off says how to get guidance', () => {
    const later: TripState = {
      ...armed,
      armed: { ...armed.armed!, departAt: T + 30 * 60_000 },
      itinerary: { ...IT, departAt: T + 40 * 60_000, legs: IT.legs.map(l => ({ ...l, departAt: T + 45 * 60_000 })) },
    };
    const v = tripView(later, ROWS, INDEX, 'en', { now: T });
    if (v.now.kind !== 'armed') throw new Error(v.now.kind);
    expect([v.now.reason, v.now.status, v.now.countdown]).toEqual(['later', 'Leaves at 19:40', 'in 40 min']);
    // Today's live times are not the later bus's: none listed until the first ride is close.
    expect(v.now.rows).toEqual([]);
    const close = tripView(later, ROWS, INDEX, 'en', { now: T + 35 * 60_000 });
    if (close.now.kind !== 'armed') throw new Error(close.now.kind);
    expect([close.now.reason, close.now.rows.length]).toEqual(['origin', 3]);
    const far = tripView(later, [], INDEX, 'zh-Hant', { now: T - 3_600_000 });
    if (far.now.kind !== 'armed') throw new Error(far.now.kind);
    expect([far.now.status, far.now.countdown]).toEqual(['19:40 出發', null]);
    const dayBefore = (lang: 'zh-Hant' | 'en') => tripView(later, [], INDEX, lang, { now: T - 86_400_000 }).now;
    expect(dayBefore('zh-Hant')).toMatchObject({ status: expect.stringMatching(/^明天 週. 19:40 出發$/) });
    expect(dayBefore('en')).toMatchObject({ status: expect.stringMatching(/^Leaves tomorrow \w{3} at 19:40$/) });
    const off = tripView(later, [], INDEX, 'zh-Hant', { now: T, location: 'off' });
    if (off.now.kind !== 'armed') throw new Error(off.now.kind);
    expect([off.now.leave, off.now.status]).toEqual(['19:40 出發', '開啟定位即可導引']);
    expect(tripSheetHtml(off, 'zh-Hant')).toContain(
      '<p class="tp-leave">19:40 出發<span class="tp-note">到時間不會提醒，請自己設鬧鐘</span></p>',
    );
    expect(tripSheetHtml(off, 'zh-Hant')).toContain('class="tp-status is-action" data-act="locate"');
    const denied = tripView(later, [], INDEX, 'en', { now: T, location: 'denied' });
    if (denied.now.kind !== 'armed') throw new Error(denied.now.kind);
    expect([denied.now.status, denied.now.action]).toEqual(['Allow location in Settings for guidance', 'settings']);
  });
  it('HTML: the status, Start now, the first stop, and the plan timeline whose bus rows open the route', () => {
    const html = tripSheetHtml(tripView(armed, ROWS, INDEX, 'en', { now: T, steps: STEPS }), 'en', UI);
    expect(html).toContain('<p class="tp-status">Guidance starts when you reach');
    expect(html).toContain('data-act="now"');
    expect(html).toContain('<span>Start now</span>');
    expect(html).toContain('class="pl-steps"');
    expect(html).toContain('<button type="button" class="pl-ride"');
    expect(html).toContain('data-route="tpe:R1|0|2|"');
    // Only "now" is announced; the timeline is reading matter.
    expect(html.indexOf('aria-live')).toBeLessThan(html.indexOf('tp-steps'));
  });
  it('with a fix placing the rider away: the distance, and no live times (not their bus)', () => {
    const away: TripState = { ...armed, last: { lat: 25.001 - 2000 / 111_195, lon: 121.5, at: T } };
    const v = tripView(away, ROWS, INDEX, 'en', { now: T, steps: STEPS });
    if (v.now.kind !== 'armed') throw new Error(v.now.kind);
    expect([v.now.distance, v.now.rows]).toEqual(['~2.0 km', []]);
    const html = tripSheetHtml(v, 'en', UI);
    expect(html).toContain('<span class="tp-count-down">~2.0 km</span>');
    // The status names the stop: no second line for it.
    expect(html).not.toContain('class="tp-stop"');
  });
  it('the timeline says the first ride as it shows it, not the minutes from when the trip started', () => {
    const when = { kind: 'sched' as const, min: 4, clock: '13:00', tight: true as const };
    const steps = STEPS.map(s => {
      if (s.kind !== 'ride') return s;
      const ride = { ...s.ride, when };
      return { ...s, ride, aria: `${rideSpoken(ride, 'en')}, board at A.` };
    });
    const said = (rows: BusRow[]) => {
      const html = tripSheetHtml(tripView(armed, rows, INDEX, 'en', { now: T, steps }), 'en', UI);
      return /class="pl-ride" data-step="\d+" aria-label="([^"]*) Open the route"/.exec(html)![1]!;
    };
    // The time is in "now" above.
    expect(said(ROWS)).toMatch(/^Take [^,]*, board at A\.$/);
    expect(said([])).toMatch(/^Take [^,]*, about 13:00 by the timetable, you might miss it, board at A\.$/);
  });
  it('a route number opens its route: at the boarding stop, or on board at the next stop', () => {
    const v = tripView(base, ROWS, INDEX, 'en');
    if (v.now.kind !== 'wait') throw new Error(v.now.kind);
    expect(v.now.rows.map(r => r.badge.open)).toEqual([
      { routeId: 'tpe:R1', direction: 0, occurrence: 2 },
      { routeId: 'tpe:R2', direction: 0, occurrence: 0 },
      { routeId: 'tpe:R2', direction: 1, occurrence: 0 },
    ]);
    const onBus = { routeId: 'tpe:R1', direction: 0 as const, boarding: 2, alighting: 8, vehicle: null };
    const at = (reached: number | null) => {
      const r = tripView({ ...base, stage: 'ride', onBus, reached }, [], INDEX, 'en');
      if (r.now.kind !== 'ride') throw new Error(r.now.kind);
      return r.now.badge?.open;
    };
    expect(at(null)).toEqual({ routeId: 'tpe:R1', direction: 0, occurrence: 3, aboard: true });
    expect(at(6)?.occurrence).toBe(7);
    expect(at(8)?.occurrence).toBe(8);
  });
  it('tags the last bus on its waiting row, and says it', () => {
    const html = tripSheetHtml(tripView(base, [{ ...ROWS[0]!, last: true }, ...ROWS.slice(1)], INDEX, 'en'), 'en', UI);
    expect(html.match(/class="last-bus"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="[^"]*, last bus"/);
  });
  it("the last bus by its hours: said under the trip's own row while that has no time, and then not again on the timeline", () => {
    const closing = { at: T - 60_000, gone: false };
    const itinerary: Itinerary = { ...IT, legs: IT.legs.map(l => (l.kind === 'bus' ? { ...l, closing } : l)) };
    const steps = STEPS.map(s => (s.kind === 'ride' ? { ...s, closing: 'step says so' } : s)) as PlanStep[];
    const html = (time: BusRow['time'], now = T) =>
      tripSheetHtml(tripView({ ...base, itinerary }, [{ ...ROWS[0]!, time }, ROWS[2]!], INDEX, 'en', { now, steps }), 'en', UI);
    const gone = html({ kind: 'none' });
    expect(gone.match(/is-closing" aria-hidden="true">Last bus was due to leave at \d\d:\d\d\. It may have passed\.</g)).toHaveLength(1);
    expect(gone).toMatch(/aria-label="[^"]*It may have passed\./);
    expect(gone).not.toContain('step says so');
    const before = html({ kind: 'every', min: 12 }, T - 120_000);
    expect(before).toMatch(/Last bus leaves at \d\d:\d\d\.</);
    expect(before).not.toContain('It may have passed');
    // A live time: one is coming.
    expect(html({ kind: 'live', min: 6 })).not.toMatch(/is-closing|step says so/);
  });
  it('the first ride\'s times show once: in "now", not again on the timeline', () => {
    const steps: PlanStep[] = STEPS.map(s =>
      s.kind === 'ride' ? { ...s, ride: { ...s.ride, when: { kind: 'live', min: 2 } } } : s,
    ) as PlanStep[];
    const html = tripSheetHtml(tripView(armed, ROWS, INDEX, 'en', { now: T, steps }), 'en', UI);
    expect(html).not.toContain('pl-rwhen');
    // With no live rows above (the rider is away): no live countdown on the timeline either, but a frequency stays.
    const away: TripState = { ...armed, last: { lat: 24.98, lon: 121.5, at: T } };
    expect(tripSheetHtml(tripView(away, ROWS, INDEX, 'en', { now: T, steps }), 'en', UI)).not.toContain('pl-rwhen');
    const every = steps.map(s => (s.kind === 'ride' ? { ...s, ride: { ...s.ride, when: { kind: 'every' as const, min: 8 } } } : s));
    expect(tripSheetHtml(tripView(away, ROWS, INDEX, 'en', { now: T, steps: every }), 'en', UI)).toContain('every 8 min');
  });
  it('a listed bus: its clock time with the clock mark, "timetabled" in words', () => {
    const at = Date.parse('2026-12-23T13:00:00+08:00');
    const rows: BusRow[] = [{ ...ROWS[0]!, time: { kind: 'listed', at } }];
    const v = tripView(base, rows, INDEX, 'zh-Hant');
    if (v.now.kind !== 'wait') throw new Error(v.now.kind);
    expect([v.now.rows[0]!.timeText, v.now.rows[0]!.label]).toEqual(['約 13:00', '信義幹線，時刻表約 13:00']);
    expect(tripSheetHtml(v, 'zh-Hant', UI)).toContain('tier-scheduled');
    const en = tripView(base, rows, INDEX, 'en');
    expect(en.now.kind === 'wait' && en.now.rows[0]!.timeText).toBe('~13:00');
  });
  it('the timeline keeps the first bus time when "now" has none, as a clock time that does not go stale', () => {
    const when = { kind: 'sched' as const, min: 25, clock: '19:25' };
    const steps = STEPS.map(s => (s.kind === 'ride' ? { ...s, ride: { ...s.ride, when } } : s)) as PlanStep[];
    const away: TripState = { ...armed, last: { lat: 24.98, lon: 121.5, at: T } };
    for (const v of [tripView(away, ROWS, INDEX, 'en', { now: T, steps }), tripView(base, [ROWS[3]!], INDEX, 'en', { now: T, steps })]) {
      const html = tripSheetHtml(v, 'en', UI);
      expect(html).toContain('~19:25');
      expect(html).not.toContain('25 min');
    }
  });
  it('the timeline drops its live countdown when "now" has no time: once the live times stop, nobody knows', () => {
    const when = { kind: 'live' as const, min: 19, tight: false };
    const steps = STEPS.map(s => {
      if (s.kind !== 'ride') return s;
      const ride = { ...s.ride, when };
      return { ...s, ride, aria: rideSpoken(ride, 'en') };
    }) as PlanStep[];
    for (const s of [base, { ...base, stage: 'walk' as const }])
      for (const rows of [[], [ROWS[3]!]]) {
        const html = tripSheetHtml(tripView(s, rows, INDEX, 'en', { now: T, steps }), 'en', UI);
        expect(html).toContain('tp-steps');
        expect(html).not.toMatch(/19 min|\(live\)|pl-dot/);
      }
  });
  it('the timeline stays while walking and waiting, and goes once riding', () => {
    expect(tripView(base, ROWS, INDEX, 'en', { steps: STEPS }).steps).toBe(STEPS);
    expect(tripView({ ...base, stage: 'ride' }, [], INDEX, 'en', { steps: STEPS }).steps).toEqual([]);
  });
  it("walking: the distance with its minutes (the plan's with no fix)", () => {
    const legs = IT.legs.map((l, i) => (i === 0 ? { ...l, arriveAt: T + 3 * 60_000 } : l));
    const walk: TripState = { ...base, stage: 'walk', itinerary: { ...IT, legs } };
    const v = tripView(walk, [], INDEX, 'en');
    if (v.now.kind !== 'walk') throw new Error(v.now.kind);
    expect([v.now.distance, v.now.minutes]).toEqual(['~100 m', '~3 min']);
    // From a fix: the straight line's estimate (about 600 m away).
    const from = new WalkNow().of({ ...walk, last: { lat: 25.001 - 600 / 111_195, lon: 121.5, at: T } }, undefined, {
      indexOf: new Map(),
    } as unknown as TransitNetwork);
    const away = tripView(from, [], INDEX, 'zh-Hant');
    if (away.now.kind !== 'walk') throw new Error(away.now.kind);
    expect([away.now.distance, away.now.minutes]).toEqual(['~600 m', '約 10 分']);
  });
  it('a bus the plan says the rider may miss stays marked: and so is every row the walk above is too long for, but none at the stop', () => {
    const legs = IT.legs.map((l, i) =>
      i === 1 ? { ...l, tight: true, departAt: T + 6 * 60_000 } : i === 0 ? { ...l, arriveAt: T + 5 * 60_000 } : l,
    ) as Itinerary['legs'];
    const walk: TripState = { ...base, stage: 'walk', itinerary: { ...IT, legs } };
    const at = (min: number): BusRow[] => [{ ...ROWS[0]!, time: { kind: 'live', min } }, { ...ROWS[1]! }];
    const tights = (s: TripState, rows: BusRow[]) => {
      const n = tripView(s, rows, INDEX, 'en', { now: T }).now;
      return n.kind === 'walk' || n.kind === 'wait' ? n.rows.map(r => !!r.tight) : null;
    };
    expect(tights(walk, at(6))).toEqual([true, true]); // both 6 min away, a 5 min walk
    expect(tights(walk, at(2))).toEqual([true, true]);
    expect(tights(walk, at(15))).toEqual([false, true]);
    expect(tights(walk, [ROWS[2]!, ROWS[3]!])).toEqual([false, false]); // no time to judge by
    // The plan's own mark stays, whatever the walk.
    const near = { ...walk, itinerary: { ...IT, legs: legs.map((l, i) => (i === 0 ? { ...l, arriveAt: T } : l)) } };
    expect(tights(near, at(6))).toEqual([true, false]);
    expect(tights({ ...walk, stage: 'wait' }, at(6))).toEqual([false, false]);
    const zh = tripSheetHtml(tripView(walk, at(6), INDEX, 'zh-Hant', { now: T }), 'zh-Hant');
    expect(zh.match(/tp-tight/g)).toHaveLength(2);
    expect(zh).toContain('可能趕不上</span>');
    expect(zh).toContain('6 分鐘後到站，可能趕不上');
    // By the timetable, with no row for it: on the timeline, beside its clock time.
    const when = { kind: 'sched' as const, min: 6, clock: '19:06', tight: true as const };
    const steps = STEPS.map(s => (s.kind === 'ride' ? { ...s, ride: { ...s.ride, when } } : s)) as PlanStep[];
    expect(tripSheetHtml(tripView(walk, [], INDEX, 'en', { now: T, steps }), 'en', UI)).toMatch(/~19:06.*might miss it/);
  });
  it('the sheet turns its buttons into Start now and turning location on', () => {
    const sheet = document.createElement('div');
    const pill = document.createElement('div');
    const calls: string[] = [];
    const view = new TripSheetView(
      sheet,
      pill,
      { end: () => calls.push('end'), startNow: () => calls.push('now'), location: d => calls.push(d ? 'settings' : 'locate') },
      { maps: () => UI.maps, now: () => T },
    );
    view.render(tripView(armed, ROWS, INDEX, 'en', { now: T, location: 'denied', steps: STEPS }), 'en');
    sheet.querySelector<HTMLElement>('[data-act="now"]')!.click();
    sheet.querySelector<HTMLElement>('[data-act="settings"]')!.click();
    pill.querySelector<HTMLElement>('.tp-end')!.click();
    expect(calls).toEqual(['now', 'settings', 'end']);
  });
});

describe('the get-off alert on the sheet', () => {
  it('Turn on keeps the focus on its line, and a new word on it is said once on board', () => {
    document.body.innerHTML = '<div id="sheet"></div><div id="pill"></div>';
    const [sheet, pill] = ['sheet', 'pill'].map(id => document.getElementById(id)!) as [HTMLElement, HTMLElement];
    let asked = 0;
    const view = new TripSheetView(sheet, pill, { end: () => {}, alert: () => asked++ });
    const ride = (stops: string, alert: TripView['alert']) =>
      ({
        place: 'Night Market',
        arrive: '~19:20',
        steps: [],
        alert,
        now: { kind: 'ride', badge: null, stops, minutes: '~9 min', spoken: '', getOff: 'Stop', title: null, strip: [], next: null },
      }) as unknown as TripView;
    const off = { on: false, text: 'Alert turned off', action: true as const };
    const said = () => document.querySelector('[role="status"]')!.textContent;
    view.render(ride('5 stops', off), 'en');
    expect(said()).toBe('5 stops · Stop · Alert turned off');
    const button = sheet.querySelector<HTMLElement>('[data-act="alert"]')!;
    button.focus();
    button.click();
    expect(asked).toBe(1);
    view.render(ride('4 stops', off), 'en');
    expect(said()).toBe('4 stops · Stop');
    expect(document.activeElement).toBe(sheet.querySelector('[data-act="alert"]'));
    view.render(ride('4 stops', { on: true, text: 'We’ll alert you once, before your stop' }), 'en');
    expect(said()).toBe('4 stops · Stop · We’ll alert you once, before your stop');
    expect(document.activeElement).toBe(sheet.querySelector('.tp-alert'));
  });
});

describe('the pill over another screen', () => {
  const trip = (now: Partial<TripView['now']>, more: Partial<TripView> = {}) =>
    ({ place: 'Night Market', arrive: '~19:20', steps: [], now: { kind: 'walk', ...now }, ...more }) as TripView;
  const setup = () => {
    document.body.innerHTML = '<div id="sheet"></div><div id="pill"></div>';
    const [sheet, pill] = ['sheet', 'pill'].map(id => document.getElementById(id)!) as [HTMLElement, HTMLElement];
    let opened = 0;
    let ended = 0;
    const view = new TripSheetView(sheet, pill, { end: () => ended++ });
    view.open = () => opened++;
    view.hidden = true;
    const said = () => document.querySelector('[role="status"]')!.textContent;
    return { view, pill, said, button: () => pill.querySelector('button')!, counts: () => [opened, ended] };
  };

  it('is one button back to the trip: where to and when, with no ✕ to end it by accident', () => {
    const t = setup();
    t.view.away(trip({}), 'en');
    expect(t.pill.hidden).toBe(false);
    expect(document.body.classList.contains('is-trip')).toBe(false);
    expect(t.pill.querySelectorAll('button')).toHaveLength(1);
    expect(t.button().getAttribute('aria-label')).toBe('Back to trip: Night Market, arriving about 19:20');
    t.button().click();
    expect(t.counts()).toEqual([1, 0]);
    t.view.away(trip({}), 'zh-Hant');
    expect(t.button().getAttribute('aria-label')).toBe('回到行程：Night Market，約 19:20 到');
  });
  it('says what the trip has to say instead, once aloud, and never a new time', () => {
    const t = setup();
    t.view.away(trip({}), 'en');
    t.view.away(trip({}, { arrive: '~19:25' }), 'en');
    expect(t.said()).toBe('');
    t.view.away(trip({ kind: 'getOff', title: 'Get off next stop' }), 'en');
    expect(t.pill.textContent).toContain('Get off next stop');
    expect(t.pill.textContent).not.toContain('19:20');
    expect(t.button().classList.contains('is-warn')).toBe(true);
    expect(t.button().getAttribute('aria-label')).toBe('Back to trip: Night Market, Get off next stop');
    expect(t.said()).toBe('Get off next stop');
    t.view.away(trip({}, { arrive: '', late: 'You might miss the last train' }), 'en');
    expect(t.said()).toBe('You might miss the last train');
    t.view.away(trip({ kind: 'arrived', title: 'You’re here' }), 'en');
    expect(t.button().classList.contains('is-warn')).toBe(false);
    expect(t.said()).toBe('You’re here');
    // The trip is over: nothing left of it.
    t.view.away(null, 'en');
    expect([t.pill.hidden, t.pill.innerHTML, t.said()]).toEqual([true, '', '']);
  });
  it('a message it came up with is in its name, not said again', () => {
    const t = setup();
    t.view.away(trip({ kind: 'missed', title: 'Last bus has left' }, { arrive: '' }), 'en');
    expect(t.said()).toBe('');
  });
  it('over a plan, leaves out the station of a last train, on screen and aloud', () => {
    const t = setup();
    const v = trip({}, { arrive: '', late: 'The last train from Ximen has left', lateShort: 'A last train has left' });
    t.view.away(trip({}), 'en', false, true);
    t.view.away(v, 'en', false, true);
    expect(t.pill.querySelector('.tp-msg')!.textContent).toBe('Your trip: a last train has left');
    expect(t.said()).toBe('Your trip: a last train has left');
    t.view.away(v, 'en');
    expect(t.pill.querySelector('.tp-msg')!.textContent).toBe('The last train from Ximen has left');
    // Nor does the largest text leave room for it, over any screen.
    document.documentElement.dataset.text = 'xl';
    t.view.away(v, 'en');
    delete document.documentElement.dataset.text;
    expect(t.pill.querySelector('.tp-msg')!.textContent).toBe('A last train has left');
  });
  it('goes while a sheet leaves less of it in view than a tap target, its focus to the sheet, and comes back', () => {
    const t = setup();
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(f: () => void) {
          resized = f;
        }
        observe() {}
      },
    );
    const [over, bar] = [document.createElement('div'), document.createElement('div')];
    over.innerHTML = '<button></button>';
    document.body.append(over);
    t.view.keepClearOf(over, bar);
    t.view.away(trip({}), 'en');
    const box = (top: number, height: number) => () => ({ top, height, bottom: top + height, left: 0, right: 300 }) as DOMRect;
    t.button().getBoundingClientRect = box(180, 128);
    const covered = (top: number) => {
      over.getBoundingClientRect = box(top, 400);
      resized();
      return t.pill.classList.contains('is-covered');
    };
    expect([284, 224].map(covered)).toEqual([false, false]);
    t.button().focus();
    expect(covered(223)).toBe(true);
    expect(document.activeElement).toBe(over.firstElementChild);
    expect(covered(284)).toBe(false);
    vi.unstubAllGlobals();
  });
  it('gives way to the trip’s own pill, with its ✕', () => {
    const t = setup();
    t.view.away(trip({}), 'en');
    t.view.hidden = false;
    t.view.render(trip({ kind: 'finalWalk', distance: '~80 m', place: 'Night Market' }), 'en');
    expect(t.pill.classList.contains('is-away')).toBe(false);
    t.pill.querySelector<HTMLElement>('.tp-end')!.click();
    expect(t.counts()).toEqual([0, 1]);
  });
});

import { describe, expect, it } from 'vitest';
import { freshJourneyProgress, inferredBoarding, journeyBusFraction, journeyView, rideStopsLeft } from '../src/core/journey';
import { journeyBarMarkup } from '../src/ui/journey-bar';
import { labelNotInName } from './label-in-name';
import type { RideRouteSnapshot, RideStatus } from '../src/core/ride-reminder';

const NOW = 1_800_000_000_000;
const snapshot: RideRouteSnapshot = {
  version: 1,
  routeId: 'tpe:299',
  direction: 0,
  routeName: '299',
  directionName: 'To Yongchun High School',
  coordinates: [],
  stops: [
    { occurrence: 0, stopId: 's0', name: 'Taipei Main Sta. (Zhongxiao)', distanceM: 0 },
    { occurrence: 1, stopId: 's1', name: 'MRT Shandao Temple Sta.', distanceM: 600 },
    { occurrence: 2, stopId: 's2', name: 'Huashan Cultural and Creative Industries Park', distanceM: 1000 },
    { occurrence: 3, stopId: 's3', name: 'Zhongxiao Elementary School', distanceM: 1500 },
  ],
};
const tracking = (extra: Partial<RideStatus> = {}): RideStatus => ({
  sessionId: 'ride-1',
  destinationRevision: 0,
  routeId: 'tpe:299',
  direction: 0,
  routeName: '299',
  destinationOccurrence: 3,
  destinationName: 'Zhongxiao Elementary School',
  expiresAtMs: NOW + 3_600_000,
  state: 'tracking',
  confidence: 'high',
  lastFixAtMs: NOW - 2000,
  lastPassedOccurrence: 1,
  nextOccurrence: 2,
  remainingStops: 2,
  remainingDistanceM: 700,
  estimatedSeconds: 110,
  notificationSubmission: 'none',
  ...extra,
});

describe('rideStopsLeft', () => {
  it('is the count the bar shows, and nothing whenever the bar shows none', () => {
    expect(rideStopsLeft(tracking(), snapshot, NOW)).toBe(2);
    for (const none of [
      tracking({ lastFixAtMs: NOW - 60_000 }),
      tracking({ state: 'acquiring' }),
      tracking({ state: 'alerted' }),
      tracking({ state: 'uncertain', confidence: 'low' }),
      tracking({ mode: 'proximity' }),
    ]) {
      expect(rideStopsLeft(none, snapshot, NOW)).toBeUndefined();
      expect(journeyView(none, snapshot, NOW, 'en')!.big).toBe(false);
    }
  });
});

describe('journeyView', () => {
  it('counts and names stops only, not the freeway points the tracker follows', () => {
    for (const [lang, point] of [
      ['zh-Hant', '國道3號42Km(虛擬站不停靠)'],
      ['en', 'Virtual Stop'],
    ] as const) {
      const stops = ['A', 'B', point, point, 'E', 'F'].map((name, occurrence) => ({ occurrence, stopId: `s${occurrence}`, name }));
      const on = (extra: Partial<RideStatus>) => journeyView(tracking(extra), { ...snapshot, stops }, NOW, lang)!;
      // On the freeway: two rows ahead of E, and F after it.
      const v = on({ destinationOccurrence: 5, lastPassedOccurrence: 1, nextOccurrence: 2, remainingStops: 4 });
      expect(v.headline).toBe(lang === 'en' ? '2 stops' : '2 站');
      expect(v.nextStop).toBe('E');
      expect(v.line).toMatchObject({ ahead: 2, hidden: 0 });
      // Getting off at E: it is the next stop, so no other is named.
      const last = on({ destinationOccurrence: 4, lastPassedOccurrence: 1, nextOccurrence: 2, remainingStops: 3 });
      expect(last.headline).toBe(lang === 'en' ? '1 stop' : '1 站');
      expect(last.nextStop).toBeUndefined();
      expect(last.label).not.toContain(point);
    }
  });
  it('runs the bus on through those points, never back', () => {
    const point = '國道3號42Km(虛擬站不停靠)';
    const at = [0, 1000, 4000, 8000, 12_000, 13_000];
    const stops = ['A', 'B', point, point, 'E', 'F'].map((name, i) => ({ occurrence: i, stopId: `s${i}`, name, distanceM: at[i]! }));
    const bus = (m: number) => {
      const last = at.filter(x => x <= m).length - 1;
      const status = tracking({ destinationOccurrence: 5, lastPassedOccurrence: last, nextOccurrence: last + 1, remainingStops: 5 - last });
      return journeyBusFraction({ ...status, remainingDistanceM: 13_000 - m }, { ...snapshot, stops });
    };
    // B at 1 km to E at 12 km.
    expect([1000, 3900, 4100, 7900, 8100, 11_900].map(m => +bus(m).toFixed(2))).toEqual([0, 0.26, 0.28, 0.63, 0.65, 0.99]);
    expect(bus(12_500)).toBe(0.5);
  });
  it('names the bar with every word it shows, in each state (WCAG 2.5.3)', () => {
    const states: Array<Partial<RideStatus>> = [{}, { state: 'acquiring' }, { state: 'alerted' }, { state: 'missed' }];
    for (const lang of ['zh-Hant', 'en'] as const)
      for (const extra of states) {
        const view = journeyView(tracking(extra), snapshot, NOW, lang, 'EAL-2092')!;
        const [bar] = labelNotInName(journeyBarMarkup(view, lang));
        expect(bar!.missing, bar!.name).toEqual([]);
      }
  });

  it('shows fresh progress as the stops left, large, with the rough minutes small and a line with the bus between stops', () => {
    const view = journeyView(tracking(), snapshot, NOW, 'en')!;
    expect(view.phase).toBe('progress');
    expect(view.headline).toBe('2 stops');
    expect(view.big).toBe(true);
    expect(view.eta).toBe('~2 min');
    expect(view.vehicle).toBeUndefined();
    expect(view.nextStop).toBe('Huashan Cultural and Creative Industries Park');
    expect(view.line).toEqual({ passed: true, ahead: 2, hidden: 0, bus: 0.5 });
    expect(view.label).toBe(
      'Zhongxiao Elementary School. Route 299. 2 stops left. About 2 min. Next stop: Huashan Cultural and Creative Industries Park.',
    );
    const zh = journeyView(tracking(), snapshot, NOW, 'zh-Hant')!;
    expect(zh.headline).toBe('2 站');
    expect(zh.eta).toBe('約 2 分');
    expect(journeyView(tracking({ remainingStops: 1 }), snapshot, NOW, 'en')!.headline).toBe('1 stop');
  });

  it('shows the matched bus plate with fresh progress only', () => {
    const view = journeyView(tracking(), snapshot, NOW, 'en', 'EAL-2092')!;
    expect(view.vehicle).toBe('EAL-2092');
    expect(view.label).toBe(
      'Zhongxiao Elementary School. Route 299. 2 stops left. About 2 min. Next stop: Huashan Cultural and Creative Industries Park. Bus EAL-2092.',
    );
    expect(journeyView(tracking({ lastFixAtMs: NOW - 16_000 }), snapshot, NOW, 'en', 'EAL-2092')!.vehicle).toBeUndefined();
    expect(journeyView(tracking({ state: 'alerted' }), snapshot, NOW, 'en', 'EAL-2092')!.vehicle).toBeUndefined();
  });

  it('never shows a stale count or ETA: an old fix reads as uncertain, with no bus', () => {
    const view = journeyView(tracking({ lastFixAtMs: NOW - 16_000 }), snapshot, NOW, 'en')!;
    expect(view.phase).toBe('uncertain');
    expect(view.headline).toBe('Position uncertain');
    expect(view.big).toBe(false);
    expect(view.line.bus).toBeUndefined();
    expect(view.nextStop).toBeUndefined();
    expect(view.eta).toBeUndefined();
    expect(journeyView(tracking({ confidence: 'medium' }), snapshot, NOW, 'en')!.phase).toBe('uncertain');
  });

  it('falls back to the stop count when there is no ETA (stop-sequence tracking)', () => {
    const view = journeyView(tracking({ estimatedSeconds: undefined, remainingDistanceM: undefined }), snapshot, NOW, 'en')!;
    expect(view.headline).toBe('2 stops');
    expect(view.eta).toBeUndefined();
    expect(view.line.bus).toBe(0);
    expect(view.label).toBe(
      'Zhongxiao Elementary School. Route 299. 2 stops left. Next stop: Huashan Cultural and Creative Industries Park.',
    );
  });

  it('compresses a long ride to the next two stops, a gap and the get-off stop', () => {
    const view = journeyView(tracking({ remainingStops: 9 }), snapshot, NOW, 'en')!;
    expect(view.line).toMatchObject({ ahead: 3, hidden: 6 });
    expect(journeyView(tracking({ remainingStops: 4 }), snapshot, NOW, 'en')!.line).toMatchObject({ ahead: 4, hidden: 0 });
  });

  it('says on a long last leg that the alert comes near the stop', () => {
    const last = { nextOccurrence: 3, lastPassedOccurrence: 2, remainingStops: 1 };
    const far = journeyView(tracking({ ...last, remainingDistanceM: 12_000, estimatedSeconds: 840 }), snapshot, NOW, 'en', 'KKA-1234')!;
    expect(far).toMatchObject({ headline: '1 stop', eta: '~14 min', note: 'Alert when you’re close' });
    expect(far.vehicle).toBeUndefined();
    expect(far.label).toContain('Alert when you’re close');
    expect(journeyBarMarkup(far, 'en')).toContain('~14 min · Alert when you’re close');
    const stopped = journeyView(tracking({ ...last, remainingDistanceM: 12_000, estimatedSeconds: undefined }), snapshot, NOW, 'zh-Hant')!;
    expect(stopped).toMatchObject({ note: '接近時通知您' });
    for (const near of [{ remainingDistanceM: 1_900 }, { remainingStops: 2 }])
      expect(journeyView(tracking({ ...last, remainingDistanceM: 12_000, ...near }), snapshot, NOW, 'en')!.note).toBeUndefined();
  });

  it('names the waiting states in words', () => {
    expect(journeyView(tracking({ state: 'acquiring' }), snapshot, NOW, 'en')!.headline).toBe('Finding your position');
    const off = journeyView(tracking({ state: 'uncertain', reason: 'off-route' }), snapshot, NOW, 'en')!;
    expect(off.phase).toBe('off-route');
    expect(off.headline).toBe('Not on this route right now');
    expect(off.line).toEqual({ passed: false, ahead: 1, hidden: 0 });
    // Tracked by stop order the alert still works there: say so, but promise nothing without a fresh fix.
    const order = { state: 'uncertain', reason: 'off-route', mode: 'stop-sequence' } as const;
    expect(journeyView(tracking(order), snapshot, NOW, 'en')!.headline).toBe('Alert on · No stop count');
    expect(journeyView(tracking(order), snapshot, NOW, 'en')!.label).toContain('. Alert on, No stop count.');
    expect(journeyView(tracking({ ...order, mode: 'road-gaps' }), snapshot, NOW, 'en')!.headline).toBe('Alert on · No stop count');
    expect(journeyView(tracking({ ...order, lastFixAtMs: NOW - 16_000 }), snapshot, NOW, 'zh-Hant')!.headline).toBe('位置尚不確定');
    const location = journeyView(tracking({ mode: 'proximity' }), snapshot, NOW, 'en')!;
    expect(location.phase).toBe('location');
    expect(location.line.ahead).toBe(0);
    // As far out as the ride lets the alert go: near a close stop before, and when that is not known, no 20 seconds are promised.
    expect(location).toMatchObject({ headline: 'GPS alert on', when: 'less than 20 seconds before the stop' });
    const within = (alertWithinM: number) => journeyView(tracking({ mode: 'proximity' }), { ...snapshot, alertWithinM }, NOW, 'en')!.when;
    expect(within(60)).toBe('less than 20 seconds before the stop');
    expect(within(160)).toBe('about 20 seconds before the stop');
    const early = journeyView(tracking({ mode: 'proximity' }), snapshot, NOW, 'zh-Hant', undefined, false, { steps: 'ready-first' })!;
    expect(early).toMatchObject({ headline: 'GPS 提醒已開啟', when: '到站前約 1～2 分鐘通知' });
    // Once "Get ready" has come, and while there is a position, it says that the alert is still to come.
    const ready = (over: Parameters<typeof tracking>[0]) =>
      journeyView(tracking({ mode: 'proximity', getReady: true, ...over }), snapshot, NOW, 'zh-Hant')!;
    expect(ready({})).toMatchObject({ phase: 'location', headline: '快到了，請準備下車', when: '到站前會再提醒' });
    expect(ready({ state: 'uncertain', reason: 'location-inaccurate' }).headline).toBe('位置尚不確定');
    expect(ready({ state: 'alerted', alert: 'qualified' }).phase).toBe('alerted');
    // On only while there is a position.
    const place = (over: Parameters<typeof tracking>[0]) => journeyView(tracking({ mode: 'proximity', ...over }), snapshot, NOW, 'en')!;
    expect(place({ state: 'acquiring' })).toMatchObject({ headline: 'Finding your position', line: { ahead: 0 } });
    expect(place({ state: 'uncertain', reason: 'location-inaccurate' })).toMatchObject({
      headline: 'Position uncertain',
      line: { ahead: 0 },
    });
    expect(place({ lastFixAtMs: NOW - 16_000 })).toMatchObject({ headline: 'Position uncertain', line: { ahead: 0 } });
  });

  it('keeps the alert honest about a qualified match', () => {
    const next = journeyView(tracking({ state: 'alerted', alert: 'next' }), snapshot, NOW, 'en')!;
    expect(next.headline).toBe('Get off next');
    expect(next.active).toBe(false);
    expect(next.line.alert).toBe(true);
    expect(journeyView(tracking({ state: 'alerted', alert: 'qualified' }), snapshot, NOW, 'en')!.headline).toBe(
      'Nearly there? Check the stop name',
    );
    expect(journeyView(tracking({ state: 'alerted', mode: 'proximity' }), snapshot, NOW, 'en')!.headline).toBe(
      'Nearly there? Check the stop name',
    );
  });

  it('shows final states with no line, and nothing once the rider stops it', () => {
    expect(journeyView(tracking({ state: 'missed' }), snapshot, NOW, 'en')!.line.ahead).toBe(0);
    expect(journeyView(tracking({ state: 'failed' }), snapshot, NOW, 'zh-Hant')!.headline).toBe('已停止追蹤');
    expect(journeyView(tracking({ state: 'cancelled' }), snapshot, NOW, 'en')).toBeNull();
    expect(journeyView(null, snapshot, NOW, 'en')).toBeNull();
  });
});

describe('journeyView after the bus went on past the stop', () => {
  const says = (extra: Partial<RideStatus>, lang: 'zh-Hant' | 'en', gone = false) =>
    journeyView(tracking({ state: 'alerted', carriedPastAtMs: NOW, ...extra }), snapshot, NOW, lang, undefined, gone)!;

  it('says what the second alert said, never "Get off next"', () => {
    expect(says({ carriedPastLast: false }, 'en').headline).toBe('Passed your stop, get off at the next one');
    expect(says({ carriedPastLast: false }, 'zh-Hant').headline).toBe('已過站，請在下一站下車');
    expect(says({ carriedPastLast: true }, 'en').headline).toBe('Passed your stop, get off as soon as you can');
    expect(says({ carriedPastLast: true }, 'zh-Hant', true).headline).toBe('已過站，請儘快下車');
    expect(says({}, 'en').line).toEqual({ passed: false, ahead: 0, hidden: 0 });
  });
});

describe('journeyBusFraction', () => {
  it('places the bus by road distance and clamps it', () => {
    expect(journeyBusFraction(tracking({ remainingDistanceM: 900 }), snapshot)).toBe(0);
    expect(journeyBusFraction(tracking({ remainingDistanceM: 300 }), snapshot)).toBe(1);
    expect(journeyBusFraction(tracking({ lastPassedOccurrence: undefined }), snapshot)).toBe(0);
    expect(journeyBusFraction(tracking(), undefined)).toBe(0);
  });
});

describe('freshJourneyProgress', () => {
  it('needs a recent, high-confidence fix while tracking', () => {
    expect(freshJourneyProgress(tracking(), NOW)).toBe(true);
    expect(freshJourneyProgress(tracking({ lastFixAtMs: NOW + 5000 }), NOW)).toBe(false);
    expect(freshJourneyProgress(tracking({ state: 'acquiring' }), NOW)).toBe(false);
  });
});

describe('inferredBoarding', () => {
  const context = { occurrence: 2, lat: 25.0461, lon: 121.517 };
  const near = { lat: 25.0463, lon: 121.517, at: NOW - 5000, accuracy: 15 };
  it('uses the opened-from stop when the rider stands near it with a fresh fix', () => {
    expect(inferredBoarding(context, 5, near, NOW)).toBe(2);
  });
  it('ignores it when the clues disagree', () => {
    expect(inferredBoarding(context, 5, { ...near, lat: 25.05 }, NOW)).toBeUndefined(); // ~430 m away
    expect(inferredBoarding(context, 5, { ...near, at: NOW - 61_000 }, NOW)).toBeUndefined();
    expect(inferredBoarding(context, 5, { ...near, accuracy: 200 }, NOW)).toBeUndefined();
    expect(inferredBoarding(context, 2, near, NOW)).toBeUndefined(); // not before the get-off stop
    expect(inferredBoarding(null, 5, near, NOW)).toBeUndefined();
    expect(inferredBoarding(context, 5, null, NOW)).toBeUndefined();
  });
});

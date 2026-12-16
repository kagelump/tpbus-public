import { describe, it, expect } from 'vitest';
import {
  RIDE_STALE_S,
  rideBanner,
  rideOffRoute,
  rideOffRouteVerdict,
  rideOtherLeg,
  rideProgressS,
  type RideBannerBus,
  type RideBannerInput,
} from '../src/core/ride-banner';
import type { Lang } from '../src/core/i18n';

/** Four stops, 400 m apart. */
const shape = {
  stopS: [0, 400, 800, 1200],
  stopIndexAt(s: number) {
    let i = -1;
    for (let k = 0; k < this.stopS.length; k++) if (this.stopS[k]! <= s + 0.5) i = k;
    return i;
  },
};
const names = ['A 站', 'B 站', 'C 站', 'D 站'];
const onRoute = (displayS: number, liveAgeS = 10): RideBannerBus => ({ quality: 'interpolated', displayS, liveAgeS });
const offRoute = (liveAgeS = 10): RideBannerBus => ({ quality: 'offRoute', displayS: null, liveAgeS });

function banner(o: Partial<RideBannerInput> & { lang?: Lang } = {}) {
  return rideBanner({
    lang: 'zh-Hant',
    bus: null,
    last: null,
    shape,
    pattern: 'tpe:R1:1',
    seenOnPattern: false,
    names,
    selected: null,
    offRoute: false,
    aheadFrom: 0,
    paused: false,
    nextBus: () => null,
    ...o,
  });
}

describe('rideOffRoute / rideProgressS', () => {
  it('has no progress off route or unresolved, whatever displayS says; only offRoute is off the route', () => {
    expect(rideOffRoute({ quality: 'offRoute' })).toBe(true);
    expect(rideOffRoute({ quality: 'unresolved' })).toBe(false); // its GPS is on the route, at a place not yet clear
    expect(rideOffRoute({ quality: 'held' })).toBe(false);
    expect(rideProgressS({ quality: 'offRoute', displayS: 120 })).toBeNull();
    expect(rideProgressS({ quality: 'unresolved', displayS: 120 })).toBeNull();
    expect(rideProgressS({ quality: 'extrapolated', displayS: 120 })).toBe(120);
    expect(rideProgressS({ quality: 'interpolated', displayS: null })).toBeNull();
  });
});

describe('rideOffRouteVerdict', () => {
  const step = (buses: (RideBannerBus | null)[]) => buses.reduce((v, b) => rideOffRouteVerdict(v, b), false);
  it('turns on off route and off again only with progress along the route', () => {
    expect(step([onRoute(100), offRoute()])).toBe(true);
    expect(step([offRoute(), { quality: 'unresolved', displayS: null, liveAgeS: 5 }])).toBe(true); // kept: still no progress
    expect(step([offRoute(), onRoute(500)])).toBe(false);
    expect(step([{ quality: 'unresolved', displayS: 300, liveAgeS: 5 }])).toBe(false); // unresolved alone is not off route
  });
  it('keeps the verdict while the bus has no progress for another reason', () => {
    // an off-route bus that goes quiet: the predictor calls it stale after 90 s, still with no position along the route
    expect(step([offRoute(), { quality: 'stale', displayS: null, liveAgeS: 95 }])).toBe(true);
    expect(step([offRoute(), { quality: 'held', displayS: null, liveAgeS: 20 }])).toBe(true);
    expect(step([offRoute(), { quality: 'interpolated', displayS: null, liveAgeS: 5 }])).toBe(true);
    expect(step([offRoute(), null])).toBe(true); // stopped reporting
  });
  it('is not set by a bus that was never seen off route', () => {
    expect(step([{ quality: 'held', displayS: null, liveAgeS: 20 }])).toBe(false);
    expect(step([onRoute(100), { quality: 'stale', displayS: null, liveAgeS: 95 }])).toBe(false);
  });
});

describe('rideBanner on the route', () => {
  it('names the next stop with a coarse distance', () => {
    const bus = onRoute(100);
    expect(banner({ bus })).toEqual({ title: '下一站 B 站 · 約 300 m', sub: '', warn: false, next: 1, offRoute: false });
    expect(banner({ bus, lang: 'en' }).title).toBe('Next: B 站 · About 300 m');
  });
  it('says approaching under 200 m', () => {
    expect(banner({ bus: onRoute(250) }).title).toBe('下一站 B 站 · 即將到站');
    expect(banner({ bus: onRoute(250), lang: 'en' }).title).toBe('Next: B 站 · Approaching');
  });
  it("says the next stop is the rider's on one line, with one distance", () => {
    const bus = onRoute(100),
      nextBus = () => ({ stopsAway: 1, distanceM: 310 });
    expect(banner({ bus, selected: 1, nextBus })).toMatchObject({ title: '下一站下車：B 站 · 約 300 m', sub: '' });
    expect(banner({ bus, selected: 1, nextBus, lang: 'en' })).toMatchObject({ title: 'Next stop is yours: B 站 · about 300 m', sub: '' });
    expect(banner({ bus: onRoute(250), selected: 1, lang: 'en' }).title).toBe('Next stop is yours: B 站 · approaching');
  });
  it('counts the stops to the selected stop', () => {
    const bus = onRoute(100);
    expect(banner({ bus, selected: 2 }).sub).toBe('你的站 C 站：還有 2 站');
    expect(banner({ bus, selected: 2, lang: 'en' }).sub).toBe('Your stop C 站: 2 more');
  });
  it("uses the next-bus text when the selected stop's next bus is this one", () => {
    const bus = onRoute(100),
      nextBus = () => ({ stopsAway: 2, distanceM: 700 });
    expect(banner({ bus, selected: 2, nextBus }).sub).toBe('你的站 C 站：2 站 · 700 m');
    expect(banner({ bus, selected: 2, nextBus, lang: 'en' }).sub).toBe('Your stop C 站: 2 stops · 700 m');
  });
  it('leaves out the vehicle kind: the rider is already on the bus', () => {
    const bus = onRoute(100),
      nextBus = () => ({ stopsAway: 2, distanceM: 700, lowFloor: true });
    expect(banner({ bus, selected: 2, nextBus, lang: 'en' }).sub).toBe('Your stop C 站: 2 stops · 700 m');
  });
  it('drops a selected stop the bus has passed, and reads no next bus for it', () => {
    let asked = 0;
    const b = banner({ bus: onRoute(500), selected: 0, nextBus: () => (asked++, null) });
    expect(b.sub).toBe('');
    expect(asked).toBe(0);
  });
  it('says the last stop has been reached', () => {
    const b = banner({ bus: onRoute(1200), selected: 3 });
    expect(b.title).toBe('已到終點');
    expect(b.sub).toBe('');
    expect(b.next).toBe(4);
    expect(banner({ bus: onRoute(1200), lang: 'en' }).title).toBe('Reached the last stop');
  });
});

describe('rideBanner off the route', () => {
  it('keeps the off-route title and the selected stop by name, with no count or time', () => {
    let asked = 0;
    const nextBus = () => (asked++, { stopsAway: 2, distanceM: 700 });
    const bus: RideBannerBus = { quality: 'offRoute', displayS: 300, liveAgeS: 10 };
    expect(banner({ bus, selected: 2, nextBus })).toEqual({
      title: '未依路線行駛',
      sub: '你的站 C 站',
      warn: false,
      next: null,
      offRoute: true,
    });
    expect(banner({ bus, selected: 2, nextBus, lang: 'en' })).toMatchObject({ title: 'Off its usual route', sub: 'Your stop C 站' });
    expect(asked).toBe(0);
  });
  it('an unresolved bus (on the route, at a place not yet clear) reads "position unknown", unless the ride last saw it off route', () => {
    let asked = 0;
    const nextBus = () => (asked++, { stopsAway: 2, distanceM: 700 });
    const bus: RideBannerBus = { quality: 'unresolved', displayS: 300, liveAgeS: 10 };
    expect(banner({ bus, selected: 2, nextBus })).toEqual({
      title: '路線上的位置不明',
      sub: '你的站 C 站',
      warn: false,
      next: null,
      offRoute: false,
    });
    expect(banner({ bus, selected: 2, nextBus, lang: 'en' })).toMatchObject({
      title: 'Position on the route unknown',
      sub: 'Your stop C 站',
    });
    expect(banner({ bus, selected: 2, offRoute: true })).toMatchObject({ title: '未依路線行駛', offRoute: true });
    expect(asked).toBe(0);
  });
  it('has an empty second line without a selected stop', () => {
    expect(banner({ bus: offRoute() })).toMatchObject({ title: '未依路線行駛', sub: '', warn: false });
    expect(banner({ bus: offRoute(), lang: 'en' })).toMatchObject({ title: 'Off its usual route', sub: '' });
  });
  it('leaves out a selected stop the bus had already passed on the route', () => {
    expect(banner({ bus: offRoute(), selected: 1, aheadFrom: 2 }).sub).toBe('');
    expect(banner({ bus: offRoute(), selected: 2, aheadFrom: 2 }).sub).toBe('你的站 C 站');
  });
  it('off route from the start, names only stops from the one the ride started for', () => {
    // the ride started for stop 2 (the next-bus logic placed the bus before it); the rider then picks stop 1, which it may have passed
    expect(banner({ bus: offRoute(), selected: 2, aheadFrom: 2 }).sub).toBe('你的站 C 站');
    expect(banner({ bus: offRoute(), selected: 1, aheadFrom: 2 }).sub).toBe('');
  });
  it('keeps the off-route title once the off-route bus has gone quiet (stale, after 90 s)', () => {
    const quiet: RideBannerBus = { quality: 'stale', displayS: null, liveAgeS: 95 },
      verdict = [onRoute(100), offRoute(5), quiet].reduce((v, b) => rideOffRouteVerdict(v, b), false);
    expect(banner({ bus: quiet, offRoute: verdict, selected: 2 })).toEqual({
      title: '未依路線行駛',
      sub: 'GPS 95 秒未更新',
      warn: true,
      next: null,
      offRoute: true,
    });
    expect(banner({ bus: quiet, offRoute: true, selected: 2, lang: 'en' })).toMatchObject({
      title: 'Off its usual route',
      sub: 'No GPS for 95 s',
    });
  });
  it('keeps the off-route title for an unmatched bus (held or interpolated, no position along the route) after an off-route verdict', () => {
    for (const quality of ['held', 'interpolated'] as const) {
      const bus: RideBannerBus = { quality, displayS: null, liveAgeS: 20 };
      expect(banner({ bus, offRoute: true, selected: 2 })).toMatchObject({ title: '未依路線行駛', sub: '你的站 C 站', offRoute: true });
    }
  });
  it('a sticky verdict gives way to progress along the route', () => {
    expect(banner({ bus: onRoute(100), offRoute: true, selected: 2 })).toMatchObject({
      title: '下一站 B 站 · 約 300 m',
      sub: '你的站 C 站：還有 2 站',
      offRoute: false,
    });
  });
});

describe('rideBanner with the progress unknown, never seen off route', () => {
  it('says the position on the route is unknown for an unmatched bus, and keeps the selected stop by name', () => {
    for (const quality of ['held', 'interpolated'] as const) {
      const bus: RideBannerBus = { quality, displayS: null, liveAgeS: 20 };
      expect(banner({ bus, selected: 2 })).toEqual({
        title: '路線上的位置不明',
        sub: '你的站 C 站',
        warn: false,
        next: null,
        offRoute: false,
      });
      expect(banner({ bus, selected: 2, lang: 'en' })).toMatchObject({ title: 'Position on the route unknown', sub: 'Your stop C 站' });
    }
  });
  it('says so for a quiet unmatched bus too', () => {
    const bus: RideBannerBus = { quality: 'stale', displayS: null, liveAgeS: 95 };
    expect(banner({ bus, selected: 2, lang: 'en' })).toMatchObject({
      title: 'Position on the route unknown',
      sub: 'No GPS for 95 s',
      warn: true,
    });
  });
  it('says so when there is no shape to measure progress on', () => {
    const b = banner({ bus: onRoute(100), shape: null, selected: 2 });
    expect(b).toMatchObject({ title: '路線上的位置不明', sub: '你的站 C 站', next: null, offRoute: false });
  });
});

describe('rideBanner for a bus still on its earlier leg', () => {
  // The follow button is offered for the next bus to the selected stop, which can be one finishing the other direction; its displayS is
  // along that pattern, not this one (a 2026-12 iOS report: the line and banner were placed by it, and the native map drew no bus there).
  const earlier = (displayS: number, liveAgeS = 10): RideBannerBus => ({
    quality: 'interpolated',
    displayS,
    pattern: 'tpe:R1:0',
    liveAgeS,
  });

  it('is told apart by its pattern: an unmatched bus (no pattern) or one on this direction is not on another leg', () => {
    expect(rideOtherLeg({ pattern: 'tpe:R1:0' }, 'tpe:R1:1')).toBe(true);
    expect(rideOtherLeg({ pattern: 'tpe:R1:1' }, 'tpe:R1:1')).toBe(false);
    expect(rideOtherLeg({ pattern: null }, 'tpe:R1:1')).toBe(false);
    expect(rideOtherLeg({}, 'tpe:R1:1')).toBe(false);
  });

  it('names no next stop, count or distance from its progress on the other pattern; the selected stop by name only', () => {
    const b = banner({ lang: 'en', bus: earlier(500), selected: 2 });
    expect(b.title).toBe('Finishing its previous trip, then coming this way');
    expect(b.sub).toBe('Your stop C 站');
    expect(b.next).toBeNull();
    expect(b.offRoute).toBe(false);
    expect(banner({ bus: earlier(500) }).title).toBe('還在跑前一趟，折返後開往這個方向');
  });

  it('gives way to the next stop once the bus is on this direction', () => {
    expect(banner({ lang: 'en', bus: { ...onRoute(500), pattern: 'tpe:R1:1' } }).title).toBe('Next: C 站 · About 300 m');
  });

  it('on another pattern after the ride saw it on this one, it has reached the last stop', () => {
    const b = banner({ lang: 'en', bus: earlier(30), seenOnPattern: true, selected: 2 });
    expect(b.title).toBe('Reached the last stop');
    expect(b.next).toBe(names.length);
    expect(b.sub).toBe('');
  });

  it('still says when its GPS has gone quiet', () => {
    const b = banner({ lang: 'en', bus: earlier(500, RIDE_STALE_S + 5) });
    expect(b.title).toBe('Finishing its previous trip, then coming this way');
    expect(b.warn).toBe(true);
  });
});

describe('rideBanner state cues', () => {
  it('says when the GPS has gone quiet, over the selected stop', () => {
    const age = RIDE_STALE_S + 15;
    expect(banner({ bus: onRoute(100, age), selected: 2 })).toMatchObject({ sub: 'GPS 75 秒未更新', warn: true });
    expect(banner({ bus: offRoute(age), selected: 2, lang: 'en' })).toMatchObject({
      title: 'Off its usual route',
      sub: 'No GPS for 75 s',
      warn: true,
    });
    expect(banner({ bus: { quality: 'stale', displayS: 100, liveAgeS: 30 }, lang: 'en' }).sub).toBe('No GPS for 30 s');
  });
  it('says when the bus stopped reporting, keeping the title from its last copy', () => {
    expect(banner({ bus: null, last: offRoute(), selected: 2 })).toMatchObject({
      title: '未依路線行駛',
      sub: '這班車已停止回報',
      warn: true,
    });
    expect(banner({ bus: null, last: onRoute(100), lang: 'en' })).toMatchObject({
      title: 'Next: B 站 · About 300 m',
      sub: 'This bus stopped reporting',
      warn: true,
    });
    expect(banner({ bus: null, last: null })).toMatchObject({ title: '', sub: '這班車已停止回報', warn: true });
  });
  it('says the ridden bus stopped reporting once it is silent past its hide limit, though it stays drawn', () => {
    expect(banner({ bus: { ...onRoute(100, 134), hideAfterS: 135 }, lang: 'en' }).sub).toBe('No GPS for 134 s');
    expect(banner({ bus: { ...onRoute(100, 136), hideAfterS: 135 }, lang: 'en' })).toMatchObject({
      title: 'Next: B 站 · About 300 m',
      sub: 'This bus stopped reporting',
      warn: true,
    });
  });
  it('says when the ride is paused, below the quiet and gone cues', () => {
    expect(banner({ bus: offRoute(), selected: 2, paused: true })).toMatchObject({ sub: '已暫停跟車 · 點右下按鈕繼續', warn: false });
    expect(banner({ bus: onRoute(100), paused: true, lang: 'en' }).sub).toBe('Paused · tap the button below to resume');
    expect(banner({ bus: onRoute(100, RIDE_STALE_S + 1), paused: true, lang: 'en' }).sub).toBe('No GPS for 61 s');
    expect(banner({ bus: null, last: onRoute(100), paused: true, lang: 'en' }).sub).toBe('This bus stopped reporting');
  });
});

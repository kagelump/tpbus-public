import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { groupPlaces } from '../src/core/group';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import type { Place, StaticIndex, StopLocation } from '../src/core/types';
import {
  visibleCentre,
  HOME_DETAIL_MIN_ZOOM,
  HOME_CAROUSEL_MAX,
  HOME_CAROUSEL_USUAL,
  homeModel,
  mapMarks,
  NO_MARKS,
  sameMarks,
  originAfterPan,
  originIsCoarse,
  panToShow,
  resolveRecents,
  screenOffsetPx,
  shouldRerank,
  type HomeOrigin,
} from '../src/core/zero-state';

const L = (id: string, name: string, lat: number, lon: number): StopLocation => ({ id, name, address: '', lat, lon, bearing: '' });
const indexOf = (locations: StopLocation[]): StaticIndex => ({
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: Object.fromEntries(locations.map(l => [l.id, l])),
  routes: {},
  visitsByLocation: {},
  sequences: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
});
/** One place per location, so ranking is by side. */
const world = (locations: StopLocation[]) => {
  const places: Place[] = locations.map(l => ({ id: `place:${l.id}`, name: l.name, lat: l.lat, lon: l.lon, locations: [l] }));
  return { index: indexOf(locations), places, locToPlace: new Map(places.map(p => [p.locations[0]!.id, p] as const)) };
};
const you = (lat = 25, lon = 121.5, accuracyM: number | null = 20): HomeOrigin => ({ lat, lon, accuracyM, source: 'you' });
// ~111 m per 0.001° of latitude.
const near = Array.from({ length: 12 }, (_, i) => L(`tpe:L${i}`, `站${i}`, 25 + (i + 1) * 0.0005, 121.5));
const far = L('tpe:FAR', '遠站', 25.03, 121.5); // ~3.3 km

describe('zero-state sheet model', () => {
  it('ranks starred sides near you and the stop you are at by likelihood, three cards in all', () => {
    const w = world([...near, far]);
    const m = homeModel({ ...w, favorites: ['tpe:FAR', 'tpe:L9', 'tpe:L4'], origin: you(), lang: 'zh-Hant' });
    // L4 (~278 m, starred: ranks as ~28 m), then the sides you are at, L0 (~56 m) and L1 (~111 m); L9 (~556 m) goes to the list.
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:L4', 'tpe:L0', 'tpe:L1']);
    expect(m.carousel).toHaveLength(HOME_CAROUSEL_USUAL);
    // Far favourites live in the 收藏 tab only, in saved order and with their distance.
    expect(m.carousel.some(s => s.locationId === 'tpe:FAR')).toBe(false);
    expect(m.starred.map(s => s.locationId)).toEqual(['tpe:FAR', 'tpe:L9', 'tpe:L4']);
    expect(m.starred[0]!.distanceM).toBeGreaterThan(3000);
    // The list under the carousel continues the ranking without repeating a card.
    expect(m.more.map(s => s.locationId)).toEqual([
      'tpe:L2',
      'tpe:L3',
      'tpe:L5',
      'tpe:L6',
      'tpe:L7',
      'tpe:L8',
      'tpe:L9',
      'tpe:L10',
      'tpe:L11',
    ]);
    expect(m.nearby.map(s => s.locationId)).toEqual(near.map(l => l.id));
    expect(m.nearbyStatus).toBe('ok');
  });

  it('puts the stop you stand at before a star minutes away, and keeps that star as a fourth card', () => {
    const w = world([...near, far]);
    // Standing at L0: its neighbours L1 (~56 m) and L2 (~111 m) are at hand too; starred L9 is ~500 m (a 9-minute walk) away.
    const m = homeModel({ ...w, favorites: ['tpe:L9'], origin: you(25.0005), lang: 'zh-Hant' });
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:L0', 'tpe:L1', 'tpe:L2', 'tpe:L9']);
    expect(m.carousel).toHaveLength(HOME_CAROUSEL_MAX);
  });

  it('puts a starred side before a nearer unstarred one across the street, and at home before the nearest stop', () => {
    const across = world([L('tpe:A', '甲', 25.0003, 121.5), L('tpe:B', '甲', 25.0006, 121.5)]); // ~33 m and ~67 m
    expect(homeModel({ ...across, favorites: ['tpe:B'], origin: you(), lang: 'zh-Hant' }).carousel.map(s => s.locationId)).toEqual([
      'tpe:B',
      'tpe:A',
    ]);
    const home = world([L('tpe:N', '近', 25.0009, 121.5), L('tpe:S', '常', 25.0027, 121.5)]); // ~100 m and ~300 m
    expect(homeModel({ ...home, favorites: ['tpe:S'], origin: you(), lang: 'zh-Hant' }).carousel.map(s => s.locationId)).toEqual([
      'tpe:S',
      'tpe:N',
    ]);
  });

  it('gives a star a longer head start when the fix is too coarse to tell which stop you are at', () => {
    const w = world([L('tpe:N', '近', 25.0009, 121.5), L('tpe:S', '常', 25.0034, 121.5)]); // ~100 m and ~380 m
    const order = (accuracyM: number) =>
      homeModel({ ...w, favorites: ['tpe:S'], origin: you(25, 121.5, accuracyM), lang: 'zh-Hant' }).carousel.map(s => s.locationId);
    expect(order(20)).toEqual(['tpe:N', 'tpe:S']);
    expect(order(300)).toEqual(['tpe:S', 'tpe:N']);
  });

  it('puts the stop at the map centre first, before a star nearby (only a small head start away from you)', () => {
    // A pan: the centre is ~200 m from the nearest stop C, so none is at hand; starred S is ~400 m away. From you, S would come first.
    const w = world([L('tpe:C', '中', 25.0018, 121.5), L('tpe:S', '常', 25.0036, 121.5)]);
    const area: HomeOrigin = { lat: 25, lon: 121.5, accuracyM: null, source: 'area' };
    expect(homeModel({ ...w, favorites: ['tpe:S'], origin: area, lang: 'zh-Hant' }).carousel.map(s => s.locationId)).toEqual([
      'tpe:C',
      'tpe:S',
    ]);
    expect(homeModel({ ...w, favorites: ['tpe:S'], origin: you(), lang: 'zh-Hant' }).carousel.map(s => s.locationId)).toEqual(['tpe:S']);
  });

  it('still lets a star just past the stop at the map centre come first', () => {
    // C ~100 m from the centre, starred S ~150 m: 150 − 75 beats 100.
    const w = world([L('tpe:C', '中', 25.0009, 121.5), L('tpe:S', '常', 25.00135, 121.5)]);
    const area: HomeOrigin = { lat: 25, lon: 121.5, accuracyM: null, source: 'area' };
    expect(homeModel({ ...w, favorites: ['tpe:S'], origin: area, lang: 'zh-Hant' }).carousel.map(s => s.locationId)).toEqual([
      'tpe:S',
      'tpe:C',
    ]);
  });

  it('ranks around a stop the person left, with that side pinned first and its neighbours next', () => {
    const w = world([...near, far]);
    const l5 = near[5]!;
    // L5 left; starred L4 (~56 m from it) would outrank it, but the side left is card 0. Its at-hand neighbours follow.
    const m = homeModel({
      ...w,
      favorites: ['tpe:L4'],
      origin: { lat: l5.lat, lon: l5.lon, accuracyM: null, source: 'stop', pin: 'tpe:L5' },
      lang: 'zh-Hant',
    });
    expect(m.carousel[0]!.locationId).toBe('tpe:L5');
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:L5', 'tpe:L4', 'tpe:L6']);
    // Location updates never re-rank it (until ◎).
    expect(shouldRerank(m.origin, { lat: 25.01, lon: 121.5, accuracy: 10 }, false)).toBe(false);
  });

  it('takes no fourth card when a star is already among the three', () => {
    const w = world([...near, far]);
    const five = homeModel({ ...w, favorites: ['tpe:L9', 'tpe:L4', 'tpe:L7', 'tpe:L5', 'tpe:L6'], origin: you(), lang: 'zh-Hant' });
    // L4 (ranks ~28 m), L0 (~56 m), L5 (ranks ~83 m).
    expect(five.carousel.map(s => s.locationId)).toEqual(['tpe:L4', 'tpe:L0', 'tpe:L5']);
    const away = homeModel({ ...w, favorites: ['tpe:L9', 'tpe:L4', 'tpe:L7', 'tpe:L5', 'tpe:L6'], origin: you(24.99), lang: 'zh-Hant' });
    // Nothing within reach (L0 is ~1.2 km): the three nearest stars.
    expect(away.carousel.map(s => s.locationId)).toEqual(['tpe:L4', 'tpe:L5', 'tpe:L6']);
    const none = homeModel({ ...w, favorites: [], origin: you(), lang: 'zh-Hant' });
    // Only the sides within reach: L0 (~56 m) and L1 (~111 m), not L2 (~167 m).
    expect(none.carousel.map(s => s.locationId)).toEqual(['tpe:L0', 'tpe:L1']);
  });

  it('shows no card when nothing is starred near and the nearest stop is beyond the nearby radius', () => {
    const w = world([L('tpe:A', '甲', 25.012, 121.5)]); // ~1.3 km: the list widens to reach it, the carousel does not
    const m = homeModel({ ...w, favorites: [], origin: you(), lang: 'zh-Hant' });
    expect(m.nearby.map(s => s.locationId)).toEqual(['tpe:A']);
    expect(m.carousel).toEqual([]);
  });

  it('with no star near and no stop at hand, shows the nearest stop alone', () => {
    const w = world([L('tpe:A', '甲', 25.004, 121.5), L('tpe:B', '乙', 25.006, 121.5)]); // ~445 m, ~667 m
    const m = homeModel({ ...w, favorites: [], origin: you(), lang: 'zh-Hant' });
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:A']);
    expect(m.more.map(s => s.locationId)).toEqual(['tpe:B']);
  });

  it('without a location, the carousel is the starred sides in saved order, with no distances', () => {
    const w = world([...near, far]);
    const m = homeModel({ ...w, favorites: ['tpe:FAR', 'tpe:L3'], origin: null, lang: 'en' });
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:FAR', 'tpe:L3']);
    expect(m.carousel.every(s => s.distanceM === null)).toBe(true);
    expect(m.nearby).toEqual([]);
    expect(m.nearbyStatus).toBe('invalid-origin');
  });

  it('keeps a starred id the data no longer has, apart from the rows', () => {
    const w = world(near);
    const m = homeModel({ ...w, favorites: ['tpe:GONE', 'tpe:L0'], origin: you(), lang: 'zh-Hant' });
    expect(m.missingStarred).toEqual(['tpe:GONE']);
    expect(m.starred.map(s => s.locationId)).toEqual(['tpe:L0']);
  });

  it('widens once when nothing is within 800 m but something is within reach', () => {
    const w = world([L('tpe:A', '甲', 25.012, 121.5)]); // ~1.3 km
    const m = homeModel({ ...w, favorites: [], origin: you(), lang: 'zh-Hant' });
    expect(m.radiusM).toBe(3200);
    expect(m.nearby.map(s => s.locationId)).toEqual(['tpe:A']);
  });

  it('says how far the data is when the origin is outside it', () => {
    const w = world(near);
    const m = homeModel({ ...w, favorites: [], origin: you(22.99, 120.2), lang: 'zh-Hant' });
    expect(m.nearby).toEqual([]);
    expect(m.nearbyStatus).toBe('outside');
    expect(m.nearestIndexedM).toBeGreaterThan(100_000);
  });

  it('far from every stop, offers the starred sides in saved order, and no nearby rows', () => {
    const w = world([...near, far]);
    const m = homeModel({ ...w, favorites: ['tpe:FAR', 'tpe:L3'], origin: you(22.99, 120.2), lang: 'zh-Hant' });
    expect(m.nearbyStatus).toBe('outside');
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:FAR', 'tpe:L3']);
    expect(m.more).toEqual([]);
    expect(m.nearby).toEqual([]);
  });

  it('offers the stars too when nothing is within reach but the index is not far enough to be "outside"', () => {
    const w = world([...near, far]);
    const m = homeModel({ ...w, favorites: ['tpe:L3'], origin: you(24.96, 121.5), lang: 'zh-Hant' }); // ~4.4 km from the nearest
    expect(m.nearbyStatus).toBe('none');
    expect(m.carousel.map(s => s.locationId)).toEqual(['tpe:L3']);
  });

  it('names the boarding direction from the real index', () => {
    const f = <T>(n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')) as Feed<T>;
    const index = parseStatic(f<RawLoc>('GetStopLocation'), f<RawStop>('GetStop'), f<RawRoute>('GetRoute'), 0);
    const places = groupPlaces(Object.values(index.locations));
    const locToPlace = new Map(places.flatMap(p => p.locations.map(l => [l.id, p] as const)));
    const first = places[0]!.locations[0]!;
    const m = homeModel({ index, places, locToPlace, favorites: [], origin: you(first.lat, first.lon), lang: 'zh-Hant' });
    expect(m.carousel[0]!.locationId).toBe(first.id);
    expect(m.carousel.some(s => /^往[東西南北]* |終點站/.test(s.direction))).toBe(true);
  });
});

describe('when a new fix re-ranks the sheet', () => {
  const fix = (lat: number, accuracy: number | null = 20) => ({ lat, lon: 121.5, accuracy });
  it('ranks the first fix', () => expect(shouldRerank(null, fix(25), false)).toBe(true));
  it('never moves rows under a finger', () => expect(shouldRerank(null, fix(25), true)).toBe(false));
  it('keeps a map-centre origin until ◎', () => expect(shouldRerank({ ...you(), source: 'area' }, fix(25.01), false)).toBe(false));
  it('ignores a small drift', () => expect(shouldRerank(you(), fix(25.0004), false)).toBe(false));
  it('follows a real walk', () => expect(shouldRerank(you(), fix(25.001), false)).toBe(true));
  it('takes a good fix after a coarse one, even in place', () => expect(shouldRerank(you(25, 121.5, 400), fix(25), false)).toBe(true));
  it('does not trade a good fix for a coarse one', () => expect(shouldRerank(you(), fix(25.001, 400), false)).toBe(false));
  it('ignores invalid coordinates', () => expect(shouldRerank(null, { lat: Number.NaN, lon: 121.5, accuracy: 5 }, false)).toBe(false));
  it('calls a coarse device origin coarse, never a map centre', () => {
    expect(originIsCoarse(you(25, 121.5, 200))).toBe(true);
    expect(originIsCoarse(you(25, 121.5, 40))).toBe(false);
    expect(originIsCoarse({ lat: 25, lon: 121.5, accuracyM: null, source: 'area' })).toBe(false);
  });
});

describe('the map is the context: a pan of your own re-ranks the sheet', () => {
  const fix = { lat: 25, lon: 121.5, accuracy: 20 };
  const area = (lat: number, lon = 121.5): HomeOrigin => ({ lat, lon, accuracyM: null, source: 'area' });
  it('ranks from the map centre once it is 150 m or more from where the sheet ranks', () => {
    expect(originAfterPan(you(), { lat: 25.001, lon: 121.5 }, fix)).toBeNull(); // ~111 m: the stops at hand are the same
    expect(originAfterPan(you(), { lat: 25.002, lon: 121.5 }, fix)).toEqual(area(25.002)); // ~222 m
    expect(originAfterPan(area(25.01), { lat: 25.02, lon: 121.5 }, fix)).toEqual(area(25.02));
  });
  it('moves a stop context too, and ranks from you again when the map comes back to you', () => {
    const stop: HomeOrigin = { lat: 25.01, lon: 121.5, accuracyM: null, source: 'stop', pin: 'L1' };
    expect(originAfterPan(stop, { lat: 25.0105, lon: 121.5 }, fix)).toBeNull(); // a nudge keeps the stop and its pinned card
    expect(originAfterPan(stop, { lat: 25.03, lon: 121.5 }, fix)).toEqual(area(25.03));
    expect(originAfterPan(area(25.01), { lat: 25.0005, lon: 121.5 }, fix)).toEqual({ ...you(), accuracyM: 20 });
  });
  it('ranks from the map without a fix (location off), and ignores a bad centre', () => {
    expect(originAfterPan(null, { lat: 25, lon: 121.5 }, null)).toEqual(area(25));
    expect(originAfterPan(area(25.01), { lat: 25.03, lon: 121.5 }, null)).toEqual(area(25.03));
    expect(originAfterPan(you(), { lat: Number.NaN, lon: 121.5 }, fix)).toBeNull();
  });
  it('zoomed out to a district, ranks from you (with a fix) wherever the centre is', () => {
    const out = HOME_DETAIL_MIN_ZOOM - 1;
    expect(originAfterPan(area(25.01), { lat: 25.05, lon: 121.5 }, fix, out)).toEqual({ ...you(), accuracyM: 20 });
    expect(originAfterPan(you(), { lat: 25.05, lon: 121.5 }, fix, out)).toBeNull(); // already from you
    expect(originAfterPan(area(25.01), { lat: 25.05, lon: 121.5 }, null, out)).toBeNull(); // no fix: left as it is
    expect(originAfterPan(you(), { lat: 25.05, lon: 121.5 }, fix, HOME_DETAIL_MIN_ZOOM)).toEqual(area(25.05));
  });
});

describe('the carousel pans the map only when its stop is hidden', () => {
  const band = { w: 400, h: 800, top: 70, bottom: 200 };
  const cam = (o: Partial<{ center: [number, number]; zoom: number; bearing: number; pitch: number }> = {}) => ({
    center: [121.5, 25] as [number, number],
    zoom: 16,
    bearing: 0,
    pitch: 0,
    ...o,
  });
  it('projects north up and to the east right', () => {
    const [x, y] = screenOffsetPx({ lat: 25, lon: 121.5 }, 16, 0, { lat: 25.001, lon: 121.501 });
    expect(x).toBeGreaterThan(0);
    expect(y).toBeLessThan(0);
    const [x90, y90] = screenOffsetPx({ lat: 25, lon: 121.5 }, 16, 90, { lat: 25, lon: 121.501 }); // facing east: east is up
    expect(Math.abs(x90)).toBeLessThan(1e-6);
    expect(y90).toBeLessThan(0);
  });
  it('leaves the map alone when the stop is in view', () => expect(panToShow(cam(), { lat: 25.0005, lon: 121.5 }, band)).toBeNull());
  it('pans when the stop is under the sheet, to the middle of the open band', () => {
    const p = { lat: 24.997, lon: 121.5005 }; // ~330 m south: on screen but under the sheet at z16
    const c = panToShow(cam(), p, band)!;
    expect(c).not.toBeNull();
    const [x, y] = screenOffsetPx(c, 16, 0, p);
    expect(Math.abs(x)).toBeLessThan(0.5);
    expect(y).toBeCloseTo((band.top + band.h - band.bottom) / 2 - band.h / 2, 3);
  });
  it('pans a rotated map the same way', () => {
    const p = { lat: 25.004, lon: 121.505 },
      c = panToShow(cam({ bearing: 40 }), p, band)!;
    const [x, y] = screenOffsetPx(c, 16, 40, p);
    expect(Math.abs(x)).toBeLessThan(0.5);
    expect(y).toBeCloseTo(-65, 3);
  });
  it('measures from the camera centre the map padding puts below the search bar', () => {
    const padded = { ...band, padding: { top: 70, bottom: 0, left: 0, right: 0 } }; // the camera centre is at y = 435, not 400
    const p = { lat: 24.9984, lon: 121.5 }; // ~185 px below the centre: 620 on screen, under the sheet (which starts at 600)
    const [, oy] = screenOffsetPx({ lat: 25, lon: 121.5 }, 16, 0, p);
    expect(400 + oy).toBeLessThan(600 - 24); // judged from the screen centre it would wrongly look clear of the sheet
    const c = panToShow(cam(), p, padded)!;
    expect(c).not.toBeNull();
    const [x, y] = screenOffsetPx(c, 16, 0, p);
    expect(Math.abs(x)).toBeLessThan(0.5);
    expect(435 + y).toBeCloseTo((band.top + band.h - band.bottom) / 2, 3); // lands mid-band on screen
  });
  it('does not guess on a tilted map', () => expect(panToShow(cam({ pitch: 50 }), { lat: 25.01, lon: 121.5 }, band)).toBeNull());
});

describe('最近 rows', () => {
  it('resolves stops and routes the data still has, newest first', () => {
    const w = world(near);
    w.index.routes['tpe:R1'] = { id: 'tpe:R1', name: '藍5', departure: '起站', destination: '終站', operator: '' };
    const rows = resolveRecents(
      [
        { kind: 'route', id: 'tpe:R1', direction: 1 },
        { kind: 'stop', id: 'tpe:L2' },
        { kind: 'stop', id: 'tpe:GONE' },
        { kind: 'route', id: 'tpe:RGONE', direction: 0 },
      ],
      { index: w.index, locToPlace: w.locToPlace, favorites: ['tpe:L2'], origin: you(), lang: 'zh-Hant' },
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ kind: 'route', routeId: 'tpe:R1', direction: 1, name: '藍5', toward: '起站' });
    expect(rows[1]!.kind === 'stop' && rows[1]!.side.starred && rows[1]!.side.distanceM! > 150).toBe(true);
  });
});

describe('stop highlights for the sheet', () => {
  const w = world([...near, far]);
  const m = homeModel({ ...w, favorites: ['tpe:FAR', 'tpe:L4'], origin: you(), lang: 'zh-Hant' });
  it('marks the card in view and every starred side while the carousel shows', () => {
    expect(mapMarks(m, 2, true, false)).toEqual({ active: m.carousel[2]!.locationId, starred: ['tpe:FAR', 'tpe:L4'] });
  });
  it('keeps the stars but drops the card at full, where the tabs cover the map', () => {
    expect(mapMarks(m, 2, true, true)).toEqual({ active: null, starred: ['tpe:FAR', 'tpe:L4'] });
  });
  it('keeps the stars but drops the card zoomed out to a district (no glow, lanes or chevrons)', () => {
    expect(mapMarks(m, 2, true, false, false)).toEqual({ active: null, starred: ['tpe:FAR', 'tpe:L4'] });
  });
  it('marks nothing while the sheet is hidden (a stop, route or search is up)', () => {
    expect(mapMarks(m, 0, false, false)).toBe(NO_MARKS);
    expect(mapMarks(null, 0, true, false)).toBe(NO_MARKS);
  });
  it('compares marks by value', () => {
    expect(sameMarks({ active: 'a', starred: ['b'] }, { active: 'a', starred: ['b'] })).toBe(true);
    expect(sameMarks({ active: 'a', starred: ['b'] }, { active: 'a', starred: ['c'] })).toBe(false);
  });
});

describe('visibleCentre', () => {
  const cam = { center: { lat: 25, lon: 121.5 }, zoom: 16, bearing: 0, pitch: 0 };
  it('moves the camera centre to the middle of the map between the search bar and the sheet', () => {
    // Band bottom 140 px, sheet 182 px: the visible middle is 21 px higher, ~23 m north at zoom 16 (512 px tiles, ~1.08 m/px).
    const v = visibleCentre(cam, { padTop: 115, padBottom: 140, topPx: 115, sheetPx: 182 });
    expect(v.lon).toBeCloseTo(121.5, 6);
    const north = (v.lat - 25) * 111320;
    expect(north).toBeGreaterThan(21);
    expect(north).toBeLessThan(25);
  });
  it('turns with the map, and leaves a matching band or a tilted map alone', () => {
    const east = visibleCentre({ ...cam, bearing: 90 }, { padTop: 115, padBottom: 140, topPx: 115, sheetPx: 182 });
    expect(east.lat).toBeCloseTo(25, 6);
    expect(east.lon).toBeGreaterThan(121.5); // facing east, up the screen is east
    expect(visibleCentre(cam, { padTop: 115, padBottom: 182, topPx: 115, sheetPx: 182 })).toEqual(cam.center);
    expect(visibleCentre({ ...cam, pitch: 60 }, { padTop: 115, padBottom: 140, topPx: 115, sheetPx: 182 })).toEqual(cam.center);
  });
});

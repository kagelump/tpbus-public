import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { groupPlaces } from '../src/core/group';
import { NEARBY_OUTSIDE_M, areaZoom, findNearby, isValidCoordinate, nearbyFrame, nearestLocIn } from '../src/core/nearby';
import { parseStatic, type Feed, type RawLoc, type RawRoute, type RawStop } from '../src/data/taipei-parse';
import type { Place, StaticIndex, StopLocation } from '../src/core/types';
import { accuracyWarning, nearbyDistanceText, nearbyRadiusText, nearbyHint } from '../src/ui/nearby';

const f = <T>(n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')) as Feed<T>;
const idx = parseStatic(f<RawLoc>('GetStopLocation'), f<RawStop>('GetStop'), f<RawRoute>('GetRoute'), 0);
const places = groupPlaces(Object.values(idx.locations));
const L = (id: string, name: string, lat: number, lon: number, bearing = ''): StopLocation => ({
  id,
  name,
  address: '',
  lat,
  lon,
  bearing,
});
const place = (id: string, locations: StopLocation[]): Place => ({
  id,
  name: locations[0]?.name ?? id,
  lat: locations[0]?.lat ?? 0,
  lon: locations[0]?.lon ?? 0,
  locations,
});
const emptyIndex = (locations: StopLocation[]): StaticIndex => ({
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: Object.fromEntries(locations.map(l => [l.id, l])),
  routes: {},
  visitsByLocation: {},
  sequences: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
});

describe('nearby ranking', () => {
  it('orders tall physical sides nearest-first and keeps opposite sides distinct', () => {
    const a = L('tpe:LA', '同一站', 25, 121.5, 'E'),
      b = L('tpe:LB', '同一站', 25.0002, 121.5, 'W');
    const c = L('tpe:LC', '下一站', 25.001, 121.5, 'N');
    const r = findNearby({
      index: emptyIndex([a, b, c]),
      places: [place('place:tpe:LA', [a, b]), place('place:tpe:LC', [c])],
      origin: { lat: 25, lon: 121.5 },
    });
    expect(r.status).toBe('ok');
    expect(r.items.map(x => x.locationId)).toEqual(['tpe:LA', 'tpe:LB', 'tpe:LC']);
    expect(r.items.map(x => x.distanceM)).toEqual([...r.items.map(x => x.distanceM)].sort((x, y) => x - y));
    expect(r.items[0]!.distanceM).toBeLessThan(1);
    expect(r.items[0]!.name).toBe('同一站');
    expect(r.items[0]!.placeId).toBe('place:tpe:LA');
    expect(r.items[1]!.directionShort).toBe('W');
  });

  it('skips invalid source coordinates instead of treating them as nearest', () => {
    const good = L('tpe:LG', '好站', 25.001, 121.5, 'N');
    const bad = L('tpe:LB', '壞座標', Number.NaN, 121.5, 'S');
    const out = L('tpe:LO', '越界', 95, 121.5, 'S');
    const r = findNearby({
      index: emptyIndex([bad, out, good]),
      places: [place('place:tpe:LB', [bad]), place('place:tpe:LO', [out]), place('place:tpe:LG', [good])],
      origin: { lat: 25, lon: 121.5 },
    });
    expect(r.items.map(x => x.locationId)).toEqual(['tpe:LG']);
    expect(r.nearestIndexedM).toBeCloseTo(111.2, 0);
  });

  it('honours radius and limit without claiming nothing exists farther away', () => {
    const near = L('tpe:LN', '近站', 25.001, 121.5, 'N');
    const far = L('tpe:LF', '遠站', 25.02, 121.5, 'N');
    const r = findNearby({
      index: emptyIndex([near, far]),
      places: [place('place:tpe:LN', [near]), place('place:tpe:LF', [far])],
      origin: { lat: 25, lon: 121.5 },
      radiusM: 200,
    });
    expect(r.status).toBe('ok');
    expect(r.items.map(x => x.locationId)).toEqual(['tpe:LN']);
    expect(r.nearestIndexedM).toBeCloseTo(111.2, 0);
    const none = findNearby({
      index: emptyIndex([far]),
      places: [place('place:tpe:LF', [far])],
      origin: { lat: 25, lon: 121.5 },
      radiusM: 200,
    });
    expect(none.status).toBe('none');
    expect(none.items).toEqual([]);
    expect(none.nearestIndexedM).toBeGreaterThan(2000);
    const limited = findNearby({
      index: emptyIndex([near, far]),
      places: [place('place:tpe:LN', [near]), place('place:tpe:LF', [far])],
      origin: { lat: 25, lon: 121.5 },
      radiusM: 5000,
      limit: 1,
    });
    expect(limited.items).toHaveLength(1);
    expect(limited.items[0]!.locationId).toBe('tpe:LN');
  });

  it('rejects invalid origins and calls a very distant index "outside" without asserting jurisdiction', () => {
    const only = L('tpe:LO', '唯一站', 25, 121.5);
    const p = [place('place:tpe:LO', [only])];
    for (const origin of [null, { lat: Number.NaN, lon: 121.5 }, { lat: 25, lon: 200 }]) {
      const r = findNearby({ index: emptyIndex([only]), places: p, origin });
      expect(r.status).toBe('invalid-origin');
      expect(r.items).toEqual([]);
    }
    expect(isValidCoordinate(25, 121.5)).toBe(true);
    expect(isValidCoordinate('25', 121.5)).toBe(false);
    const outside = findNearby({ index: emptyIndex([only]), places: p, origin: { lat: 25.2, lon: 121.5 } });
    expect(outside.status).toBe('outside');
    expect(outside.nearestIndexedM).toBeGreaterThan(NEARBY_OUTSIDE_M);
  });

  it('uses the real fixture for direction/destination context and exact physical ids', () => {
    const origin = { lat: 25.033281131508218, lon: 121.54820957149374 };
    const r = findNearby({ index: idx, places, origin, radiusM: 800 });
    expect(r.status).toBe('ok');
    expect(r.items[0]).toMatchObject({ locationId: 'tpe:L2286', name: '信義敦化路口' });
    expect(r.items[0]!.distanceM).toBeLessThan(1);
    expect(r.items.some(x => x.locationId === 'tpe:L2329')).toBe(true); // the opposite side is a separate physical result
    expect(r.items.every((x, i) => i === 0 || x.distanceM >= r.items[i - 1]!.distanceM)).toBe(true);
    expect(r.items.every(x => x.directionShort || x.direction)).toBe(true);
    for (const item of r.items)
      for (const service of item.services) {
        const route = idx.routes[service.routeId]!;
        expect(service.destination).toBe(service.direction === 0 ? route.destination : route.departure);
      }
    expect(r.items.some(x => x.services.length > 0 && x.services.every(s => s.routeName && s.destination))).toBe(true);

    // Inside the index but outside the initial radius: an honest no-result that can be expanded locally.
    const edge = { lat: 24.95, lon: 121.508 };
    const empty = findNearby({ index: idx, places, origin: edge, radiusM: 800 });
    expect(empty.status).toBe('none');
    expect(empty.nearestIndexedM).toBeGreaterThan(800);
    const wider = findNearby({ index: idx, places, origin: edge, radiusM: 1600 });
    expect(wider.status).toBe('ok');
    expect(wider.items.length).toBeGreaterThan(0);
  });

  it('labels distances as straight-line and formats metres/kilometres', () => {
    expect(nearbyDistanceText(0)).toBe('直線約 1 公尺');
    expect(nearbyDistanceText(84)).toBe('直線約 80 公尺');
    expect(nearbyDistanceText(1240)).toBe('直線約 1.2 公里');
    expect(nearbyDistanceText(12_400)).toBe('直線約 12 公里');
    expect(nearbyDistanceText(Number.NaN)).toBe('距離未知');
    expect(nearbyRadiusText(800)).toBe('800 公尺');
    expect(nearbyRadiusText(1600)).toBe('1.6 公里');
  });
});

describe('nearby accuracy warning', () => {
  it('stays quiet for a good or unknown fix and warns for coarse ones', () => {
    expect(accuracyWarning(20, 800)).toBeNull();
    expect(accuracyWarning(149, 800)).toBeNull();
    expect(accuracyWarning(null, 800)).toBeNull();
    expect(accuracyWarning(undefined, 800)).toBeNull();
    expect(accuracyWarning(Number.NaN, 800)).toBeNull();
    expect(accuracyWarning(300, 800)).toMatch(/定位誤差約 300 公尺.*可能不準/);
    expect(accuracyWarning(2500, 800)).toMatch(/2\.5 公里.*大於搜尋半徑/);
  });
  it('with only an approximate location allowed, does not send the person into the open', () => {
    expect(accuracyWarning(2000, 800, 'en')).toContain('Try again in the open');
    expect(accuracyWarning(2000, 800, 'en', true)).toBe(
      'Location accuracy is about 2 km, greater than the search radius, so stops and distances may be inaccurate. You can search for stops directly.',
    );
    expect(accuracyWarning(2000, 800, 'zh-Hant', true)).toBe('定位誤差約 2 公里，大於搜尋半徑，站位與距離可能不準。可直接搜尋站牌。');
  });
});

describe('map hint (no modal, no list)', () => {
  const a = L('tpe:LA', '信義敦化', 25, 121.5, 'E'),
    b = L('tpe:LB', '另一站', 25.003, 121.5);
  const pl = [place('place:tpe:LA', [a]), place('place:tpe:LB', [b])];
  it('ok result: counts and scope note (announced; shown as no card)', () => {
    const r = findNearby({ index: emptyIndex([a, b]), places: pl, origin: { lat: 25, lon: 121.5 } });
    const h = nearbyHint({ kind: 'results', result: r });
    expect(h.text).toContain('附近 2 個站位');
    expect(h.text).toContain('臺北市、新北市公車開放資料');
    expect(h.text).toContain('最近：信義敦化');
  });
  it('empty and distant results never claim absence or a jurisdiction, and offer search', () => {
    const none = nearbyHint({
      kind: 'results',
      result: { status: 'none', radiusM: 800, limit: 12, items: [], nearestM: null, nearestIndexedM: 900 },
    });
    expect(none.text).toContain('800 公尺內沒有目前資料來源收錄的站位');
    expect(none.text).not.toContain('不代表附近一定沒有站牌'); // the long caveat is gone (short lines only)
    expect(none.action?.id).toBe('search');
    const far = nearbyHint({
      kind: 'results',
      result: { status: 'outside', radiusM: 800, limit: 12, items: [], nearestM: null, nearestIndexedM: 90000 },
    });
    expect(far.text).toContain('離目前資料來源收錄的站位很遠');
    expect(far.text).not.toMatch(/行政區|服務範圍/);
  });
  it('denied / retry feedback: native denial offers Settings and says when retry changed nothing; web offers search', () => {
    const first = nearbyHint({ kind: 'error', reason: 'denied', repeat: 0, native: true });
    expect(first.action?.id).toBe('settings');
    expect(first.text).toContain('不會再次詢問');
    expect(first.text).not.toContain('沒有變化');
    expect(nearbyHint({ kind: 'error', reason: 'denied', repeat: 1, native: true }).text).toContain('仍然未允許定位');
    expect(nearbyHint({ kind: 'error', reason: 'denied' })).toMatchObject({ action: { id: 'search' } });
    expect(nearbyHint({ kind: 'error', reason: 'timeout', repeat: 2 }).text).toContain('再試一次仍然失敗');
    expect(nearbyHint({ kind: 'error', reason: 'unsupported' }).action?.id).toBe('search');
  });
  it('denied per platform and state: Android that can still ask says so with Try again; otherwise its own Settings line', () => {
    const android = (permission?: 'denied' | 'prompt', repeat = 0) =>
      nearbyHint(
        { kind: 'error', reason: 'denied', repeat, native: true, platform: 'android', ...(permission ? { permission } : {}) },
        'en',
      );
    expect(android('prompt')).toMatchObject({ text: 'Location not allowed.', action: { id: 'locate' } });
    expect(android('prompt', 1).text).toBe('Location still not allowed.');
    expect(nearbyHint({ kind: 'error', reason: 'denied', native: true, platform: 'android', permission: 'prompt' }).text).toBe(
      '未允許定位。',
    );
    // Denied, or a state never read: Android's own Settings line (no iOS wording), and Open Settings.
    expect(android('denied')).toMatchObject({ text: 'Allow location for this app in Settings.', action: { id: 'settings' } });
    expect(android()).toMatchObject({ text: 'Allow location for this app in Settings.', action: { id: 'settings' } });
    expect(android('denied').text).not.toContain('While Using the App');
    expect(nearbyHint({ kind: 'error', reason: 'denied', native: true, platform: 'android', permission: 'denied' }).text).toBe(
      '請在設定中允許此 App 使用定位。',
    );
    // iOS keeps its Settings wording whatever the state.
    const ios = nearbyHint({ kind: 'error', reason: 'denied', native: true, platform: 'ios', permission: 'prompt' }, 'en');
    expect(ios.action?.id).toBe('settings');
    expect(ios.text).toContain('While Using the App');
    // The web is unchanged.
    expect(nearbyHint({ kind: 'error', reason: 'denied', permission: 'prompt' }, 'en').action?.id).toBe('search');
  });
  it('only an approximate location allowed: what is off and the way to Settings, in the words of the get-off bell', () => {
    for (const platform of ['ios', 'android'] as const) {
      const view = { kind: 'error', reason: 'approximate', native: true, platform } as const;
      expect(nearbyHint(view, 'en')).toEqual({
        text: 'Precise Location is off. Turn it on in Settings.',
        action: { id: 'settings', label: 'Open Settings' },
      });
      expect(nearbyHint(view, 'zh-Hant')).toEqual({
        text: '「精確位置」已關閉，請到設定開啟。',
        action: { id: 'settings', label: '開啟設定' },
      });
    }
  });
  it('location services off: one short line; Android opens Settings, iOS says where the switch is, the web tries again', () => {
    expect(nearbyHint({ kind: 'error', reason: 'off', native: true, platform: 'android' })).toMatchObject({
      text: '定位服務已關閉。',
      action: { id: 'settings', label: '開啟設定' },
    });
    expect(nearbyHint({ kind: 'error', reason: 'off', repeat: 1, native: true, platform: 'android' }, 'en')).toMatchObject({
      text: 'Location is still off.',
      action: { id: 'settings', label: 'Open Settings' },
    });
    expect(nearbyHint({ kind: 'error', reason: 'off', repeat: 1 }).text).toBe('定位服務仍未開啟。');
    // iOS: the path in words, and no Settings button (it would open this app's page, where the switch is not).
    expect(nearbyHint({ kind: 'error', reason: 'off', native: true, platform: 'ios' }, 'en')).toMatchObject({
      text: 'Location Services is off. Turn it on in Settings → Privacy & Security → Location Services.',
      action: { id: 'locate' },
    });
    expect(nearbyHint({ kind: 'error', reason: 'off', repeat: 1, native: true, platform: 'ios' }).text).toBe(
      '定位服務仍未開啟。請到「設定」→「隱私權與安全性」→「定位服務」開啟。',
    );
    expect(nearbyHint({ kind: 'error', reason: 'off' }, 'en')).toMatchObject({ text: 'Location is off.', action: { id: 'locate' } });
  });
});

describe('nearby map helpers', () => {
  it('zooms to show the whole of an approximate fix, and never closer than for a precise one', () => {
    const acrossPx = (m: number) => (2 * m) / ((40_075_017 * Math.cos((25 * Math.PI) / 180)) / (512 * 2 ** areaZoom(m)));
    for (const m of [1000, 2000, 5000, 15_000]) {
      expect(acrossPx(m)).toBeGreaterThan(260);
      expect(acrossPx(m)).toBeLessThan(300);
    }
    expect(areaZoom(null)).toBe(areaZoom(2000));
    expect(areaZoom(20)).toBe(16);
  });
  it('nearestLocIn picks the closest boarding side of a place', () => {
    const a = L('tpe:LA', '同', 25, 121.5),
      b = L('tpe:LB', '同', 25.0004, 121.5);
    const p = place('place:tpe:LA', [a, b]);
    expect(nearestLocIn(p, { lat: 25.0005, lon: 121.5 })).toBe('tpe:LB');
    expect(nearestLocIn(p, { lat: 24.9999, lon: 121.5 })).toBe('tpe:LA');
    expect(nearestLocIn(p, null)).toBeNull();
    expect(nearestLocIn(p, { lat: NaN, lon: 1 })).toBeNull();
  });
  it('nearbyFrame centres on the nearest stops and clamps zoom to 16–17.5', () => {
    const vp = { w: 390, h: 800, top: 70, bottom: 0 };
    const tight = nearbyFrame({ lat: 25, lon: 121.5 }, [{ lat: 25.00005, lon: 121.50005, placeId: 'p1' }], vp);
    expect(tight.zoom).toBe(17.5);
    const wide = nearbyFrame(
      { lat: 25, lon: 121.5 },
      [
        { lat: 25.01, lon: 121.5, placeId: 'p1' },
        { lat: 25.012, lon: 121.51, placeId: 'p2' },
      ],
      vp,
    );
    expect(wide.zoom).toBe(16);
    expect(wide.center[1]).toBeCloseTo(25.011, 3); // origin is far from the nearest stop: not part of the frame
  });
  it('nearbyFrame frames distinct places, not the first six sides of one busy intersection', () => {
    const vp = { w: 390, h: 780, top: 70, bottom: 0 },
      origin = { lat: 25, lon: 121.5 };
    // eight nearest sides all belong to one intersection (~60 m from the origin); two more places lie ~300 m away on opposite sides
    const crowd = Array.from({ length: 8 }, (_, k) => ({ lat: 25.0005 + k * 0.00001, lon: 121.5 + k * 0.00001, placeId: 'busy' }));
    const others = [
      { lat: 25.003, lon: 121.5, placeId: 'north' },
      { lat: 24.9985, lon: 121.5, placeId: 'south' },
    ];
    const naive = nearbyFrame(origin, crowd, vp),
      spread = nearbyFrame(origin, [...crowd, ...others], vp);
    expect(spread.zoom).toBeLessThan(naive.zoom); // the alternatives widen the frame
    const lat0 = 25.0005 - 0.0006,
      latN = 25.003,
      latS = 24.9985; // the frame must cover the north and south alternatives vertically
    expect(spread.center[1]).toBeGreaterThan(latS);
    expect(spread.center[1]).toBeLessThan(latN);
    expect(lat0).toBeGreaterThan(latS);
    // a place's repeat sides never use up the max: 3 places requested from 8+2 items still reaches the last place
    expect(nearbyFrame(origin, [...crowd, ...others], vp, 3).zoom).toBe(spread.zoom);
  });
});

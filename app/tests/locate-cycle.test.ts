import { describe, expect, it } from 'vitest';
import type { Lang } from '../src/core/i18n';
import {
  afterGesture,
  fabLook,
  followsYou,
  locateTap,
  MAP3D_PITCH,
  MAP3D_SIGNAL_ZOOM,
  MAP3D_ZOOM,
  userCamera,
  type MapMode,
} from '../src/core/location/locate-cycle';

describe('locate cycle', () => {
  it.each<[MapMode, ReturnType<typeof locateTap>]>([
    ['free', { kind: 'nearby' }],
    ['centered', { kind: 'mode', mode: '3d', map3d: true, announce: ['3D 視角：地圖跟隨指南針', '3D view: the map follows your compass'] }],
    ['3d', { kind: 'mode', mode: 'centered', map3d: false, announce: ['已回到 2D 視角', 'Back to the 2D view'] }],
  ])('a tap in %s', (mode, want) => expect(locateTap(mode)).toEqual(want));

  it.each<MapMode>(['free', 'centered', '3d'])('a tap in %s on an open route does the route action, not the 2D/3D switch', mode => {
    expect(locateTap(mode, true)).toEqual({ kind: 'nearby' });
  });

  it.each<[MapMode, boolean, MapMode]>([
    ['free', true, 'free'],
    ['centered', true, 'free'],
    ['3d', true, 'free'],
    ['centered', false, 'centered'],
    ['3d', false, '3d'],
  ])('a gesture in %s (own %s) leaves %s', (mode, own, want) => expect(afterGesture(mode, own)).toBe(want));

  it('only 3D follows you', () => {
    expect(followsYou('3d')).toBe(true);
    expect(followsYou('centered')).toBe(false);
    expect(followsYou('free')).toBe(false);
  });

  it.each<[MapMode, Lang, ReturnType<typeof fabLook>]>([
    ['free', 'en', { centered: false, mode3d: false, icon: 'locate', label: 'Show nearby stops' }],
    ['centered', 'en', { centered: true, mode3d: false, icon: 'locate', label: 'Switch to the 3D view' }],
    ['3d', 'en', { centered: true, mode3d: true, icon: 'compass', label: 'Back to the 2D view' }],
    ['free', 'zh-Hant', { centered: false, mode3d: false, icon: 'locate', label: '顯示附近站牌' }],
    ['3d', 'zh-Hant', { centered: true, mode3d: true, icon: 'compass', label: '回到 2D 視角' }],
  ])('◎ in %s (%s)', (mode, lang, want) => expect(fabLook(mode, lang)).toEqual(want));

  it.each<[MapMode, Lang, 'off' | 'denied' | 'unsupported', string]>([
    ['free', 'en', 'off', 'Location off. Show nearby stops'],
    ['centered', 'zh-Hant', 'off', '定位未開啟，顯示附近站牌'],
    ['3d', 'en', 'off', 'Location off. Show nearby stops'],
    ['free', 'en', 'denied', 'Location not allowed. How to turn it on'],
    ['free', 'zh-Hant', 'denied', '定位未允許，查看開啟方式'],
    ['free', 'en', 'unsupported', 'Location unavailable on this device'],
  ])('◎ without location in %s (%s, %s): slashed in any mode, and the label says so', (mode, lang, a, label) =>
    expect(fabLook(mode, lang, a)).toEqual({ centered: false, mode3d: false, icon: 'locate-off', label }),
  );

  it('◎ after a refusal the OS would still ask about: the tap asks again, so the label does not promise instructions', () => {
    expect(fabLook('free', 'en', 'denied', true).label).toBe('Location not allowed. Ask for permission again');
    expect(fabLook('free', 'zh-Hant', 'denied', true).label).toBe('定位未允許，重新要求定位權限');
    expect(fabLook('free', 'en', 'ok', true).label).toBe('Show nearby stops');
  });

  it('a fix on its way looks like ◎, not like location off', () => {
    expect(fabLook('free', 'en', 'ok').icon).toBe('locate');
  });
});

describe('userCamera', () => {
  const current = { center: [121.5, 25.05] as [number, number], zoom: 15, pitch: 30, bearing: 40 },
    fix = { lat: 25.04, lon: 121.51 };
  it('2D keeps the zoom, flat and north up', () => {
    expect(userCamera({ fix, mode: 'centered', current, heading: 90, showBuses: true })).toEqual({
      center: [121.51, 25.04],
      zoom: 15,
      pitch: 0,
      bearing: 0,
    });
  });
  it('3D tilts, zooms in to at least its zoom and faces the heading', () => {
    expect(userCamera({ fix, mode: '3d', current, heading: 90, showBuses: false })).toEqual({
      center: [121.51, 25.04],
      zoom: MAP3D_ZOOM,
      pitch: MAP3D_PITCH,
      bearing: 90,
    });
    expect(userCamera({ fix, mode: '3d', current, heading: null, showBuses: true }).zoom).toBe(MAP3D_SIGNAL_ZOOM);
    expect(userCamera({ fix, mode: '3d', current: { ...current, zoom: 19 }, heading: null, showBuses: true })).toMatchObject({
      zoom: 19,
      bearing: 40,
    });
  });
});

// @vitest-environment happy-dom
// A long press on the map (app/pin-drop): when it drops a pin, what the pin is called, and what takes it away.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mapPointName, wirePinDrop } from '../src/app/pin-drop';
import type { Place } from '../src/core/types';

const place = (id: string, lat: number, lon: number) => ({ id, name: `站${id}`, nameEn: `Stop ${id}`, lat, lon }) as unknown as Place;
const near = place('1', 25.0335, 121.5487),
  nearer = place('2', 25.0341, 121.5487);

function setup() {
  document.body.innerHTML = '<div id="map"></div><div id="pin-card" hidden></div><div id="drop-pin" hidden></div>';
  type Press = (c: readonly [number, number], p: { x: number; y: number }, stop?: { placeId: string } | null) => void;
  let press!: Press, onNav!: (s: { nav: unknown }) => void;
  const router = { mounted: 'map', nav: { current: { kind: 'map' }, stack: [] }, state: { subscribe: (f: typeof onNav) => (onNav = f) } };
  const d = {
    lang: () => 'en' as const,
    announce: vi.fn(),
    routesTo: vi.fn(),
    startFrom: vi.fn(),
    router: router as never,
    longPress: { on: (f: Press) => (press = f) },
    freeMove: { on: () => {} },
    busy: vi.fn(() => false),
    placeOf: (id: string) => [near, nearer].find(p => p.id === id),
    mapPlaces: () => [near, nearer],
    dropping: vi.fn(),
    dropped: vi.fn(),
  };
  const card = wirePinDrop(d);
  return { d, router, card, press: (...a: Parameters<Press>) => press(...a), nav: (kind: string) => onNav({ nav: { current: { kind } } }) };
}

describe('mapPointName', () => {
  it('names the nearest stop within 300 m, in the rider’s language', () => {
    expect(mapPointName([near, nearer], 'en', 25.0343, 121.5487)).toEqual({ name: 'Near Stop 2', sub: 'Point on map' });
    expect(mapPointName([near, nearer], 'zh-Hant', 25.0334, 121.5487).name).toBe('站1附近');
  });
  it('is empty with no stop near', () => expect(mapPointName([near], 'en', 25.04, 121.5487)).toEqual({ name: '', sub: '' }));
});

describe('a long press', () => {
  beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })));

  it('drops a pin on the map, and plans to it', () => {
    const { d, card, press } = setup();
    press([121.5487, 25.0343], { x: 10, y: 20 });
    expect(card.open).toBe(true);
    expect(d.dropping).toHaveBeenCalledOnce();
    expect(d.dropped).toHaveBeenCalledOnce();
    document.querySelector<HTMLElement>('.pc-to')!.click();
    expect(d.routesTo).toHaveBeenCalledWith({ kind: 'pin', name: 'Near Stop 2', lat: 25.0343, lon: 121.5487 });
  });
  it('on a stop starts from that stop', () => {
    const { d, press } = setup();
    press([121.5, 25], { x: 0, y: 0 }, { placeId: '1' });
    document.querySelector<HTMLElement>('.pc-from')!.click();
    expect(d.startFrom).toHaveBeenCalledWith({ kind: 'stop', name: 'Stop 1', lat: near.lat, lon: near.lon, locationId: '1' });
  });
  it('does nothing on a route, or while riding or searching', () => {
    const { d, router, card, press } = setup();
    router.mounted = 'route';
    press([121.5, 25], { x: 0, y: 0 });
    router.mounted = 'stop';
    d.busy.mockReturnValue(true);
    press([121.5, 25], { x: 0, y: 0 });
    expect(card.open).toBe(false);
  });
  it('goes when the rider navigates', () => {
    const { card, press, nav } = setup();
    press([121.5, 25], { x: 0, y: 0 });
    nav('map');
    expect(card.open).toBe(true);
    nav('plan');
    expect(card.open).toBe(false);
  });
});

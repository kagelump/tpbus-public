// @vitest-environment happy-dom
// MapAdapter's gesture settings asked before its map is built (backends/gl-js/map-adapter.ts, step 3.6a): interactivity, the ride's
// gestures and the route view's tilt reach the driver once the map exists, instead of being dropped.
import { describe, expect, it } from 'vitest';
import { MapAdapter } from '../src/backends/gl-js/map-adapter';
import type { AppMap } from '../src/ui/map-api';
import { fakeMapLibre } from './fixtures/fake-maplibre';

const attach = (adapter: MapAdapter, map: AppMap) => (adapter as unknown as { attachDriver(m: AppMap): void }).attachDriver(map);

describe('MapAdapter: gesture settings before the map is built', () => {
  it('reach the driver when it is built', () => {
    const adapter = new MapAdapter();
    adapter.setRouteMode(true);
    adapter.setInteractive(false);
    adapter.setRideGestures(true);
    const fake = fakeMapLibre();
    attach(adapter, fake.map);
    expect(adapter.driver!.gestureState()).toMatchObject({ touchPitch: false, ride: true });
    expect(adapter.driver!.interactive).toBe(false);
    expect(Object.values(fake.handlers).every(h => !h.enabled)).toBe(true);
    adapter.setInteractive(true);
    expect(fake.handlers.scrollZoom.options).toEqual({ around: 'center' });
    expect([fake.handlers.dragRotate.enabled, fake.handlers.touchPitch.enabled]).toEqual([false, false]);
    adapter.driver!.dispose();
  });

  it('none asked: the driver starts with every gesture on', () => {
    const adapter = new MapAdapter();
    const fake = fakeMapLibre();
    attach(adapter, fake.map);
    expect(adapter.driver!.interactive).toBe(true);
    expect(Object.values(fake.handlers).every(h => h.enabled)).toBe(true);
    adapter.driver!.dispose();
  });
});

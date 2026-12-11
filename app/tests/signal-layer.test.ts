// @vitest-environment happy-dom
// The GL map's signal layer (backends/gl-js/signal-layer.ts) draws the scene's signal heads with the web map's look: its image keys from
// a head's look, the gate's zoom, kerb heads, countdowns it ticks itself (on the map or on the bus canvas), hits and the selection ring.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { headCountdown, headImageKeys } from '../src/backends/gl-js/signal-layer';
import type { SignalHead } from '../src/renderer-api';
import { fakeGlScene } from './fixtures/fake-gl-scene';
import { fakeMapLibre } from './fixtures/fake-maplibre';

const head = (over: Partial<SignalHead> = {}): SignalHead => ({
  id: 'd:A:90',
  coordinate: [121, 25],
  bearingDeg: 90,
  phases: [{ state: 'red', validUntilEpochMs: 10_000 }],
  arrowLamps: [
    { move: 'L', windows: [{ on: true, validUntilEpochMs: 10_000 }] },
    { move: 'S', windows: [{ on: false, validUntilEpochMs: 10_000 }] },
  ],
  emphasisMove: 'S',
  look: {
    ball: { state: 'red' },
    movements: [
      { move: 'L', state: 'green' },
      { move: 'S', state: 'red' },
      { move: 'R', state: 'amber', flashing: true },
    ],
    routeUse: true,
  },
  ...over,
});

describe('headImageKeys', () => {
  it("draws a head's look: one chevron per movement, its balls and arrow lamps, the route's movement ringed", () => {
    expect(headImageKeys(head())).toEqual({ chevron: 'dc-v-grf-mS', real: 'dh-v-Ao--r-mS' });
    const unknown = head({
      phases: [],
      emphasisMove: undefined,
      look: { ball: { state: 'unknown' }, movements: [{ move: 'S', state: 'unknown' }] },
    });
    expect(headImageKeys(unknown)).toEqual({ chevron: 'dc-v--u-', real: 'dh-v-Ao--u' });
  });

  it('draws a head without a look from its balls and lamps', () => {
    expect(headImageKeys(head({ look: undefined, emphasisMove: undefined }))).toEqual({ chevron: 'dc-v-gr-', real: 'dh-v-Ao--r' });
  });
});

describe('headCountdown', () => {
  it("counts whole seconds to the first window's end, in its colour, only where the head shows one", () => {
    expect(headCountdown(head(), 0)).toBeNull();
    expect(headCountdown(head({ showCountdown: true }), 1_500)).toEqual({ go: false, s: 9, atMs: 10_000 });
    expect(headCountdown(head({ showCountdown: true }), 12_000)!.s).toBe(1); // past its end, until the host sends the next
    expect(headCountdown(head({ showCountdown: true }), -300_000)).toBeNull(); // too long a wait shows none
  });
});

describe('SignalLayer', () => {
  afterEach(() => vi.useRealTimers());
  const live = (fake: ReturnType<typeof fakeMapLibre>) =>
    (fake.sources.get('sig-live')!.data as GeoJSON.FeatureCollection).features.map(f => f.properties);

  it('writes the heads from the gate’s zoom only, with their keys, route use and placement', () => {
    const fake = fakeMapLibre({ camera: { center: [121, 25], zoom: 15, pitch: 0, bearing: 0 } }),
      { scene } = fakeGlScene({}, fake);
    scene.signals.setHeads([head(), head({ id: 'd:B:0', placement: 'kerbPost', look: { ...head().look!, routeUse: undefined } })]);
    expect(live(fake)).toEqual([]); // below zoom 15.5: nothing written
    fake.map.jumpTo({ zoom: 17 });
    expect(live(fake)).toEqual([
      { id: 'd:A:90', k: 'h', icon: 'dc-v-grf-mS', icon2: 'dh-v-Ao--r-mS', ru: 1, kerb: 0, hd: 90 },
      { id: 'd:B:0', k: 'h', icon: 'dc-v-grf-mS', icon2: 'dh-v-Ao--r-mS', ru: -1, kerb: 1, hd: 90 },
    ]);
    expect(fake.map.getLayoutProperty('sig-live', 'visibility')).toBe('visible');
    scene.signals.setHeads([]);
    expect(live(fake)).toEqual([]);
    expect(fake.map.getLayoutProperty('sig-live', 'visibility')).toBe('none');
  });

  it('ticks the countdowns on the second, on the map or on the bus canvas', () => {
    vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const fake = fakeMapLibre({ camera: { center: [121, 25], zoom: 17, pitch: 0, bearing: 0 } }),
      { scene } = fakeGlScene({}, fake);
    const cd = () => (fake.sources.get('sig-cd')!.data as GeoJSON.FeatureCollection).features.map(f => f.properties!.cd);
    scene.signals.setHeads([head({ showCountdown: true, phases: [{ state: 'green', validUntilEpochMs: 3_500 }] })]);
    expect(cd()).toEqual(['cd-g-4']);
    vi.advanceTimersByTime(600);
    expect(cd()).toEqual(['cd-g-3']);
    const badges = vi.fn();
    scene.signals.onBadges = badges;
    scene.signals.setCountdownsOnCanvas(true);
    expect(cd()).toEqual([]);
    expect(scene.signals.canvasBadges).toEqual([{ lon: 121, lat: 25, key: 'cd-g-3', tall: true }]);
    vi.advanceTimersByTime(1000);
    expect(scene.signals.canvasBadges[0]!.key).toBe('cd-g-2');
    expect(badges).toHaveBeenCalled();
  });

  it('a tap names the head under it, and the open card’s head is ringed', () => {
    const fake = fakeMapLibre({ camera: { center: [121, 25], zoom: 17, pitch: 0, bearing: 0 } }),
      { scene } = fakeGlScene({}, fake);
    scene.signals.setHeads([head()]);
    fake.features.push({ layer: 'sig-live', coordinates: [121, 25], properties: { id: 'd:A:90', kerb: 0 } });
    const p = fake.map.project([121, 25]);
    expect(scene.signals.pick({ x: p.x, y: p.y - 4 })).toEqual({ id: 'd:A:90', lon: 121, lat: 25 });
    expect(scene.signals.pick({ x: p.x + 100, y: p.y })).toBeNull();
    scene.signals.select('d:A:90');
    expect((fake.sources.get('sig-sel')!.data as GeoJSON.FeatureCollection).features).toHaveLength(1);
    scene.signals.setHeads([]); // its head went: the ring goes
    expect((fake.sources.get('sig-sel')!.data as GeoJSON.FeatureCollection).features).toHaveLength(0);
    scene.signals.setHeads([head()]); // back while its card is still open: ringed again
    expect((fake.sources.get('sig-sel')!.data as GeoJSON.FeatureCollection).features).toHaveLength(1);
    scene.signals.select(null);
    expect((fake.sources.get('sig-sel')!.data as GeoJSON.FeatureCollection).features).toHaveLength(0);
  });
});

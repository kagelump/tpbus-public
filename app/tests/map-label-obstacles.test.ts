// @vitest-environment happy-dom
// What the stop names keep clear of on the GL JS map: the open MRT station's ring and exits (backends/gl-js/metro-layer.ts) and the tapped
// YouBike station's label (backends/gl-js/bike-layer.ts), which also takes the side of its badge that covers fewer stops.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bikeLabelBox } from '../src/backends/gl-js/bike-layer';
import type { BikeStation } from '../src/core/bike-stations';
import { parseMetroNetwork } from '../src/core/metro';
import { buildMetroStyle } from '../src/core/metro-style';
import { fakeGlScene } from './fixtures/fake-gl-scene';
import { fakeMapLibre } from './fixtures/fake-maplibre';

type Box = { x0: number; y0: number; x1: number; y1: number };
const holds = (b: Box, p: { x: number; y: number }, r: number) => b.x0 <= p.x - r && b.x1 >= p.x + r && b.y0 <= p.y - r && b.y1 >= p.y + r;
const at: [number, number] = [121.517, 25.046];
const setup = (zoom: number) => fakeGlScene({}, fakeMapLibre({ camera: { center: at, zoom, pitch: 0, bearing: 0 } }));
afterEach(() => vi.restoreAllMocks());

describe('the open MRT station', () => {
  const net = parseMetroNetwork(JSON.parse(readFileSync('public/geo/metro.json', 'utf8')))!;
  const style = buildMetroStyle(net, 'en', { regular: ['r'], bold: ['b'] });
  const exit: [number, number] = [121.518, 25.0465];
  const selected = { at, exits: [{ at: exit, label: 'M4' }] };

  it('keeps stop names off its ring and exits, and only while it is open', () => {
    const { fake, scene } = setup(16.8);
    scene.metro.setStyle(style);
    scene.metro.setState({ visible: true });
    const free = scene.metro.obstacleRects().length;
    scene.metro.setState({ visible: true, selected });
    const rects = scene.metro.obstacleRects();
    expect(rects).toHaveLength(free + 2);
    expect(rects.some(b => holds(b, fake.map.project(exit), 10))).toBe(true); // the disc and its edge at z16.8
    expect(rects.some(b => holds(b, fake.map.project(at), 16))).toBe(true); // the ring's outer edge
    scene.metro.setState({ visible: false });
    expect(scene.metro.obstacleRects()).toEqual([]);
  });

  it('names it once: its own name shows, kept clear of, and the free map leaves that name out until it closes', () => {
    const { fake, scene } = setup(16.8);
    vi.spyOn(fake.map.getCanvas(), 'getBoundingClientRect').mockReturnValue({ width: 375, height: 812 } as DOMRect);
    scene.metro.setStyle(style);
    scene.metro.setState({ visible: true });
    const before = fake.map.getFilter('metro-name-xfer');
    scene.metro.setState({ visible: true, selected: { ...selected, name: 'Taipei Main' } });
    expect(fake.map.getFilter('metro-name-xfer')).toEqual(['all', before, ['!=', ['get', 'name'], 'Taipei Main']]);
    const c = fake.map.project(at);
    expect(scene.metro.obstacleRects().some(b => b.y0 < c.y && b.y1 > c.y && b.x0 < c.x && b.x1 > c.x + 80)).toBe(true);
    scene.metro.setState({ visible: true });
    expect(fake.map.getFilter('metro-name-xfer')).toEqual(before);
    // the size the obstacle box is worked out with is the layer's own
    expect((style.layers.find(l => l.id === 'metro-sel-name')!.layout as Record<string, unknown>)['text-size']).toBe(14);
  });

  it('sees each interchange name where the style draws it: past its offset, with room for the halo and padding', () => {
    for (const zoom of [14.5, 15.9, 16.8, 18]) {
      const { fake, scene } = setup(zoom);
      vi.spyOn(fake.map.getCanvas(), 'getBoundingClientRect').mockReturnValue({ width: 375, height: 812 } as DOMRect);
      scene.metro.setStyle(style);
      scene.metro.setState({ visible: true });
      const layer = style.layers.find(l => l.id === 'metro-name-xfer')!.layout as Record<string, unknown[]>;
      const read = (k: string, z: number) => {
        const v = (layer[k] as unknown[]).slice(3) as number[];
        let out = v[1]!;
        for (let i = 0; i < v.length; i += 2) if (v[i]! <= z) out = v[i + 1]!;
        return out;
      };
      const main = style.marks.find(m => m.stations.includes('BL12'))!;
      const px = read('text-size', Math.floor(zoom)),
        em = [...main.nameEn].length * 0.6,
        c = fake.map.project([main.lon, main.lat]),
        end = c.x + (read('text-radial-offset', Math.floor(zoom)) + em) * px;
      expect(scene.metro.obstacleRects().some(b => b.y0 < c.y && b.y1 > c.y && b.x0 < c.x && Math.abs(b.x1 - end - 3) < 0.5)).toBe(true);
    }
  });

  it('counts its exits only from the zoom they are drawn at', () => {
    const { fake, scene } = setup(15.2);
    scene.metro.setStyle(style);
    scene.metro.setState({ visible: true });
    const free = scene.metro.obstacleRects().length;
    scene.metro.setState({ visible: true, selected });
    expect(scene.metro.obstacleRects()).toHaveLength(free + 1);
    expect(fake.map.getZoom()).toBe(15.2);
  });
});

describe('the tapped YouBike station’s label', () => {
  const station = { id: 'TPE1', lon: at[0], lat: at[1] } as BikeStation;
  const tapped = { visible: true, dim: true, selectedId: 'TPE1', label: 'Qiaodong Village\nYouBike 2.0 · 36 docks' };
  /** A stop marker `px` below the badge (above: negative). */
  const stopAt = (fake: ReturnType<typeof setup>['fake'], px: number) => {
    const p = fake.map.project(at),
      ll = fake.map.unproject([p.x, p.y + px]);
    fake.features.push({ layer: 'stop-dot', coordinates: [ll.lng, ll.lat], properties: { lid: `l${px}` } });
  };
  const anchor = (fake: ReturnType<typeof setup>['fake']) => fake.map.getLayoutProperty('bike-label', 'text-anchor');

  it('is an obstacle for the stop names, with a stop or route open too', () => {
    const { fake, scene } = setup(17);
    scene.bikes.setStations([station]);
    scene.bikes.setState({ visible: true, dim: true });
    expect(scene.bikes.obstacleRects()).toEqual([]);
    scene.bikes.setState(tapped);
    expect(anchor(fake)).toBe('top');
    expect(scene.bikes.obstacleRects()).toEqual([bikeLabelBox(fake.map.project(at), tapped.label, 17)]);
  });

  it('goes above the badge when that covers fewer stops, and stays there until another tap', () => {
    const { fake, scene } = setup(17);
    scene.bikes.setStations([station]);
    stopAt(fake, 26);
    scene.bikes.setState(tapped);
    expect(anchor(fake)).toBe('bottom');
    expect(scene.bikes.obstacleRects()).toEqual([bikeLabelBox(fake.map.project(at), tapped.label, 17, true)]);
    fake.features.length = 0;
    scene.bikes.setState({ ...tapped, label: 'Qiaodong Village\n7 bikes · 3 free docks' }); // a new count
    expect(anchor(fake)).toBe('bottom');
    scene.bikes.setState({ visible: true });
    scene.bikes.setState(tapped);
    expect(anchor(fake)).toBe('top');
  });

  it('stays under the badge with stops on both sides, or no room above', () => {
    const both = setup(17);
    both.scene.bikes.setStations([station]);
    stopAt(both.fake, 26);
    stopAt(both.fake, -26);
    both.scene.bikes.setState(tapped);
    expect(anchor(both.fake)).toBe('top');
    const top = setup(17);
    top.scene.bikes.setStations([station]);
    top.scene.setViewport({
      widthPt: 375,
      heightPt: 812,
      framingInsets: { top: top.fake.map.project(at).y - 20, right: 0, bottom: 0, left: 0 },
      inputExclusionRects: [],
    });
    stopAt(top.fake, 26);
    top.scene.bikes.setState(tapped);
    expect(anchor(top.fake)).toBe('top');
  });

  it('sizes the label by its widest line and its wrapped lines', () => {
    const one = bikeLabelBox({ x: 100, y: 100 }, '橋東里', 15),
      long = bikeLabelBox({ x: 100, y: 100 }, '橋'.repeat(30), 15);
    expect(one.x1 - one.x0).toBeCloseTo(3 * 13 + 4);
    expect(long.x1 - long.x0).toBeCloseTo(18 * 13 + 4); // wrapped at 18 em
    expect(long.y1 - long.y0).toBeGreaterThan(one.y1 - one.y0 + 13);
    expect(one.y0).toBeGreaterThan(100);
  });
});

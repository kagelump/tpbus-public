import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMetroNetwork } from '../src/core/metro';
import { METRO_MIN_NATIVE, metroLayerAllowed, metroLayerState } from '../src/core/metro-gate';
import {
  BASE_STATION_LAYER,
  BASE_TRANSIT_LAYERS,
  METRO_DIM_PREFIX,
  METRO_PREFIX,
  METRO_SOURCE,
  buildMetroStyle,
  injectMetroStyle,
  metroBeforeId,
  metroLayerVisible,
  metroShortName,
} from '../src/core/metro-style';
import { compileNativeBaseStyle } from '../src/renderers/native-renderer-client';
import { invalidSceneParts } from '../src/renderer-api/scene-validation';

const net = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url), 'utf8')))!;
const FONTS = { regular: ['Noto Sans Regular'], bold: ['Noto Sans Bold'] };

/** A base style shaped like OpenFreeMap Liberty's: background, roads, the transit rail lines, a label, and its station icons. */
const baseStyle = () => ({
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'x' } },
  layers: [
    { id: 'background', type: 'background' },
    { id: 'road_minor', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation' },
    ...BASE_TRANSIT_LAYERS.map(id => ({ id, type: 'line', source: 'openmaptiles', filter: ['==', ['get', 'class'], 'transit'] })),
    { id: 'road_major_rail', type: 'line', source: 'openmaptiles', filter: ['==', ['get', 'class'], 'rail'] },
    { id: 'poi_r20', type: 'symbol', source: 'openmaptiles', layout: { 'text-field': ['get', 'name'] } },
    {
      id: BASE_STATION_LAYER,
      type: 'symbol',
      source: 'openmaptiles',
      filter: ['match', ['get', 'class'], ['airport', 'rail'], true, false],
    },
  ] as { id: string; type?: string; source?: unknown; filter?: unknown }[],
});

describe('MRT map layer style (contract §21)', () => {
  const ms = buildMetroStyle(net, 'zh-Hant', FONTS);
  const ids = ms.layers.map(l => l.id as string);

  it('has the free-map set and the faint set, every layer on the one source, the faint set off to start', () => {
    expect(ids).toEqual([
      'metro-edge',
      'metro-line',
      'metro-link',
      'metro-station',
      'metro-xfer',
      'metro-name-xfer',
      'metro-name-end',
      'metro-name',
      'metro-dim-edge',
      'metro-dim-line',
      'metro-dim-station',
      'metro-dim-xfer',
      'metro-dim-name-xfer',
    ]);
    for (const l of ms.layers) {
      expect(l.source).toBe(METRO_SOURCE);
      expect((l.id as string).startsWith(METRO_PREFIX)).toBe(true);
      expect((l.layout as { visibility?: string } | undefined)?.visibility === 'none').toBe((l.id as string).startsWith(METRO_DIM_PREFIX));
    }
    // no images and no global state: nothing the native map would need code for
    expect(JSON.stringify(ms.layers)).not.toMatch(/icon-image|global-state/);
  });

  it('picks one set by the scene part', () => {
    expect(metroLayerVisible('metro-line', { visible: true })).toBe(true);
    expect(metroLayerVisible('metro-dim-line', { visible: true })).toBe(false);
    expect(metroLayerVisible('metro-line', { visible: true, dim: true })).toBe(false);
    expect(metroLayerVisible('metro-dim-line', { visible: true, dim: true })).toBe(true);
    expect(metroLayerVisible('metro-line', { visible: false })).toBe(false);
    expect(metroLayerVisible('metro-line', undefined)).toBe(false);
  });

  it('draws every line in its official colour, with an edge under the pale ones', () => {
    const lines = ms.source.data.features.filter(f => f.properties!.k === 'line');
    expect(new Set(lines.map(f => f.properties!.line))).toEqual(new Set(['A', 'BL', 'BR', 'G', 'K', 'LB', 'O', 'R', 'V', 'Y']));
    const r = lines.find(f => f.properties!.line === 'R')!.properties!;
    expect(r.colour).toBe('#D90023');
    expect(r.edge).toBeUndefined();
    expect(lines.find(f => f.properties!.line === 'Y')!.properties!.edge).toBe('#c9a700');
  });

  it('merges an interchange into one disc, keeps out-of-station ones apart with a link, and labels a shared name once', () => {
    const at = (id: string) => ms.marks.find(m => m.stations.includes(id))!;
    expect(at('BL12').stations).toEqual(['BL12', 'R10']);
    expect(at('BL12').kind).toBe('xfer');
    expect(at('BL12').name).toBe('台北車站'); // 車站 kept
    expect(at('A1')).not.toBe(at('BL12')); // the Airport MRT's 台北車站 is a walk away
    expect(at('A1').named).toBe(false); // ...and not labelled a second time
    expect(at('A2').name).toBe('三重'); // the Airport MRT's 站 dropped
    expect(at('BL07')).not.toBe(at('Y16')); // 板橋: an out-of-station change
    expect(at('G14').stations).toEqual(['G14', 'R11']);
    expect(at('G14').rank).toBe(0);
    expect(at('BL23').rank).toBe(0); // 南港展覽館: interchange beats terminus
    expect(at('R28').rank).toBe(1); // 淡水: a terminus
    expect(at('R12').rank).toBe(2);
    const links = ms.source.data.features.filter(f => f.properties!.k === 'link');
    expect(links.length).toBeGreaterThanOrEqual(3); // 台北車站–A1, 板橋, 新埔–新埔民生 at least
    expect(ms.marks.length).toBeLessThan(net.stations.length);
  });

  it('names in English on an English UI, without "Station"', () => {
    const en = buildMetroStyle(net, 'en', FONTS);
    const names = en.source.data.features.map(f => f.properties!.name).filter(Boolean);
    expect(names).toContain('Zhongshan');
    expect(names).toContain('Sanchong');
    expect(metroShortName('Sanchong Station')).toBe('Sanchong');
    expect(metroShortName('三重站')).toBe('三重');
    expect(metroShortName('台北車站')).toBe('台北車站');
  });

  it('goes into a base style below its first label, and hides only its subway drawing in Greater Taipei', () => {
    const s = baseStyle();
    injectMetroStyle(s as never, ms);
    const order = s.layers.map(l => l.id);
    expect(order.indexOf('metro-line')).toBeGreaterThan(order.indexOf('road_major_rail'));
    expect(order.indexOf('metro-dim-name-xfer')).toBeLessThan(order.indexOf('poi_r20'));
    expect((s.sources as Record<string, unknown>)[METRO_SOURCE]).toBe(ms.source);
    for (const id of BASE_TRANSIT_LAYERS) {
      const f = s.layers.find(l => l.id === id)!.filter as unknown[];
      expect(f[0]).toBe('all');
      expect(JSON.stringify(f[2])).toContain('within');
    }
    expect(s.layers.find(l => l.id === 'road_major_rail')!.filter).toEqual(['==', ['get', 'class'], 'rail']); // 台鐵, 高鐵 stay
    expect(JSON.stringify(s.layers.find(l => l.id === BASE_STATION_LAYER)!.filter)).toContain('MultiPolygon');
  });

  it('goes below any layer that is not the base map', () => {
    expect(
      metroBeforeId([
        { id: 'background', type: 'background' },
        { id: 'road', type: 'line', source: 'openmaptiles' },
        { id: 'route-line', type: 'line', source: 'route' },
        { id: 'label', type: 'symbol', source: 'openmaptiles' },
      ]),
    ).toBe('route-line');
  });

  it('comes in the native base style only through the injector', () => {
    const host = { index: 'https://tiles.example/planet', glyphs: 'https://tiles.example/fonts/{fontstack}/{range}.pbf' } as never;
    const without = JSON.parse(compileNativeBaseStyle(baseStyle() as never, 'sage', undefined, undefined, host));
    expect(without.layers.some((l: { id: string }) => l.id.startsWith('metro-'))).toBe(false);
    const withIt = JSON.parse(
      compileNativeBaseStyle(baseStyle() as never, 'sage', undefined, undefined, host, doc => injectMetroStyle(doc as never, ms)),
    );
    expect(withIt.layers.filter((l: { id: string }) => l.id.startsWith('metro-')).length).toBe(ms.layers.length);
    expect(withIt.sources[METRO_SOURCE].data.features.length).toBe(ms.source.data.features.length);
  });
});

describe('where the MRT layer shows', () => {
  it('always on the web; in the apps from the store build that ships it', () => {
    expect(metroLayerAllowed(false, null)).toBe(true);
    expect(metroLayerAllowed(true, null)).toBe(false);
    expect(metroLayerAllowed(true, '1.2.4')).toBe(false);
    expect(metroLayerAllowed(true, METRO_MIN_NATIVE)).toBe(true);
    expect(metroLayerAllowed(true, '1.3.0')).toBe(true);
    expect(metroLayerAllowed(true, 'dev')).toBe(false);
  });

  it('is hidden when switched off or on a ride, faint with a stop or route open', () => {
    expect(metroLayerState(true, 'normal')).toEqual({ visible: true });
    expect(metroLayerState(true, 'dim')).toEqual({ visible: true, dim: true });
    expect(metroLayerState(true, 'hidden')).toEqual({ visible: false });
    expect(metroLayerState(false, 'normal')).toEqual({ visible: false });
  });

  it('a malformed scene part is refused', () => {
    expect(invalidSceneParts({ metro: { visible: true } })).toBe(false);
    expect(invalidSceneParts({ metro: { visible: 'yes' } as never })).toBe(true);
    expect(invalidSceneParts({ metro: { visible: true, dim: 1 } as never })).toBe(true);
  });
});

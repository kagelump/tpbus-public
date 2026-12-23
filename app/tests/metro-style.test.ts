import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMetroNetwork } from '../src/core/metro';
import { METRO_MIN_NATIVE, metroLayerAllowed, metroLayerState } from '../src/core/metro-gate';
import {
  BASE_TRANSIT_LAYERS,
  METRO_BASE_PREFIX,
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
import { METRO_STYLE_KEY, nativeMetroInjector, provideNativeMetro } from '../src/renderers/native-metro';
import { METRO_SEL_PREFIX, METRO_SEL_SOURCE } from '../src/core/metro-inject';
import { metroSelectionFeatures } from '../src/core/metro-selection';

const net = parseMetroNetwork(JSON.parse(readFileSync(new URL('../public/geo/metro.json', import.meta.url), 'utf8')))!;
const FONTS = { regular: ['Noto Sans Regular'], bold: ['Noto Sans Bold'] };

/**
 * A base style in OpenFreeMap Liberty's real layer order (fetched 2026-12-15, trimmed to one layer per group): the relief raster after
 * the background, fills, the tunnel / road / bridge rail layers, flat and 3D buildings, then the labels and points of interest.
 */
const baseStyle = () => {
  const L = (id: string, type: string, sourceLayer?: string, filter?: unknown) => ({
    id,
    type,
    ...(type === 'background' ? {} : { source: type === 'raster' ? 'ne2_shaded' : 'openmaptiles' }),
    ...(sourceLayer ? { 'source-layer': sourceLayer } : {}),
    ...(filter ? { filter } : {}),
    // labels have text; the one-way arrows are icons only
    ...(type === 'symbol' && !id.includes('arrow') ? { layout: { 'text-field': ['get', 'name'] } } : {}),
  });
  const cls = (c: string) => ['==', ['get', 'class'], c];
  const rails = (prefix: string) => [
    L(`${prefix}_major_rail`, 'line', 'transportation', cls('rail')),
    L(`${prefix}_major_rail_hatching`, 'line', 'transportation', cls('rail')),
    L(`${prefix}_transit_rail`, 'line', 'transportation', cls('transit')),
    L(`${prefix}_transit_rail_hatching`, 'line', 'transportation', cls('transit')),
  ];
  return {
    version: 8,
    sources: { openmaptiles: { type: 'vector', url: 'x' }, ne2_shaded: { type: 'raster', url: 'y' } },
    layers: [
      L('background', 'background'),
      L('natural_earth', 'raster'),
      L('park', 'fill', 'park'),
      L('water', 'fill', 'water'),
      L('tunnel_minor', 'line', 'transportation'),
      ...rails('tunnel'),
      L('road_minor', 'line', 'transportation'),
      ...rails('road'),
      L('road_one_way_arrow', 'symbol', 'transportation'),
      L('bridge_street', 'line', 'transportation'),
      ...rails('bridge'),
      L('building', 'fill', 'building'),
      L('building-3d', 'fill-extrusion', 'building'),
      L('boundary_3', 'line', 'boundary'),
      L('waterway_line_label', 'symbol', 'waterway'),
      L('poi_r20', 'symbol', 'poi', ['>=', ['get', 'rank'], 20]),
      L('poi_r7', 'symbol', 'poi', ['>=', ['get', 'rank'], 7]),
      L('poi_r1', 'symbol', 'poi', ['>=', ['get', 'rank'], 1]),
      L('poi_transit', 'symbol', 'poi', ['match', ['get', 'class'], ['airport', 'bus', 'rail'], true, false]),
      L('highway-name-major', 'symbol', 'transportation_name'),
      L('label_city', 'symbol', 'place'),
    ] as { id: string; type?: string; source?: unknown; filter?: unknown; layout?: unknown }[],
  };
};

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
      'metro-over-line',
      'metro-over-station',
      'metro-over-xfer',
      'metro-name',
      'metro-name-end',
      'metro-name-xfer',
      'metro-dim-edge',
      'metro-dim-line',
      'metro-dim-station',
      'metro-dim-xfer',
      'metro-dim-name-xfer',
      'metro-sel-ring',
      'metro-sel-exit',
      'metro-sel-name',
      'metro-sel-exit-label',
    ]);
    for (const l of ms.layers) {
      // the open station's ring and exits have their own small source (step 3), written as a station's card opens
      expect(l.source).toBe((l.id as string).startsWith(METRO_SEL_PREFIX) ? METRO_SEL_SOURCE : METRO_SOURCE);
      expect((l.id as string).startsWith(METRO_PREFIX)).toBe(true);
      expect((l.layout as { visibility?: string } | undefined)?.visibility === 'none').toBe((l.id as string).startsWith(METRO_DIM_PREFIX));
    }
    // no images and no global state: nothing the native map would need code for
    expect(JSON.stringify(ms.layers)).not.toMatch(/icon-image|global-state/);
  });

  it('draws the names by the ranks the iOS renderer filters by (WireMetroLayerState.freeNameRanks)', () => {
    const swift = readFileSync(new URL('../native/BusOverlay/Sources/BusOverlay/WireProtocol.swift', import.meta.url), 'utf8');
    const ranks = JSON.parse(`{${/freeNameRanks = \[(.*?)\]/.exec(swift)![1]}}`) as Record<string, number>;
    const names = ids.filter(id => /^metro-name/.test(id));
    expect(Object.keys(ranks).sort()).toEqual([...names].sort());
    for (const id of names)
      expect(ms.layers.find(l => l.id === id)!.filter).toEqual(['all', ['has', 'name'], ['==', ['get', 'rank'], ranks[id]]]);
  });

  it('picks one set by the scene part', () => {
    expect(metroLayerVisible('metro-line', { visible: true })).toBe(true);
    expect(metroLayerVisible('metro-dim-line', { visible: true })).toBe(false);
    expect(metroLayerVisible('metro-line', { visible: true, dim: true })).toBe(false);
    expect(metroLayerVisible('metro-dim-line', { visible: true, dim: true })).toBe(true);
    expect(metroLayerVisible('metro-line', { visible: false })).toBe(false);
    expect(metroLayerVisible('metro-line', undefined)).toBe(false);
    // the base map's own subway: only while ours is hidden
    expect(metroLayerVisible(`${METRO_BASE_PREFIX}road_transit_rail`, { visible: true })).toBe(false);
    expect(metroLayerVisible(`${METRO_BASE_PREFIX}road_transit_rail`, { visible: true, dim: true })).toBe(false);
    expect(metroLayerVisible(`${METRO_BASE_PREFIX}road_transit_rail`, { visible: false })).toBe(true);
    expect(metroLayerVisible(`${METRO_BASE_PREFIX}poi_r1`, undefined)).toBe(true);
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

  it('goes in above the roads, rail, bridges and flat buildings, under the 3D buildings and the labels (not after the relief raster)', () => {
    const s = baseStyle();
    injectMetroStyle(s as never, ms);
    const order = s.layers.map(l => l.id);
    const at = (id: string) => order.indexOf(id);
    expect(at('metro-edge')).toBeGreaterThan(at('bridge_transit_rail_hatching'));
    expect(at('metro-edge')).toBeGreaterThan(at('building'));
    expect(at('metro-edge')).toBeGreaterThan(at('road_one_way_arrow'));
    expect(at('metro-dim-name-xfer')).toBeLessThan(at('building-3d'));
    // the faint copy of the lines just over the 3D buildings (a line runs on under a block), under every label
    expect(at('metro-over-line')).toBe(at('building-3d') + 1);
    expect(at('metro-over-station')).toBe(at('metro-over-line') + 1); // the discs whole over the faint line
    expect(at('metro-over-xfer')).toBe(at('metro-over-line') + 2);
    expect(at('metro-over-line')).toBeLessThan(at('waterway_line_label'));
    expect(metroLayerVisible('metro-over-line', { visible: true })).toBe(true);
    expect(metroLayerVisible('metro-over-line', { visible: true, dim: true })).toBe(false);
    expect(at('metro-edge')).toBeGreaterThan(at('natural_earth'));
    expect((s.sources as Record<string, unknown>)[METRO_SOURCE]).toBe(ms.source);
  });

  it("moves only the base map's subway drawing in Greater Taipei to stand-ins that show while ours is hidden", () => {
    const s = baseStyle();
    injectMetroStyle(s as never, ms);
    const order = s.layers.map(l => l.id);
    const layer = (id: string) => s.layers.find(l => l.id === id)!;
    for (const id of [...BASE_TRANSIT_LAYERS, 'poi_r20', 'poi_r7', 'poi_r1', 'poi_transit']) {
      const own = layer(id).filter as unknown[];
      expect(own[0]).toBe('all');
      expect(own[2]).toEqual(['!', expect.anything()]);
      // its stand-in: right after it, the same layer drawing only what the base layer no longer does, hidden to start
      const copy = layer(METRO_BASE_PREFIX + id);
      expect(order.indexOf(copy.id)).toBe(order.indexOf(id) + 1);
      expect(copy.filter).toEqual(['all', own[1], (own[2] as unknown[])[1]]);
      expect((copy.layout as { visibility?: string }).visibility).toBe('none');
      expect(JSON.stringify(copy.filter)).toContain('within');
    }
    // the poi term picks subway stations and entrances, not 台鐵 / 高鐵 stations (OpenMapTiles subclass `station`)
    const poiTerm = JSON.stringify(layer(METRO_BASE_PREFIX + 'poi_r1').filter);
    expect(poiTerm).toContain('"subway"');
    expect(poiTerm).toContain('"subway_entrance"');
    expect(poiTerm).not.toContain('"station"');
    // mainline rail untouched
    for (const id of ['tunnel_major_rail', 'road_major_rail', 'bridge_major_rail']) {
      expect(layer(id).filter).toEqual(['==', ['get', 'class'], 'rail']);
      expect(order).not.toContain(METRO_BASE_PREFIX + id);
    }
  });

  it("goes below the 3D buildings, the first base label, or a layer of the app's own, whichever comes first; never by a raster", () => {
    const base = (id: string, type: string) => ({
      id,
      type,
      source: 'openmaptiles',
      ...(type === 'symbol' && !id.includes('arrow') ? { layout: { 'text-field': '{name}' } } : {}),
    });
    expect(
      metroBeforeId([
        { id: 'background', type: 'background' },
        { id: 'natural_earth', type: 'raster', source: 'ne2_shaded' },
        base('road', 'line'),
        { id: 'route-line', type: 'line', source: 'route' },
        base('label', 'symbol'),
      ]),
    ).toBe('route-line');
    expect(
      metroBeforeId([{ id: 'natural_earth', type: 'raster', source: 'ne2_shaded' }, base('road', 'line'), base('label', 'symbol')]),
    ).toBe('label');
    expect(metroBeforeId([base('road', 'line'), base('building-3d', 'fill-extrusion'), base('label', 'symbol')])).toBe('building-3d');
    // the one-way arrows on the roads (no text) come before the bridges: going below them put the lines under every bridge
    expect(
      metroBeforeId([base('road', 'line'), base('road_one_way_arrow', 'symbol'), base('bridge', 'line'), base('label', 'symbol')]),
    ).toBe('label');
  });

  it('comes in the native base style only through the injector', () => {
    const host = { index: 'https://tiles.example/planet', glyphs: 'https://tiles.example/fonts/{fontstack}/{range}.pbf' } as never;
    const without = JSON.parse(compileNativeBaseStyle(baseStyle() as never, 'sage', undefined, undefined, host));
    expect(without.layers.some((l: { id: string }) => l.id.startsWith('metro-'))).toBe(false);
    const withIt = JSON.parse(
      compileNativeBaseStyle(baseStyle() as never, 'sage', undefined, undefined, host, doc => injectMetroStyle(doc as never, ms)),
    );
    expect(withIt.layers.filter((l: { id: string }) => l.id.startsWith('metro-') && !l.id.startsWith(METRO_BASE_PREFIX)).length).toBe(
      ms.layers.length,
    );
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

describe("the native map's MRT style between starts", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      m,
    };
  };
  const frag = { source: ms0().source, layers: ms0().layers, hide: ms0().hide };
  function ms0() {
    return buildMetroStyle(net, 'zh-Hant', FONTS);
  }

  it('builds once, keeps it, and injects the kept one at the next start without building', async () => {
    const store = memory();
    let builds = 0;
    store.setItem('tpbus.metroStyle.v3', '{}'); // an earlier bundle's
    const src = {
      version: '1.2.5',
      wanted: () => ({ on: true, lang: 'zh-Hant' }),
      build: async () => (builds++, frag),
      store,
    };
    provideNativeMetro(src);
    expect(await nativeMetroInjector()).not.toBeNull();
    expect(builds).toBe(1);
    expect([...store.m.keys()]).toEqual([METRO_STYLE_KEY]); // the earlier one is dropped
    const inject = await nativeMetroInjector();
    expect(builds).toBe(1);
    const doc = baseStyle();
    inject!(doc as never);
    expect(doc.layers.some(l => l.id === 'metro-line')).toBe(true);
    // another bundle or language: built again
    provideNativeMetro({ ...src, version: '1.2.6' });
    await nativeMetroInjector();
    expect(builds).toBe(2);
    provideNativeMetro(null);
  });

  it('switched off: the kept fragment goes in hidden (so switching on later shows it), and nothing kept is built without waiting', async () => {
    const store = memory();
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    provideNativeMetro({ version: '1', wanted: () => ({ on: false, lang: 'en' }), build: () => gate.then(() => frag), store });
    expect(await nativeMetroInjector()).toBeNull(); // did not wait for the build
    release();
    await gate;
    await new Promise(r => setTimeout(r, 0));
    expect(store.m.has(METRO_STYLE_KEY)).toBe(true); // kept for the next start
    const inject = await nativeMetroInjector();
    expect(inject).not.toBeNull();
    const doc = baseStyle();
    inject!(doc as never);
    const vis = (id: string) => (doc.layers.find(l => l.id === id)?.layout as { visibility?: string } | undefined)?.visibility;
    expect(vis('metro-line')).toBe('none');
    expect(vis('metro-dim-line')).toBe('none');
    expect(doc.layers.filter(l => l.id.startsWith(METRO_BASE_PREFIX)).every(l => vis(l.id) === 'visible')).toBe(true);
    // switched on: the fragment's own visibility (the free map's set shown, the base stand-ins hidden)
    provideNativeMetro({ version: '1', wanted: () => ({ on: true, lang: 'en' }), build: async () => frag, store });
    const on = baseStyle();
    (await nativeMetroInjector())!(on as never);
    expect((on.layers.find(l => l.id === 'metro-line')?.layout as { visibility?: string } | undefined)?.visibility).not.toBe('none');
    expect(
      on.layers.filter(l => l.id.startsWith(METRO_BASE_PREFIX)).every(l => (l.layout as { visibility?: string }).visibility === 'none'),
    ).toBe(true);
    // switched off again before the next compile (a theme change, a resume): the kept fragment goes in hidden again
    provideNativeMetro({ version: '1', wanted: () => ({ on: false, lang: 'en' }), build: async () => frag, store });
    const again = baseStyle();
    (await nativeMetroInjector())!(again as never);
    expect((again.layers.find(l => l.id === 'metro-line')?.layout as { visibility?: string } | undefined)?.visibility).toBe('none');
    // switched on with nothing kept: the map does not wait past the budget for a first build
    provideNativeMetro({ version: '1', wanted: () => ({ on: true, lang: 'en' }), build: () => new Promise(() => {}), store: memory() });
    expect(await nativeMetroInjector(5)).toBeNull();
    provideNativeMetro(null);
  });
  it('draws the open station from `metro.selected`: a ring and its exits on their own source, shown whenever the layer is', () => {
    const fc = metroSelectionFeatures({
      at: [121.517, 25.046],
      exits: [
        { at: [121.518, 25.047], label: 'M3', near: true },
        { at: [121.516, 25.045], label: '2' },
      ],
    });
    expect(fc.features.map(f => [f.properties!.k, f.properties!.label ?? null, f.properties!.near ?? false])).toEqual([
      ['ring', null, false],
      ['exit', 'M3', true],
      ['exit', '2', false],
    ]);
    expect(metroLayerVisible('metro-sel-ring', { visible: true, dim: true })).toBe(true);
    expect(metroLayerVisible('metro-sel-exit', { visible: false })).toBe(false);
    expect(metroLayerState(true, 'normal', { at: [121.5, 25], exits: [] }).selected).toBeDefined();
    expect(metroLayerState(true, 'dim', { at: [121.5, 25], exits: [] }).selected).toBeUndefined();
    expect(invalidSceneParts({ metro: { visible: true, selected: { at: [121.5, 25], exits: [{ at: [121.5, 25], label: '1' }] } } })).toBe(
      false,
    );
    expect(invalidSceneParts({ metro: { visible: true, selected: { at: [999, 25], exits: [] } } } as never)).toBe(true);
  });
});

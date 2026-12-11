// The production-scale interaction drive the renderer bridge gates share (tests/renderer-scale.test.ts, tests/renderer-budget.test.ts):
// a city driven through RendererMapHost → ScenePresenter → NativeRendererClient as bootstrap.ts drives a native renderer, each interaction
// measured by BridgeMeter on the real transport messages. `report` prints the measurements (`npm run perf:bridge`).
import { expect, vi } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type RendererEvent, type SignalHead, type VehicleTrack } from '../../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../../src/renderers/native-renderer-client';
import { rendererHost, type HostKind } from './renderer-hosts';
import { BridgeMeter, type InteractionMeasure } from '../../src/renderers/bridge-meter';
import type { ScaleCity, ScaleRoute } from '../fixtures/scale/production-city';
import type { Place } from '../../src/core/types';

export const KIB = 1024;
const start = { center: [121.55, 25.03] as [number, number], zoom: 15, pitch: 0, bearing: 0 };

export function mockBridge(caps: { stopCatalog: boolean; routeShapes: boolean }): {
  bridge: NativeRendererBridge;
  emit: (e: RendererEvent) => void;
} {
  const handlers = new Set<(e: RendererEvent) => void>();
  const bridge: NativeRendererBridge = {
    initialize: async opts => {
      const { generation } = JSON.parse(opts.payload) as { generation: number };
      for (const h of handlers) h({ kind: 'status', status: { phase: 'ready', basemap: 'usable', generation } });
      return {
        protocolVersion: RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
        stopCatalog: caps.stopCatalog,
        routeShapes: caps.routeShapes,
        compactMotion: caps.stopCatalog,
      };
    },
    suspend: async () => {},
    resume: async () => {},
    dispose: async () => {},
    applyStyleConfig: async opts => ({ accepted: true, clamped: false, effectiveJson: opts.payload }),
    getDiagnostics: async () => {
      throw new Error('not used');
    },
    resetDiagnostics: async () => {},
    postDirect: () => {},
    subscribeDirect: fn => {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
  };
  return { bridge, emit: e => [...handlers].forEach(h => h(e)) };
}

/** Browser globals RendererMapHost reads (as tests/native-map-host.test.ts sets them). */
export function stubBrowser(): () => void {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = ['document', 'window', 'matchMedia'].map(k => [k, g[k]] as const);
  const mapEl = {
    id: 'map',
    clientWidth: 390,
    clientHeight: 844,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 }),
  };
  g.document = {
    hidden: false,
    documentElement: { classList: { add: () => {}, remove: () => {} } },
    body: mapEl,
    getElementById: (id: string) => (id === 'map' ? mapEl : null),
    querySelectorAll: () => [],
  };
  g.window = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.matchMedia = () => ({ matches: false });
  return () => saved.forEach(([k, v]) => (g[k] = v));
}

/** A place with two or more sides that routes serve, the n-th such place in the city's order. */
export function servedPlace(city: ScaleCity, n: number): Place {
  const served = new Set(city.routes.flatMap(r => r.stops.map(l => l.id)));
  const ps = city.places.filter(p => p.locations.length >= 2 && p.locations.every(l => served.has(l.id)));
  return ps[(n * 37) % ps.length]!;
}

export interface Run {
  mode: string;
  sides: number;
  m: Record<string, InteractionMeasure>;
}

/** The interactions, in the order a person might do them, on one host. */
export async function drive(
  city: ScaleCity,
  caps: { stopCatalog: boolean; routeShapes: boolean },
  kind: HostKind = 'native',
): Promise<Run> {
  const meter = new BridgeMeter();
  const mocks: ReturnType<typeof mockBridge>[] = [];
  const client = () => {
    const mock = mockBridge(caps);
    mocks.push(mock);
    return new NativeRendererClient(meter.wrap(mock.bridge), { loadBaseStyleJson: async () => undefined, trace: meter.trace });
  };
  const host = rendererHost(kind, start, client);
  const counters = () => ({ ...host.perfCounters });
  const m: Record<string, InteractionMeasure> = {};
  const step = async (label: string, action: () => void | Promise<void>) => {
    m[label] = await meter.measure(label, action, counters);
  };
  const open = (p: Place, sel = 0) => {
    host.setLocations(p.locations, p.locations[sel]!.id, city.sideLabels(p));
    host.setLanes(city.lanes(p));
    host.setRoute(null);
    host.setIslands(city.islands(p));
    host.setCrossings(city.crossings(p));
  };
  const close = () => {
    host.setLocations([], null);
    host.setLanes(new Map());
    host.setIslands([]);
    host.setCrossings([]);
  };

  await step('launch', async () => {
    await host.init('map', [], start, city.weight);
    host.setLanguage('zh-Hant');
    host.setPlaces(city.places, city.weight);
  });
  const a = servedPlace(city, 0);
  await step('stop open (cold)', () => open(a));
  await step('stop open again (no-op)', () => open(a));
  await step('side switch', () => {
    host.setLocations(a.locations, a.locations[1]!.id, city.sideLabels(a));
    host.setLanes(city.lanes(a));
    host.setIslands(city.islands(a));
  });
  await step('stop close', close);
  await step('stop open (warm)', () => open(a));
  for (let i = 1; i <= 5; i++) await step(`switch to place ${i}`, () => open(servedPlace(city, i)));
  const last = servedPlace(city, 5);
  const route: ScaleRoute = city.routes.find(r => r.stops.some(l => l.id === last.locations[0]!.id))!;
  const occ = route.stops.findIndex(l => l.id === last.locations[0]!.id);
  await step('route open', () => {
    host.setRouteMode(true);
    host.setRoute(city.routeInput(route, occ));
  });
  await step('route close', () => {
    host.setRoute(null);
    host.setRouteMode(false);
  });
  await step('stop close (after route)', close);

  // A ride on the longest route (the ride-ahead resend of §19's baseline): the route lines hide, then the ride-ahead line is redrawn
  // every `aheadStepM` of progress. Each redraw resends the route's stops and callouts unchanged. Ends with the route closed, as before.
  const longest = city.routes.reduce((a, b) => (b.stops.length > a.stops.length ? b : a));
  const rideLine = (from: number) => longest.points.slice(from, from + 12).map(p => [p[0], p[1]] as const);
  await step('ride route open (longest)', () => {
    host.setRouteMode(true);
    host.setRoute(city.routeInput(longest, 0));
  });
  await step('ride start', () => {
    host.hideLayers(['rt-line']);
    host.setRideAhead(rideLine(0));
  });
  await step('ride-ahead step', () => host.setRideAhead(rideLine(1)));
  await step('ride end', () => {
    host.setRideAhead(null);
    host.hideLayers(['rt-line'], false);
    host.setRoute(null);
    host.setRouteMode(false);
  });

  const now = 1_800_000_000_000;
  const fleet = (t: number): VehicleTrack[] =>
    city.routes.slice(0, 40).flatMap((r, i) => {
      const ref = host.pathRefFor(r.key, { points: r.points, cumulativeMetres: r.metres, shape: { key: r.key, token: r.token } })!;
      return [0.2, 0.5, 0.8].map((f, j) => ({
        id: `tpe:B${i}-${j}` as const,
        label: r.routeId.slice(4),
        role: 'context' as const,
        validUntilEpochMs: t + 150_000,
        correction: 'continuous' as const,
        pathRef: ref,
        knots: city.busKnots(r, r.metres[r.metres.length - 1]! * f + (t - now) / 100, t),
      }));
    });
  await step('buses on', () => host.pushFleetTracks(fleet(now)));
  await step('buses tick', () => host.pushFleetTracks(fleet(now + 10_000)));
  await step('stop open with buses', () => open(a));
  await step('stop close with buses', close);
  await step('buses off', () => host.pushFleetTracks([]));
  await step('language switch', () => host.setLanguage('en'));
  await step('stop open (en)', () => open(a));

  // The free map (home sheet): the starred sides and the card in view are marked, and swiping the carousel moves the card in view, its
  // glow and its lanes (features/home/controller.ts `marks`, `syncCardLanes`). Selection-only: nothing citywide changes.
  await step('stop close (en)', close);
  const starred = Array.from({ length: 12 }, (_, i) => servedPlace(city, 10 + i).locations[0]!);
  const colors = { active: 0, starred: 1 };
  const card = (i: number) => {
    const l = starred[i]!;
    host.setStopMarks({ active: l.id, starred: starred.map(s => s.id) }, colors);
    host.setLaneFocus(l, 0);
    host.setLanes(new Map([[l.id, city.lanes(city.places.find(p => p.locations.includes(l))!).get(l.id)!]]));
  };
  await step('home marks', () => card(0));
  await step('carousel swipe', () => card(1));
  await step('carousel swipe again', () => card(2));
  await step('home marks off', () => {
    host.setStopMarks({ active: null, starred: [] }, colors);
    host.setLaneFocus(null);
    host.setLanes(new Map());
  });

  // Your location and the signal heads: the steady-state streams. A native renderer has its own location service, so a device fix is
  // sent only when its kind changes; signals are the heads near you, replaced whole on each push.
  const you = [a.locations[0]!.lon, a.locations[0]!.lat] as [number, number];
  await step('location fix', () => host.setYou(you, { accuracyM: 8 }));
  await step('location fix again', () => host.setYou([you[0] + 0.00005, you[1]], { accuracyM: 8 }));
  const heads = (t: number): SignalHead[] =>
    Array.from({ length: 6 }, (_, i) => ({
      id: `sig:${i}`,
      coordinate: [you[0] + i * 0.0004, you[1]] as const,
      bearingDeg: (i * 90) % 360,
      phases: [
        { state: 'green' as const, validUntilEpochMs: t + 20_000 },
        { state: 'amber' as const, validUntilEpochMs: t + 23_000 },
        { state: 'red' as const, validUntilEpochMs: t + 60_000 },
      ],
      showCountdown: true,
    }));
  await step('signals on', () => host.pushSignals(heads(now)));
  await step('signals tick', () => host.pushSignals(heads(now + 60_000)));
  await step('signals off', () => host.pushSignals([]));
  // GL has no replacement renderer (a new one needs a new map): its policy leaves a failed renderer failed.
  if (kind === 'native')
    await step('renderer recovery', async () => {
      mocks.at(-1)!.emit({ kind: 'status', status: { phase: 'failed', basemap: 'unavailable', generation: 1 } });
      await vi.waitFor(() => expect(mocks).toHaveLength(2));
      for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
    });
  await host.dispose();
  const mode =
    kind === 'gl'
      ? 'GlJsRenderer (gl, no bridge: walks and JS time only)'
      : caps.stopCatalog
        ? 'stopCatalog + routeShapes (iOS)'
        : 'inline catalog (no capabilities)';
  return { mode, sides: city.sides, m };
}

/** The selection interactions: a stop opened, switched or closed, with nothing else changing. */
export const SELECTION = ['stop open (cold)', 'side switch', 'stop close', 'stop open (warm)', 'switch to place 1', 'switch to place 2'];
export const STOP_ACTIONS = [
  ...SELECTION,
  'switch to place 3',
  'switch to place 4',
  'switch to place 5',
  'stop close (after route)',
  'stop open with buses',
  'stop close with buses',
  'stop open (en)',
];
export const ROUTE_ACTIONS = ['route open', 'route close'];
export const ACTIONS = [...STOP_ACTIONS, ...ROUTE_ACTIONS];

export function report(runs: Run[]): void {
  const kb = (b: number) => (b / KIB).toFixed(1);
  const lines: string[] = [];
  for (const run of runs) {
    lines.push(`\n${run.mode}, ${run.sides} sides`);
    lines.push(
      'interaction                 msgs upd ctx   KiB  catSides catKiB selKiB geoKiB unchg unchgKiB walks scanned  serMs   jsMs  channels (commits×KiB)',
    );
    for (const x of Object.values(run.m)) {
      const ch = Object.entries(x.channels)
        .map(([k, c]) => `${k}:${c.commits}×${kb(c.bytes)}${c.unchanged ? `(${c.unchanged} same)` : ''}`)
        .join(' ');
      lines.push(
        [
          x.label.padEnd(26),
          String(x.messages).padStart(5),
          String(x.updates).padStart(3),
          String(x.contextCommits).padStart(3),
          kb(x.bytes).padStart(7),
          String(x.catalogSides).padStart(9),
          kb(x.catalogBytes).padStart(6),
          kb(x.selectionBytes).padStart(6),
          kb(x.geometryBytes).padStart(6),
          String(x.unchangedEmissions).padStart(5),
          kb(x.unchangedBytes).padStart(8),
          String(x.counters.placeStopBuilds ?? 0).padStart(5),
          String(x.counters.placesScanned ?? 0).padStart(7),
          x.serializeMs.toFixed(1).padStart(6),
          x.jsMs.toFixed(1).padStart(6),
          ' ' + ch,
        ].join(' '),
      );
    }
  }
  console.log(lines.join('\n'));
}

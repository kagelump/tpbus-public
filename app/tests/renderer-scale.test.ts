// Production-scale renderer bridge gates. A city of at least 12,000 boarding sides (tests/fixtures/scale) is driven
// through RendererMapHost → ScenePresenter → NativeRendererClient as bootstrap.ts drives a native renderer, and BridgeMeter counts the real
// messages handed to the transport: UTF-8 bytes and commits by channel, unchanged channels, catalog sides, and the host's citywide walks.
// The same interactions run on the gl kind too (GlJsRenderer on an in-memory driver, step 3.6c): no bridge there, so only the host's
// walks and the JS time are measured (the report prints them). GlJsRenderer reports `stopCatalog` (the app's place list is its catalog,
// in the page), so its stop actions build only the open place's sides, as a native renderer's do.
//
// - `it` asserts what the contract already promises (§17: no stop catalog on the bridge with `stopCatalog`; one context transaction
//   per stop open, switch or close).
// - `it.fails` marks the targets not met yet: each is expected to fail today, so the suite stays green, and turns red the day the
//   target is met, to be switched to `it`. Never turn a passing `it` into `it.fails` to get green.
// - `npm run perf:bridge` (`RENDERER_SCALE_REPORT=1`) prints the measurements.
//
// Not measured here: native decode and apply, source rebuilds inside the native renderer, input-to-present and frame gaps. Those need a
// device or Simulator (`NATIVE WINDOW`, `MAPDRAW`; app/scripts/perf/README.md).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RENDERER_PROTOCOL_VERSION, type RendererEvent, type VehicleTrack } from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { rendererHost, type HostKind } from './support/renderer-hosts';
import { BridgeMeter, type InteractionMeasure } from '../src/renderers/bridge-meter';
import { buildProductionScaleCity, productionScaleCity, type ScaleCity, type ScaleRoute } from './fixtures/scale/production-city';
import type { Place } from '../src/core/types';

const KIB = 1024;
const start = { center: [121.55, 25.03] as [number, number], zoom: 15, pitch: 0, bearing: 0 };

function mockBridge(caps: { stopCatalog: boolean; routeShapes: boolean }): {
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
function stubBrowser(): () => void {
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
function servedPlace(city: ScaleCity, n: number): Place {
  const served = new Set(city.routes.flatMap(r => r.stops.map(l => l.id)));
  const ps = city.places.filter(p => p.locations.length >= 2 && p.locations.every(l => served.has(l.id)));
  return ps[(n * 37) % ps.length]!;
}

interface Run {
  mode: string;
  sides: number;
  m: Record<string, InteractionMeasure>;
}

/** The interactions, in the order a person might do them, on one host. */
async function drive(city: ScaleCity, caps: { stopCatalog: boolean; routeShapes: boolean }, kind: HostKind = 'native'): Promise<Run> {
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
const SELECTION = ['stop open (cold)', 'side switch', 'stop close', 'stop open (warm)', 'switch to place 1', 'switch to place 2'];
const STOP_ACTIONS = [
  ...SELECTION,
  'switch to place 3',
  'switch to place 4',
  'switch to place 5',
  'stop close (after route)',
  'stop open with buses',
  'stop close with buses',
  'stop open (en)',
];
const ROUTE_ACTIONS = ['route open', 'route close'];
const ACTIONS = [...STOP_ACTIONS, ...ROUTE_ACTIONS];

function report(runs: Run[]): void {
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

describe('production-scale fixture', () => {
  const city = productionScaleCity();

  it('has at least 12,000 boarding sides and is the same city every run', () => {
    expect(city.sides).toBeGreaterThanOrEqual(12_000);
    expect(city.places.reduce((s, p) => s + p.locations.length, 0)).toBe(city.sides);
    const again = buildProductionScaleCity(271, 12_000);
    expect(again).not.toBe(city);
    expect(JSON.stringify(again.places)).toBe(JSON.stringify(city.places));
    expect(again.routes.map(r => r.token)).toEqual(city.routes.map(r => r.token));
    expect(buildProductionScaleCity(272, 12_000).routes[0]!.token).not.toBe(city.routes[0]!.token);
    // Ids are namespaced per city and unique.
    const ids = city.places.flatMap(p => p.locations.map(l => l.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => /^(tpe|ntpc):L\d+$/.test(id))).toBe(true);
  });

  it('has production-shaped labels, sides per place, nearby clusters and route occurrences', () => {
    const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))]!;
    const zh = city.places.map(p => [...p.name].length),
      en = city.places.flatMap(p => (p.nameEn ? [p.nameEn.length] : []));
    expect([q(zh, 0.5), q(zh, 0.9)]).toEqual([
      expect.toSatisfy((n: number) => n >= 4 && n <= 5),
      expect.toSatisfy((n: number) => n >= 7 && n <= 9),
    ]);
    expect(Math.max(...zh)).toBeGreaterThanOrEqual(13);
    expect(q(en, 0.5)).toBeGreaterThanOrEqual(14);
    expect(q(en, 0.5)).toBeLessThanOrEqual(22);
    expect(Math.max(...en)).toBeGreaterThanOrEqual(50);
    const multi = city.places.filter(p => p.locations.length >= 2).length / city.places.length;
    expect(multi).toBeGreaterThan(0.6);
    // Nearby clusters: most places have another place within 250 m.
    const near = city.places.filter((p, i) => {
      const n = city.places[i + 1] ?? city.places[i - 1]!;
      return Math.hypot((p.lon - n.lon) * 101_000, (p.lat - n.lat) * 110_540) < 250;
    }).length;
    expect(near / city.places.length).toBeGreaterThan(0.5);
    // Route occurrences: hundreds of directions of 12–70 stops, visiting most of the city; weights skew like route visits.
    expect(city.routes.length).toBeGreaterThan(1400);
    expect(city.routes.every(r => r.stops.length >= 12 && r.stops.length <= 70)).toBe(true);
    const weighted = city.places.filter(p => city.weight(p) > 0).length / city.places.length;
    expect(weighted).toBeGreaterThan(0.6);
    expect(Math.max(...city.places.map(city.weight))).toBeGreaterThan(5 * q(city.places.map(city.weight), 0.5));
  });
});

describe('renderer bridge at production scale', () => {
  const city = productionScaleCity();
  let restore: () => void;
  let native: Run, inline: Run, gl: Run;

  beforeAll(async () => {
    restore = stubBrowser();
    native = await drive(city, { stopCatalog: true, routeShapes: true });
    inline = await drive(city, { stopCatalog: false, routeShapes: false });
    gl = await drive(city, { stopCatalog: true, routeShapes: false }, 'gl'); // GlJsRenderer's own caps (it reports them; these go unused)
    if (process.env.RENDERER_SCALE_REPORT) report([native, inline, gl]);
  }, 90_000);
  afterAll(() => restore());

  describe('with stopCatalog (contract §17)', () => {
    it('sends no stop catalog side in any interaction: launch, selection, route, buses, language switch or recovery', () => {
      const leaks = Object.values(native.m).filter(x => x.catalogSides > 0);
      expect(leaks.map(x => [x.label, x.catalogSides])).toEqual([]);
    });

    it("sends the open place's sides only, and nothing when nothing is open", () => {
      const a = servedPlace(city, 0);
      expect(native.m['stop open (cold)']!.channels['context.stops']!.items).toBe(a.locations.length);
      expect(native.m['stop close']!.channels['context.stops']?.items ?? 0).toBe(0);
    });

    it('commits the context at most once per stop open, switch or close, and no channel when the same stop opens again', () => {
      const over = STOP_ACTIONS.map(k => native.m[k]!).filter(x => x.contextCommits > 1);
      expect(over.map(x => [x.label, x.contextCommits])).toEqual([]);
      // Opening the open stop again changes nothing, not even the context epoch: "no route" written again over no route is the same
      // interaction context (routeContextKey), so nothing is sent (it was an epoch-only transaction, which ended native's camera command).
      const again = native.m['stop open again (no-op)']!;
      expect([again.messages, again.contextCommits, Object.keys(again.channels)]).toEqual([0, 0, []]);
    });

    it('keeps a selection within 5 KiB: a side switch in all, and the selection channels (stops, callouts) of every stop action', () => {
      expect(native.m['side switch']!.bytes).toBeLessThanOrEqual(5 * KIB);
      const over = STOP_ACTIONS.map(k => native.m[k]!).filter(x => x.selectionBytes > 5 * KIB);
      expect(over.map(x => [x.label, x.selectionBytes])).toEqual([]);
    });

    it('keeps route lines and bus paths off the wire when the renderer has the road shapes', () => {
      const routeOpen = native.m['route open']!;
      expect(routeOpen.channels['context.routes']!.items).toBeGreaterThan(0);
      expect(routeOpen.channels['context.routes']!.bytes).toBeLessThan(16 * KIB);
      const busesOn = native.m['buses on']!;
      expect(busesOn.channels['fleet.paths']!.items).toBe(40);
      // A path by reference is its ref and shape key, without points.
      expect(busesOn.channels['fleet.paths']!.bytes / 40).toBeLessThan(200);
      expect(native.m['buses tick']!.channels['fleet.paths']).toBeUndefined();
    });

    // Targets. One not met yet fails today (it.fails), with its measured baseline above it; when one starts passing, vitest
    // reports it, and it becomes an `it`. An it.fails passes on any error, so the measures it reads never throw (`measured` skips a
    // missing label), and this test fails loudly when a label it reads is renamed or no longer measured.
    const measured = (labels: readonly string[]) => labels.flatMap(k => (native.m[k] ? [native.m[k]] : []));
    it('measures every interaction the targets read', () => {
      const missing = [...ACTIONS, ...SELECTION, ...ROUTE_ACTIONS].filter(k => !native.m[k]);
      expect(missing).toEqual([]);
    });

    // Deferred by step 3.8 (decided 2026-12-09: no protocol change now). What fails this on the stop actions is only the empty
    // `routes: []` resent as `[]`, which both native renderers compare as equal and skip writing (0 bytes of source work). Measured in
    // bytes, only a route open or close, a ride and the route view's next-bus line carry unchanged parts: those are held by the
    // 'ride-ahead step' ceiling below. Reopen the split (§19 C1-C3) on the thresholds in the migration plan's 3.8 row.
    // Baseline: every stop open, switch and close resends the empty `routes`; a route open or close resends the same highlights. Needs the
    // per-part context of contract §19 C1–C3 (pending ratification): the v1 wire replaces the context whole.
    it.fails('sends no channel the renderer already holds (dirty channels, not the whole context)', () => {
      const same = measured(ACTIONS).filter(x => x.unchangedEmissions > 0);
      expect(same.map(x => [x.label, x.unchangedEmissions])).toEqual([]);
    });

    // Step 3.8's byte ceiling (the wire stays whole, §19's split deferred): a ride-ahead step resends the route's stops and callouts
    // unchanged, about 17.9 KiB on the longest fixture route today, every ~6-9 s. 24 KiB is a margin above that, so a
    // regression (a new unchanged part, a fatter occurrence) trips it; the reopen line is about 30 KiB every 10 s.
    it('step 3.8: a ride-ahead step resends at most 24 KiB of unchanged context parts, on the longest route', () => {
      const step = native.m['ride-ahead step']!;
      expect(step.contextCommits).toBe(1);
      expect(step.unchangedBytes).toBeGreaterThan(0);
      expect(step.unchangedBytes).toBeLessThanOrEqual(24 * KIB);
    });

    // Met (was two walks of every place in the city per stop open, one per side switch or close): the host indexes the places
    // by location id when they change and builds a selection from the index.
    it("builds a stop selection from the open place, without walking the city's place list", () => {
      const walks = measured(SELECTION).filter(x => (x.counters.placesScanned ?? 0) > 0);
      expect(walks.map(x => [x.label, x.counters.placesScanned])).toEqual([]);
    });

    // Met (was 2 context transactions, 5 updates, per route open and per route close: setRouteMode's epoch advance and basemap
    // update flushed the context before setRoute changed it again). State parts now join the task's pending context transaction.
    it('commits the context once per route open or close', () => {
      const over = measured(ROUTE_ACTIONS).filter(x => x.contextCommits > 1);
      expect(over.map(x => [x.label, x.contextCommits])).toEqual([]);
    });

    it('sends each route open or close, with its interaction policy and basemap, as one transaction', () => {
      expect(ROUTE_ACTIONS.map(k => [k, native.m[k]!.updates])).toEqual(ROUTE_ACTIONS.map(k => [k, 1]));
    });

    it('keeps every stop open, switch and close under 8 KiB on the bridge, with no catalog side', () => {
      const over = STOP_ACTIONS.map(k => native.m[k]!).filter(x => x.bytes > 8 * KIB || x.catalogSides > 0);
      expect(over.map(x => [x.label, x.bytes, x.catalogSides])).toEqual([]);
    });

    it('walks the place list only when the places change, never on a stop, route or language action', () => {
      const walks = Object.values(native.m).filter(x => x.label !== 'launch' && (x.counters.placesScanned ?? 0) > 0);
      expect(walks.map(x => [x.label, x.counters.placesScanned])).toEqual([]);
      expect(native.m['launch']!.counters.placeIndexBuilds).toBeGreaterThan(0);
    });
  });

  describe('inline catalog (GL JS, older natives): the baseline the capability removes', () => {
    it('sends every side in the city with each selection (the documented inline fallback)', () => {
      const open = inline.m['stop open (cold)']!;
      expect(open.channels['context.stops']!.items).toBe(city.sides);
      expect(open.catalogSides).toBe(city.sides - servedPlace(city, 0).locations.length);
      expect(open.catalogBytes).toBeGreaterThan(1024 * KIB);
    });
  });

  describe('gl (GlJsRenderer behind the same host)', () => {
    it('runs every interaction but the recovery', () => {
      expect(ACTIONS.filter(k => !gl.m[k])).toEqual([]);
    });

    // GlJsRenderer draws the city's stops from the app's place list (`stopCatalog`): a stop action builds the open place's sides from the
    // index, without walking the place list, as with a native catalog.
    it('walks the place list as the native catalog does: only when the places change, never on a stop or route action', () => {
      const walks = (r: Run) => ACTIONS.map(k => [k, r.m[k]!.counters.placeStopBuilds ?? 0, r.m[k]!.counters.placesScanned ?? 0]);
      expect(walks(gl)).toEqual(walks(native));
      expect(ACTIONS.filter(k => gl.m[k]!.counters.placeStopBuilds)).toEqual([]);
    });
  });
});

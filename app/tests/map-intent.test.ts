import { describe, expect, it } from 'vitest';
import { MapIntentStore, type MapIntentSink } from '../src/presentation/map-intent';
import type { StopLocation } from '../src/core/types';
import { mapIntentSink } from '../src/app/map-intent-sink';
import type { MapAdapter } from '../src/ui/map-adapter';
import type { NativeMapHost } from '../src/renderers/native-map-host';

/** A sink that records each call as [method, ...args]. */
function recorder(): { sink: MapIntentSink; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const sink = {
    themes: rec('themes'),
    lang: rec('lang'),
    sides: rec('sides'),
    islands: rec('islands'),
    crossings: rec('crossings'),
    lanes: rec('lanes'),
    marks: rec('marks'),
    laneFocus: rec('laneFocus'),
    you: rec('you'),
    heading: rec('heading'),
    rideAhead: rec('rideAhead'),
    rideWatches: rec('rideWatches'),
    rideProfile: rec('rideProfile'),
    route: rec('route'),
    routeFocusVisible: rec('routeFocusVisible'),
    routeChrome: rec('routeChrome'),
    topPadding: rec('topPadding'),
    places: rec('places'),
  } as MapIntentSink;
  return { sink, calls };
}

const loc = { id: 'L1' } as StopLocation;
const weight = () => 0;
const rect = { x: 0, y: 0, w: 10, h: 10 } as never;

describe('MapIntentStore', () => {
  // Each write sends the fields it is given, in the slot's fixed order, whatever order the patch lists them in.
  const table: { name: string; write: (s: MapIntentStore) => void; calls: unknown[][] }[] = [
    {
      name: 'base: themes, language, places',
      write: s => s.writeBase({ places: { list: [], weight }, lang: 'zh-Hant', themes: { map: 'dark', stop: 'dark' } as never }),
      calls: [
        ['themes', { map: 'dark', stop: 'dark' }],
        ['lang', 'zh-Hant'],
        ['places', [], weight],
      ],
    },
    {
      name: 'route: overlay, focus visibility, chrome; null clears the route',
      write: s => s.writeRoute({ chrome: { band: rect, rects: [] }, focusVisible: false, overlay: null }),
      calls: [
        ['route', null],
        ['routeFocusVisible', false],
        ['routeChrome', { band: rect, rects: [] }],
      ],
    },
    {
      name: 'viewport: top padding',
      write: s => s.writeViewport({ topPadding: 120 }),
      calls: [['topPadding', 120]],
    },
    {
      name: 'base: themes then language',
      write: s => s.writeBase({ lang: 'en', themes: { map: 'light', stop: 'light' } as never }),
      calls: [
        ['themes', { map: 'light', stop: 'light' }],
        ['lang', 'en'],
      ],
    },
    {
      name: 'stop: closing clears sides, islands, crossings in that order; no labels keeps the two-argument call',
      write: s => s.writeStop({ crossings: [], islands: [], sides: { locations: [], selectedId: null } }),
      calls: [
        ['sides', [], null, undefined],
        ['islands', []],
        ['crossings', []],
      ],
    },
    {
      name: 'stop: sides with labels',
      write: s => s.writeStop({ sides: { locations: [loc], selectedId: 'L1', labels: ['A'] } }),
      calls: [['sides', [loc], 'L1', ['A']]],
    },
    {
      name: 'stop: lanes alone',
      write: s => s.writeStop({ lanes: new Map() }),
      calls: [['lanes', new Map()]],
    },
    {
      name: 'home: marks, lane focus, lanes',
      write: s =>
        s.writeHome({ lanes: new Map(), laneFocus: { location: loc, colorIndex: 3 }, marks: { active: ['L1'], starred: [] } as never }),
      calls: [
        ['marks', { active: ['L1'], starred: [] }],
        ['laneFocus', loc, 3],
        ['lanes', new Map()],
      ],
    },
    {
      name: 'location: the dot then the heading; null hides the dot',
      write: s => s.writeLocation({ heading: 90, you: null }),
      calls: [
        ['you', null],
        ['heading', 90],
      ],
    },
    {
      name: 'journey: ahead, watches, profile; optional arguments stay undefined',
      write: s => s.writeJourney({ profile: null as never, watches: { vehicle: null }, ahead: { points: null } }),
      calls: [
        ['rideAhead', null, undefined],
        ['rideWatches', null, undefined],
        ['rideProfile', null],
      ],
    },
  ];
  for (const t of table)
    it(t.name, () => {
      const { sink, calls } = recorder();
      t.write(new MapIntentStore(sink));
      expect(calls).toEqual(t.calls);
    });

  it('an equal write still dispatches (no equality skip until step 3.4)', () => {
    const { sink, calls } = recorder();
    const s = new MapIntentStore(sink);
    s.writeLocation({ heading: 10 });
    s.writeLocation({ heading: 10 });
    expect(calls).toEqual([
      ['heading', 10],
      ['heading', 10],
    ]);
  });

  it('records the merged intent per slot', () => {
    const { sink } = recorder();
    const s = new MapIntentStore(sink);
    s.writeStop({ islands: [] });
    s.writeStop({ crossings: [] });
    s.writeLocation({ heading: 5 });
    expect(s.intent.stop).toEqual({ islands: [], crossings: [] });
    expect(s.intent.location).toEqual({ heading: 5 });
  });
});

describe('mapIntentSink', () => {
  function fakes() {
    const calls: unknown[][] = [];
    const rec =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push([name, args.length, ...args]);
      };
    const adapter = new Proxy({ stops: { setContext: rec('stops.setContext') } } as Record<string, unknown>, {
      get: (t, k: string) => t[k] ?? rec(k),
    }) as unknown as MapAdapter;
    const nativeHost = new Proxy({} as Record<string, unknown>, { get: (_t, k: string) => rec('native.' + k) }) as unknown as NativeMapHost;
    return { calls, adapter, nativeHost };
  }

  it('sends crossings to the native host as coordinate lists, and to MapAdapter as features', () => {
    const strip: [number, number][] = [
      [121.5, 25.04],
      [121.5001, 25.0401],
    ];
    const feature = { id: 'c1', coords: strip, src: 'way' as const };
    const native = fakes();
    mapIntentSink(native.adapter, native.nativeHost, { markActive: 1, markStarred: 2 }).crossings([feature]);
    expect(native.calls).toEqual([['native.setCrossings', 1, [strip]]]);
    const web = fakes();
    mapIntentSink(web.adapter, null, { markActive: 1, markStarred: 2 }).crossings([feature]);
    expect(web.calls).toEqual([['setCrossings', 1, [feature]]]);
  });

  it('sends each field as the adapter call main.ts made, with the same argument count', () => {
    const { calls, adapter, nativeHost } = fakes();
    const sink = mapIntentSink(adapter, nativeHost, { markActive: 1, markStarred: 2 });
    sink.sides([], null);
    sink.sides([loc], 'L1', ['A']);
    sink.marks({ active: ['L1'], starred: [] } as never);
    sink.you(null);
    sink.you({ lonLat: [121, 25], accuracyM: 10, stale: false });
    sink.rideAhead(null);
    sink.rideAhead([[121, 25]] as never, true);
    sink.rideWatches(null);
    sink.rideWatches('v' as never, { top: 1 } as never);
    sink.places([], weight);
    sink.route(null);
    sink.routeFocusVisible(true);
    sink.topPadding(80);
    expect(calls).toEqual([
      ['setLocations', 2, [], null],
      ['setLocations', 3, [loc], 'L1', ['A']],
      ['stops.setContext', 1, { marks: { active: ['L1'], starred: [] } }],
      ['native.setStopMarks', 2, { active: ['L1'], starred: [] }, { active: 1, starred: 2 }],
      ['setYou', 1, null],
      ['setYou', 2, [121, 25], { accuracyM: 10, stale: false }],
      ['native.setRideAhead', 1, null],
      ['native.setRideAhead', 2, [[121, 25]], true],
      ['native.setRideWatches', 1, null],
      ['native.setRideWatches', 2, 'v', { top: 1 }],
      ['setPlaces', 2, [], weight],
      ['setRoute', 1, null],
      ['setRouteFocusVisible', 1, true],
      ['setTopPadding', 1, 80],
    ]);
  });

  it('skips the native calls on the web map', () => {
    const { calls, adapter } = fakes();
    const sink = mapIntentSink(adapter, null, { markActive: 1, markStarred: 2 });
    sink.rideAhead(null);
    sink.rideWatches(null);
    sink.marks({ active: [], starred: [] } as never);
    expect(calls).toEqual([['stops.setContext', 1, { marks: { active: [], starred: [] } }]]);
  });
});

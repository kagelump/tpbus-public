import { describe, expect, it } from 'vitest';
import { MapIntentStore, type MapHost } from '../src/presentation/map-intent';
import type { StopLocation } from '../src/core/types';

/** A map host that records each call as [method, argument count, ...args]. */
function recorder(): { host: MapHost; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const host = new Proxy({} as Record<string, unknown>, {
    get:
      (_t, k: string) =>
      (...args: unknown[]) => {
        calls.push([k, args.length, ...args]);
      },
  }) as unknown as MapHost;
  return { host, calls };
}

const loc = { id: 'L1' } as StopLocation;
const weight = () => 0;
const strip: [number, number][] = [
  [121.5, 25.04],
  [121.5001, 25.0401],
];
const rect = { x: 0, y: 0, w: 10, h: 10 } as never;
const lanes = new Map();

describe('MapIntentStore', () => {
  // Each write hands on the fields it is given, in the slot's fixed order, whatever order the patch lists them in: the context fields
  // to the host's updateScene as scene writes, one field a call, the rest as the host's own setters.
  const table: { name: string; write: (s: MapIntentStore) => void; calls: unknown[][] }[] = [
    {
      name: 'base: themes, language, places',
      write: s => s.writeBase({ places: { list: [], weight }, lang: 'zh-Hant', themes: { map: 'dark', stop: 'dark' } as never }),
      calls: [
        ['setThemes', 1, { map: 'dark', stop: 'dark' }],
        ['updateScene', 1, { lang: 'zh-Hant' }],
        ['updateScene', 1, { places: { list: [], weight } }],
      ],
    },
    {
      name: 'route: overlay, focus visibility, chrome; null clears the route',
      write: s => s.writeRoute({ chrome: { band: rect, rects: [] }, focusVisible: false, overlay: null }),
      calls: [
        ['updateScene', 1, { route: null }],
        ['updateScene', 1, { routeFocusVisible: false }],
        ['setRouteChrome', 1, { band: rect, rects: [] }],
      ],
    },
    {
      name: 'viewport: top padding',
      write: s => s.writeViewport({ topPadding: 120 }),
      calls: [['setTopPadding', 1, 120]],
    },
    {
      name: 'stop: closing clears sides, islands, crossings in that order; no labels is no pill texts',
      write: s => s.writeStop({ crossings: [], islands: [], sides: { locations: [], selectedId: null } }),
      calls: [
        ['updateScene', 1, { sides: { locs: [], selectedId: null, labels: [] } }],
        ['updateScene', 1, { islands: [] }],
        ['updateScene', 1, { crossings: [] }],
      ],
    },
    {
      name: 'stop: sides with labels; the crossings as coordinate lists',
      write: s =>
        s.writeStop({ sides: { locations: [loc], selectedId: 'L1', labels: ['A'] }, crossings: [{ id: 'c1', coords: strip, src: 'way' }] }),
      calls: [
        ['updateScene', 1, { sides: { locs: [loc], selectedId: 'L1', labels: ['A'] } }],
        ['updateScene', 1, { crossings: [strip] }],
      ],
    },
    {
      name: 'stop: lanes alone',
      write: s => s.writeStop({ lanes }),
      calls: [['updateScene', 1, { lanes }]],
    },
    {
      name: 'home: marks (as written: the scene gives them their colours), lane focus, lanes',
      write: s => s.writeHome({ lanes, laneFocus: { location: loc, colorIndex: 3 }, marks: { active: 'L1', starred: ['L2'] } }),
      calls: [
        ['updateScene', 1, { marks: { active: 'L1', starred: ['L2'] } }],
        ['updateScene', 1, { laneFocus: { loc, ci: 3 } }],
        ['updateScene', 1, { lanes }],
      ],
    },
    {
      name: 'location: the dot then the heading; null hides the dot',
      write: s => s.writeLocation({ heading: 90, you: null }),
      calls: [
        ['setYou', 1, null],
        ['setHeading', 1, 90],
      ],
    },
    {
      name: 'location: a fix with its accuracy and age',
      write: s => s.writeLocation({ you: { lonLat: [121, 25], accuracyM: 10, stale: false } }),
      calls: [['setYou', 2, [121, 25], { accuracyM: 10, stale: false }]],
    },
    {
      name: 'journey: ahead, watches, profile; no road ahead is none, the watches without margins take none',
      write: s => s.writeJourney({ profile: null as never, watches: { vehicle: null }, ahead: { points: null } }),
      calls: [
        ['updateScene', 1, { rideAhead: null }],
        ['setRideWatches', 1, null],
        ['setRideProfile', 1, null],
      ],
    },
    {
      name: 'journey: the road ahead (shown unless muted) and the watches with margins',
      write: s => s.writeJourney({ ahead: { points: [[121, 25]] }, watches: { vehicle: 'v' as never, marginsPt: [16] } }),
      calls: [
        ['updateScene', 1, { rideAhead: { points: [[121, 25]], muted: false } }],
        ['setRideWatches', 2, 'v', [16]],
      ],
    },
  ];
  for (const t of table)
    it(t.name, () => {
      const { host, calls } = recorder();
      t.write(new MapIntentStore(host));
      expect(calls).toEqual(t.calls);
    });

  it('a host without framing watches (the web map) is skipped for them', () => {
    const calls: unknown[][] = [];
    const host = { setRideProfile: (p: unknown) => calls.push(['setRideProfile', p]) } as unknown as MapHost;
    new MapIntentStore(host).writeJourney({ watches: { vehicle: 'v' as never, marginsPt: [16] }, profile: null });
    expect(calls).toEqual([['setRideProfile', null]]);
  });

  it('an equal write is still handed on (the host keeps an input that draws the same)', () => {
    const { host, calls } = recorder();
    const s = new MapIntentStore(host);
    s.writeLocation({ heading: 10 });
    s.writeLocation({ heading: 10 });
    expect(calls).toEqual([
      ['setHeading', 1, 10],
      ['setHeading', 1, 10],
    ]);
  });

  it('records the merged intent per slot', () => {
    const { host } = recorder();
    const s = new MapIntentStore(host);
    s.writeStop({ islands: [] });
    s.writeStop({ crossings: [] });
    s.writeLocation({ heading: 5 });
    expect(s.intent.stop).toEqual({ islands: [], crossings: [] });
    expect(s.intent.location).toEqual({ heading: 5 });
  });
});

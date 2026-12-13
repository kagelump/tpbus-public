import { describe, expect, it } from 'vitest';
import {
  BAY_M,
  LANE_FADE_M,
  callouts,
  crossingHighlights,
  hiddenFocusStops,
  routeChannels,
  routeContextKey,
  visibleRouteStops,
  indexPlaces,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeShapeOf,
  type PlaceStopsInput,
} from '../src/presentation/context-channels';
import type { Place, StopLocation } from '../src/core/types';
import { routeLoopInput } from './fixtures/route-loop-input';

const loc = (id: string, lon = 121.5, lat = 25.03): StopLocation => ({ id, name: id, address: '', lat, lon, bearing: '' });
const place = (id: string, locIds: string[], nameEn?: string): Place => ({
  id,
  name: `${id}站`,
  ...(nameEn ? { nameEn } : {}),
  lat: 25.03,
  lon: 121.5,
  locations: locIds.map(l => loc(l)),
});
const places = [place('p0', ['a', 'b'], 'Zero'), place('p1', ['c']), place('p2', ['d', 'e'])];
const counters = () => ({ placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 });
const base = (o: Partial<PlaceStopsInput> = {}): PlaceStopsInput => ({
  places,
  placeIndexByLoc: indexPlaces(places, counters()),
  weightOf: p => p.locations.length,
  lang: 'zh-Hant',
  rendererStopCatalog: false,
  selectedLocs: [],
  selectedLocId: null,
  routeMode: false,
  marks: new Map(),
  activeMark: null,
  ...o,
});

describe('indexPlaces', () => {
  it('maps each side to its place, once per place, and counts one city walk', () => {
    const c = counters();
    expect([...indexPlaces(places, c)]).toEqual([
      ['a', [0]],
      ['b', [0]],
      ['c', [1]],
      ['d', [2]],
      ['e', [2]],
    ]);
    expect(c).toEqual({ placeStopBuilds: 0, placeIndexBuilds: 1, placesScanned: 3 });
  });
});

describe('placeStops', () => {
  it('without a renderer catalog: every side, roles from the open place and the marks, and one city walk counted', () => {
    const c = counters();
    const out = placeStops(base({ selectedLocs: [loc('a'), loc('b')], selectedLocId: 'b' }), c);
    expect(out.map(s => [s.locationId, s.role, s.colorIndex, s.selected])).toEqual([
      ['a', 'relevant', 0, false],
      ['b', 'focused', 1, true],
      ['c', 'context', undefined, false],
      ['d', 'context', undefined, false],
      ['e', 'context', undefined, false],
    ]);
    expect(c.placeStopBuilds).toBe(1);
    expect(c.placesScanned).toBe(3);
  });

  it("with a renderer catalog: only the open place's sides and the highlighted ones, without walking the city", () => {
    const c = counters();
    const open = placeStops(base({ rendererStopCatalog: true, selectedLocs: [loc('c')], selectedLocId: 'c' }), c);
    expect(open.map(s => s.locationId)).toEqual(['c']);
    const marked = placeStops(base({ rendererStopCatalog: true, marks: new Map([['e', 3]]), activeMark: 'e' }), c);
    expect(marked).toEqual([expect.objectContaining({ locationId: 'e', role: 'relevant', colorIndex: 3, glow: true })]);
    expect(c).toEqual({ placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 });
  });

  it('marks count only on the free map, and English names only in English', () => {
    const marks = new Map([['c', 2]]);
    expect(placeStops(base({ marks, routeMode: true }), counters()).find(s => s.locationId === 'c')).not.toHaveProperty('colorIndex');
    expect(placeStops(base({ lang: 'en' }), counters()).map(s => s.label)).toEqual(['Zero', 'Zero', 'p1站', 'p2站', 'p2站']);
  });
});

describe('laneHighlights', () => {
  const line = (n: number): [number, number][] => Array.from({ length: n }, (_, i) => [121.5 + i * 0.0005, 25.03]);
  const laneData = new Map([
    [
      'a',
      [
        { k: 'in' as const, coords: line(5), w: 7 },
        { k: 'out' as const, coords: line(5) },
        { k: 'out' as const, coords: line(1) },
      ],
    ],
    ['b', [{ k: 'out' as const, coords: line(3) }]],
  ]);

  it("each open side's lanes in its palette colour, the approach marked toward the stop, and the selected side's bay", () => {
    const out = laneHighlights({ selectedLocs: [loc('a'), loc('b')], selectedLocId: 'a', laneFocus: null, laneData });
    expect(out.map(h => [h.id, h.kind, h.colorIndex, h.selected, h.towardStart ?? false, h.widthMetres])).toEqual([
      ['lane:a:0', 'lane', 0, true, true, 7],
      ['lane:a:1', 'lane', 0, true, false, undefined],
      ['bay:a', 'bay', 0, true, false, 7],
      ['lane:b:0', 'lane', 1, false, false, undefined],
    ]);
    expect(LANE_FADE_M).toBeGreaterThan(BAY_M);
  });

  it("the free map's card in view uses its colour, and an open place wins over it", () => {
    const focus = { loc: loc('b'), ci: 4 };
    expect(
      laneHighlights({ selectedLocs: [], selectedLocId: null, laneFocus: focus, laneData }).map(h => [h.id, h.colorIndex, h.selected]),
    ).toEqual([
      ['lane:b:0', 4, true],
      ['bay:b', 4, true],
    ]);
    expect(laneHighlights({ selectedLocs: [loc('a')], selectedLocId: null, laneFocus: focus, laneData }).map(h => h.id)).toEqual([
      'lane:a:0',
      'lane:a:1',
    ]);
  });
});

describe('callouts', () => {
  const routeStop = (occ: number, isSelected: boolean, label = 'X') => ({
    placeId: 'l',
    locationId: 'l',
    coordinate: [121.5, 25.03] as const,
    label,
    role: 'focused' as const,
    routeOccurrence: { routeId: 'dir:0', direction: 0 as const, occurrence: occ, isContext: false, isSelected, isRideDestination: false },
  });
  it("the open place's labelled sides off route mode, and the selected route stop's pill", () => {
    const out = callouts({
      routeMode: false,
      placeId: 'p0',
      selectedLocs: [loc('a'), loc('b')],
      selectedLocId: 'b',
      locLabels: ['往 A', ''],
      routeStops: [routeStop(1, false), routeStop(2, true), routeStop(3, true, '')],
    });
    expect(out.map(c => [c.id, c.kind, c.emphasis, c.priority])).toEqual([
      ['board:a', 'boardingSide', 'normal', 60],
      ['route-stop:0:2', 'selectedStop', 'selected', 120],
    ]);
    expect(
      callouts({ routeMode: true, placeId: 'p0', selectedLocs: [loc('a')], selectedLocId: 'a', locLabels: ['x'], routeStops: [] }),
    ).toEqual([]);
    expect(
      callouts({ routeMode: false, placeId: undefined, selectedLocs: [loc('a')], selectedLocId: 'a', locLabels: ['x'], routeStops: [] }),
    ).toEqual([]);
  });
});

describe('islands, crossings and shape references', () => {
  it("with no place open, colours the free map's card in view's islands in its mark colour, at full strength", () => {
    const seg: [number, number][] = [
      [121.5, 25.03],
      [121.51, 25.03],
    ];
    const out = islandHighlights(
      [
        { id: 1, coords: seg, locs: ['a'] },
        { id: 2, coords: seg, locs: ['z'] },
      ],
      [],
      null,
      { loc: loc('a'), ci: 3 },
    );
    expect(out.map(h => [h.colorIndex, h.selected])).toEqual([
      [3, true],
      [0, false],
    ]);
    // An open place wins over the focus.
    expect(islandHighlights([{ id: 1, coords: seg, locs: ['a'] }], [loc('a')], 'a', { loc: loc('a'), ci: 3 })[0]).toMatchObject({
      colorIndex: 0,
      selected: true,
    });
  });
  it("colours each island by the side it serves, the selected side's first, a closed one as a polygon", () => {
    const out = islandHighlights(
      [
        {
          id: 1,
          coords: [
            [121.5, 25.03],
            [121.51, 25.03],
          ],
          locs: ['b', 'a'],
        },
        {
          id: 2,
          coords: [
            [121.5, 25.03],
            [121.51, 25.04],
            [121.5, 25.03],
          ],
          locs: ['z'],
          closed: true,
        },
      ],
      [loc('a'), loc('b')],
      'b',
    );
    expect(out).toEqual([
      {
        id: 'island:0',
        kind: 'island',
        points: [
          [121.5, 25.03],
          [121.51, 25.03],
        ],
        colorIndex: 1,
        selected: true,
      },
      {
        id: 'island:1',
        kind: 'island',
        points: [],
        polygon: [
          [121.5, 25.03],
          [121.51, 25.04],
          [121.5, 25.03],
        ],
        colorIndex: 0,
        selected: false,
      },
    ]);
  });
  it('drops a crossing of fewer than two points and numbers the rest after the filter', () => {
    expect(
      crossingHighlights([
        [[1, 2]],
        [
          [1, 2],
          [3, 4],
        ],
      ]),
    ).toEqual([
      {
        id: 'cross:0',
        kind: 'crossing',
        points: [
          [1, 2],
          [3, 4],
        ],
      },
    ]);
  });
  it('reads a road stretch reference only when all four properties are there', () => {
    expect(routeShapeOf({ shapeKey: 'k', shapeToken: 't', shapeFrom: 2, shapeTo: 9 })).toEqual({
      shape: { key: 'k', token: 't', fromVertex: 2, toVertex: 9 },
    });
    expect(routeShapeOf({ shapeKey: 'k', shapeToken: 't', shapeFrom: 2 })).toEqual({});
    expect(routeShapeOf(null)).toEqual({});
  });
});

describe('route loops and focus visibility', () => {
  it('lists the loop markers by direction, occurrence and location', () => {
    const { loops } = routeChannels(routeLoopInput());
    expect([...loops].sort()).toEqual(['1:0:L1', '1:1:L2']);
  });
  it("lists what only the web map draws: terminals, a circular route's shared end, branches and the route order", () => {
    const loop = routeChannels(routeLoopInput({ selected: 1 }));
    expect([...loop.terminals].sort()).toEqual(['0:0:A', '0:2:C']);
    expect([...loop.sharedEnds, ...loop.branches]).toEqual([]);
    // the road stretches come first in `routes`; the route order puts the dashed join to the loop between them
    expect(loop.routes.map(r => r.id)).toEqual(['route:0:0', 'route:0:1', 'route:1:2', 'route:1:3', 'route:approx:1:4']);
    expect(loop.routeOrder).toEqual(['route:0:0', 'route:0:1', 'route:approx:1:4', 'route:1:2', 'route:1:3']);
    // A circular route selected at its end: one marker for both visits, under the occurrence a tap opens (0).
    const { locations, sequence } = routeLoopInput();
    const circular = routeChannels({
      locations,
      direction: 0,
      sequence: [...sequence, { stopId: 'S03', name: 'A', locationId: 'A' }],
      selectedOccurrence: 3,
      sequenceMayMixBranches: true,
    });
    expect([...circular.terminals]).toEqual(['0:0:A']);
    expect([...circular.sharedEnds]).toEqual(['0:0:A']);
    expect(circular.branches.size).toBe(circular.routes.length);
  });
  it('drops the context and selected stops while the focus is hidden, and keeps every stop otherwise', () => {
    const { stops } = routeChannels(routeLoopInput({ selected: 2 }));
    expect(visibleRouteStops(stops, true)).toEqual(stops);
    const shown = visibleRouteStops(stops, false).map(s => s.locationId);
    expect(shown).not.toContain('A'); // the context stop
    expect(shown).not.toContain('C'); // the selected stop
    expect(shown).toEqual(expect.arrayContaining(['B', 'L1', 'L2']));
    expect(
      hiddenFocusStops(stops, false)
        .map(s => s.locationId)
        .sort(),
    ).toEqual(['A', 'C']);
    expect(hiddenFocusStops(stops, true)).toEqual([]);
  });
  it("keeps a hidden focus stop that is the ride's destination, as a destination only", () => {
    const { stops } = routeChannels({ ...routeLoopInput({ selected: 2 }), rideDestinationOccurrence: 2 });
    const c = visibleRouteStops(stops, false).find(s => s.locationId === 'C')!;
    expect(c.routeOccurrence).toMatchObject({ isSelected: false, isContext: false, isRideDestination: true });
    expect(hiddenFocusStops(stops, false).map(s => s.locationId)).toEqual(['A']);
  });
});

describe('routeContextKey', () => {
  const route = (o: { selected?: number } = {}) => ({ ...routeLoopInput(o), roadPatternKey: '22:0' });
  it('is the same for a redraw that changes only the look, and differs for what a tap or a camera command means', () => {
    const key = routeContextKey(route());
    expect(routeContextKey(null)).toBe('');
    expect(routeContextKey(route())).toBe(key);
    expect(routeContextKey({ ...route(), sequenceMayMixBranches: true, locations: {} })).toBe(key);
    expect(routeContextKey(route({ selected: 1 }))).not.toBe(key);
    expect(routeContextKey({ ...route(), roadPatternKey: '307:0' })).not.toBe(key);
    expect(routeContextKey({ ...route(), contextOccurrence: null })).not.toBe(key);
    expect(routeContextKey({ ...route(), rideDestinationOccurrence: 2 })).not.toBe(key);
    expect(routeContextKey({ ...route(), sequence: route().sequence.slice(1) })).not.toBe(key);
    expect(routeContextKey({ ...route(), loop: null })).not.toBe(key);
  });
});

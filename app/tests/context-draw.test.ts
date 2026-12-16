import { describe, expect, it } from 'vitest';
import {
  NO_PLACE_STOP_STATES,
  bayFeatures,
  crossingFeatures,
  islandFeatures,
  laneDraws,
  laneFeatures,
  laneHeadings,
  placeStopStates,
  samePlaceStopStates,
  sidePills,
} from '../src/backends/gl-js/context-draw';
import { MARK_ACTIVE_HEX } from '../src/backends/gl-js/stop-layer';
import { NO_MARKS, NO_SIDES, SceneChannelBuilder, type SceneInputs } from '../src/presentation/scene-channels';
import { sceneCatalog, sceneMarks } from '../src/presentation/scene-input-rules';
import { BAY_M, LANE_FADE_M, callouts, crossingHighlights, islandHighlights, laneHighlights } from '../src/presentation/context-channels';
import { cumLen, lineHead } from '../src/core/geo';
import { palOf } from '../src/core/theme';
import { MARK_ACTIVE_COLOR, MARK_STARRED_COLOR } from '../src/core/zero-state';
import type { Place, StopLocation } from '../src/core/types';

const loc = (id: string, lon = 121.5, lat = 25.03): StopLocation => ({ id, name: id, address: '', lat, lon, bearing: '' });
const place = (id: string, locIds: string[]): Place => ({
  id,
  name: `${id}站`,
  lat: 25.03,
  lon: 121.5,
  locations: locIds.map(l => loc(l)),
});
const places = [place('p0', ['a', 'b', 'c']), place('p1', ['d']), place('p2', ['e'])];
const counters = () => ({ placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 });
// A straight road east from the stop (out) and one coming in from the west (in), each 300 m: longer than the drawn length.
const east: [number, number][] = [0, 1, 2, 3].map(i => [121.5 + i * 0.001, 25.03]);
const west: [number, number][] = [0, 1, 2, 3].map(i => [121.5 - i * 0.001, 25.03]);
const lanes = new Map([
  [
    'a',
    [
      { k: 'out' as const, coords: east, w: 6 },
      { k: 'in' as const, coords: west, w: 6 },
    ],
  ],
  ['b', [{ k: 'in' as const, coords: west }]],
  ['c', [{ k: 'out' as const, coords: [east[0]!] }]], // one point: not drawn
]);
const sides = (selectedId: string | null, labels: string[] = ['往東', '往西', '']) => ({
  locs: places[0]!.locations,
  selectedId,
  labels,
});

function inputs(o: Partial<SceneInputs> = {}): SceneInputs {
  return {
    planLegs: [],
    catalog: sceneCatalog(places, p => p.locations.length, counters()),
    lang: 'zh-Hant',
    rendererStopCatalog: true,
    sides: NO_SIDES,
    routeMode: false,
    marks: NO_MARKS,
    laneFocus: null,
    lanes,
    islands: [],
    crossings: [],
    route: null,
    routeFocusVisible: true,
    rideAhead: null,
    nextBus: null,
    ...o,
  };
}

describe('laneDraws, laneFeatures, bayFeatures', () => {
  const ch = laneHighlights({ selectedLocs: places[0]!.locations, selectedLocId: 'a', laneFocus: null, laneData: lanes });

  it("draw each lane cut to the fade length, in its side's colour, with the way buses travel and its road width", () => {
    const draws = laneDraws(ch);
    expect(draws.map(d => [d.ci, d.sel, d.k, d.w])).toEqual([
      [0, true, 'out', 6],
      [0, true, 'in', 6],
      [1, false, 'in', undefined],
    ]);
    expect(draws[0]!.coords).toEqual(lineHead(east, LANE_FADE_M));
    expect(draws[2]!.coords).toEqual(lineHead(west, LANE_FADE_M));
    expect(draws[0]!.cum).toEqual(cumLen(draws[0]!.coords));
    expect(draws[0]!.cum.at(-1)).toBeCloseTo(LANE_FADE_M, 3);
    expect(laneFeatures(draws).features.map(f => f.properties)).toEqual([
      { ci: 0, k: 'out', sel: true, w: 6 },
      { ci: 0, k: 'in', sel: true, w: 6 },
      { ci: 1, k: 'in', sel: false },
    ]);
  });

  it('draw the selected side its bay: back along the approach, then a few metres along the departure', () => {
    const bays = bayFeatures(ch).features;
    expect(bays).toHaveLength(1);
    expect(bays[0]!.properties).toEqual({ ci: 0, w: 6 });
    const line = bays[0]!.geometry as GeoJSON.LineString;
    expect(line.coordinates).toEqual([...lineHead(west, BAY_M).reverse(), ...lineHead(east, 3).slice(1)]);
  });

  it('draw the card in view as a selected side in its own colour, and nothing without lanes', () => {
    const card = laneDraws(laneHighlights({ selectedLocs: [], selectedLocId: null, laneFocus: { loc: loc('b'), ci: 3 }, laneData: lanes }));
    expect(card.map(d => [d.ci, d.sel])).toEqual([[3, true]]);
    expect(laneFeatures(laneDraws([])).features).toEqual([]);
    expect(bayFeatures([]).features).toEqual([]);
  });
});

describe('islandFeatures and crossingFeatures', () => {
  const square: [number, number][] = [
    [121.5, 25.03],
    [121.5001, 25.03],
    [121.5001, 25.0301],
    [121.5, 25.03],
  ];
  it("colour each platform by the side it serves, the selected side's at full strength and the others at `dim`", () => {
    const islands = islandHighlights(
      [
        { id: 'w1', locs: ['b', 'a'], coords: square, closed: true },
        { id: 'w2', locs: ['b'], coords: east },
        { id: 'w3', locs: ['zz'], coords: west },
      ],
      places[0]!.locations,
      'a',
    );
    const fs = islandFeatures(islands, 0.4).features;
    expect(fs.map(f => [f.properties!.ci, f.properties!.dim, f.geometry.type])).toEqual([
      [0, 1, 'Polygon'],
      [1, 0.4, 'LineString'],
      [0, 0.4, 'LineString'],
    ]);
    expect((fs[0]!.geometry as GeoJSON.Polygon).coordinates).toEqual([square]);
    expect((fs[1]!.geometry as GeoJSON.LineString).coordinates).toEqual(east);
  });

  it('draw each crossing as a line', () => {
    const fs = crossingFeatures(crossingHighlights([east, west])).features;
    expect(fs.map(f => (f.geometry as GeoJSON.LineString).coordinates)).toEqual([east, west]);
  });
});

describe('sidePills', () => {
  const pillsOf = (o: Partial<SceneInputs>) => sidePills(new SceneChannelBuilder(counters()).callouts(inputs(o)));

  it('a pill for each side with a destination, in its side colour; the selected one marked', () => {
    expect(pillsOf({ sides: sides('b') })).toEqual([
      { lid: 'a', lon: 121.5, lat: 25.03, text: '往東', ci: 0, selected: false },
      { lid: 'b', lon: 121.5, lat: 25.03, text: '往西', ci: 1, selected: true },
    ]);
  });

  it('none for a side without a destination and none in the route view; a place the catalog lacks keeps its pills', () => {
    expect(pillsOf({ sides: sides('a', ['往東']) }).map(p => p.lid)).toEqual(['a']);
    // A drop-off-only place is not on the map's list: its pill is the only mark of the kerb that is open.
    expect(pillsOf({ sides: { locs: [loc('new')], selectedId: 'new', labels: ['僅下車'] } })).toMatchObject([
      { lid: 'new', text: '僅下車', selected: true },
    ]);
    // A first side the place list lacks does not take the others' pills with it.
    expect(pillsOf({ sides: { locs: [loc('new'), loc('a')], selectedId: 'a', labels: ['往北', '往東'] } }).map(p => p.lid)).toEqual([
      'new',
      'a',
    ]);
    expect(pillsOf({ sides: sides('a'), routeMode: true })).toEqual([]);
  });

  it("leaves out the route stops' pills (the route overlay draws its own)", () => {
    const routeStop = callouts({
      routeMode: true,
      placeId: undefined,
      selectedLocs: [],
      selectedLocId: null,
      locLabels: [],
      routeStops: [
        {
          placeId: 'a',
          locationId: 'a',
          coordinate: [121.5, 25.03],
          label: 'A',
          role: 'focused',
          routeOccurrence: { routeId: 'dir:0', direction: 0, occurrence: 0, isContext: false, isSelected: true, isRideDestination: false },
        },
      ],
    });
    expect(routeStop).toHaveLength(1);
    expect(sidePills(routeStop)).toEqual([]);
  });
});

describe('placeStopStates', () => {
  const statesOf = (o: Partial<SceneInputs>) => {
    const i = inputs(o);
    return placeStopStates(new SceneChannelBuilder(counters()).placeStops(i), i.sides);
  };
  const marks = (active: string | null, starred: string[]) =>
    sceneMarks({ active, starred }, { active: MARK_ACTIVE_COLOR, starred: MARK_STARRED_COLOR });

  it("the open place's selected side 6 and its other sides 5, each in its side's colour", () => {
    const s = statesOf({ sides: sides('b'), marks: marks('d', []) });
    expect([...s.states]).toEqual([
      ['a', { ctx: 5, col: palOf(0).c }],
      ['b', { ctx: 6, col: palOf(1).c }],
      ['c', { ctx: 5, col: palOf(2).c }],
    ]);
    expect(s.openPid).toBe('p0');
    expect(s.activePid).toBeNull();
    expect(s.starredPids.size).toBe(0);
  });

  it('nothing while no side of the open place is selected', () => {
    expect(statesOf({ sides: sides(null) })).toBe(NO_PLACE_STOP_STATES);
  });

  it('the sides as written, whatever the place list holds: a side the list lacks, and not a side the list adds', () => {
    // The open place has 'new' (not in the place list) and 'a', not the list's 'b' and 'c'.
    const s = statesOf({ sides: { locs: [loc('new'), loc('a')], selectedId: 'new', labels: [] } });
    expect([...s.states]).toEqual([
      ['new', { ctx: 6, col: palOf(0).c }],
      ['a', { ctx: 5, col: palOf(1).c }],
    ]);
    expect(s.openPid).toBeNull(); // no place-list place to skip the label of
    expect(statesOf({ sides: { locs: [loc('b'), loc('a')], selectedId: 'a', labels: [] } }).openPid).toBe('p0');
  });

  it('no home marks while a place is open, even with no side selected (the channel leaves them out)', () => {
    expect(statesOf({ sides: sides(null), marks: marks('d', ['e']) })).toBe(NO_PLACE_STOP_STATES);
  });

  it("with no place open: the starred sides 7 and the card in view's 8, in the highlight colours", () => {
    const s = statesOf({ marks: marks('d', ['e', 'd']) });
    expect([...s.states].sort()).toEqual([
      ['d', { ctx: 8, col: MARK_ACTIVE_HEX }],
      ['e', { ctx: 7, col: palOf(MARK_STARRED_COLOR).c }],
    ]);
    expect(s.openPid).toBeNull();
    expect(s.activePid).toBe('p1');
    expect([...s.starredPids]).toEqual(['p2']);
    expect(statesOf({ marks: marks('d', []), routeMode: true }).states.size).toBe(0);
  });

  it('samePlaceStopStates compares what is drawn', () => {
    const a = statesOf({ sides: sides('b') });
    expect(samePlaceStopStates(a, statesOf({ sides: sides('b') }))).toBe(true);
    expect(samePlaceStopStates(a, statesOf({ sides: sides('a') }))).toBe(false);
    expect(samePlaceStopStates(statesOf({ marks: marks('d', ['e']) }), statesOf({ marks: marks('d', []) }))).toBe(false);
    expect(samePlaceStopStates(NO_PLACE_STOP_STATES, statesOf({}))).toBe(true);
  });
});

describe('laneHeadings', () => {
  it('two points along the first departure, else along the first approach reversed; none without lanes', () => {
    const hd = laneHeadings(places[0]!.locations, lanes);
    expect([...hd]).toEqual([
      ['a', [east[0], east[2]]],
      ['b', [west[2], west[0]]],
    ]);
  });
});

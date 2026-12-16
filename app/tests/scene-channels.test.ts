import { describe, expect, it } from 'vitest';
import {
  HIGHLIGHT_PART,
  NO_MARKS,
  NO_SIDES,
  SceneChannelBuilder,
  applySceneWrite,
  memoLast,
  replaceHighlights,
  type SceneInputs,
} from '../src/presentation/scene-channels';
import { placeChanged, sameMarks, sceneCatalog, sceneMarks } from '../src/presentation/scene-input-rules';
import {
  callouts,
  crossingHighlights,
  hiddenFocusStops,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeChannels,
  visibleRouteStops,
  type PlaceScanCounters,
} from '../src/presentation/context-channels';
import type { SemanticHighlight } from '../src/renderer-api';
import type { Place, StopLocation } from '../src/core/types';
import { routeLoopInput } from './fixtures/route-loop-input';

const loc = (id: string, lon = 121.5, lat = 25.03): StopLocation => ({ id, name: id, address: '', lat, lon, bearing: '' });
const place = (id: string, locIds: string[]): Place => ({
  id,
  name: `${id}站`,
  lat: 25.03,
  lon: 121.5,
  locations: locIds.map(l => loc(l)),
});
const places = [place('p0', ['a', 'b']), place('p1', ['c']), place('p2', ['A', 'B'])];
const counters = (): PlaceScanCounters => ({ placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 });
const strip: [number, number][] = [
  [121.5, 25.04],
  [121.5001, 25.0401],
];
const lane = (lon: number): { k: 'in' | 'out'; coords: [number, number][] }[] => [
  {
    k: 'in',
    coords: [
      [lon, 25.03],
      [lon + 0.001, 25.03],
    ],
  },
];

function inputs(c: PlaceScanCounters, o: Partial<SceneInputs> = {}): SceneInputs {
  return {
    planLegs: [],
    catalog: sceneCatalog(places, p => p.locations.length, c),
    lang: 'zh-Hant',
    rendererStopCatalog: false,
    sides: NO_SIDES,
    routeMode: false,
    marks: NO_MARKS,
    laneFocus: null,
    lanes: new Map(),
    islands: [],
    crossings: [],
    route: null,
    routeFocusVisible: true,
    rideAhead: null,
    nextBus: null,
    ...o,
  };
}

describe('memoLast', () => {
  it('returns the last result while every argument is the same object or value, and recomputes on any new one', () => {
    let runs = 0;
    const f = memoLast((a: object, b: number) => ({ a, b, run: ++runs }));
    const a = {};
    const first = f(a, 1);
    expect(f(a, 1)).toBe(first);
    expect(f({}, 1)).not.toBe(first); // an equal but new object
    expect(f(a, 2).run).toBe(3);
    expect(f(a, 2).run).toBe(3);
    expect(Object.is(f(a, NaN), f(a, NaN))).toBe(true);
  });
});

describe('SceneChannelBuilder', () => {
  it("builds each channel as context-channels' builder does", () => {
    const c = counters();
    const sides = { locs: places[0]!.locations, selectedId: 'b', labels: ['to X', 'to Y'] };
    const lanes = new Map([['b', lane(121.5)]]);
    const islands = [{ id: 1, coords: strip, locs: ['a'] }];
    const route = routeLoopInput({ selected: 2 });
    const i = inputs(c, { sides, lanes, islands, crossings: [strip], route, routeFocusVisible: false });
    const ch = new SceneChannelBuilder(counters()).build(i);
    const built = routeChannels(route);
    expect(ch.route).toEqual(built);
    expect(ch.routeStops).toEqual(visibleRouteStops(built.stops, false));
    expect(ch.hiddenFocus).toEqual(hiddenFocusStops(built.stops, false));
    expect(ch.placeStops).toEqual(
      placeStops(
        {
          places,
          placeIndexByLoc: i.catalog.placeIndexByLoc,
          weightOf: i.catalog.weightOf,
          lang: 'zh-Hant',
          rendererStopCatalog: false,
          selectedLocs: sides.locs,
          selectedLocId: 'b',
          routeMode: false,
          marks: new Map(),
          activeMark: null,
        },
        counters(),
      ),
    );
    expect(ch.lanes).toEqual(laneHighlights({ selectedLocs: sides.locs, selectedLocId: 'b', laneFocus: null, laneData: lanes }));
    expect(ch.lanes.map(h => h.kind)).toEqual(['lane', 'bay']);
    expect(ch.islands).toEqual(islandHighlights(islands, sides.locs, 'b'));
    expect(ch.crossings).toEqual(crossingHighlights([strip]));
    expect(ch.callouts).toEqual(
      callouts({
        routeMode: false,
        placeId: 'p0',
        selectedLocs: sides.locs,
        selectedLocId: 'b',
        locLabels: sides.labels,
        routeStops: ch.routeStops,
      }),
    );
    expect(ch.callouts.map(co => co.id)).toEqual(['board:a', 'board:b']);
    expect([ch.rideAhead, ch.nextBus]).toEqual([[], []]);
  });

  it("finds the open place from any of its sides: a first side the place list lacks keeps the others' pills", () => {
    const sides = { locs: [loc('new'), loc('b')], selectedId: 'b', labels: ['to N', 'to Y'] };
    const ch = new SceneChannelBuilder(counters()).callouts(inputs(counters(), { sides }));
    expect(ch.map(co => [co.id, co.target])).toEqual([
      ['board:new', { kind: 'stop', placeId: 'p0', locationId: 'new' }],
      ['board:b', { kind: 'stop', placeId: 'p0', locationId: 'b' }],
    ]);
    // No side in the place list (a drop-off-only place, kept off the map's list): named by its first side, its pills still mark it, and a
    // tap on one finds the place by its side.
    expect(
      new SceneChannelBuilder(counters())
        .callouts(inputs(counters(), { sides: { locs: [loc('new')], selectedId: 'new', labels: ['僅下車'] } }))
        .map(co => [co.id, co.emphasis, co.target]),
    ).toEqual([['board:new', 'selected', { kind: 'stop', placeId: 'new', locationId: 'new' }]]);
  });

  it('keeps every channel the same object while its inputs are, and rebuilds only the channels that read a new input', () => {
    const c = counters();
    const b = new SceneChannelBuilder(c);
    const i = inputs(counters(), { sides: { locs: places[0]!.locations, selectedId: 'a', labels: ['x', 'y'] }, route: routeLoopInput() });
    const one = b.build(i);
    const two = b.build({ ...i });
    for (const k of Object.keys(one) as (keyof typeof one)[]) expect(two[k], k).toBe(one[k]);
    expect(c.placeStopBuilds).toBe(1);
    // A side switch: the sides' channels, not the route's.
    const sidesB = { ...i.sides, selectedId: 'b' };
    const three = b.build({ ...i, sides: sidesB });
    const changed = (Object.keys(one) as (keyof typeof one)[]).filter(k => three[k] !== one[k]);
    expect(changed.sort()).toEqual(['callouts', 'islands', 'lanes', 'placeStops']);
    expect(c.placeStopBuilds).toBe(2);
    // The focus hidden: the route's stops, the hidden focus and the pills over them; the route itself is kept.
    const four = b.build({ ...i, sides: sidesB, routeFocusVisible: false });
    expect([four.route, four.placeStops, four.lanes]).toEqual([one.route, three.placeStops, three.lanes]);
    expect(four.route).toBe(one.route);
    expect(four.placeStops).toBe(three.placeStops);
    expect(four.routeStops).not.toBe(three.routeStops);
    expect(four.hiddenFocus).not.toBe(three.hiddenFocus);
  });

  it('rebuilds the place stops for a new catalog of the same list (its weight may read changed data)', () => {
    const c = counters();
    const b = new SceneChannelBuilder(c);
    const i = inputs(counters());
    const first = b.placeStops(i);
    expect(b.placeStops({ ...i, catalog: sceneCatalog(places, () => 7, counters()) })).not.toBe(first);
    expect(b.placeStops({ ...i, catalog: sceneCatalog(places, () => 7, counters()) })[0]!.weight).toBe(7);
    expect(c.placeStopBuilds).toBe(3);
  });

  it('builds the ride ahead and the next-bus line as one highlight each, or none', () => {
    const b = new SceneChannelBuilder(counters());
    const pts: [number, number][] = [
      [121.5, 25.03],
      [121.501, 25.03],
    ];
    expect(b.rideAhead(inputs(counters(), { rideAhead: { points: [pts[0]!], muted: false } }))).toEqual([]);
    const [ahead] = b.rideAhead(inputs(counters(), { rideAhead: { points: pts, muted: true } }));
    expect([ahead?.id, ahead?.kind, ahead?.selected, ahead?.points.length]).toEqual(['ride-ahead', 'approach', false, 2]);
    expect(b.nextBus(inputs(counters(), { nextBus: pts }))).toEqual([{ id: 'next-bus', kind: 'nextBus', points: pts }]);
    expect(b.nextBus(inputs(counters(), { nextBus: null }))).toEqual([]);
  });
});

describe('the catalog and the marks', () => {
  it('indexes the place list once per catalog, counting one city walk', () => {
    const c = counters();
    const cat = sceneCatalog(places, () => 1, c);
    expect([...cat.placeIndexByLoc.get('c')!]).toEqual([1]);
    expect(c).toEqual({ placeStopBuilds: 0, placeIndexBuilds: 1, placesScanned: 3 });
  });

  it('colours the starred sides and the active one (it wins), and compares marks by what they draw', () => {
    const m = sceneMarks({ active: 'a', starred: ['a', 'c'] }, { active: 1, starred: 4 });
    expect([...m.byLoc]).toEqual([
      ['a', 1],
      ['c', 4],
    ]);
    expect(sameMarks(m, sceneMarks({ active: 'a', starred: ['c', 'a'] }, { active: 1, starred: 4 }))).toBe(true);
    expect(sameMarks(m, sceneMarks({ active: null, starred: ['a', 'c'] }, { active: 1, starred: 4 }))).toBe(false);
    expect(sameMarks(m, sceneMarks({ active: 'a', starred: ['a', 'c'] }, { active: 1, starred: 5 }))).toBe(false);
    expect(sameMarks(NO_MARKS, sceneMarks({ active: null, starred: [] }, { active: 1, starred: 4 }))).toBe(true);
  });

  it('tells another place from a side switch', () => {
    const s = (ids: string[], sel: string | null = null) => ({ locs: ids.map(id => loc(id)), selectedId: sel, labels: [] });
    expect(placeChanged(s(['a', 'b'], 'a'), s(['a', 'b'], 'b'))).toBe(false);
    expect(placeChanged(s(['a', 'b']), s(['b', 'a']))).toBe(false);
    expect(placeChanged(s(['a', 'b']), s(['a']))).toBe(true);
    expect(placeChanged(s(['a', 'b']), s(['c', 'd']))).toBe(true);
    expect(placeChanged(NO_SIDES, NO_SIDES)).toBe(false);
  });
});

describe('applySceneWrite (both map hosts)', () => {
  it("keeps the planner's lines as written, and drops them with an empty write", () => {
    const c = counters();
    const leg = {
      id: 'plan-0',
      kind: 'planLeg' as const,
      points: [
        [121.5, 25],
        [121.51, 25],
      ] as const,
      colorIndex: 0,
    };
    const on = applySceneWrite(inputs(c), { planLegs: [leg] }, c);
    expect(new SceneChannelBuilder(c).build(on).planLegs).toEqual([leg]);
    expect(applySceneWrite(on, { planLegs: [] }, c).planLegs).toEqual([]);
  });
  const sides = (ids: string[], selectedId: string | null = ids[0] ?? null) => ({ locs: ids.map(l => loc(l)), selectedId, labels: [] });
  const island = { coords: strip, locs: ['a'], closed: false } as never;

  it('clears the islands and crossings when another place opens, or none, and keeps them on a side switch; the lanes stay', () => {
    const c = counters(),
      lanes = new Map([['a', lane(121.5)]]);
    const open = applySceneWrite(inputs(c), { sides: sides(['a', 'b']), islands: [island], crossings: [strip], lanes }, c);
    expect([open.islands, open.crossings]).toEqual([[island], [strip]]);
    const switched = applySceneWrite(open, { sides: sides(['a', 'b'], 'b') }, c);
    expect(switched.islands).toBe(open.islands);
    expect(switched.crossings).toBe(open.crossings);
    const other = applySceneWrite(open, { sides: sides(['c']) }, c);
    expect([other.islands, other.crossings]).toEqual([[], []]);
    const closed = applySceneWrite(open, { sides: NO_SIDES }, c);
    expect([closed.islands, closed.crossings]).toEqual([[], []]);
    expect(closed.lanes).toBe(lanes); // the lanes channel draws only open sides or the card in view's
    expect(new SceneChannelBuilder(c).lanes(closed)).toEqual([]);
  });

  it('keeps the marks while they draw the same, in the home marks colours', () => {
    const c = counters();
    const a = applySceneWrite(inputs(c), { marks: { active: 'a', starred: ['c'] } }, c);
    expect([...a.marks.byLoc]).toEqual([
      ['c', 2],
      ['a', 1],
    ]);
    expect(applySceneWrite(a, { marks: { active: 'a', starred: ['c'] } }, c).marks).toBe(a.marks);
    expect(applySceneWrite(a, { marks: { active: 'a', starred: ['c'], colors: { active: 3, starred: 4 } } }, c).marks.byLoc.get('a')).toBe(
      3,
    );
  });

  it('keeps the lane focus while it is the same side in the same colour, or none again', () => {
    const c = counters(),
      none = inputs(c);
    expect(applySceneWrite(none, { laneFocus: { loc: null, ci: 1 } }, c)).toBe(none);
    const f = applySceneWrite(none, { laneFocus: { loc: loc('a'), ci: 1 } }, c);
    expect(f.laneFocus).toEqual({ loc: loc('a'), ci: 1 });
    expect(applySceneWrite(f, { laneFocus: { loc: loc('a'), ci: 1 } }, c).laneFocus).toBe(f.laneFocus);
    expect(applySceneWrite(f, { laneFocus: { loc: loc('a'), ci: 2 } }, c).laneFocus).toEqual({ loc: loc('a'), ci: 2 });
    expect(applySceneWrite(f, { laneFocus: { loc: null, ci: 1 } }, c).laneFocus).toBeNull();
  });

  it('makes a new catalog for every places write, keeping the weight when none is given', () => {
    const c = counters(),
      i = inputs(c);
    const next = applySceneWrite(i, { places: { list: places } }, c);
    expect(next.catalog).not.toBe(i.catalog);
    expect(next.catalog.weightOf).toBe(i.catalog.weightOf);
  });

  it('shows the focus again when the route closes', () => {
    const c = counters();
    const hidden = applySceneWrite(inputs(c), { routeFocusVisible: false }, c);
    expect(hidden.routeFocusVisible).toBe(false);
    expect(applySceneWrite(hidden, { routeFocusVisible: false }, c)).toBe(hidden);
    expect(applySceneWrite(hidden, { route: null }, c).routeFocusVisible).toBe(true);
  });
});

describe('the shared empty inputs', () => {
  it('cannot be changed in place', () => {
    expect(Object.isFrozen(NO_SIDES) && Object.isFrozen(NO_SIDES.locs) && Object.isFrozen(NO_SIDES.labels)).toBe(true);
    expect(Object.isFrozen(NO_MARKS)).toBe(true);
    expect(() => (NO_MARKS.byLoc as Map<string, number>).set('a', 1)).toThrow(TypeError);
    expect(NO_MARKS.byLoc.size).toBe(0);
  });
});

describe('replaceHighlights', () => {
  const h = (id: string, kind: SemanticHighlight['kind']): SemanticHighlight => ({ id, kind, points: [] });
  it("replaces one part's highlights and moves the part to the end, keeping the others' order", () => {
    let all: SemanticHighlight[] = [];
    all = replaceHighlights(all, HIGHLIGHT_PART.islands, [h('island:0', 'island')]);
    all = replaceHighlights(all, HIGHLIGHT_PART.crossings, [h('cross:0', 'crossing')]);
    all = replaceHighlights(all, HIGHLIGHT_PART.lanes, [h('lane:a:0', 'lane'), h('bay:a', 'bay')]);
    all = replaceHighlights(all, HIGHLIGHT_PART.rideAhead, [h('ride-ahead', 'approach')]);
    expect(all.map(x => x.id)).toEqual(['island:0', 'cross:0', 'lane:a:0', 'bay:a', 'ride-ahead']);
    all = replaceHighlights(all, HIGHLIGHT_PART.islands, [h('island:0', 'island'), h('island:1', 'island')]);
    expect(all.map(x => x.id)).toEqual(['cross:0', 'lane:a:0', 'bay:a', 'ride-ahead', 'island:0', 'island:1']);
    all = replaceHighlights(all, HIGHLIGHT_PART.lanes, []);
    all = replaceHighlights(all, HIGHLIGHT_PART.nextBus, [h('next-bus', 'nextBus')]);
    expect(all.map(x => x.id)).toEqual(['cross:0', 'ride-ahead', 'island:0', 'island:1', 'next-bus']);
  });
});

import { describe, expect, it } from 'vitest';
import { hashIds } from '../src/core/geometry/roadshapes';
import { routeMapFeatures, type RouteMapInput } from '../src/core/route-map';
import type { StopLocation } from '../src/core/types';
import { callouts, hiddenFocusStops, resolveRouteStopTap, routeChannels, visibleRouteStops } from '../src/presentation/context-channels';
import { routeStopKey } from '../src/presentation/tap-policy';
import {
  routeDots,
  routeDraw,
  routeLineFeatures,
  routeNamedLids,
  routePills,
  routeStopFeatures,
  routeStopHitTap,
} from '../src/backends/gl-js/route-draw';
import { routeLoopInput } from './fixtures/route-loop-input';

const at = (id: string, eastM: number, northM = 0): StopLocation => ({
  id,
  name: `${id} name`,
  address: '',
  bearing: '',
  lat: 25.03 + northM / 111195,
  lon: 121.5 + eastM / 100800,
});
const visit = (locationId: string, i: number, extra: object = {}) => ({ stopId: `S${i}`, name: `${locationId}${i}`, locationId, ...extra });
const route = (ids: string[], o: Partial<RouteMapInput> = {}): RouteMapInput => {
  const locs = [...new Set(ids)].map((id, n) => at(id, n * 300, (n % 2) * 40));
  return { sequence: ids.map((id, i) => visit(id, i)), locations: Object.fromEntries(locs.map(l => [l.id, l])), direction: 0, ...o };
};
/** The route's selected-stop callouts, as the scene's callouts channel builds them in the route view. */
const routeCallouts = (r: ReturnType<typeof routeChannels>) =>
  callouts({
    routeMode: true,
    placeId: undefined,
    selectedLocs: [],
    selectedLocId: null,
    locLabels: [],
    routeStops: r.stops,
  });
const props = (fc: { features: { properties: unknown }[] }) => fc.features.map(f => f.properties);
const withoutStopId = (fc: { features: { properties: unknown }[] }) =>
  fc.features.map(f => {
    const { stop: _stop, ...rest } = f.properties as Record<string, unknown>;
    return rest;
  });

const cases: [string, RouteMapInput][] = [
  ['plain, with a context and a selection', route(['a', 'b', 'c', 'd'], { contextOccurrence: 1, selectedOccurrence: 3 })],
  ['the context selected', route(['a', 'b', 'c'], { contextOccurrence: 1, selectedOccurrence: 1 })],
  ['a loop after the last stop', routeLoopInput({ selected: 1 })],
  ['circular, selected at the end', route(['a', 'b', 'c', 'a'], { selectedOccurrence: 3 })],
  ['circular, context and selection at the start', route(['a', 'b', 'c', 'a'], { contextOccurrence: 0, selectedOccurrence: 0 })],
  ['circular, context at the start and the end selected', route(['a', 'b', 'c', 'a'], { contextOccurrence: 0, selectedOccurrence: 3 })],
  ['branches may mix', route(['a', 'b', 'c'], { sequenceMayMixBranches: true, selectedOccurrence: 2 })],
  [
    'a duplicated sequence row',
    { ...route(['a', 'b', 'c']), sequence: [visit('a', 0), visit('b', 1, { duplicateSequence: true }), visit('c', 2)] },
  ],
  ['a ride destination', route(['a', 'b', 'c', 'd'], { contextOccurrence: 0, selectedOccurrence: 1, rideDestinationOccurrence: 3 })],
  ['the ride destination selected', route(['a', 'b', 'c'], { selectedOccurrence: 2, rideDestinationOccurrence: 2 })],
  ['a long gap (approximate)', { ...route(['a', 'b']), locations: { a: at('a', 0), b: at('b', 3000) } }],
  [
    'a road shape',
    route(['a', 'b', 'c'], {
      contextOccurrence: 1,
      roadPattern: { h: hashIds(['a', 'b', 'c']), p: [12150000, 2503000, 25, 10, 25, 10, 25, 10, 25, 10], s: [0, 2, 4] },
      roadPatternKey: 'tpe:R1:0',
    }),
  ],
  ['one located stop', route(['a'], { selectedOccurrence: 0 })],
];

describe('routeDraw', () => {
  it.each(cases)('draws the same lines and stops as core/route-map (%s)', (_name, input) => {
    const f = routeMapFeatures(input),
      ch = routeChannels({ ...input, direction: input.direction });
    const lines = routeLineFeatures(ch),
      stops = routeStopFeatures(ch);
    // Stops: the same features in the same order, with the same properties in the same order, without the source stop id.
    expect(JSON.stringify(props(stops))).toBe(JSON.stringify(withoutStopId(f.stops)));
    expect(stops.features.map(s => s.geometry.coordinates)).toEqual(f.stops.features.map(s => s.geometry.coordinates));
    // Lines: solid, dashed and the casing, each in route order.
    expect(JSON.stringify(props(lines.line))).toBe(JSON.stringify(props(f.line)));
    expect(JSON.stringify(props(lines.approx))).toBe(JSON.stringify(props(f.approx)));
    expect(lines.line.features.map(l => l.geometry.coordinates)).toEqual(f.line.features.map(l => l.geometry.coordinates));
    expect(lines.approx.features.map(l => l.geometry.coordinates)).toEqual(f.approx.features.map(l => l.geometry.coordinates));
    expect(JSON.stringify(lines.casing.features)).toBe(JSON.stringify(f.casing.features));
  });

  it.each(cases)(
    'pills the selected stop and the ride destination, opening the visits they are drawn for, and dots the focus (%s)',
    (_name, input) => {
      const f = routeMapFeatures(input),
        ch = routeChannels({ ...input, direction: input.direction });
      const marker = (loc: string) => f.stops.features.find(s => s.properties?.loc === loc)!;
      const pills = routePills(ch, routeCallouts(ch));
      // One pill per marker that is selected or the ride's destination (the context stop has none), at its marker. A tap on it opens the
      // selected visit (the ride destination's when not selected), which on a circular route's shared end is not the marker's own
      // occurrence: the host resolves it (`resolveRouteStopTap`), as for every renderer.
      const selectedVisit = f.labels.find(l => l.role === 'selected')?.occurrence;
      const drawn = f.stops.features.map(s => s.properties!).filter(p => (p.sel === 1 || p.rideDestination === 1) && !!p.name);
      expect(pills.map(p => [p.occurrence, p.locationId, p.name, p.role])).toEqual(
        drawn.map(p => [p.occ, p.loc, p.name, p.sel === 1 ? 'selected' : 'destination']),
      );
      expect(
        pills.map(p =>
          resolveRouteStopTap(ch, ch.stops, { direction: input.direction, occurrence: p.occurrence, locationId: p.locationId }, true),
        ),
      ).toEqual(
        drawn.map(p => ({ kind: 'stop', occurrence: p.sel === 1 ? selectedVisit : input.rideDestinationOccurrence, locationId: p.loc })),
      );
      for (const p of pills) {
        expect(p.lngLat).toEqual(marker(p.locationId).geometry.coordinates);
        expect(p.sharedEnd).toBe(marker(p.locationId).properties?.loop === 1);
      }
      // A dot over the bus canvas for each context or selected marker, in the selected look when it is both.
      expect(routeDots(ch).map(d => [d.locationId, d.role, d.sharedEnd])).toEqual(
        f.stops.features
          .map(s => s.properties!)
          .filter(p => p.ctx === 1 || p.sel === 1)
          .map(p => [p.loc, p.sel === 1 ? 'selected' : 'context', p.loop === 1]),
      );
    },
  );

  it.each(cases)("gives the stop layer the route's locations and terminals (%s)", (_name, input) => {
    const ch = routeChannels({ ...input, direction: input.direction }),
      d = routeDraw(ch);
    // What MapAdapter.setRoute computed before step 3.4h, from the sequence and the loop.
    const seq = (input.sequence ?? []).map(v => v.locationId).filter((id): id is string => !!id && !!input.locations[id]);
    const loop = (input.loop?.sequence.slice(0, input.loop.count) ?? [])
      .map(v => v.locationId)
      .filter((id): id is string => !!id && !!input.locations[id]);
    expect([...d.stopContext.route].sort()).toEqual([...new Set([...seq, ...loop])].sort());
    expect([...d.stopContext.routeTerminals].sort()).toEqual([...new Set(seq.length ? [seq[0]!, seq.at(-1)!] : [])].sort());
    const f = routeMapFeatures(input);
    expect(d.drawable).toBe(f.line.features.length + f.approx.features.length > 0);
    expect(d.approximate).toBe(f.hasApproximateGeometry);
  });

  it('pills a stop visited twice at its marker; the host opens the selected visit from the pill, the marker its own (#637 item 6)', () => {
    const input = route(['a', 'b', 'c', 'a'], { selectedOccurrence: 3 });
    const ch = routeChannels(input),
      start = ch.stops.find(s => s.locationId === 'a')!;
    expect(start.routeOccurrence).toMatchObject({ occurrence: 0, isSelected: true });
    // the callout targets the marker (the renderers' labels key on it), and the GL pill stands there; the pill opens the selected visit,
    // which the host resolves for every renderer (the wire carries no visit)
    expect(routeCallouts(ch).map(c => c.target)).toMatchObject([{ kind: 'routeStop', occurrence: 0, locationId: 'a' }]);
    expect(routePills(ch, routeCallouts(ch)).map(p => [p.role, p.occurrence])).toEqual([['selected', 0]]);
    expect(ch.pillVisits).toEqual(new Map([['0:0:a', { selected: 3 }]]));
    const marker = { direction: 0 as const, occurrence: 0, locationId: 'a' };
    expect(resolveRouteStopTap(ch, ch.stops, marker, true)).toEqual({ kind: 'stop', occurrence: 3, locationId: 'a' });
    expect(resolveRouteStopTap(ch, ch.stops, marker, false)).toEqual({ kind: 'stop', occurrence: 0, locationId: 'a' });
    // the ride destination's pill likewise opens the destination visit
    const ride = routeChannels(route(['a', 'b', 'c', 'a'], { rideDestinationOccurrence: 3 }));
    expect(routePills(ride, routeCallouts(ride)).map(p => [p.role, p.occurrence])).toEqual([['destination', 0]]);
    expect(resolveRouteStopTap(ride, ride.stops, marker, true)).toEqual({ kind: 'stop', occurrence: 3, locationId: 'a' });
    // selected at the first visit, the ride's destination at the second: with the focus hidden the pill is the destination's, and opens it
    const both = routeChannels(route(['a', 'b', 'c', 'a'], { selectedOccurrence: 0, rideDestinationOccurrence: 3 }));
    const shown = visibleRouteStops(both.stops, false);
    const hiddenPills = routePills(
      both,
      callouts({ routeMode: true, placeId: undefined, selectedLocs: [], selectedLocId: null, locLabels: [], routeStops: shown }),
      shown,
    );
    expect(hiddenPills.map(p => [p.role, p.occurrence])).toEqual([['destination', 0]]);
    expect(resolveRouteStopTap(both, shown, { direction: 0, occurrence: 0, locationId: 'a' }, true).occurrence).toBe(3);
  });

  it("pills the ride destination, and no context stop, as the native map's callouts do", () => {
    const ch = routeChannels(route(['a', 'b', 'c'], { contextOccurrence: 0, rideDestinationOccurrence: 2 }));
    const cs = routeCallouts(ch);
    expect(cs.map(c => c.id)).toEqual(['route-stop:0:2']);
    expect(routePills(ch, cs).map(p => [p.role, p.locationId, p.occurrence])).toEqual([['destination', 'c', 2]]);
  });

  it('with the focus hidden: pills only the ride destination, which the stop layer leaves to its pill', () => {
    const ch = routeChannels(route(['a', 'b', 'c', 'd'], { contextOccurrence: 0, selectedOccurrence: 1, rideDestinationOccurrence: 3 }));
    const hidden = hiddenFocusStops(ch.stops, false),
      shownStops = visibleRouteStops(ch.stops, false);
    const pills = routePills(
      ch,
      callouts({ routeMode: true, placeId: undefined, selectedLocs: [], selectedLocId: null, locLabels: [], routeStops: shownStops }),
      shownStops,
    );
    expect(pills.map(p => [p.role, p.locationId])).toEqual([['destination', 'd']]);
    expect([...routeNamedLids(pills)]).toEqual(['d']);
    expect(hidden.map(s => s.locationId)).toEqual(['a', 'b']); // the host absorbs a tap on these (renderer-map-host.ts)
    // The ride destination that is also the selected stop stays: pilled and tappable while the focus is hidden.
    const both = routeChannels(route(['a', 'b', 'c'], { selectedOccurrence: 2, rideDestinationOccurrence: 2 }));
    expect(hiddenFocusStops(both.stops, false)).toEqual([]);
    const kept = callouts({
      routeMode: true,
      placeId: undefined,
      selectedLocs: [],
      selectedLocId: null,
      locLabels: [],
      routeStops: visibleRouteStops(both.stops, false),
    });
    expect(routePills(both, kept, visibleRouteStops(both.stops, false)).map(p => [p.role, p.locationId])).toEqual([['destination', 'c']]);
  });

  it('pills no selected stop whose name is empty (the callouts give it none)', () => {
    const input = route(['a', 'b'], { selectedOccurrence: 1 });
    input.sequence = [visit('a', 0), { stopId: 'S1', name: ' ', locationId: 'b' }];
    input.locations.b = { ...input.locations.b!, name: '' };
    const ch = routeChannels(input);
    expect(routeMapFeatures(input).labels.map(l => [l.role, l.name])).toEqual([['selected', '']]);
    expect(routePills(ch, routeCallouts(ch))).toEqual([]);
  });

  it("carries the contract's branch flag on the lines that may mix branches and its shared end (`isLoop`), but no terminal on the wire", () => {
    const ch = routeChannels(route(['a', 'b', 'c', 'a'], { sequenceMayMixBranches: true }));
    expect(ch.branches.size).toBeGreaterThan(0);
    expect([ch.terminals.size, ch.sharedEnds.size]).toEqual([1, 1]);
    expect(ch.routes.filter(r => r.branch).map(r => r.id)).toEqual([...ch.branches]); // GL draws no casing under them (step 3.6d)
    expect(ch.routes.every(r => !r.branch || r.approximate)).toBe(true); // a branch stretch is dashed on every renderer already
    expect(ch.routes.some(r => 'branch' in r && !r.branch)).toBe(false);
    expect(ch.stops.some(s => s.routeOccurrence && 'isTerminal' in s.routeOccurrence)).toBe(false);
    // the shared end is on the wire, so GlJsRenderer draws it square as the channel does (kagelump/tpbus#637 item 7)
    const looped = ch.stops.filter(s => s.routeOccurrence?.isLoop);
    expect(looped.map(s => routeStopKey(s.routeOccurrence!.direction, s.routeOccurrence!.occurrence, s.locationId))).toEqual([
      ...ch.sharedEnds,
    ]);
    expect(ch.stops.some(s => s.routeOccurrence && 'isLoop' in s.routeOccurrence && !s.routeOccurrence.isLoop)).toBe(false);
  });

  it('opens a tapped feature as its own properties say, even one of the route drawn before (a stale source)', () => {
    const now = routeChannels(routeLoopInput());
    const props = (f: GeoJSON.Feature) => f.properties as Record<string, unknown>;
    const [first, , , loop] = routeStopFeatures(now).features.map(props);
    expect(routeStopHitTap(first!, now.loops)).toEqual({ kind: 'stop', occurrence: 0, locationId: 'A' });
    expect(routeStopHitTap(loop!, now.loops)).toEqual({ kind: 'loop', direction: 1, occurrence: 0 });
    // Just after a switch to a route with no loop, GL can still hold the old loop marker: it opens its loop, not a stop of the new route.
    const switched = routeChannels(route(['x', 'y']));
    expect(switched.loops.size).toBe(0);
    expect(routeStopHitTap(loop!, switched.loops)).toEqual({ kind: 'loop', direction: 1, occurrence: 0 });
    // A feature without `ldir` falls back to the loop set.
    const { ldir: _ldir, ...noLdir } = loop!;
    expect(routeStopHitTap(noLdir, now.loops)).toEqual({ kind: 'loop', direction: 1, occurrence: 0 });
    expect(routeStopHitTap(noLdir, switched.loops)).toEqual({ kind: 'stop', occurrence: 0, locationId: 'L1' });
  });
});

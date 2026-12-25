import { describe, expect, it } from 'vitest';
import {
  back,
  cloneFrame,
  closeToMap,
  endpointKey,
  firstAvailableDirection,
  dropTrip,
  frameKey,
  initialNavigation,
  MAX_NAVIGATION_HISTORY,
  occurrenceForLocation,
  occurrenceForStop,
  pushFrame,
  reconcileRouteOccurrence,
  replaceCurrent,
  routeEntryOrigin,
  routeFocusIntent,
  searchOverlayForBack,
  systemBackConsumable,
  updateCurrent,
  updateCurrentIf,
  type CameraSnapshot,
  type PlanFrame,
  type MapFrame,
  type RouteFrame,
  type SearchFrame,
  type StopFrame,
} from '../src/core/navigation';

const cam = (lon = 121.5, lat = 25.03, pitch = 0, bearing = 0): CameraSnapshot => ({ center: [lon, lat], zoom: 16, pitch, bearing });
const map = (c = cam()): MapFrame => ({ kind: 'map', camera: c });
const stop = (placeId: string, locationId: string, c = cam(121.51, 25.031, 60, -21)): StopFrame => ({
  kind: 'stop',
  placeId,
  locationId,
  camera: c,
  freeCamera: cam(),
  detent: 'half',
  cardsScrollTop: 0,
  cardsScrollLeft: 0,
});
const search = (query: string): SearchFrame => ({
  kind: 'search',
  query,
  camera: cam(),
  resultsScrollTop: 80,
  resultsScrollLeft: 0,
  focusKey: 'q',
});
const route = (routeId: string, origin: RouteFrame['origin'], direction: 0 | 1 = 0): RouteFrame => ({
  kind: 'route',
  routeId,
  direction,
  origin,
  contextLocationId: null,
  selectedOccurrence: null,
  follow: 'auto',
  detent: 'half',
  listScrollTop: 0,
  camera: cam(121.52, 25.04),
});

describe('bounded destination history', () => {
  it('captures and restores the stop camera (including pitch/bearing), detent, scroll and focus exactly', () => {
    const origin = {
      ...stop('pA', 'lA', cam(121.5001, 25.0001, 60, -21)),
      detent: 'full' as const,
      cardsScrollTop: 240,
      cardsScrollLeft: 12,
      focusKey: 'card:lA:R1:0',
    };
    const state = pushFrame(initialNavigation(origin), route('R1', origin));
    const restored = back(state);
    expect(restored.changed).toBe(true);
    expect(restored.state.current).toEqual(origin);
    expect(restored.state.stack).toEqual([]);
    expect(restored.state.current).not.toBe(origin); // snapshots are cloned, never shared with the live UI
  });

  it('Stop A → Route R → Stop B → Back restores the route and then Stop A', () => {
    let state = pushFrame(initialNavigation(map()), stop('pA', 'lA'));
    const a = state.current as StopFrame;
    state = pushFrame(state, route('R1', a, 1));
    state = updateCurrent(state, f =>
      f.kind === 'route' ? { ...f, direction: 1, selectedOccurrence: 7, listScrollTop: 320, detent: 'full' } : f,
    );
    const routeSnapshot = state.current as RouteFrame;
    state = pushFrame(state, stop('pB', 'lB'));
    expect(state.stack.map(frameKey)).toEqual(['map', 'stop:pA:lA', 'route:R1']);

    let step = back(state);
    expect(step.state.current).toEqual(routeSnapshot); // same direction, occurrence, scroll, detent and camera
    step = back(step.state);
    expect(step.state.current).toEqual(a); // same boarding side and stop camera
    expect(step.state.stack.map(frameKey)).toEqual(['map']);
  });

  it('query → Route R → Stop B → Back restores route, query/results, then leaves search', () => {
    let state = pushFrame(initialNavigation(map()), search('299'));
    const queryFrame = state.current as SearchFrame;
    state = pushFrame(state, route('R1', queryFrame));
    state = pushFrame(state, stop('pB', 'lB'));

    let step = back(state); // Stop B → route
    expect(step.state.current.kind).toBe('route');
    step = back(step.state); // route → search
    expect(step.state.current).toEqual(queryFrame);
    expect((step.state.current as SearchFrame).resultsScrollTop).toBe(80);
    step = back(step.state); // search → map
    expect(step.state.current.kind).toBe('map');
    expect(step.state.stack).toEqual([]);
  });

  it('free map → stop → route → Back → Back returns the original map camera, not the stop camera', () => {
    const free = cam(121.4, 25.1, 0, 0);
    let state = pushFrame(initialNavigation(map(free)), stop('pA', 'lA'));
    state = pushFrame(state, route('R1', state.current as StopFrame));
    let step = back(state);
    expect(step.state.current.kind).toBe('stop');
    step = back(step.state);
    expect(step.state.current).toEqual(map(free));
    expect((step.state.current as MapFrame).camera.pitch).toBe(0);
  });

  it('Close clears history and goes to the free map at the current camera; Back is different', () => {
    let state = pushFrame(initialNavigation(map(cam(1, 2))), stop('pA', 'lA'));
    const current = cam(3, 4, 0, 0);
    state = pushFrame(state, route('R1', state.current as StopFrame));
    expect(back(state).state.current.kind).toBe('stop');

    const closed = closeToMap(state, current);
    expect(closed.stack).toEqual([]);
    expect(closed.current).toEqual(map(current));
    expect(back(closed).changed).toBe(false);
  });
});

describe('incidental state changes never grow history', () => {
  it('direction, selection, follow, detent, scroll and camera updates mutate the current route frame only', () => {
    let state = pushFrame(initialNavigation(map()), route('R1', map()));
    const before = state.stack.map(frameKey);
    state = updateCurrent(state, f =>
      f.kind === 'route'
        ? { ...f, direction: 1, selectedOccurrence: 5, follow: 'user', detent: 'full', listScrollTop: 500, camera: cam(9, 9) }
        : f,
    );
    expect(state.stack.map(frameKey)).toEqual(before);
    expect(state.current).toMatchObject({ direction: 1, selectedOccurrence: 5, follow: 'user', detent: 'full', listScrollTop: 500 });
  });

  it('a fast repeated stop/route action updates instead of duplicating the same destination', () => {
    let state = pushFrame(initialNavigation(map()), stop('pA', 'lA'));
    state = pushFrame(state, stop('pA', 'lA'));
    expect(state.stack.map(frameKey)).toEqual(['map']);
    state = pushFrame(state, route('R1', state.current as StopFrame));
    state = pushFrame(state, route('R1', state.current as StopFrame));
    expect(state.stack.map(frameKey)).toEqual(['map', 'stop:pA:lA']);
  });

  it('keeps the stack bounded', () => {
    let state = initialNavigation(map());
    for (let i = 0; i < MAX_NAVIGATION_HISTORY + 8; i++) state = pushFrame(state, stop(`p${i}`, `l${i}`));
    expect(state.stack).toHaveLength(MAX_NAVIGATION_HISTORY);
    expect(state.current.kind).toBe('stop');
  });
});

describe('stale refreshes and occurrence identity', () => {
  it('an asynchronous update from a destination the user left cannot overwrite the new current frame', () => {
    let state = pushFrame(initialNavigation(map()), stop('pA', 'lA'));
    const stale = state.current;
    state = pushFrame(state, route('R1', stale as StopFrame));
    const next = updateCurrentIf(state, stale, f => (f.kind === 'stop' ? { ...f, cardsScrollTop: 999 } : f));
    expect(next).toBe(state); // unchanged
    expect(next.current.kind).toBe('route');
  });

  it('a refreshed route keeps the same stop + occurrence and clears one that disappeared', () => {
    const frame: RouteFrame = { ...route('R1', map()), selectedOccurrence: 2, selectedStopId: 's2' };
    expect(reconcileRouteOccurrence(frame, [{ occurrence: 2, stopId: 's2' }])).toBe(frame);
    expect(reconcileRouteOccurrence(frame, [{ occurrence: 2, stopId: 'other' }]).selectedOccurrence).toBeNull();
    expect(reconcileRouteOccurrence(frame, [{ occurrence: 1, stopId: 's1' }]).selectedOccurrence).toBeNull();
  });

  it('finds the exact physical boarding occurrence and first available direction', () => {
    const stops = [
      { occurrence: 0, locationId: 'a' },
      { occurrence: 1, locationId: 'b' },
    ];
    expect(occurrenceForLocation(stops, 'b')).toBe(1);
    expect(occurrenceForLocation(stops, 'missing')).toBeNull();
    expect(firstAvailableDirection({ directions: [{ available: false }, { available: true }] })).toBe(1);
  });

  it('resolves an arrival card by exact source stopId, including a repeated physical location', () => {
    const stops = [
      { occurrence: 0, stopId: 's1', locationId: 'a' },
      { occurrence: 1, stopId: 's2', locationId: 'b' },
      { occurrence: 2, stopId: 's3', locationId: 'a' },
    ];
    expect(occurrenceForStop(stops, 's3')).toBe(2); // repeated visit: not collapsed to the first location
    expect(occurrenceForStop(stops, 'missing')).toBeNull(); // a present unmatched stopId never falls back by location
    expect(occurrenceForStop(stops, null)).toBeNull();
  });

  it('keeps a saved row Back target when focus is only on a transient Open action', () => {
    expect(routeFocusIntent('rd:open:pin:12', 'rd:stop:tpe:S:12')).toBe('rd:stop:tpe:S:12');
    expect(routeFocusIntent('rd:open:tpe:S:12:12', 'rd:stop:tpe:S:12')).toBe('rd:stop:tpe:S:12');
    expect(routeFocusIntent('rd:stop:tpe:S:14', 'rd:stop:tpe:S:12')).toBe('rd:stop:tpe:S:14');
    expect(routeFocusIntent(undefined, 'rd:stop:tpe:S:12')).toBe('rd:stop:tpe:S:12');
  });

  it('replaceCurrent does not create a Back step', () => {
    const state = pushFrame(initialNavigation(map()), stop('pA', 'lA'));
    const replaced = replaceCurrent(state, route('R1', state.current as StopFrame));
    expect(replaced.stack.map(frameKey)).toEqual(['map']);
  });
});

describe('search-origin route entries over a mounted stop', () => {
  it('a route chosen from the transient search overlay keeps the overlay snapshot as its SearchFrame-like origin', () => {
    const mounted = stop('pA', 'lA');
    const overlay = search('299');
    const origin = routeEntryOrigin(mounted, 'search', overlay);
    expect(origin).toEqual(overlay); // query, results scroll and focus captured intact
    expect((origin as SearchFrame).query).toBe('299');
    expect((origin as SearchFrame).resultsScrollTop).toBe(80);

    // The still-mounted stop stays the history destination…
    const state = pushFrame(initialNavigation(mounted), { ...route('R1', origin), origin });
    expect(state.stack.map(frameKey)).toEqual(['stop:pA:lA']);
    const step = back(state);
    expect(step.state.current.kind).toBe('stop');
    // …and Back reopens the captured search results over it, instead of jumping to the bare stop.
    const reopened = searchOverlayForBack(state.current, step.state.current);
    expect(reopened).toEqual(overlay);
    expect(reopened?.query).toBe('299');
    expect(reopened?.resultsScrollTop).toBe(80);
    expect(reopened?.focusKey).toBe('q');
  });

  it('a route from a real search destination or from a card keeps the ordinary origin and Back', () => {
    const queryFrame = search('299');
    expect(routeEntryOrigin(queryFrame, 'search', null)).toMatchObject({ kind: 'search', query: '299' });
    expect(routeEntryOrigin(stop('pA', 'lA'), 'card', null)).toMatchObject({ kind: 'stop', placeId: 'pA' });
    expect(routeEntryOrigin(map(), 'map', search('stale'))).toMatchObject({ kind: 'map' });

    // Back to a real Search destination is the ordinary restore: nothing extra is reopened.
    const state = pushFrame(initialNavigation(queryFrame), route('R1', queryFrame));
    const step = back(state);
    expect(step.state.current).toEqual(queryFrame);
    expect(searchOverlayForBack(state.current, step.state.current)).toBeNull();
  });

  it('a route chosen from the overlay over a route restores the overlay over that route', () => {
    const under = route('R1', map());
    const overlay = search('307');
    const origin = routeEntryOrigin(under, 'search', overlay);
    expect(origin).toEqual(overlay); // the first route's inherited origin is not reused
    const state = pushFrame(initialNavigation(under), { ...route('R2', origin), origin });
    const step = back(state);
    expect(step.state.current.kind).toBe('route');
    expect(searchOverlayForBack(state.current, step.state.current)).toEqual(overlay);
  });

  it('searchOverlayForBack only fires when leaving a search-origin route for a mounted Stop/Route', () => {
    const withSearch = route('R1', search('299'));
    expect(searchOverlayForBack(stop('pA', 'lA'), map())).toBeNull(); // leaving a stop
    expect(searchOverlayForBack(route('R2', map()), map())).toBeNull(); // map-origin route
    expect(searchOverlayForBack(withSearch, search('299'))).toBeNull(); // ordinary search restore
    expect(searchOverlayForBack(withSearch, map())).toBeNull(); // nothing mounted to host it
    expect(searchOverlayForBack(null, stop('pA', 'lA'))).toBeNull();
    expect(searchOverlayForBack(withSearch, stop('pA', 'lA'))).not.toBeNull();
  });
});

describe('system Back re-arming at the map root (PR 59 review)', () => {
  it('is armed only while an internal destination or overlay can consume Back', () => {
    expect(systemBackConsumable({ screen: 'map', stackDepth: 0 })).toBe(false); // true root: never re-armed
    expect(systemBackConsumable({ screen: 'map', stackDepth: 1 })).toBe(true);
    expect(systemBackConsumable({ screen: 'map', stackDepth: 0, keypad: true })).toBe(true); // the route keypad goes first
    expect(systemBackConsumable({ screen: 'stop', stackDepth: 0 })).toBe(true);
    expect(systemBackConsumable({ screen: 'route', stackDepth: 2 })).toBe(true);
    expect(systemBackConsumable({ screen: 'search', stackDepth: 1 })).toBe(true);
    expect(systemBackConsumable({ screen: 'map', stackDepth: 0, dialog: true })).toBe(true); // first Back closes About
    expect(systemBackConsumable({ screen: 'map', stackDepth: 0, menu: true })).toBe(true);
    expect(systemBackConsumable({ screen: 'map', stackDepth: 0, searchOverlay: true })).toBe(true);
  });

  it('map → stop → route → Back → Back lands at the root, where Back is not re-armed', () => {
    let state = pushFrame(initialNavigation(map()), stop('pA', 'lA'));
    state = pushFrame(state, route('R1', state.current as StopFrame));

    let step = back(state); // Back → stop: still armed for the next system Back
    expect(step.state.current.kind).toBe('stop');
    expect(systemBackConsumable({ screen: 'stop', stackDepth: step.state.stack.length })).toBe(true);

    step = back(step.state); // Back → root map: the spent entry is not replaced
    expect(step.state.current.kind).toBe('map');
    expect(step.state.stack).toEqual([]);
    expect(systemBackConsumable({ screen: 'map', stackDepth: step.state.stack.length })).toBe(false);
    expect(back(step.state).changed).toBe(false); // nothing internal left: the browser/WebView takes Back
  });
});

describe('plan frames', () => {
  const plan = (over: Partial<PlanFrame> = {}): PlanFrame => ({
    kind: 'plan',
    origin: { kind: 'you' },
    destination: { kind: 'place', name: '台北101', lat: 25.034, lon: 121.5645, poiId: 'n1' },
    departAt: null,
    selectedKey: null,
    detent: 'half',
    camera: cam(),
    ...over,
  });
  it('keys a trip by its ends: a place by its POI, a stop by its location, else its point', () => {
    expect(endpointKey(null)).toBe('');
    expect(endpointKey({ kind: 'you' })).toBe('you');
    expect(endpointKey({ kind: 'stop', name: 'A', lat: 25, lon: 121.5, locationId: 'tpe:1' })).toBe('tpe:1');
    expect(endpointKey({ kind: 'pin', name: '', lat: 25.0000049, lon: 121.5 })).toBe('25.00000,121.50000');
    expect(frameKey(plan())).toBe('plan:you>n1');
    expect(frameKey(plan({ origin: null }))).toBe('plan:>n1');
    // The time and the option shown are not the trip: changing them is the same frame.
    expect(frameKey(plan({ departAt: 1, selectedKey: 'k' }))).toBe(frameKey(plan()));
  });
  it('clones its ends and camera, empty ends included', () => {
    const f = plan({ origin: null });
    const c = cloneFrame(f) as PlanFrame;
    expect(c).toEqual(f);
    expect(c.destination).not.toBe(f.destination);
    expect(c.camera).not.toBe(f.camera);
    expect(c.origin).toBeNull();
  });
});

describe('a started trip in the history', () => {
  const plan = (trip?: number) =>
    ({
      kind: 'plan',
      origin: { kind: 'you' },
      destination: null,
      departAt: null,
      selectedKey: null,
      detent: 'half',
      camera: cam(),
      trip,
    }) as unknown as PlanFrame;
  it('is under a new plan to the same place, until another trip replaces it', () => {
    let state = pushFrame(pushFrame(initialNavigation(map()), stop('pA', 'lA')), plan(1));
    state = pushFrame(state, plan());
    expect(state.stack.map(frameKey)).toEqual(['map', 'stop:pA:lA', 'plan:you>#1']);
    expect(frameKey(back(state).state.current)).toBe('plan:you>#1');
    // The same plan twice is one Back step, as ever.
    expect(pushFrame(state, plan()).stack).toHaveLength(3);
    expect(dropTrip(state, 1).stack.map(frameKey)).toEqual(['map', 'stop:pA:lA']);
    expect(dropTrip(state, 2).stack).toHaveLength(3);
  });
  it('replaced between two visits of one screen, leaves one of them', () => {
    const seen = (listScrollTop: number, origin: RouteFrame['origin']): RouteFrame => ({ ...route('R1', origin), listScrollTop });
    let state = pushFrame(pushFrame(initialNavigation(map()), seen(1, map())), plan(1));
    state = pushFrame(pushFrame(state, seen(2, plan(1))), plan());
    const { stack } = dropTrip(state, 1);
    expect(stack.map(f => f.kind)).toEqual(['map', 'route']);
    expect(stack[1]).toMatchObject({ listScrollTop: 2, origin: { kind: 'map' } });
    // The plan the next trip starts from, seen before the one it replaces.
    state = pushFrame(pushFrame(pushFrame(initialNavigation(map()), plan()), plan(1)), plan());
    expect(dropTrip(state, 1).stack.map(f => f.kind)).toEqual(['map']);
  });
});

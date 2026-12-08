// L3 kernel scenarios (step 4.8): the route Back journeys of #43/#52 that still apply (the 2.5 row's UX decision): Stop → Route → Stop →
// Back → Back → Back, a route from the map, route to route, Close, and a route whose data is gone. Each destination's session starts on
// mount and ends on unmount (the stop's and the route's arrival watches), and Back restores the frame that was left: its side, its
// selection and its origin. Over the `?fixture` files; the sheet, the camera and focus are the browser flows' (route-entry-exit, stop-route-back).
import { describe, expect, it } from 'vitest';
import type { Kernel } from '../src/app/kernel';
import { systemBackConsumable, type RouteFrame, type StopFrame } from '../src/core/navigation';
import { buildRouteDetail } from '../src/core/route-detail';
import type { Place } from '../src/core/types';
import { ETA, fixtureKernel } from './support/kernel';

const kinds = (k: Kernel) => [...k.router.nav.stack, k.router.nav.current].map(f => f.kind);
const consumable = (k: Kernel) => systemBackConsumable({ screen: k.router.nav.current.kind, stackDepth: k.router.nav.stack.length });

/**
 * A stop with two sides, a route serving its quieter side, and another stop of that route (a different place) in the catalog: the
 * journey Stop A (side) → Route → Stop B.
 */
function journey(k: Kernel) {
  const visits = (id: string) => k.index().visitsByLocation[id] ?? [];
  for (const a of [...k.places()!.places].filter(p => p.locations.length > 1)) {
    const side = [...a.locations].sort((x, y) => visits(x.id).length - visits(y.id).length)[0]!.id;
    for (const v of visits(side)) {
      const detail = buildRouteDetail(k.index(), v.routeId, 'zh-Hant');
      const stops = detail?.directions[v.direction].stops ?? [];
      const at = stops.findIndex(s => s.location?.id === side);
      const b = stops
        .map(s => s.location && k.places()!.locToPlace.get(s.location.id))
        .find((p): p is Place => !!p && p.id !== a.id && p.locations.length > 0);
      if (at >= 0 && b) return { a, side, routeId: v.routeId, direction: v.direction, occurrence: at, b };
    }
  }
  throw new Error('fixture: no stop → route → stop journey');
}

describe('L3: route Back journeys', () => {
  it('Stop → Route → Stop → Back → Back → Back: each Back restores what was left, and the root releases system Back', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openStop(j.a.id, j.side);
    await k.settle();
    expect(k.stopArrivals.polling).toBe(true);

    // Stop A → its route, from an arrival card: the route frame names A's side as its context and selects it.
    const detail = k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' })!;
    expect(detail.routeId).toBe(j.routeId);
    expect(kinds(k)).toEqual(['map', 'stop', 'route']);
    const route = k.route()!;
    expect(route).toMatchObject({
      routeId: j.routeId,
      direction: j.direction,
      contextLocationId: j.side,
      selectedOccurrence: j.occurrence,
    });
    expect(route.origin).toMatchObject({ kind: 'stop', placeId: j.a.id, locationId: j.side });
    expect(k.stop()).toBeNull(); // the stop's session ended with its unmount
    expect(k.stopArrivals.polling).toBe(false);
    expect(k.demand({ showBuses: false })).toMatchObject({ eta: { stop: 'off', route: 'live' }, fleet: { purpose: 'route' } });
    await k.settle();
    expect(k.routeArrivals.current(route)?.arrivals).not.toBeNull();

    // A route row's stop: Stop B, on top.
    k.actions.openStop(j.b.id);
    await k.settle();
    expect(kinds(k)).toEqual(['map', 'stop', 'route', 'stop']);
    expect(k.stop()).toMatchObject({ placeId: j.b.id, refresh: { phase: 'reused' } }); // the feed downloaded for A moments ago
    expect(k.routeArrivals.poll).toBeNull(); // the route's watch ended with its unmount
    expect(k.demand().eta).toEqual({ stop: 'live', route: 'off' });

    // Back → the route as it was left (same direction, context and selection), polling again.
    k.actions.back();
    expect(k.router.mounted).toBe('route');
    expect(kinds(k)).toEqual(['map', 'stop', 'route']);
    expect(k.route()).toMatchObject({
      routeId: j.routeId,
      direction: j.direction,
      contextLocationId: j.side,
      selectedOccurrence: j.occurrence,
    });
    expect(k.stop()).toBeNull();
    await k.settle();
    expect(k.routeArrivals.current(k.route()!)?.arrivals).not.toBeNull();

    // Back → Stop A, on the side it was left on (not its busiest), with its arrivals again.
    k.actions.back();
    expect(k.router.mounted).toBe('stop');
    expect(k.router.nav.current).toMatchObject({ kind: 'stop', placeId: j.a.id, locationId: j.side });
    expect(k.routeArrivals.poll).toBeNull();
    expect(k.stop()).toMatchObject({ placeId: j.a.id, locationId: j.side, result: null, refresh: { phase: 'loading' } });
    await k.settle();
    expect(k.stop()!.refresh).toEqual({ phase: 'reused' });
    expect(k.stop()!.result!.arrivals.length).toBeGreaterThan(0);
    expect(consumable(k)).toBe(true);

    // Back → the free map, the root: nothing polls, and the next system Back leaves the app.
    k.actions.back();
    expect(kinds(k)).toEqual(['map']);
    expect(k.router.mounted).toBe('map');
    expect(consumable(k)).toBe(false);
    const downloads = k.http.calls(ETA).length;
    await k.advance(3 * 60_000);
    expect(k.http.calls(ETA)).toHaveLength(downloads);
    expect(k.demand()).toMatchObject({ eta: { stop: 'off', route: 'off' }, fleet: null });
    k.dispose();
  });

  it('each transition is a new navigation epoch, so work started under the one before never applies', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    const epochs = [k.router.epoch];
    k.actions.openStop(j.a.id, j.side);
    epochs.push(k.router.epoch);
    k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' });
    epochs.push(k.router.epoch);
    k.actions.back();
    epochs.push(k.router.epoch);
    expect(new Set(epochs).size).toBe(epochs.length);
    expect(epochs).toEqual([...epochs].sort((x, y) => x - y));
    k.dispose();
  });

  it('a route opened from the map: Back closes it to the map, with no history', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openRoute(j.routeId, { source: 'map' });
    expect(kinds(k)).toEqual(['map', 'route']);
    expect(k.route()!.origin.kind).toBe('map');
    expect(k.route()!.contextLocationId).toBeNull();
    k.actions.back();
    expect(kinds(k)).toEqual(['map']);
    expect(k.routeArrivals.poll).toBeNull();
    expect(consumable(k)).toBe(false);
    k.dispose();
  });

  it('route → another route keeps the first route’s origin; Back returns to the first route, then to its stop', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    const other = (k.index().visitsByLocation[j.side] ?? []).map(v => v.routeId).find(id => id !== j.routeId);
    const second = other ?? Object.keys(k.index().routes).find(id => id !== j.routeId)!;
    k.actions.openStop(j.a.id, j.side);
    k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' });
    k.actions.openRoute(second, { source: 'search' });
    expect(kinds(k)).toEqual(['map', 'stop', 'route', 'route']);
    expect((k.router.nav.current as RouteFrame).origin).toMatchObject({ kind: 'stop', placeId: j.a.id }); // a route's origin is carried over
    k.actions.back();
    expect(k.route()).toMatchObject({ routeId: j.routeId });
    k.actions.back();
    expect(k.router.nav.current).toMatchObject({ kind: 'stop', placeId: j.a.id, locationId: j.side });
    k.dispose();
  });

  it('opening the route already shown changes nothing', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openStop(j.a.id, j.side);
    k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' });
    const epoch = k.router.epoch;
    k.actions.openRoute(j.routeId);
    expect(kinds(k)).toEqual(['map', 'stop', 'route']);
    expect(k.router.epoch).toBe(epoch);
    k.dispose();
  });

  it('Close from deep in the history goes to the free map and clears it: Back cannot reopen the stop or the route', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openStop(j.a.id, j.side);
    k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' });
    k.actions.openStop(j.b.id);
    k.actions.close();
    expect(kinds(k)).toEqual(['map']);
    expect(k.stop()).toBeNull();
    expect(k.stopArrivals.polling).toBe(false);
    k.actions.back();
    expect(kinds(k)).toEqual(['map']);
    k.dispose();
  });

  it('Back from a stop with no history closes it to the map behind it', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openStop(j.a.id);
    const free = (k.router.nav.current as StopFrame).freeCamera;
    k.router.reset(k.router.nav.current); // a #/stop link: the stop is the root
    k.actions.back();
    expect(k.router.nav).toEqual({ current: { kind: 'map', camera: free }, stack: [] });
    expect(k.stopArrivals.polling).toBe(false);
    k.dispose();
  });

  it('Back to a route the index no longer has redirects to the free map instead of showing it', async () => {
    const k = await fixtureKernel();
    const j = journey(k);
    k.actions.openStop(j.a.id, j.side);
    k.actions.openRoute(j.routeId, { direction: j.direction, source: 'card' });
    const gone = { ...(k.router.nav.current as RouteFrame), routeId: 'tpe:R-gone' };
    k.router.replace(gone);
    k.actions.openStop(j.b.id);
    k.actions.back();
    expect(k.router.mounted).toBe('map');
    expect(kinds(k)).toEqual(['map']);
    expect(k.routeArrivals.poll).toBeNull();
    k.dispose();
  });
});

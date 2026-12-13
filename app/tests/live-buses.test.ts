import { describe, expect, it, vi } from 'vitest';
import type { CatalogState } from '../src/core/catalog';
import type { FleetDemand } from '../src/core/live-demand';
import type { Place, StaticIndex } from '../src/core/types';
import { demandPlace, LiveBuses } from '../src/app/live-buses';

// Two cities; New Taipei's branch-id route map is missing, so its buses wait for it.
const index = (paths: Record<string, string>) =>
  ({ sources: ['tpe', 'ntpc'], routeIdByPath: paths, routes: {}, visitsByLocation: {} }) as unknown as StaticIndex;
const partial = () => index({ 'tpe:P1': 'tpe:R1' });
const full = () => index({ 'tpe:P1': 'tpe:R1', 'ntpc:P2': 'ntpc:R2' });
const place = { id: 'p', locations: [{ id: 'l1' }, { id: 'l2' }] } as unknown as Place;

function setup(idx: () => StaticIndex | null) {
  const demands: (FleetDemand | null)[] = [];
  const changed = vi.fn();
  const buses = new LiveBuses({
    fleet: { setDemand: d => demands.push(d) },
    input: p => {
      const i = idx();
      return i && { index: i, route: null, place: demandPlace(p), showBuses: true, allBuses: true, feeds: ['tpe', 'ntpc'] };
    },
    changed,
  });
  return { buses, demands, changed };
}

describe('live buses (shared by the app root and the kernel)', () => {
  it('waits for the route data, says so once, and stops cleanly', () => {
    const { buses, demands, changed } = setup(partial);
    buses.start(null);
    expect(buses.pending).toBe(true);
    expect(demands.at(-1)).toMatchObject({ purpose: 'map', cities: ['tpe', 'ntpc'], ready: ['tpe'], pending: true });
    expect(changed).toHaveBeenLastCalledWith(true, true);
    buses.start(null);
    expect(changed).toHaveBeenLastCalledWith(true, false); // still waiting: not announced again
    buses.stop();
    expect(buses.pending).toBe(false);
    expect(demands.at(-1)).toBeNull();
    expect(changed).toHaveBeenLastCalledWith(false, false);
  });
  it('does nothing before the stop data is in', () => {
    const { buses, demands, changed } = setup(() => null);
    buses.start(place);
    expect(demands).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });
  it('adopts a held route map under an open stop only when it covers more cities, then starts the buses', () => {
    let idx = partial();
    const { buses, demands } = setup(() => idx);
    const state = { index: idx } as unknown as CatalogState;
    buses.start(place);
    expect(buses.pending).toBe(true);
    expect(buses.adoptHeldRouteMap(partial(), state, place)).toBe(false); // no more cities than now
    expect(buses.adoptHeldRouteMap(full(), state, null)).toBe(false); // no stop open: the adoption gate adopts it whole later
    expect(buses.adoptHeldRouteMap(full(), state, place)).toBe(true);
    idx = state.index;
    expect(Object.keys(state.index.routeIdByPath!).sort()).toEqual(['ntpc:P2', 'tpe:P1']);
    expect(buses.pending).toBe(false);
    expect(demands.at(-1)).toMatchObject({ pending: false, ready: ['tpe', 'ntpc'] });
  });
});

import { describe, it, expect } from 'vitest';
import { fleetDemand, type FleetDemandInput } from '../src/core/fleet-demand';

// Two cities: route tpe:1 serves L1 (Taipei only), ntpc:2 serves L2; New Taipei's branch-id map is present unless `missing`.
const index = (missing = false): FleetDemandInput['index'] => ({
  sources: ['tpe', 'ntpc'],
  routeIdByPath: { 'tpe:P1': 'tpe:1', ...(missing ? {} : { 'ntpc:P2': 'ntpc:2' }) },
  visitsByLocation: { L1: [{ routeId: 'tpe:1' }], L2: [{ routeId: 'ntpc:2' }] } as never,
  routes: { 'tpe:1': {}, 'ntpc:2': {} } as never,
});
const base: FleetDemandInput = { index: index(), route: null, place: null, showBuses: false, allBuses: true, feeds: ['tpe', 'ntpc'] };
const stop = { id: 'P', locationIds: ['L1'] };

describe('fleetDemand (startBuses rules)', () => {
  it('shows nothing with buses off and no route open', () => {
    expect(fleetDemand(base)).toBeNull();
    expect(fleetDemand({ ...base, place: stop })).toBeNull();
    expect(fleetDemand({ ...base, allBuses: false, place: stop })).toBeNull();
  });

  it('an open route shows its own city whatever the switch says', () => {
    expect(fleetDemand({ ...base, route: { routeId: 'ntpc:2' }, place: stop })).toEqual({
      key: 'route:ntpc:2',
      scope: { kind: 'route', routeId: 'ntpc:2' },
      cities: ['ntpc'],
      ready: ['ntpc'],
      pending: false,
      simulateFor: null,
    });
    // a route the index does not have is not shown
    expect(fleetDemand({ ...base, route: { routeId: 'tpe:9' } })).toBeNull();
  });

  it('with buses on, the map shows every bus in view and simulates those approaching the open stop', () => {
    expect(fleetDemand({ ...base, showBuses: true })).toMatchObject({
      key: 'fleet',
      scope: { kind: 'bbox' },
      cities: ['tpe', 'ntpc'],
      simulateFor: null,
    });
    expect(fleetDemand({ ...base, showBuses: true, place: stop })).toMatchObject({ key: 'fleet', simulateFor: ['L1'] });
    // on a route the whole map's cities are kept and the route's View is shown, with no simulator stop
    expect(fleetDemand({ ...base, showBuses: true, place: stop, route: { routeId: 'tpe:1' } })).toMatchObject({
      key: 'route:tpe:1',
      cities: ['tpe', 'ntpc'],
      simulateFor: null,
    });
  });

  it('?stopbuses: only the open stop, from the cities serving it', () => {
    expect(fleetDemand({ ...base, showBuses: true, allBuses: false, place: stop })).toEqual({
      key: 'stop:P',
      scope: { kind: 'stop', locationIds: ['L1'] },
      cities: ['tpe'],
      ready: ['tpe'],
      pending: false,
      simulateFor: null,
    });
    expect(fleetDemand({ ...base, showBuses: true, allBuses: false })).toBeNull(); // no stop open: no buses
  });

  it('a city without its branch-id map waits (pending), and a city without a feed is left out', () => {
    expect(fleetDemand({ ...base, index: index(true), showBuses: true })).toMatchObject({
      cities: ['tpe', 'ntpc'],
      ready: ['tpe'],
      pending: true,
    });
    expect(fleetDemand({ ...base, showBuses: true, feeds: ['tpe'] })).toMatchObject({ cities: ['tpe'], ready: ['tpe'], pending: false });
    expect(fleetDemand({ ...base, index: { ...index(), sources: undefined }, showBuses: true })).toMatchObject({ cities: ['tpe'] });
  });
});

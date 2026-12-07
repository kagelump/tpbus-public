// @vitest-environment happy-dom
// The fleet coordinator (renderer-host/fleet-coordinator.ts) through its host interface: the push cadence, the sheet-motion hold, a
// detach, and the deps it is handed (the device clock and the dev flag). What a push contains is tests/fleet-channel.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeFleetCoordinator, type FleetHost } from '../src/renderer-host/fleet-coordinator';
import type { DrawnBus, FleetView } from '../src/core/prediction/contract';
import type { VehicleTrack } from '../src/renderer-api';

const bus = (vehicle: string): DrawnBus =>
  ({
    vehicle,
    pattern: '307:0',
    locationId: '',
    displayLat: 25.05,
    displayLon: 121.5,
    displayHeading: 90,
    displayS: null,
    s: null,
    t: 0,
    offset: { x: 0, y: 0 },
    quality: 'live',
    liveAgeS: 5,
    fade: 1,
  }) as unknown as DrawnBus;

function setup(opts: { dev?: boolean } = {}) {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  Object.assign(window, { setTimeout, clearTimeout, setInterval, clearInterval });
  const pushes: (readonly VehicleTrack[])[] = [];
  const host: FleetHost = {
    pushFleetTracks: t => void pushes.push(t),
    pathRefFor: () => null,
    setNextBusLine: () => {},
    setJourneyPresentation: () => {},
    setPowerAndVisibility: () => {},
    syncProfile: () => {},
  };
  const fleet = new NativeFleetCoordinator(host, { deviceNow: () => Date.now(), dev: opts.dev ?? false });
  const view = {
    frame: () => [bus('tpe:A')],
    approachingSides: null,
    shapeFor: () => null,
    along: () => null,
    invalidateScope: () => {},
    dispose: () => {},
  } as unknown as FleetView;
  return { fleet, view, pushes };
}

describe('NativeFleetCoordinator', () => {
  afterEach(() => vi.useRealTimers());

  it('pushes at most once a second, and again every 10 s with no news', () => {
    const { fleet, view, pushes } = setup();
    fleet.attach(view, r => r);
    expect(pushes).toHaveLength(1);
    fleet.wake();
    fleet.wake();
    expect(pushes).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(pushes).toHaveLength(2);
    vi.advanceTimersByTime(10_000);
    expect(pushes).toHaveLength(3);
  });

  it('holds pushes while the sheet moves: one goes when the motion ends, or after 900 ms', () => {
    const { fleet, view, pushes } = setup();
    fleet.attach(view, r => r);
    vi.advanceTimersByTime(1000);
    fleet.hold(true);
    fleet.wake();
    expect(pushes).toHaveLength(1);
    fleet.hold(false);
    expect(pushes).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    fleet.hold(true);
    fleet.wake();
    vi.advanceTimersByTime(899);
    expect(pushes).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(pushes).toHaveLength(3);
  });

  it('sends no tracks while the map is covered, and clears them on detach', () => {
    const { fleet, view, pushes } = setup();
    fleet.attach(view, r => r);
    fleet.setObscured(true);
    vi.advanceTimersByTime(20_000);
    expect(pushes).toHaveLength(1);
    fleet.detach();
    expect(pushes.at(-1)).toEqual([]);
  });

  it('stamps tracks on the device clock it is handed; the last report time only in dev builds', () => {
    const prod = setup();
    prod.fleet.attach(prod.view, r => r);
    expect(prod.pushes[0]![0]).toMatchObject({ id: 'tpe:A', validUntilEpochMs: 1_000_000 + 150_000 - 5000 });
    expect(prod.pushes[0]![0]).not.toHaveProperty('lastReportEpochMs');
    vi.useRealTimers();
    const dev = setup({ dev: true });
    dev.fleet.attach(dev.view, r => r);
    expect(dev.pushes[0]![0]).toMatchObject({ lastReportEpochMs: 1_000_000 - 5000 });
  });
});

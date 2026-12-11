// L3 kernel scenarios: the fleet (services/fleet) per screen and the journey's GPS. What each screen polls follows the demand reducer
// (core/live-demand `fleetDemand`): the free map polls nothing until the ⋯ menu's live buses are on, then every bus in view; a stop
// keeps the map's view and focuses it; a route shows its own buses even with live buses off. The journey bar's GPS (`journeyGps`) shares
// a map poller of its city at its period or faster, or polls on its own, and hands over as the map's pollers change (`syncJourney`).
// Over the `?fixture` files with fake GPS (the fixture containers' files on FakeHttp, or a recorded session's `gps` feed). The
// predictor is the build's (`@tpbus/predictor`) with no models: nothing here reads a predicted position, only what is polled, attached
// and handed on.
import { describe, expect, it } from 'vitest';
import { createKernel, EMPTY_BUS_FEED, kernelBusUrl, type Kernel } from '../src/app/kernel';
import { GPS_POLL_MS } from '../src/core/live-demand';
import type { Place } from '../src/core/types';
import type { City } from '../src/ports';
import type { TpSession } from '../src/sim';
import { fixtureKernel, kernelFixtures, unloadedFixtureKernel } from './support/kernel';

const gpsCalls = (k: Kernel, city: City = 'tpe') => k.http.calls(kernelBusUrl(city, 'gps')).length;
/** GPS requests of `city` while `ms` pass. */
async function pollsDuring(k: Kernel, ms: number, city: City = 'tpe') {
  const before = gpsCalls(k, city);
  await k.advance(ms);
  return gpsCalls(k, city) - before;
}
const busiest = (k: Kernel): Place => {
  const visits = (p: Place) => p.locations.reduce((n, l) => n + (k.index().visitsByLocation[l.id]?.length ?? 0), 0);
  return [...k.places()!.places].sort((a, b) => visits(b) - visits(a))[0]!;
};
/** A Taipei route the live feed can name (a branch id in `routeIdByPath`) and the first stop of its direction 0. */
function liveRoute(k: Kernel) {
  for (const [path, routeId] of Object.entries(k.index().routeIdByPath ?? {})) {
    const first = k.index().sequences[`${routeId}:0`]?.[0];
    const loc = first && k.index().locations[first.locationId];
    if (path.startsWith('tpe:P') && loc) return { routeId, branch: Number(path.slice('tpe:P'.length)), at: loc };
  }
  throw new Error('fixture: no route with a branch id');
}
/** A `GetBusData` body with one bus on `branch` at `at`, reported at `t` (device ms; the feed writes Taipei time). */
function busFeed(branch: number, at: { lat: number; lon: number }, t: number) {
  const taipei = new Date(t + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  return {
    EssentialInfo: { UpdateTime: taipei.replace(/-/g, '/') },
    BusInfo: [
      {
        BusID: 'KERNEL-001',
        RouteID: String(branch),
        GoBack: '0',
        Longitude: String(at.lon),
        Latitude: String(at.lat),
        Speed: '20',
        Azimuth: '90',
        DataTime: taipei,
        BusStatus: '0',
        DutyStatus: '0',
      },
    ],
  };
}

describe('L3: the fleet per screen', () => {
  it('the free map polls no GPS until live buses are on, then every bus in view at the map period; off stops them', async () => {
    const k = await fixtureKernel();
    expect(k.demand().fleet).toBeNull();
    expect(await pollsDuring(k, 60_000)).toBe(0);
    expect(k.fleet.predictor).toBeNull(); // made on first need

    k.actions.setShowBuses(true);
    expect(k.demand().fleet).toMatchObject({ purpose: 'map', key: 'fleet', scope: { kind: 'bbox' }, periodMs: GPS_POLL_MS.map });
    expect(k.fleet.viewKey).toBe('fleet');
    expect(k.buses.layer.scope).toEqual({ kind: 'bbox' });
    expect(k.fleet.polls('tpe')).toBe(true);
    expect(k.fleet.polls('ntpc')).toBe(false); // the fixture index is Taipei's: New Taipei serves nothing shown
    expect(k.buses.prepared.at(-1)).toEqual(['tpe']); // the shown cities' models (the kernel loads none)
    await k.settle();
    expect(gpsCalls(k)).toBe(1); // at once on start
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.map)).toBe(4);
    expect(k.buses.batches.length).toBeGreaterThanOrEqual(5);

    k.actions.setShowBuses(false);
    expect(k.fleet.viewKey).toBeNull();
    expect(k.buses.layer.scope).toBeNull();
    expect(k.buses.layer.calls.at(-1)).toBe('detach');
    expect(await pollsDuring(k, 60_000)).toBe(0);
    k.dispose();
  });

  it('a stop keeps the map’s view of every bus (no new View, no second poller); with live buses off it polls none', async () => {
    const k = await fixtureKernel();
    k.actions.setShowBuses(true);
    await k.settle();
    const attaches = k.buses.layer.calls.filter(c => c.startsWith('attach')).length;
    const view = k.fleet.view;
    const p = busiest(k);
    k.actions.openStop(p.id);
    await k.settle();
    expect(k.demand().fleet).toMatchObject({
      purpose: 'map',
      key: 'fleet',
      simulateFor: p.locations.map(l => l.id), // the simulator runs only for the buses approaching the stop
    });
    expect(k.fleet.view).toBe(view);
    expect(k.buses.layer.calls.filter(c => c.startsWith('attach')).length).toBe(attaches);
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.map)).toBe(4); // still one poller at the map's period

    // Live buses off with the stop open: the stop's own arrivals poll on, the GPS stops.
    k.actions.setShowBuses(false);
    expect(k.demand()).toMatchObject({ eta: { stop: 'live' }, fleet: null });
    expect(await pollsDuring(k, 60_000)).toBe(0);
    k.dispose();
  });

  it('a route shows its own buses with live buses off, at the route period; a bus on it reaches the predictor; Back stops them', async () => {
    const k = await fixtureKernel();
    const r = liveRoute(k);
    k.http.on(kernelBusUrl('tpe', 'gps'), () => ({ kind: 'respond', body: busFeed(r.branch, r.at, k.clock.now() - 5_000) }));
    k.actions.openRoute(r.routeId, { source: 'search' });
    await k.settle();
    expect(k.demand().fleet).toMatchObject({
      purpose: 'route',
      key: `route:${r.routeId}`,
      scope: { kind: 'route', routeId: r.routeId },
      periodMs: GPS_POLL_MS.route,
    });
    expect(k.fleet.viewKey).toBe(`route:${r.routeId}`);
    expect(k.buses.layer.scope).toEqual({ kind: 'route', routeId: r.routeId });
    expect(k.fleet.ready).toBe(true);
    expect(k.demand().stopEvents.city).toBe('tpe'); // the route view's A2 feed is the route's city's (wanted near the selected stop)

    // The bus in the feed: parsed against the index, its branch resolved to the route, handed on as the journey bar would read it.
    const batch = k.buses.batches.at(-1)!;
    expect(batch).toMatchObject({ source: 'tpe', fixes: [{ vehicle: 'tpe:KERNEL-001', routeId: r.routeId, dir: 0 }] });
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.route)).toBe(4);

    k.actions.back();
    expect(k.router.mounted).toBe('map');
    expect(k.demand().fleet).toBeNull();
    expect(k.fleet.viewKey).toBeNull();
    expect(await pollsDuring(k, 60_000)).toBe(0);
    k.dispose();
  });

  it('live buses switched on before the stop data is in start when it loads; a kernel that never loaded disposes cleanly', async () => {
    const k = unloadedFixtureKernel();
    k.actions.setShowBuses(true);
    k.actions.setJourneyCity('tpe');
    expect(k.fleet.viewKey).toBeNull();
    await k.catalog.load();
    await k.settle();
    expect(k.fleet.viewKey).toBe('fleet');
    expect(gpsCalls(k)).toBe(1);
    k.dispose();

    const never = unloadedFixtureKernel();
    never.actions.setJourneyCity('tpe');
    expect(() => never.dispose()).not.toThrow();
  });

  it('a failing GPS feed is reported per city and the poller recovers when it answers again', async () => {
    const k = await fixtureKernel();
    k.http.fail(kernelBusUrl('tpe', 'gps'), new Error('upstream 503'));
    k.actions.setShowBuses(true);
    await k.settle();
    expect(k.buses.errors.at(-1)).toMatchObject({ city: 'tpe', feed: 'buses', error: 'Error: upstream 503' });
    k.http.respond(kernelBusUrl('tpe', 'gps'), EMPTY_BUS_FEED);
    const errors = k.buses.errors.length,
      batches = k.buses.batches.length;
    await k.advance(2 * 60_000); // the backoff is bounded
    expect(k.buses.errors.length).toBe(errors);
    expect(k.buses.batches.length).toBeGreaterThan(batches);
    k.dispose();
  });
});

describe('L3: the journey’s GPS, shared or its own', () => {
  it('riding in the city the map polls shares its poller; when the map’s stops, the journey polls on its own, and hands back', async () => {
    const k = await fixtureKernel();
    k.actions.setShowBuses(true);
    await k.settle();
    k.actions.setJourneyCity('tpe');
    expect(k.demand().journey).toEqual({ city: 'tpe', purpose: 'journey', periodMs: GPS_POLL_MS.journey });
    // shared: one poller's requests, not two
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.map)).toBe(4);

    // Live buses off: the map's poller stops and the journey takes the city's GPS on its own poller, at once.
    k.actions.setShowBuses(false);
    expect(k.fleet.polls('tpe')).toBe(false);
    await k.settle();
    const batches = k.buses.batches.length;
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.journey)).toBe(4);
    expect(k.buses.batches.length - batches).toBe(4); // the journey bar still gets every batch

    // On again: the map's poller is back and the journey's own one stops (one poller's requests again).
    k.actions.setShowBuses(true);
    await k.settle();
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.map)).toBe(4);

    // The ride ends (a bus was named, or the reminder was dismissed): the map's buses go on alone.
    k.actions.setJourneyCity(null);
    expect(k.demand().journey).toBeNull();
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.map)).toBe(4);
    k.dispose();
  });

  it('a ride’s city set before the stop data is in starts the journey’s own GPS when it loads, with live buses off', async () => {
    const k = unloadedFixtureKernel();
    k.actions.setJourneyCity('tpe');
    await k.catalog.load();
    await k.settle();
    expect(k.fleet.polls('tpe')).toBe(false); // live buses are off: no map poller, the journey's own
    expect(gpsCalls(k)).toBe(1);
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.journey)).toBe(4);
    k.dispose();
  });

  it('a journey in another city than the route’s polls that city on its own, and stops when the ride does', async () => {
    const k = await fixtureKernel();
    const r = liveRoute(k);
    k.actions.openRoute(r.routeId, { source: 'search' });
    await k.settle();
    expect(gpsCalls(k, 'ntpc')).toBe(0);
    k.actions.setJourneyCity('ntpc');
    await k.settle();
    expect(k.fleet.polls('ntpc')).toBe(false); // not the map's: the journey's own
    expect(gpsCalls(k, 'ntpc')).toBe(1);
    const tpe = gpsCalls(k, 'tpe');
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.journey, 'ntpc')).toBe(4);
    expect(gpsCalls(k, 'tpe') - tpe).toBe(4); // the route's own poller alone

    k.actions.setJourneyCity(null);
    expect(await pollsDuring(k, 60_000, 'ntpc')).toBe(0);
    k.dispose();
  });

  it('a route’s poller shared by the journey hands over to the journey’s own when Back leaves the route', async () => {
    const k = await fixtureKernel();
    const r = liveRoute(k);
    k.actions.setJourneyCity('tpe');
    await k.settle();
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.journey)).toBe(4); // on its own: no map poller yet

    k.actions.openRoute(r.routeId, { source: 'search' });
    await k.settle();
    expect(k.fleet.polls('tpe')).toBe(true);
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.route)).toBe(4); // shared with the route's

    k.actions.back(); // to the free map, live buses off: the route's poller stops and the journey's own starts
    expect(k.fleet.polls('tpe')).toBe(false);
    await k.settle();
    expect(await pollsDuring(k, 4 * GPS_POLL_MS.journey)).toBe(4);
    k.dispose();
  });
});

describe('L3: the fleet on a recorded session', () => {
  it('polls the session’s GPS on the virtual clock: each poll answers with the latest download, a recorded failure is reported', async () => {
    const RECORDED_AT = '2026-11-15T10:58:30+08:00';
    const start = Date.parse(RECORDED_AT),
      fx = kernelFixtures();
    const probe = await fixtureKernel({ start });
    const r = liveRoute(probe);
    probe.dispose();
    const entry = (t: number, feed: 'static' | 'eta' | 'gps', body: unknown) => ({
      t,
      city: 'tpe' as const,
      feed,
      receivedAt: start + t,
      body,
    });
    const session: TpSession = {
      format: 'tpsession/1',
      recordedAt: RECORDED_AT,
      source: 'kernel-fleet.test',
      feeds: [
        entry(0, 'static', { loc: fx.GetStopLocation, stop: fx.GetStop, route: fx.GetRoute }),
        entry(0, 'eta', fx.GetEstimateTime),
        entry(0, 'gps', busFeed(r.branch, r.at, start - 5_000)),
        entry(30_000, 'gps', busFeed(r.branch, r.at, start + 25_000)),
      ],
      failures: [{ t: 50_000, city: 'tpe', feed: 'gps', kind: 'error', message: 'replay: gps 503' }],
    };
    const k = await createKernel({ session });
    k.actions.openRoute(r.routeId, { source: 'search' });
    await k.settle();
    expect(k.fleet.viewKey).toBe(`route:${r.routeId}`);
    // One bus is too few to learn a report period from, so the poller keeps the route purpose's period.
    await k.advance(GPS_POLL_MS.route + 10_000); // 30 s: the second poll (20 s) answers with the download at 0 s, its clock unchanged, ...
    await k.advance(10_000); // ... so the third comes 15 s later (35 s) and answers with the one at 30 s
    const gps = k.replay!.fetches.filter(f => f.feed === 'gps').map(f => f.answered);
    expect(gps.slice(0, 3)).toEqual([0, 0, 30_000]);
    expect(k.buses.batches.at(-1)).toMatchObject({ fixes: [{ vehicle: 'tpe:KERNEL-001', routeId: r.routeId }] });

    await k.advance(GPS_POLL_MS.route); // 55 s: the recorded failure
    expect(k.buses.errors.at(-1)).toMatchObject({ city: 'tpe', feed: 'buses', error: expect.stringMatching(/gps 503/) });
    // a city the session has no GPS of has no buses rather than a failure
    expect(k.buses.errors.every(e => e.city === 'tpe')).toBe(true);
    k.dispose();
  });
});

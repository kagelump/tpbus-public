import { describe, it, expect } from 'vitest';
import { FleetService, type FleetDeps, type FleetPoller } from '../src/services/fleet';
import type { Predictor, PredictorFactory } from '../src/core/prediction/contract';
import { GPS_POLL_MS, type FleetDemand } from '../src/core/live-demand';
import type { StaticIndex } from '../src/core/types';
import type { City } from '../src/ports';

// The journey bar's share-or-own decision (FleetService.syncJourney) follows the map's pollers as they change, not only on a location fix.

interface FakePoller extends FleetPoller {
  periodMs: number;
  running: boolean;
  /** `<city> <feed>`: which feed the poller fetches (read through its error path). */
  what: string;
}

function setup() {
  const index = {} as StaticIndex;
  let journey: City | null = null,
    failed = '';
  const pollers: FakePoller[] = [];
  // the journey decision never reads the predictor: a stub that takes what the pollers and views hand it
  const predictor: PredictorFactory = {
    id: 'stub',
    create: () =>
      ({
        index,
        ingest: () => {},
        prepare: () => {},
        setIndex: () => {},
        setShapes: () => {},
        subscribe: () => () => {},
        view: () => ({ focus: () => {} }),
      }) as unknown as Predictor,
  };
  const deps: FleetDeps = {
    index: () => index,
    clock: { now: () => 0 },
    feeds: {
      tpe: async () => ({ source: 'tpe', publishedAt: null, receivedAt: 0, fixes: [], dropped: {} }) as never,
      ntpc: async () => ({ source: 'ntpc', publishedAt: null, receivedAt: 0, fixes: [], dropped: {} }) as never,
    },
    poller: (_fetch, _onBatch, o) => {
      o.onError('probe');
      const p: FakePoller = {
        periodMs: o.periodMs,
        running: false,
        what: failed,
        start: () => void (p.running = true),
        stop: () => void (p.running = false),
      };
      pollers.push(p);
      return p;
    },
    events: async () => ({}) as never,
    loaders: { busColors: async () => null } as never,
    predictor,
    onBatch: () => {},
    onChange: () => {},
    onFeedError: (city, _e, feed) => void (failed = `${city} ${feed}`),
    onEvents: () => {},
    journey: () => (journey ? { city: journey, purpose: 'journey', periodMs: GPS_POLL_MS.journey } : null),
    initialShapes: () => null,
    log: () => {},
    layer: () => ({ attach: () => {}, detach: () => {}, wake: () => {} }),
    viewOptions: () => ({}) as never,
    needShapes: () => {},
    onView: () => {},
  };
  /** The running pollers, by feed. */
  const running = () =>
    pollers
      .filter(p => p.running)
      .map(p => p.what)
      .sort();
  return { fleet: new FleetService(deps), pollers, running, setJourney: (c: City | null) => (journey = c) };
}

const demand = (ready: City[], periodMs: number): FleetDemand => ({
  purpose: 'map',
  periodMs,
  key: 'fleet',
  scope: { kind: 'bbox' },
  cities: ready,
  ready,
  pending: false,
  simulateFor: null,
});

describe('services/fleet: the journey feed follows the map pollers', () => {
  it('starts its own poller when the map stops polling the shared city', () => {
    const { fleet, running, setJourney } = setup();
    fleet.startPollers(['tpe'], GPS_POLL_MS.journey);
    setJourney('tpe');
    fleet.syncJourney();
    expect(running()).toEqual(['tpe buses']); // shared
    fleet.retainPollers(['ntpc']); // a route in the other city stops the shared poller, with no location fix to follow
    expect(running()).toEqual(['tpe journey']);
  });

  it('gives up its own poller once the map polls the city fast enough', () => {
    const { fleet, running, setJourney } = setup();
    setJourney('tpe');
    fleet.syncJourney();
    expect(running()).toEqual(['tpe journey']);
    fleet.startPollers(['tpe'], GPS_POLL_MS.journey);
    expect(running()).toEqual(['tpe buses']);
  });

  it('keeps its own poller when the map polls the city more slowly, and shares once the map speeds up', () => {
    const { fleet, running, setJourney } = setup();
    setJourney('tpe');
    fleet.startPollers(['tpe'], GPS_POLL_MS.journey * 4);
    fleet.syncJourney();
    expect(running()).toEqual(['tpe buses', 'tpe journey']);
    fleet.startPollers(['tpe'], GPS_POLL_MS.journey);
    expect(running()).toEqual(['tpe buses']);
  });

  it('follows a demand that moves the map to another city, and the buses turning off', () => {
    const { fleet, pollers, running, setJourney } = setup();
    setJourney('tpe');
    fleet.setDemand(demand(['tpe'], GPS_POLL_MS.map));
    fleet.syncJourney();
    expect(running()).toEqual(['tpe buses']);
    fleet.setDemand(demand(['ntpc'], GPS_POLL_MS.map));
    expect(running()).toEqual(['ntpc buses', 'tpe journey']);
    const made = pollers.length;
    fleet.setDemand(demand(['ntpc'], GPS_POLL_MS.map)); // the same demand again: nothing restarts
    expect(pollers).toHaveLength(made);
    fleet.setDemand(null);
    expect(running()).toEqual(['tpe journey']); // the journey keeps its city's GPS with the map's buses off
  });

  it('takes its own poller back when a demand has no city ready', () => {
    const { fleet, running, setJourney } = setup();
    setJourney('tpe');
    fleet.setDemand(demand(['tpe'], GPS_POLL_MS.map));
    fleet.syncJourney();
    expect(running()).toEqual(['tpe buses']);
    fleet.setDemand({ ...demand([], GPS_POLL_MS.map), cities: ['tpe'] }); // the city waits for a route data update
    expect(running()).toEqual(['tpe journey']);
  });

  it("shares a primed route's poller", () => {
    const { fleet, running, setJourney } = setup();
    setJourney('tpe');
    fleet.syncJourney();
    expect(running()).toEqual(['tpe journey']);
    fleet.prime('tpe');
    expect(running()).toEqual(['tpe buses']);
  });
});

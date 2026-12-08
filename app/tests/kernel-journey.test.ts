// L3 kernel, the Active Journey's Start → alert scenario (step 5.4; active-journey.md, "Simulation"): sim/journey-scenario's session
// replayed headless. The rider opens the boarding stop, an arrival board embedded in the route view reads both routes through
// ArrivalsService, the journey plans two candidate routes to the get-off stop and the rider commits to one, the bell starts the reminder
// on it, and the session's device track rides it through tracking and approaching to the alert. `?replay=journey&ridesim` plays the same
// session in the page (e2e/journey-replay.mjs).
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/app/kernel';
import type { JourneyStage } from '../src/core/journey-controller';
import type { ArrivalsView } from '../src/services/arrivals';
import { JOURNEY_SCENARIO as S, journeyScenarioPatterns, journeySession, sessionStart } from '../src/sim';

let k: Kernel | undefined;
afterEach(() => k?.dispose());

const start = () => createKernel({ session: journeySession(), patterns: journeyScenarioPatterns(), lang: 'en' });
const placeOf = (k: Kernel, locationId: string) => k.places()!.locToPlace.get(locationId)!;
const route1 = S.routes[0]!,
  route2 = S.routes[1]!;

describe('L3: the journey from Start to the alert', () => {
  it('plans two candidate routes, commits to one, and the reminder on it alerts once', async () => {
    k = await start();
    const t0 = sessionStart(journeySession());
    const stages: JourneyStage[] = [];
    k.journey.state.subscribe(s => {
      if (stages.at(-1) !== s.stage) stages.push(s.stage);
    });

    // Start: the rider opens the boarding stop; its sheet shows both routes from the session's first ETA download, labelled simulated.
    k.actions.openStop(placeOf(k, S.boarding).id, S.boarding);
    await k.advance(1_000);
    const sheet = k.stop()!;
    expect(sheet.result?.simulated).toBe(true);
    expect(new Set(sheet.result!.arrivals.map(a => a.routeId))).toEqual(new Set(S.routes));

    // The journey's candidates: both routes run from the boarding stop to the get-off stop, at their own displayed occurrences.
    k.actions.planJourney(S.boarding, S.alighting);
    await k.settle();
    const key1 = { routeId: route1, direction: 0, boarding: 0, alighting: 3 } as const;
    const key2 = { routeId: route2, direction: 0, boarding: 1, alighting: 4 } as const;
    expect(k.journey.state.get()).toMatchObject({
      stage: 'idle',
      trip: null,
      candidates: [
        { key: key1, rank: 0 },
        { key: key2, rank: 1 },
      ],
    });
    expect(k.journeyDemand).toEqual([[key1, key2]]);

    // Commit: the rider takes route 1. It is the trip; route 2 is retired, not deleted, and leaves the demand.
    k.journey.commit(key1);
    await k.settle();
    expect(k.journey.state.get()).toMatchObject({
      stage: 'idle',
      trip: { routeId: route1, boarding: 0, destination: 3 },
      candidates: [
        { key: key1, retired: 'committed' },
        { key: key2, retired: 'outranked' },
      ],
    });
    expect(k.journeyDemand.at(-1)).toEqual([key1]);

    // The route opens from the stop's card; the bell on the get-off stop starts the reminder on the committed route.
    k.actions.openRoute(route1, { source: 'card' });
    await k.settle();
    expect(k.route()).toMatchObject({ routeId: route1, selectedOccurrence: 0 });
    await k.journey.bell(3);
    await k.settle();
    expect(k.ride.starts).toHaveLength(1);
    expect(k.ride.starts[0]).toMatchObject({ route: { routeId: route1 }, destinationOccurrence: 3 });
    const demands = k.journeyDemand.length;
    expect(k.journey.state.get()).toMatchObject({
      stage: 'planned',
      busy: false,
      problem: null,
      trip: { routeId: route1, boarding: 0, destination: 3 },
      candidates: [
        { key: key1, retired: 'committed' },
        { key: key2, retired: 'outranked' },
      ],
    });

    // The embedded arrival board: the boarding stop's arrivals inside the route view, a watch of its own through ArrivalsService, and a
    // second read-only projection of the journey. Attaching and detaching them changes neither the journey nor the navigation.
    const journeyBefore = k.journey.state.get(),
      navBefore = k.router.nav;
    const board = k.arrivals.watch({ purpose: 'stop', locationIds: [S.boarding], city: 'tpe' });
    const seen: ArrivalsView[] = [];
    const offBoard = board.state.subscribe(v => void seen.push(v));
    const projection: string[] = [];
    const offProjection = k.journey.state.subscribe(s => void projection.push(s.stage));
    board.start();
    await k.advance(1_000);
    const rows = board.state.get().result!.arrivals.filter(a => a.locationId === S.boarding);
    expect(new Set(rows.map(a => a.routeId))).toEqual(new Set(S.routes));
    // Route 1's bus comes first; the later download (120 s) has not arrived.
    const etaOf = (routeId: string) => rows.find(a => a.routeId === routeId)!.etaSeconds!;
    expect(etaOf(route1)).toBeLessThan(etaOf(route2));
    board.stop();
    offBoard();
    offProjection();
    expect(seen.at(-1)?.phase).toBe('idle');
    expect(projection).toEqual([]);
    expect(k.journey.state.get()).toBe(journeyBefore);
    expect(k.router.nav).toBe(navBefore);
    expect(k.route()).toMatchObject({ routeId: route1 });

    // The device track rides route 1's bus from the session's 150 s: tracking, approaching, then the alert before the get-off stop.
    await k.advance(t0 + S.rideStartT + 120_000 - k.clock.now());
    const states = k.ride.published.map(s => s.state);
    expect(states.filter(s => s === 'alerted')).toHaveLength(1);
    expect(states.at(-1)).toBe('alerted');
    expect(states).toContain('tracking');
    expect(states).toContain('approaching');
    // Idle through the plan and the commitment (a journey's stage follows its reminder), then the reminder's own sequence.
    expect(stages).toEqual(['idle', 'planned', 'onboard', 'approaching', 'arrived']);
    expect(k.journey.state.get()).toMatchObject({
      stage: 'arrived',
      ended: 'reminderTerminal',
      boarding: 'confirmed',
      candidates: [
        { key: key1, retired: 'committed' },
        { key: key2, retired: 'outranked' },
      ],
    });
    // The reminder starting on the committed route asked nothing new; the journey that arrived watches nothing.
    expect(k.journeyDemand.slice(demands - 1)).toEqual([[key1], []]);
    // Nothing after the alert: the track goes on past the get-off stop and the runtime publishes nothing more.
    const published = k.ride.published.length;
    await k.advance(60_000);
    expect(k.ride.published).toHaveLength(published);
  });
});

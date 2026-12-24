// services/journey: the Active Journey's runtime (refactor step 5.3) over the simulated native runtime (sim/ride-reminder) on a
// VirtualClock. The shared alert scenario runs through the controller (the acceptance test active-journey.md names), the bell runs its
// preflight and starts, and the runtime ticks only while a deadline is pending.
import { describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';
import { encodePattern } from '../src/core/geometry/roadshapes';
import { stopKey, type JourneyStage } from '../src/core/journey-controller';
import { RIDE_REMINDER_VERSION, type RideRouteSnapshot, type RideServiceResult } from '../src/core/ride-reminder';
import { buildRouteDetail, type RouteDetail } from '../src/core/route-detail';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { DISMISSED_KEY, JourneyRuntime, PREFLIGHT_BACKOFF_MS, type JourneyDeps } from '../src/services/journey';
import { UNDO_MS } from '../src/services/reminder-session';
import { flushMicrotasks, MemorySyncKv, SimulatedRideReminder, VirtualClock, type SimulatedRideFix } from '../src/sim';
import scenario from './fixtures/ride-reminder-sequence.json';

const route: RideRouteSnapshot = {
  version: RIDE_REMINDER_VERSION,
  routeId: scenario.route.id,
  routeName: scenario.route.name,
  direction: 0,
  directionName: scenario.route.stops.at(-1)!,
  coordinates: scenario.route.positions.map(([lon, lat]) => [lon!, lat!] as const),
  stops: scenario.route.stops.map((name, occurrence) => ({
    occurrence,
    stopId: `${scenario.route.id}:${occurrence}`,
    name,
    vertex: occurrence,
  })),
};

function setup(over: Partial<JourneyDeps> = {}) {
  const clock = new VirtualClock();
  const sim = new SimulatedRideReminder(() => clock.now());
  const log = { changed: 0, demand: [] as unknown[], orders: 0 };
  let ids = 0;
  const journey = new JourneyRuntime({
    bridge: sim,
    clock,
    scheduler: clock,
    kv: new MemorySyncKv(),
    language: () => 'en',
    riderFix: () => null,
    cityShapes: async () => null,
    serviceOrders: async (): Promise<RideServiceResult> => {
      log.orders++;
      return { reason: 'service-unavailable' };
    },
    newId: () => `session-${++ids}`,
    changed: () => void log.changed++,
    open: () => {},
    demand: keys => void log.demand.push(keys),
    ...over,
  });
  return { clock, sim, log, journey };
}

/** The scenario's route as the start flow sees it: only its id is read when no stop was opened from. */
// Services that part ways, so no stops are sent for the alert after the stop.
const scenarioDetail = {
  routeId: route.routeId,
  variants: ['1', '2'],
  directions: [{ stops: [] }, { stops: [] }],
} as unknown as RouteDetail;

describe('JourneyRuntime', () => {
  it('remembers a closed final state across starts', () => {
    const kv = new MemorySyncKv();
    const { journey } = setup({ kv });
    expect(journey.state.get().dismissed).toBeUndefined();
    kv.setItem(DISMISSED_KEY, 'session-1');
    expect(setup({ kv }).journey.state.get().dismissed).toBe('session-1');
    // A start clears it, in state and on disk.
    const next = setup({ kv }).journey;
    void next.dispatch({ type: 'started', key: 'k', occurrence: 0, plan: {} as never });
    expect(next.state.get().dismissed).toBeUndefined();
    expect(kv.getItem(DISMISSED_KEY)).toBeNull();
  });

  it('runs the shared alert scenario through the controller', async () => {
    const { sim, journey, clock } = setup();
    expect(await journey.session.connect()).toBe(true);
    await journey.session.reconcile();
    expect(journey.state.get().stage).toBe('idle');
    journey.view({ detail: scenarioDetail, direction: 0, context: null });
    const occurrence = scenario.destinationOccurrence;
    const key = stopKey({ routeId: route.routeId, direction: 0, lang: 'en' }, occurrence);
    const stages: JourneyStage[] = [];
    for (const [i, step] of scenario.steps.entries()) {
      const label = `step ${i}: ${JSON.stringify(step)}`;
      if ('fix' in step && step.fix) {
        sim.fix(step.fix as SimulatedRideFix);
        await flushMicrotasks();
      } else if (step.do === 'start') {
        // The bell's preflight answered with the scenario's route: it starts at once.
        const plan = { key, occurrence, detail: scenarioDetail, direction: 0 as const, context: null, result: { snapshot: route } };
        await Promise.all(journey.dispatch({ type: 'planned', key, occurrence, plan }));
        expect(journey.state.get(), label).toMatchObject({ starting: undefined, busy: false, problem: null });
      } else if (step.do === 'undo') {
        expect(journey.session.undo?.until, label).toBe(clock.now() + UNDO_MS);
        expect(await journey.undo(), label).toBe(true);
      } else if ('reason' in step.expect) {
        const before = sim.published.length;
        expect(await journey.end(), label).toBe(false);
        expect(sim.published, label).toHaveLength(before);
        continue;
      } else {
        expect(await journey.end(), label).toBe(true);
      }
      const state = journey.state.get();
      expect(state.reminder?.status, label).toMatchObject(step.expect);
      if (stages.at(-1) !== state.stage) stages.push(state.stage);
    }
    expect(stages).toEqual(['planned', 'onboard', 'ended', 'planned', 'onboard', 'approaching', 'arrived']);
    expect(journey.state.get()).toMatchObject({ ended: 'reminderTerminal', busy: false });
  });

  it('says so once when the rider has left the stop after the alert, then closes the card and its notification', async () => {
    const { sim, journey, clock } = setup();
    await journey.session.connect();
    journey.view({ detail: scenarioDetail, direction: 0, context: null });
    const occurrence = scenario.destinationOccurrence;
    const key = stopKey({ routeId: route.routeId, direction: 0, lang: 'en' }, occurrence);
    const plan = { key, occurrence, detail: scenarioDetail, direction: 0 as const, context: null, result: { snapshot: route } };
    await Promise.all(journey.dispatch({ type: 'planned', key, occurrence, plan }));
    for (let i = 0; i < 200 && journey.state.get().stage !== 'arrived'; i++) {
      sim.fix({ t: i * 3, alongM: 20 + i * 24, speedMps: 8 });
      await flushMicrotasks();
    }
    expect(journey.state.get().reminder?.status.state).toBe('alerted');
    const id = journey.state.get().reminder!.sessionId;
    const sample = async (lat: number) => {
      journey.riderSample({ lat, lon: route.coordinates[0]![0], at: clock.now(), accuracy: 10 });
      await new Promise(resolve => setTimeout(resolve, 20)); // the watch is a late import
      clock.advance(5000);
    };
    for (let i = 0; i < 3; i++) await sample(route.coordinates[0]![1] + 0.2);
    expect(journey.state.get()).toMatchObject({ stage: 'arrived', leftUntil: expect.any(Number) });
    expect(sim.cleared).toEqual([]);
    clock.advance(5000);
    expect(journey.state.get()).toMatchObject({ stage: 'idle', dismissed: id });
    expect(sim.cleared).toEqual([id]);
    expect(clock.pending()).toBe(0);
  });

  it('leaves the notification of a ride that ended without its alert up, until the rider closes the card', () => {
    const { sim, journey } = setup();
    const status = { sessionId: 's1', state: 'failed', destinationOccurrence: 1, destinationRevision: 0, lastFixAtMs: 1, expiresAtMs: 2 };
    void journey.dispatch({ type: 'reminder', status: { ...status, lastFixAtMs: -9e9 } as never });
    expect(journey.state.get().dismissed).toBe('s1');
    expect(sim.cleared).toEqual([]);
    const fresh = setup();
    fresh.journey.dispatch({ type: 'reminder', status: { ...status, lastFixAtMs: undefined, expiresAtMs: 9e15 } as never });
    fresh.journey.dismiss();
    expect(fresh.sim.cleared).toEqual(['s1']);
  });

  it('ticks when the estimate goes stale and when Undo closes, and not while idle', async () => {
    const { sim, journey, clock } = setup();
    await journey.session.connect();
    expect(clock.pending()).toBe(0);
    journey.view({ detail: scenarioDetail, direction: 0, context: null });
    const occurrence = scenario.destinationOccurrence;
    const key = stopKey({ routeId: route.routeId, direction: 0, lang: 'en' }, occurrence);
    const plan = { key, occurrence, detail: scenarioDetail, direction: 0 as const, context: null, result: { snapshot: route } };
    await Promise.all(journey.dispatch({ type: 'planned', key, occurrence, plan }));
    for (const fix of [
      { t: 0, alongM: 20, speedMps: 8 },
      { t: 3, alongM: 44, speedMps: 8 },
    ])
      sim.fix(fix);
    await flushMicrotasks();
    expect(journey.state.get().position.confidence).toBe('high');
    // The reminder's status gives no position: riding confidently, with no estimated point to draw.
    expect(journey.location('browsing')).toEqual({ mode: 'ridingConfident', estimatedJourney: null });
    const fixAt = journey.state.get().position.at;
    clock.advance(fixAt + 15_000 - clock.now());
    expect(journey.state.get().position.confidence).toBe('high');
    clock.advance(1);
    expect(journey.state.get().position.confidence).toBe('none');
    expect(journey.location('remoteFollow')).toEqual({ mode: 'remoteFollow', estimatedJourney: null });
    expect(clock.pending()).toBe(0);
    // End opens the Undo window; the runtime ticks once it closes, so the bar can take it away.
    expect(await journey.end()).toBe(true);
    let changes = 0;
    journey.state.subscribe(() => void changes++);
    clock.advance(UNDO_MS);
    expect(journey.session.undo).toBeUndefined();
    expect(changes).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  it('runs the bell: the preflight, the start, and a later tap on the same stop turning it off', async () => {
    // A → B → C → D, 150 m apart, with its road handed in by the route view (as tests/plan-reminder.test.ts).
    const frame = new Frame(25, 121);
    const routeId = 'tpe:R';
    const ids = ['tpe:A', 'tpe:B', 'tpe:C', 'tpe:D'];
    const coordinates: [number, number][] = ids.map((_, i) => [frame.lon(150 * i), 25]);
    const sequence: RouteVisit[] = ids.map((locationId, i) => ({
      routeId,
      direction: 0,
      stopId: locationId,
      locationId,
      name: 'ABCD'[i]!,
      seq: 10 * (i + 1),
    }));
    const location = (id: string, [lon, lat]: [number, number]): StopLocation => ({ id, name: id, lat, lon, bearing: '', address: '' });
    const index: StaticIndex = {
      version: 1,
      builtAt: 0,
      sourceUpdatedAt: '',
      locations: Object.fromEntries(ids.map((id, i) => [id, location(id, coordinates[i]!)])),
      routes: { [routeId]: { id: routeId, name: 'Red', departure: 'A', destination: 'D', operator: '' } },
      sequences: { [`${routeId}:0`]: sequence },
      visitsByLocation: {},
      stats: { visits: 4, droppedVisits: 0, syntheticLocations: 0 },
    };
    const patterns = { [`${routeId}:0`]: encodePattern(coordinates, [0, 1, 2, 3], ids, [3, 3]) };
    const detail = buildRouteDetail(index, routeId, 'en')!;
    const { journey, sim, log } = setup();
    await journey.session.connect();
    const target = { detail, direction: 0 as const, context: 0, patterns };
    journey.view(target);
    // The row variant prepares the selected stop; the tap reuses that preflight.
    const prepared = journey.prepare(target, 2);
    expect(journey.prepare(target, 2)).toBe(prepared);
    await journey.bell(2);
    await flushMicrotasks();
    expect(log.orders).toBe(0); // one service: no official orders to fetch
    expect(sim.published.at(-1)).toMatchObject({ routeId, destinationOccurrence: 2, state: 'acquiring' });
    expect(journey.state.get()).toMatchObject({ stage: 'planned', starting: undefined, busy: false, problem: null });
    expect(journey.destination(detail, 0)).toBe(2);
    expect(log.demand).toEqual([[{ routeId, direction: 0, boarding: null, alighting: 2 }]]);
    expect(log.changed).toBeGreaterThan(0);
    await journey.bell(2);
    await flushMicrotasks();
    expect(journey.state.get()).toMatchObject({ stage: 'ended', ended: 'user', busy: false });
    expect(journey.session.undo).toBeDefined();
  });

  it('backs off repaint-driven prefetches after a failed preflight, but not a tap, Retry or another stop', async () => {
    const detail = {
      routeId: 'tpe:R',
      variants: [],
      servicePathCount: 2,
      directions: [
        { duplicateSeq: false, stops: [] },
        { duplicateSeq: false, stops: [] },
      ],
    } as unknown as RouteDetail;
    const { journey, clock, log } = setup();
    await journey.session.connect();
    const target = { detail, direction: 0 as const, context: 0 };
    journey.view(target);
    const prefetch = async (occurrence: number) => {
      await journey.prefetch(target, occurrence);
      await flushMicrotasks();
    };
    await prefetch(2);
    expect(log.orders).toBe(1); // service-unavailable: the plan is not kept
    for (let repaint = 0; repaint < 4; repaint++) {
      clock.advance(10_000);
      await prefetch(2);
    }
    expect(log.orders).toBe(1); // repaints inside the backoff do not refetch
    await prefetch(3);
    expect(log.orders).toBe(2); // another stop has its own key
    await journey.prepare(target, 2);
    expect(log.orders).toBe(3); // a tap or Retry checks at once
    clock.advance(PREFLIGHT_BACKOFF_MS);
    await prefetch(2);
    expect(log.orders).toBe(4); // the backoff ends
  });
});

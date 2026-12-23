import { describe, expect, it } from 'vitest';
import {
  RIDE_REMINDER_VERSION,
  type RideOperationResult,
  type RideRouteSnapshot,
  type RideSessionConfig,
  type RideStatus,
} from '../src/core/ride-reminder';
import { SimulatedRideReminder, pointAlong, type SimulatedRideFix } from '../src/sim/ride-reminder';
import { Frame } from '../src/core/geometry/frame';
import { MemorySyncKv } from '../src/sim';
import scenario from './fixtures/ride-reminder-sequence.json';

/** The scenario's route as the app sends it for a road snapshot: one vertex per stop. */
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
let sessions = 0;
const config = (overrides: Partial<RideSessionConfig> = {}): RideSessionConfig => ({
  sessionId: `session-${++sessions}`,
  route,
  destinationOccurrence: scenario.destinationOccurrence,
  expiresAtMs: 10_000_000,
  language: 'en',
  ...overrides,
});
const statusOf = (result: RideOperationResult) => ('status' in result ? result.status : undefined);
/** The status an operation returned, or its refusal. */
const outcome = (result: RideOperationResult): Partial<RideStatus> => ('status' in result ? result.status : { reason: result.reason });

describe('ride reminder alert sequence (headless, shared with the browser flow)', () => {
  it('runs start, stop sequence, End, Undo and one alert as the scenario says', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const heard: RideStatus[] = [];
    await sim.addListener('statusChanged', status => heard.push(status));
    let current: RideStatus | undefined;
    for (const [i, step] of scenario.steps.entries()) {
      let observed: Partial<RideStatus>;
      if ('fix' in step && step.fix) {
        observed = sim.fix(step.fix as SimulatedRideFix)!;
      } else if (step.do === 'start' || step.do === 'undo') {
        observed = outcome(await sim.start(config()));
      } else {
        observed = outcome(await sim.stop({ sessionId: current!.sessionId }));
      }
      expect(observed, `step ${i}: ${JSON.stringify(step)}`).toMatchObject(step.expect);
      if ('sessionId' in observed) current = observed as RideStatus;
    }
    // The listener heard each change the runtime published, the alert exactly once.
    expect(heard.filter(status => status.state === 'alerted')).toHaveLength(1);
    expect(heard.map(status => status.state)).toEqual(sim.published.map(status => status.state));
  });
});

describe('SimulatedRideReminder: the native shells’ decisions', () => {
  it('starts only when naming the active session it replaces, and never the session on hand again', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const first = config();
    expect(statusOf(await sim.start(first))?.state).toBe('acquiring');
    expect(await sim.start(config())).toEqual({ reason: 'session-conflict' }); // an active session not named
    expect(await sim.start({ ...first, replaceSessionId: first.sessionId })).toEqual({ reason: 'session-conflict' }); // itself again
    const second = config({ replaceSessionId: first.sessionId });
    expect(statusOf(await sim.start(second))?.sessionId).toBe(second.sessionId);
    expect(sim.published.map(status => [status.sessionId, status.state])).toEqual([
      [first.sessionId, 'acquiring'],
      [second.sessionId, 'acquiring'],
    ]);
  });

  it('alerts by itself on a long last leg once no fix has come for long', async () => {
    let now = 1_000;
    const sim = new SimulatedRideReminder(() => now);
    const lon = (m: number) => 121.5 + m / (111_320 * Math.cos((25 * Math.PI) / 180));
    const at = [0, 400, 15_000];
    const long: RideRouteSnapshot = {
      ...route,
      coordinates: at.map(m => [lon(m), 25] as const),
      stops: at.map((_, i) => ({ ...route.stops[i]!, vertex: i })),
    };
    await sim.start(config({ route: long, destinationOccurrence: 2 }));
    for (let t = 0; t <= 60; t += 2, now += 2_000) sim.fix({ t, alongM: 300 + t * 20, speedMps: 20 });
    now += 300_000; // 13,500 m left: 2 km from the stop at 100 km/h would take 356 s
    sim.checkExpiry();
    expect((await sim.getStatus())?.state).toBe('tracking');
    now += 100_000;
    sim.checkExpiry();
    expect(await sim.getStatus()).toMatchObject({ state: 'alerted', alert: 'qualified' });
  });

  it('refuses a destination it cannot match', async () => {
    const sim = new SimulatedRideReminder();
    expect(await sim.start(config({ destinationOccurrence: 0 }))).toEqual({ reason: 'invalid-destination' });
    expect(await sim.start(config({ route: { ...route, mode: 'stop-sequence' } }))).toEqual({ reason: 'unsupported-snapshot' });
    expect(await sim.getStatus()).toBeNull();
  });

  it('stops only the active session it names', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const session = config();
    await sim.start(session);
    expect(await sim.stop({ sessionId: 'other' })).toEqual({ reason: 'session-conflict' });
    expect(statusOf(await sim.stop({ sessionId: session.sessionId }))?.state).toBe('cancelled');
    expect(await sim.stop({ sessionId: session.sessionId })).toEqual({ reason: 'session-conflict' });
  });

  it('moves the destination ahead of a fresh match, and refuses one already passed', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const session = config();
    await sim.start(session);
    const change = (occurrence: number, destinationRevision = 0) =>
      sim.updateDestination({ sessionId: session.sessionId, destinationRevision, occurrence });
    expect(await change(3)).toEqual({ reason: 'destination-passed' }); // no fresh match yet
    for (const [t, alongM] of [
      [0, 20],
      [3, 44],
      [6, 68],
    ])
      sim.fix({ t: t!, alongM: alongM!, speedMps: 8 });
    expect(await change(3, 1)).toEqual({ reason: 'session-conflict' }); // a stale revision
    expect(await change(4)).toEqual({ reason: 'invalid-destination' });
    const moved = statusOf(await change(3));
    expect(moved).toMatchObject({
      destinationOccurrence: 3,
      destinationName: 'New destination',
      destinationRevision: 1,
      state: 'acquiring',
    });
    expect(moved?.remainingStops).toBeUndefined();
    expect(sim.fix({ t: 9, alongM: 92, speedMps: 8 })).toMatchObject({ state: 'tracking', remainingStops: 3 });
  });

  it('ends an active session when it expires, and ignores fixes after that', async () => {
    let now = 1_000;
    const sim = new SimulatedRideReminder(() => now);
    await sim.start(config({ expiresAtMs: 5_000 }));
    sim.fix({ t: 0, alongM: 20, speedMps: 8 });
    now = 5_000;
    expect(sim.fix({ t: 3, alongM: 44, speedMps: 8 })).toMatchObject({ state: 'expired', confidence: 'low' });
    expect(sim.published.at(-1)?.state).toBe('expired');
  });

  it('reports an inaccurate or off-route fix as uncertain, with no progress', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    await sim.start(config());
    sim.fix({ t: 0, alongM: 20, speedMps: 8 });
    sim.fix({ t: 3, alongM: 44, speedMps: 8 });
    const off = sim.fix({ t: 6, alongM: 68, offsetM: 80, speedMps: 8 })!;
    expect(off).toMatchObject({ state: 'uncertain', reason: 'off-route', confidence: 'low' });
    expect(off.remainingStops).toBeUndefined();
    expect(sim.fix({ t: 9, alongM: 92, accuracyM: 60 })).toMatchObject({ state: 'uncertain', reason: 'location-inaccurate' });
  });

  it('stops telling a removed listener', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const heard: string[] = [];
    const handle = await sim.addListener('statusChanged', status => heard.push(status.state));
    await sim.start(config());
    await handle.remove();
    sim.fix({ t: 0, alongM: 20 });
    expect(heard).toEqual(['acquiring']);
  });
});

describe('SimulatedRideReminder: test controls', () => {
  it('refuses a start until Settings is opened, and records every start', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    sim.refuseStart('permission-notification');
    expect(await sim.start(config())).toEqual({ reason: 'permission-notification' });
    await sim.openSettings();
    expect(statusOf(await sim.start(config()))?.state).toBe('acquiring');
    expect(sim.starts).toHaveLength(2);
  });

  it('keeps the session and a refusal in its store, as a relaunch finds the native session', async () => {
    const store = new MemorySyncKv();
    const sim = new SimulatedRideReminder(() => 1_000, store);
    const session = config();
    await sim.start(session);
    sim.fix({ t: 0, alongM: 20, speedMps: 8 });
    sim.fix({ t: 3, alongM: 44, speedMps: 8 });
    sim.refuseStart('permission-location');
    const again = new SimulatedRideReminder(() => 2_000, store);
    expect(await again.getStatus()).toEqual(await sim.getStatus());
    expect(await again.getRouteSnapshot({ sessionId: session.sessionId })).toEqual(route);
    expect(await again.start(config({ replaceSessionId: session.sessionId }))).toEqual({ reason: 'permission-location' });
    expect(statusOf(await again.stop({ sessionId: session.sessionId }))?.state).toBe('cancelled');
  });

  it('dates an old fix back by its age', async () => {
    const sim = new SimulatedRideReminder(() => 50_000);
    await sim.start(config());
    sim.fix({ t: 0, alongM: 20, speedMps: 8 });
    expect(sim.fix({ t: 3, alongM: 44, speedMps: 8, ageMs: 20_000 })).toMatchObject({ state: 'tracking', lastFixAtMs: 30_000 });
  });

  it('serves a notification tap once, and with a race a stale status for another session while the read answers late', async () => {
    const sim = new SimulatedRideReminder(() => 1_000);
    const session = config();
    await sim.start(session);
    const opened: string[] = [];
    const heard: string[] = [];
    await sim.addListener('sessionOpened', ({ sessionId }) => opened.push(sessionId));
    await sim.addListener('statusChanged', status => heard.push(status.sessionId));
    sim.tap(session.sessionId, { race: true });
    expect(opened).toEqual([session.sessionId]);
    expect(await sim.getOpenedSession()).toEqual({ sessionId: session.sessionId });
    expect(await sim.getOpenedSession()).toBeNull();
    expect((await sim.getStatus())?.sessionId).toBe(session.sessionId); // answered after the stale event
    expect(heard).toEqual(['replaced-session']);
  });
  it('keeps a launch tap for the next page, whose first read waits for releaseLaunch', async () => {
    const store = new MemorySyncKv();
    const sim = new SimulatedRideReminder(() => 1_000, store);
    const session = config();
    await sim.start(session);
    sim.tap(session.sessionId, { atLaunch: true });
    const launched = new SimulatedRideReminder(() => 2_000, store);
    let read: { sessionId: string } | null | undefined;
    void launched.getOpenedSession().then(opened => (read = opened));
    await Promise.resolve();
    expect(read).toBeUndefined();
    launched.releaseLaunch();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(read).toEqual({ sessionId: session.sessionId });
    expect(await new SimulatedRideReminder(() => 3_000, store).getOpenedSession()).toBeNull(); // read once
  });
});

describe('pointAlong', () => {
  const frame = new Frame(25.037, 121.532);
  it('places a point by metres along the route and to its right, with the route heading', () => {
    const [lon, lat, heading] = pointAlong(route, 300, 10);
    expect(frame.x(lon)).toBeCloseTo(300, 0);
    expect(frame.y(lat)).toBeCloseTo(-10, 5); // right of an eastbound route is south
    expect(heading).toBeCloseTo(90, 5);
  });
  it('clamps to the route ends', () => {
    expect(frame.x(pointAlong(route, -50)[0])).toBeCloseTo(0, 5);
    expect(frame.x(pointAlong(route, 5_000)[0])).toBeCloseTo(frame.x(121.538), 3);
  });
});

// services/reminder-session: the page's mirror of the native reminder (refactor step 5.1), over the simulated runtime (sim/ride-reminder)
// on a VirtualClock. The shared alert scenario runs through the session's own operations; the guards against late answers and the
// notification tap are checked on their own.
import { describe, expect, it } from 'vitest';
import {
  RIDE_REMINDER_VERSION,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideSessionConfig,
  type RideStatus,
} from '../src/core/ride-reminder';
import { PLATE_KEY, ReminderSession, UNDO_MS } from '../src/services/reminder-session';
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

function setup(bridge?: (sim: SimulatedRideReminder) => RideReminderBridge) {
  const clock = new VirtualClock();
  const sim = new SimulatedRideReminder(() => clock.now());
  const kv = new MemorySyncKv();
  const log = { changed: 0, opened: [] as [string, number, number][] };
  let ids = 0;
  const config = (overrides: Partial<RideSessionConfig> = {}): RideSessionConfig => ({
    sessionId: `session-${++ids}`,
    route,
    destinationOccurrence: scenario.destinationOccurrence,
    expiresAtMs: clock.now() + 3 * 3600_000,
    language: 'en',
    ...overrides,
  });
  const session = new ReminderSession({
    bridge: bridge ? bridge(sim) : sim,
    clock,
    kv,
    changed: () => void log.changed++,
    open: (routeId, direction, occurrence) => void log.opened.push([routeId, direction, occurrence]),
  });
  return { clock, sim, kv, log, config, session };
}

describe('ReminderSession', () => {
  it('runs the shared alert scenario through its own operations', async () => {
    const { sim, session, config, clock } = setup();
    expect(await session.connect()).toBe(true);
    await session.reconcile();
    expect(session.status).toBeNull();
    for (const [i, step] of scenario.steps.entries()) {
      const label = `step ${i}: ${JSON.stringify(step)}`;
      if ('fix' in step && step.fix) {
        sim.fix(step.fix as SimulatedRideFix);
        await flushMicrotasks();
      } else if (step.do === 'start') {
        expect(await session.start(config()), label).toHaveProperty('status');
      } else if (step.do === 'undo') {
        expect(session.undo?.until, label).toBe(clock.now() + UNDO_MS);
        expect(await session.undoEnd(undo => config({ route: undo.route, destinationOccurrence: undo.destination })), label).toBe(true);
        expect(session.undo, label).toBeUndefined();
      } else if ('reason' in step.expect) {
        // Ending an ended session asks nothing of the native runtime.
        const before = sim.published.length;
        expect(await session.end(), label).toBe(false);
        expect(sim.published, label).toHaveLength(before);
        continue;
      } else {
        expect(await session.end(), label).toBe(true);
      }
      expect(session.status, label).toMatchObject(step.expect);
    }
  });

  it('tells how the alert comes from what the installed app can do and the ride', async () => {
    const steps = async (extra: object, ready?: number) => {
      const { session, config } = setup(sim => {
        const has = sim.getCapabilities;
        return Object.assign(sim, { getCapabilities: async () => ({ ...(await has()), ...extra }) });
      });
      await session.connect();
      await session.start(config({ route: { ...route, ...(ready ? { getReadyWithinM: ready } : {}) } }));
      expect(session.status).not.toBeNull();
      return session.alertPlan.steps;
    };
    expect(await steps({})).toBe('once');
    expect(await steps({ getReady: true }, 400)).toBe('once');
    expect(await steps({ repeatedAlert: true }, 400)).toBe('repeated');
    expect(await steps({ repeatedAlert: true, getReady: true })).toBe('repeated'); // no early step on this ride
    expect(await steps({ repeatedAlert: true, getReady: true }, 400)).toBe('ready-first');
  });

  it('keeps Undo until six seconds after End', async () => {
    const { session, config, clock } = setup();
    await session.connect();
    await session.start(config());
    await session.end();
    clock.advance(UNDO_MS - 1);
    session.expireUndo(clock.now());
    expect(session.undo).toBeDefined();
    clock.advance(1);
    session.expireUndo(clock.now());
    expect(session.undo).toBeUndefined();
    expect(await session.undoEnd(() => config())).toBe(false);
  });

  it('ignores an older destination revision and a late active status after the session ended', async () => {
    const { sim, session, config, log } = setup();
    await session.connect();
    await session.start(config());
    for (const [t, alongM] of [
      [0, 20],
      [3, 44],
    ] as const)
      sim.fix({ t, alongM, speedMps: 8 });
    await flushMicrotasks();
    expect(await session.updateDestination(3)).toHaveProperty('status');
    expect(session.status).toMatchObject({ destinationOccurrence: 3, destinationRevision: 1 });
    const current = session.status!;
    const changes = log.changed;
    // A delayed event from before the change: dropped.
    for (const listener of sessionListeners(sim)) listener({ ...current, destinationOccurrence: 2, destinationRevision: 0 });
    await flushMicrotasks();
    expect(session.status).toMatchObject({ destinationOccurrence: 3, destinationRevision: 1 });
    expect(log.changed).toBe(changes);
    // After End, a late active status for the same session does not bring it back.
    await session.end();
    for (const listener of sessionListeners(sim)) listener({ ...current, state: 'tracking' });
    await flushMicrotasks();
    expect(session.status?.state).toBe('cancelled');
  });

  it('opens the route at the get-off stop for a notification tap on the current session only', async () => {
    let opened: string | null = null;
    // The native slot a notification tap fills, read once.
    const { session, config, log } = setup(sim =>
      Object.assign(sim, {
        getOpenedSession: async () => {
          const sessionId = opened;
          opened = null;
          return sessionId ? { sessionId } : null;
        },
      }),
    );
    await session.connect();
    const started = config();
    await session.start(started);
    opened = 'replaced-session';
    await session.reconcile();
    expect(log.opened).toEqual([]);
    opened = started.sessionId;
    await session.reconcile();
    expect(log.opened).toEqual([[route.routeId, 0, scenario.destinationOccurrence]]);
  });

  it('drops a kept plate when the ride ends', async () => {
    const { session, config, kv } = setup();
    await session.connect();
    const started = config();
    kv.setItem(PLATE_KEY, JSON.stringify({ sessionId: started.sessionId, vehicle: 'ABC-123', heldAt: 0 }));
    await session.start(started);
    await session.end();
    expect(kv.getItem(PLATE_KEY)).toBeNull();
  });
});

/** The simulated runtime's statusChanged listeners (the session's), to replay a delayed native event. */
function sessionListeners(sim: SimulatedRideReminder): ((status: RideStatus) => void)[] {
  const listeners = (sim as unknown as { listeners: Map<string, Set<(status: RideStatus) => void>> }).listeners;
  return [...(listeners.get('statusChanged') ?? [])];
}

// features/trip/alert: a started trip sets the real get-off alert, on the real journey runtime over the simulated native one.
import { describe, expect, it } from 'vitest';
import { encodePattern } from '../src/core/geometry/roadshapes';
import { buildTransitNetwork } from '../src/core/planner/network';
import type { Itinerary, Leg, RideLeg } from '../src/core/planner/router';
import { buildRouteDetail } from '../src/core/route-detail';
import { minutes } from '../src/core/journey';
import type { RideReason, RideServiceResult, RideStatus } from '../src/core/ride-reminder';
import { tripBoarded, type TripFix } from '../src/core/trip/trip';
import type { ArrivalsResult, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { MOVE_MS, RETRY_MS, TripAlert } from '../src/features/trip/alert';
import { TripController } from '../src/features/trip/controller';
import { tripAwayHtml, tripSheetHtml } from '../src/features/trip/view';
import { JourneyRuntime } from '../src/services/journey';
import { WORKED_KEY } from '../src/services/reminder-session';
import { flushMicrotasks, MemorySyncKv, SimulatedRideReminder, VirtualClock } from '../src/sim';

const LAT = 25,
  LON = 121.5,
  GAP = 400;
const at = (x: number, y = 0) => ({ lat: LAT + y / 111_195, lon: LON + x / (111_195 * Math.cos((LAT * Math.PI) / 180)) });
const IDS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'].map(s => `tpe:${s}`);
const locations: Record<string, StopLocation> = {};
IDS.forEach((id, i) => (locations[id] = { id, name: id.slice(4), address: '', bearing: '', ...at(i * GAP) }));
const visits = (routeId: string): RouteVisit[] =>
  IDS.map((locationId, i) => ({ routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i + 1, locationId, name: locationId.slice(4) }));
const routes = Object.fromEntries(
  ['tpe:A', 'tpe:B', 'txg:C'].map(id => [id, { id, name: id.slice(4), departure: '', destination: '', operator: '' }]),
);
const INDEX = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes,
  sequences: { 'tpe:A:0': visits('tpe:A'), 'tpe:B:0': visits('tpe:B'), 'txg:C:0': visits('txg:C') },
  visitsByLocation: Object.fromEntries(IDS.map((id, i) => [id, [visits('tpe:A')[i]!, visits('tpe:B')[i]!]])),
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;
const NET = buildTransitNetwork(INDEX);
const line = IDS.map((_, i) => [at(i * GAP).lon, LAT] as [number, number]);
const road = encodePattern(line, [0, 1, 2, 3, 4, 5], IDS, [5, 5]);

/** `fresh`: a phone no alert was ever set on; the others set one before, so the trip does not ask first. */
async function setup(o: { refuse?: RideReason; hidden?: boolean; rail?: boolean; web?: boolean; road?: boolean; fresh?: boolean } = {}) {
  const clock = new VirtualClock();
  const sim = new SimulatedRideReminder(() => clock.now());
  let fix: TripFix | null = null;
  const fixFns: ((f: TripFix) => void)[] = [];
  let ids = 0;
  const opened: string[] = [];
  const kv = new MemorySyncKv();
  if (!o.fresh) kv.setItem(WORKED_KEY, '1');
  const net = {
    road: o.road !== false,
    asked: [] as string[],
    cityShapes: async (source: string) => {
      net.asked.push(source);
      const patterns = source === 'tpe' ? { 'tpe:A:0': road, 'tpe:B:0': road } : { [`${source}:C:0`]: road };
      return net.road ? ({ patterns } as never) : null;
    },
  };
  const journey = new JourneyRuntime({
    bridge: sim,
    clock,
    scheduler: clock,
    kv,
    language: () => 'en',
    riderFix: () => fix && { lat: fix.lat, lon: fix.lon, at: fix.at, accuracy: fix.accuracy },
    cityShapes: source => net.cityShapes(source),
    serviceOrders: async (): Promise<RideServiceResult> => ({ reason: 'service-unavailable' }),
    newId: () => `s${++ids}`,
    open: id => void opened.push(id),
  });
  await journey.session.connect();
  if (o.refuse) sim.refuseStart(o.refuse);
  const c = new TripController({
    index: () => INDEX,
    network: () => NET,
    lang: () => 'en',
    now: () => clock.now(),
    arrivals: () => Promise.reject(new Error('offline')) as Promise<ArrivalsResult>,
    fix: () => fix,
    onFix: fn => {
      fixFns.push(fn);
      return () => fixFns.splice(fixFns.indexOf(fn), 1);
    },
    after: (ms, fn) => clock.after(ms, fn),
  });
  let visible = !o.hidden;
  const alert = new TripAlert({
    journey: () => (o.web ? undefined : journey),
    trip: () => c.trip,
    network: () => NET,
    detail: id => buildRouteDetail(INDEX, id, 'en'),
    visible: () => visible,
    now: () => clock.now(),
    changed: () => c.alertChanged(),
  });
  c.alert = alert;
  c.view.subscribe(() => alert.sync());
  const now = clock.now();
  const end = (i: number) => ({ ...at(i * GAP), locationId: IDS[i]! });
  const times = { departAt: now, arriveAt: now + 600_000 };
  const ride = {
    ...times,
    ...(o.rail
      ? { kind: 'rail', line: 'R', colour: '#e3002c', toward: { zh: '淡水', en: 'Tamsui' }, path: [] }
      : { kind: 'bus', direction: 0 }),
    routeId: 'tpe:A',
    direction: 0,
    boarding: 1,
    alighting: 4,
    from: end(1),
    to: end(4),
    readyAt: now,
    wait: 'headway',
  } as unknown as RideLeg;
  const it = { ...times, legs: [ride, { kind: 'walk', ...times, from: at(4 * GAP), to: at(4 * GAP, 900), straightM: 900 }] as Leg[] };
  /** The rider at `x` metres along the road, seen by the trip and by the phone's own tracking alike. */
  const move = async (x: number, sec = 3, y = 0) => {
    clock.advance(sec * 1000);
    fix = { ...at(x, y), at: clock.now(), accuracy: 8 };
    sim.locate({ ...at(x, y), timestampMs: clock.now(), speedMps: 8 });
    for (const f of fixFns.slice()) f(fix);
    await flushMicrotasks();
  };
  const start = async () => {
    c.start({ name: 'Place', ...at(4 * GAP, 900) }, it as unknown as Itinerary);
    await flushMicrotasks();
  };
  const show = (v: boolean) => {
    visible = v;
    if (v) alert.resumed();
    return flushMicrotasks();
  };
  return { net, kv, c, sim, journey, alert, clock, move, start, show, opened, state: () => journey.state.get().reminder?.status };
}
type T = Awaited<ReturnType<typeof setup>>;
/** From here on the phone's status is what the test says it is, on top of what it was. */
const saying = (t: T) => {
  const { get } = t.journey.state;
  const was = { ...t.state()! };
  return (status: Partial<RideStatus>) => {
    const reminder = { ...get().reminder!, status: { ...was, lastFixAtMs: t.clock.now() + 3000, ...status } };
    const state = { get: () => ({ ...get(), reminder }), subscribe: () => () => {} };
    Object.defineProperty(t.journey, 'state', { configurable: true, value: state });
  };
};
const text = (t: T) => t.c.view.get()?.alert;

describe('a trip’s get-off alert', () => {
  it('is set at the boarding stop, not before, from where the rider stands', async () => {
    const t = await setup();
    await t.move(0);
    await t.start();
    expect(t.c.trip!.stage).toBe('walk');
    expect(t.sim.starts).toHaveLength(0);
    await t.move(GAP - 5, 200);
    expect(t.c.trip!.stage).toBe('wait');
    expect(t.sim.starts).toHaveLength(1);
    expect(t.sim.starts[0]).toMatchObject({ destinationOccurrence: 4, boardingOccurrence: 1, route: { routeId: 'tpe:A' } });
    expect(t.journey.state.get().owned).toBe('s1');
    expect(text(t)).toEqual({ on: true, text: 'We’ll alert you once, before your stop' });
    // An installed app whose alert repeats says so, and "once" goes.
    Object.defineProperty(t.journey.session, 'alertPlan', { configurable: true, value: { steps: 'repeated' } });
    expect(t.alert.view(t.c.trip!, 'en')?.text).toBe('We’ll alert you before your stop');
    const v = t.c.view.get()!;
    expect(tripSheetHtml(v, 'en')).toContain('tp-bell');
    expect(tripAwayHtml(v, 'en')).toContain('🔔');
    expect(tripAwayHtml(v, 'en')).toContain('get-off alert on"');
    // Waiting there, a little up the road: still waiting.
    for (let i = 0; i < 5; i++) await t.move(GAP + 25 + i);
    expect(t.c.trip!.stage).toBe('wait');
    expect(t.sim.starts).toHaveLength(1);
    saying(t)({ mode: 'proximity', state: 'tracking', getReady: true });
    expect(t.alert.view(t.c.trip!, 'en')?.text).toBe('Almost there. We’ll alert you again before the stop');
  });

  describe('on a phone no alert was ever set on', () => {
    const ASK = { on: false, text: 'Want an alert before your stop? It needs notifications.', action: true };

    it('asks from the start, sets none before the tap, and asks no more once one is set', async () => {
      const t = await setup({ fresh: true });
      await t.move(0);
      await t.start();
      expect(t.c.trip!.stage).toBe('walk');
      expect(text(t)).toEqual(ASK);
      expect(tripSheetHtml(t.c.view.get()!, 'en')).toContain('data-act="alert"');
      await t.move(GAP - 5, 200);
      expect(t.c.trip!.stage).toBe('wait');
      expect(text(t)).toEqual(ASK);
      expect(t.sim.starts).toHaveLength(0);
      t.alert.turnOn();
      await flushMicrotasks();
      expect(t.sim.starts).toHaveLength(1);
      expect(text(t)).toMatchObject({ on: true });
      expect(t.kv.getItem(WORKED_KEY)).not.toBeNull();
      t.c.end();
      await flushMicrotasks();
      await t.move(0, 200);
      await t.start();
      expect(text(t)).toBeUndefined();
    });

    it('tapped on the way, says what comes, and sets it at the stop', async () => {
      const t = await setup({ fresh: true });
      await t.move(0);
      await t.start();
      t.alert.turnOn();
      await flushMicrotasks();
      expect(t.sim.starts).toHaveLength(0);
      expect(text(t)).toEqual({
        on: false,
        text: 'When you reach the stop, open the app to set the alert. Your phone may ask to allow it.',
      });
      await t.move(GAP - 5, 200);
      expect(t.sim.starts).toHaveLength(1);
      expect(text(t)).toMatchObject({ on: true });
    });

    it('tapped on the way with the app closed since, is set once the app is open again on the bus', async () => {
      const t = await setup({ fresh: true });
      await t.move(0);
      await t.start();
      t.alert.turnOn();
      await t.show(false);
      for (let x = GAP - 5; x <= 2 * GAP; x += 24) await t.move(x);
      expect(t.sim.starts).toHaveLength(0);
      await t.show(true);
      expect(t.sim.starts).toHaveLength(1);
      expect(text(t)).toMatchObject({ on: true });
    });

    it('refused after one had worked, the next trip asks first again', async () => {
      const t = await setup({ refuse: 'permission-notification' });
      await t.move(GAP);
      await t.start();
      const asked = t.sim.starts.length;
      expect(t.kv.getItem(WORKED_KEY)).toBeNull();
      t.c.end();
      await flushMicrotasks();
      await t.start();
      expect(text(t)).toEqual(ASK);
      expect(t.sim.starts).toHaveLength(asked);
    });

    it('not tapped, still offers it on the bus, until one stop is left', async () => {
      const t = await setup({ fresh: true });
      await t.move(GAP);
      await t.start();
      for (let x = GAP; x <= 2 * GAP + 72; x += 24) await t.move(x);
      expect(t.c.trip!.stage).toBe('ride');
      expect(text(t)).toEqual(ASK);
      t.alert.turnOn();
      await flushMicrotasks();
      expect(t.sim.starts).toHaveLength(1);
      expect(text(t)).toMatchObject({ on: true });
    });

    it('refused by the phone, says so, and the next trip asks again before the phone may', async () => {
      const t = await setup({ fresh: true, refuse: 'permission-notification' });
      await t.move(GAP);
      await t.start();
      t.alert.turnOn();
      await flushMicrotasks();
      expect(text(t)).toEqual({ on: false, text: 'Notifications are off, so no alert', action: true });
      const { starts } = t.sim;
      const asked = starts.length;
      t.c.end();
      await flushMicrotasks();
      await t.start();
      expect(text(t)).toEqual(ASK);
      expect(t.sim.starts).toHaveLength(asked);
    });

    it('says nothing on the way where there is no alert to set, or before a train', async () => {
      for (const o of [{ web: true }, { rail: true }]) {
        const t = await setup({ fresh: true, ...o });
        await t.move(0);
        await t.start();
        expect(t.c.trip!.stage).toBe('walk');
        expect(text(t)).toBeUndefined();
      }
    });
  });

  it('follows the road in another city too, from that city’s own road shapes', async () => {
    const t = await setup();
    await t.start();
    t.c.trip!.itinerary.legs[0] = { ...(t.c.trip!.itinerary.legs[0] as RideLeg), routeId: 'txg:C' };
    await t.move(GAP);
    const { route } = t.sim.starts.at(-1)!;
    expect(t.net.asked).toEqual(['txg']);
    expect(route.routeId).toBe('txg:C');
    expect(route.mode).toBeUndefined(); // the road, not straight lines between the stops
  });

  it('gives the trip its count and "on board", then its alert; off the bus it is over, with no Undo', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 120; x += 24) await t.move(x);
    expect(t.c.trip).toMatchObject({ stage: 'ride', onBus: { routeId: 'tpe:A', alighting: 4 }, reached: 1 });
    for (let x = GAP + 144; x <= 2 * GAP + 72; x += 24) await t.move(x);
    expect(t.state()!.remainingStops).toBe(2);
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'ride', stops: '2 stops' });
    for (let x = 2 * GAP + 96; x < 4 * GAP; x += 24) await t.move(x);
    expect(t.state()!.state).toBe('alerted');
    expect(t.c.view.get()).toMatchObject({ now: { kind: 'getOff' }, alert: { on: true, text: '' } });
    for (let i = 0; i < 25; i++) await t.move(4 * GAP, 3, i * 3);
    expect(t.c.trip!.stage).toBe('finalWalk');
    expect(t.c.view.get()!.alert).toBeUndefined();
    expect(t.journey.state.get()).toMatchObject({ dismissed: 's1', stage: 'idle' });
    expect(t.journey.session.undo).toBeUndefined();
  });

  it('takes the second alert’s word that the stop is passed, once', async () => {
    for (const last of [false, true]) {
      const t = await setup();
      await t.move(GAP);
      await t.start();
      for (let x = GAP; x < 4 * GAP - 200; x += 24) await t.move(x);
      const says = saying(t);
      says({ state: 'alerted' });
      await t.move(4 * GAP - 200);
      expect(t.c.trip!.past).toBeFalsy();
      says({ state: 'alerted', carriedPastAtMs: t.clock.now(), carriedPastLast: last });
      await t.move(4 * GAP - 190);
      expect(t.c.trip).toMatchObject({ stage: 'getOff', past: { sure: true } });
      expect(t.c.view.get()!.now).toMatchObject({
        kind: 'getOff',
        past: { short: last ? 'Passed your stop, get off as soon as you can' : 'Passed your stop, get off at the next one' },
      });
      // The trip sees the rider back at the stop: the same word does not undo that.
      for (let i = 0; i < 3; i++) await t.move(4 * GAP, 3, i);
      expect(t.c.trip!.past).toBeFalsy();
    }
  });

  it('counts by the alert when the phone is unlocked and the trip has no position yet', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    // Locked: only the phone's own tracking goes on.
    for (let x = GAP; x <= 2 * GAP + 72; x += 24) {
      t.clock.advance(3000);
      t.sim.locate({ ...at(x), timestampMs: t.clock.now(), speedMps: 8 });
      await flushMicrotasks();
    }
    expect(t.c.view.get()!.now).toMatchObject({ kind: 'ride', stops: '2 stops' });
  });

  it('shows the alert’s minutes and arrives by them, and keeps its pace when the alert loses its place', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    const min = () => {
      const n = t.c.view.get()!.now;
      return n.kind === 'ride' ? n.minutes : null;
    };
    const arrives = () => Number(t.c.view.get()!.arrive.slice(-2));
    const planned = arrives();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    // The plan has 10 minutes for the three stops, with 8 to go here; the alert has seen the bus go twice as fast.
    const says = saying(t);
    says({ estimatedSeconds: 250 });
    await t.move(GAP + 216);
    expect([min(), minutes(t.journey.state.get().reminder!.status)]).toEqual(['~4 min', 4]);
    expect((planned - arrives() + 60) % 60).toBeGreaterThanOrEqual(3);
    const sooner = arrives();
    // The alert loses its place: on by the trip's own positions, at that pace.
    says({ state: 'uncertain', confidence: 'low' });
    await t.move(GAP + 240);
    expect([min(), arrives()]).toEqual(['~4 min', sooner]);
    await t.move(2 * GAP + 200, 60);
    expect(min()).toBe('~3 min');
  });

  it('a stop once counted is not taken back when the alert has its place again', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    const stops = () => {
      const n = t.c.view.get()!.now;
      return n.kind === 'ride' || n.kind === 'getOff' ? (n.title ? 1 : Number(/\d+/.exec(n.stops!)![0])) : null;
    };
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    expect(stops()).toBe(3);
    // The alert has lost its place: the trip counts S2 by itself.
    const says = saying(t);
    says({ state: 'uncertain', confidence: 'low' });
    await t.move(2 * GAP - 20);
    expect(stops()).toBe(2);
    // It is back, and still a stop behind at S2.
    says({});
    await t.move(2 * GAP + 4);
    expect(t.alert.stops(t.c.trip!)).toBe(2);
    expect(stops()).toBe(2);
    // Well past it, the alert's word stands.
    says({ lastFixAtMs: t.clock.now() + 15_000 });
    await t.move(2 * GAP + 150, 15);
    expect(stops()).toBe(3);
  });

  it('has seen the bus short of the stop since one position beyond it: that one was wrong', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    const now = t.clock.now();
    const says = saying(t);
    const doubted = (ago: number) => {
      const since = now - ago;
      const beyond = { fix: { ...t.c.trip!.last!, at: since }, m: 400, since, from: 400 };
      return t.alert.follow({ ...t.c.trip!, beyond }).beyond;
    };
    says({ lastFixAtMs: now });
    expect(doubted(30_000)).toBeNull();
    // Still being checked, or the alert's word is from before it.
    expect(doubted(10_000)).toBeTruthy();
    says({ lastFixAtMs: now - 40_000 });
    expect(doubted(30_000)).toBeTruthy();
  });

  it('ends with the trip', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    t.c.end();
    await flushMicrotasks();
    expect(t.state()!.state).toBe('cancelled');
    expect(t.journey.session.undo).toBeUndefined();
    expect(t.journey.state.get()).toMatchObject({ owned: undefined, dismissed: 's1' });
  });

  it('ended while it starts, leaves none behind', async () => {
    const t = await setup();
    await t.move(GAP);
    const started = t.start();
    t.c.end();
    await started;
    await flushMicrotasks();
    expect(['cancelled', undefined]).toContain(t.state()?.state);
    expect(t.journey.state.get().owned).toBeUndefined();
  });

  it('is not asked of a phone that is locked; it is set once the app shows', async () => {
    const t = await setup({ hidden: true });
    await t.move(GAP);
    await t.start();
    expect(t.sim.starts).toHaveLength(0);
    expect(text(t)).toBeUndefined();
    await t.show(true);
    expect(t.sim.starts).toHaveLength(1);
    expect(text(t)?.on).toBe(true);
  });

  it('refused, says so without a bell, asks once, and tries again after Settings', async () => {
    const t = await setup({ refuse: 'permission-notification' });
    await t.move(GAP);
    await t.start();
    expect(text(t)).toEqual({ on: false, text: 'Notifications are off, so no alert', action: true });
    const v = t.c.view.get()!;
    expect(tripSheetHtml(v, 'en')).toContain('data-act="alert"');
    expect(tripSheetHtml(v, 'en') + tripAwayHtml(v, 'en')).not.toContain('🔔');
    expect(t.journey.state.get()).toMatchObject({ problem: null, busy: false, owned: undefined });
    await t.move(GAP, 60);
    await t.show(false);
    await t.show(true);
    expect(t.sim.starts).toHaveLength(1);
    t.alert.turnOn(); // the simulated Settings gives the permission
    await t.show(false);
    await t.show(true);
    expect(text(t)?.on).toBe(true);
  });

  it('is not taken for lost while the phone is still telling the page of it', async () => {
    const t = await setup();
    await t.move(GAP);
    // As on Android: a first fix's status overtakes the start's own answer, and the page is still reading that session's route.
    const { getRouteSnapshot } = t.sim;
    let read = () => {};
    let calls = 0;
    t.sim.getRouteSnapshot = async o => {
      const call = ++calls;
      if (call === 2) t.sim['publish'](); // the start's answer is being taken
      if (call >= 3) await new Promise<void>(r => (read = r));
      return getRouteSnapshot(o);
    };
    await t.start();
    for (let i = 0; i < 5; i++) await flushMicrotasks();
    expect(t.state()).toBeUndefined();
    expect(text(t)?.text).not.toBe('The alert stopped. Watch the stop names.');
    read();
    for (let i = 0; i < 5; i++) await flushMicrotasks();
    expect(text(t)).toEqual({ on: true, text: 'We’ll alert you once, before your stop' });
    expect(t.journey.state.get().owned).toBe(t.state()!.sessionId);
  });

  it('names the location when that is what is refused', async () => {
    const t = await setup({ refuse: 'permission-precise' });
    await t.move(GAP);
    await t.start();
    expect(text(t)?.text).toBe('Precise location is off, so no alert');
  });

  it('closed from the notification leaves the trip running, and can be turned on again', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    await t.sim.stop({ sessionId: 's1' });
    await flushMicrotasks();
    expect(t.c.trip!.stage).toBe('wait');
    expect(text(t)).toEqual({ on: false, text: 'Alert turned off', action: true });
    await t.move(GAP, 90);
    expect(t.sim.starts).toHaveLength(1);
    t.alert.turnOn();
    await flushMicrotasks();
    expect(text(t)?.on).toBe(true);
  });

  it('gives way to an alert the rider sets on a route page, and does not end that one with the trip', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    t.journey.view({ detail: buildRouteDetail(INDEX, 'tpe:B', 'en')!, direction: 0, context: null });
    await t.journey.bell(3);
    await flushMicrotasks();
    expect(text(t)?.text).toBe('Alert turned off');
    t.c.end();
    await flushMicrotasks();
    expect(t.state()).toMatchObject({ sessionId: 's2', state: 'acquiring' });
    expect(t.journey.state.get().owned).toBeUndefined();
  });

  it('follows the trip to another bus of the same ride, not at every change while waiting', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    t.c.trip!.itinerary.legs[0] = { ...(t.c.trip!.itinerary.legs[0] as RideLeg), routeId: 'tpe:B' };
    await t.move(GAP, 5);
    expect(t.sim.starts).toHaveLength(1);
    await t.move(GAP, MOVE_MS / 1000);
    expect(t.sim.starts.at(-1)).toMatchObject({ route: { routeId: 'tpe:B' }, replaceSessionId: 's1' });
    expect(t.journey.state.get().owned).toBe('s2');
    expect(text(t)?.on).toBe(true);
  });

  it('says that a lost alert stopped, and keeps the phone’s own notice', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    t.sim['end'](t.sim['session']!, 'failed', 'location-stale');
    await flushMicrotasks();
    expect(text(t)).toEqual({ on: false, text: 'The alert stopped. Watch the stop names.' });
    expect(t.journey.state.get().owned).toBe('s1'); // no journey bar for it
    expect(t.sim.cleared).toEqual([]);
  });

  it('says that a bus can have none', async () => {
    const t = await setup({ road: false }); // no road, and this phone follows no stop order and has no GPS alert
    await t.move(GAP);
    await t.start();
    expect(text(t)).toEqual({ on: false, text: 'No alert on this bus. Watch the stop names.' });
    await t.move(GAP, RETRY_MS / 1000);
    expect(t.sim.starts).toHaveLength(0);
  });

  it('sets none on the MRT, or in a browser, and says so', async () => {
    const rail = await setup({ rail: true });
    await rail.move(GAP);
    await rail.start();
    expect(text(rail)).toEqual({ on: false, text: 'No alert on the MRT. Watch the station names.' });
    expect(rail.sim.starts).toHaveLength(0);
    const web = await setup({ web: true });
    await web.move(GAP);
    await web.start();
    expect(text(web)).toEqual({ on: false, text: 'Notifications are off, so no alert' });
  });

  it('is kept while a crawling bus looks like a walk far from the stop', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    for (let i = 1; i <= 45; i++) await t.move(GAP + 192 + i * 3);
    expect(t.c.trip!.stage).toBe('finalWalk');
    expect(['tracking', 'uncertain', 'approaching']).toContain(t.state()!.state);
    expect(t.journey.state.get().owned).toBe('s1');
    t.c.end();
    await flushMicrotasks();
    expect(t.state()!.state).toBe('cancelled');
  });

  const bell = async (t: T, occurrence: number, routeId = 'tpe:A') => {
    t.journey.view({ detail: buildRouteDetail(INDEX, routeId, 'en')!, direction: 0, context: null });
    await t.journey.bell(occurrence);
    await flushMicrotasks();
  };

  it('replaces an alert from before the trip, but not one the rider sets during it, until "Turn on"', async () => {
    const old = await setup();
    await old.move(GAP);
    await bell(old, 5);
    await old.start();
    expect(old.sim.starts.at(-1)).toMatchObject({ destinationOccurrence: 4, replaceSessionId: 's1' });
    const t = await setup();
    await t.move(0);
    await t.start();
    await bell(t, 5);
    await t.move(GAP, 200);
    expect(t.c.trip!.stage).toBe('wait');
    expect(t.state()).toMatchObject({ sessionId: 's1', state: 'acquiring', destinationOccurrence: 5 });
    expect(text(t)).toEqual({ on: false, text: 'Alert turned off', action: true });
    t.alert.turnOn();
    await flushMicrotasks();
    expect(t.state()).toMatchObject({ sessionId: 's2', destinationOccurrence: 4 });
    expect(text(t)?.on).toBe(true);
  });

  it('takes the word of the feed that the rider is on another bus, and moves to it', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    expect(t.c.trip!.onBus?.routeId).toBe('tpe:A');
    const s = tripBoarded(t.c.trip!, {
      routeId: 'tpe:B',
      direction: 0,
      boarding: 1,
      alighting: 4,
      vehicle: 'tpe:EAL-1' as never,
    });
    expect(s.onBus).toMatchObject({ routeId: 'tpe:B', vehicle: 'tpe:EAL-1' });
    // Named by the feed, it is not renamed.
    expect(tripBoarded(s, { routeId: 'tpe:A', direction: 0, boarding: 1, alighting: 4, vehicle: 'tpe:X' as never })).toBe(s);
    (t.c as unknown as { set(s: unknown): void }).set(s);
    await t.move(GAP + 216, 25);
    await flushMicrotasks();
    expect(t.sim.starts.at(-1)).toMatchObject({ route: { routeId: 'tpe:B' }, replaceSessionId: 's1' });
    expect(t.c.trip!.onBus?.routeId).toBe('tpe:B');
  });

  it('leaves no hidden alert when the trip ends while a move to another bus is refused', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    t.c.trip!.itinerary.legs[0] = { ...(t.c.trip!.itinerary.legs[0] as RideLeg), routeId: 'tpe:B' };
    let answer = () => {};
    const start = t.sim.start.bind(t.sim);
    t.sim.start = async config => {
      await new Promise<void>(r => (answer = r));
      t.sim.start = start;
      return { reason: 'start-failed', config } as never;
    };
    await t.move(GAP, MOVE_MS / 1000);
    t.c.end();
    await flushMicrotasks();
    expect(t.state()!.state).not.toBe('cancelled'); // the phone is busy with the move
    answer();
    for (let i = 0; i < 5; i++) await flushMicrotasks();
    expect(t.state()).toMatchObject({ sessionId: 's1', state: 'cancelled' });
    expect(t.journey.state.get().owned).toBeUndefined();
    expect(t.journey.session.undo).toBeUndefined();
  });

  it('does not take a rider walking along the road for one on the bus', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 160; x += 4) await t.move(x);
    expect(t.state()!.lastPassedOccurrence).toBe(1);
    expect(t.c.trip!.stage).toBe('wait');
  });

  it('ends its session also when the trip ends before the phone has told the page of it', async () => {
    const t = await setup();
    await t.move(GAP);
    const { getRouteSnapshot } = t.sim;
    let read = () => {};
    let calls = 0;
    t.sim.getRouteSnapshot = async o => {
      const call = ++calls;
      if (call === 2) t.sim['publish']();
      if (call >= 3) await new Promise<void>(r => (read = r));
      return getRouteSnapshot(o);
    };
    await t.start();
    for (let i = 0; i < 5; i++) await flushMicrotasks();
    expect(t.state()).toBeUndefined();
    t.c.end();
    read();
    for (let i = 0; i < 9; i++) {
      await flushMicrotasks();
      read();
    }
    expect(t.state()!.state).toBe('cancelled');
    expect(t.journey.state.get().owned).toBeUndefined();
  });

  it('tries again when the stop data did not load', async () => {
    const t = await setup({ road: false });
    await t.move(GAP);
    await t.start();
    expect(text(t)?.text).toBe('No alert on this bus. Watch the stop names.');
    t.net.road = true;
    await t.move(GAP, RETRY_MS / 1000);
    expect(text(t)?.on).toBe(true);
  });

  it('leaves an alert the rider moved after the ride seemed over', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    for (let i = 1; i <= 45; i++) await t.move(GAP + 192 + i * 3);
    expect(t.c.trip!.stage).toBe('finalWalk');
    await t.sim.updateDestination({ sessionId: 's1', destinationRevision: 0, occurrence: 5 });
    await flushMicrotasks();
    expect(t.journey.state.get().owned).toBeUndefined();
    t.c.end();
    await flushMicrotasks();
    expect(t.state()).toMatchObject({ sessionId: 's1', destinationOccurrence: 5 });
    expect(t.state()!.state).not.toBe('cancelled');
  });

  it('lets a bell the rider is tapping go first', async () => {
    const t = await setup();
    await t.move(0);
    await t.start();
    t.journey.view({ detail: buildRouteDetail(INDEX, 'tpe:B', 'en')!, direction: 0, context: null });
    let load = () => {};
    const { cityShapes } = t.net;
    t.net.cityShapes = async source => {
      await new Promise<void>(r => (load = r));
      return cityShapes(source);
    };
    const tapped = t.journey.bell(5);
    await flushMicrotasks();
    t.net.cityShapes = cityShapes;
    await t.move(GAP, 200);
    expect(t.sim.starts).toHaveLength(0);
    load();
    await tapped;
    await flushMicrotasks();
    expect(t.sim.starts).toHaveLength(1);
    expect(t.state()).toMatchObject({ routeId: 'tpe:B', destinationOccurrence: 5 });
    expect(text(t)?.text).toBe('Alert turned off');
  });

  it('says that there is none when the app first shows with one stop to go', async () => {
    const t = await setup({ hidden: true });
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= 3 * GAP + 48; x += 24) await t.move(x);
    expect(t.c.trip!.stage).toBe('getOff');
    await t.show(true);
    expect(t.sim.starts).toHaveLength(0);
    expect(text(t)?.text).toBe('No alert on this bus. Watch the stop names.');
  });

  it('keeps a working alert when the data of the bus the rider is on does not load, and moves once it does', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 192; x += 24) await t.move(x);
    t.net.road = false;
    const onB = { routeId: 'tpe:B', direction: 0 as const, boarding: 1, alighting: 4, vehicle: 'tpe:EAL-1' as never };
    (t.c as unknown as { set(s: unknown): void }).set(tripBoarded(t.c.trip!, onB));
    for (let i = 1; i <= 6; i++) await t.move(GAP + 192 + 60 * i, 21);
    expect(t.state()).toMatchObject({ sessionId: 's1' });
    expect(t.state()!.state).not.toBe('cancelled');
    expect(text(t)?.on).toBe(true);
    t.net.road = true;
    await t.move(GAP + 720, 61);
    expect(t.sim.starts.at(-1)).toMatchObject({ route: { routeId: 'tpe:B' }, replaceSessionId: 's1' });
    expect(text(t)?.on).toBe(true);
  });

  it('recovers after a long outage of the stop data', async () => {
    const t = await setup({ road: false });
    await t.move(GAP);
    await t.start();
    for (let i = 0; i < 12; i++) await t.move(GAP, 20);
    t.net.road = true;
    for (let i = 0; i < 4; i++) await t.move(GAP, 20);
    expect(text(t)?.on).toBe(true);
  });

  it('nor for one jump of the position', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    for (let x = GAP; x <= GAP + 160; x += x === GAP + 40 ? 16 : 4) await t.move(x);
    expect(t.c.trip!.stage).toBe('wait');
  });

  it('keeps an alert from before the trip that the rider moves during it', async () => {
    const t = await setup();
    await t.move(0);
    await bell(t, 5);
    await t.start();
    for (let x = 0; x <= GAP - 40; x += 24) await t.move(x);
    const moved = await t.sim.updateDestination({ sessionId: 's1', destinationRevision: 0, occurrence: 3 });
    expect(moved).toHaveProperty('status');
    await flushMicrotasks();
    await t.move(GAP - 5, 5);
    expect(t.c.trip!.stage).toBe('wait');
    expect(t.sim.starts).toHaveLength(1);
    expect(t.state()).toMatchObject({ sessionId: 's1', destinationOccurrence: 3 });
  });

  it('knows its new session when it replaces one, before the page has read it', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    const { getRouteSnapshot } = t.sim;
    let read = () => {};
    let calls = 0;
    t.sim.getRouteSnapshot = async o => {
      const call = ++calls;
      if (call === 2) t.sim['publish']();
      if (call >= 3) await new Promise<void>(r => (read = r));
      return getRouteSnapshot(o);
    };
    t.c.trip!.itinerary.legs[0] = { ...(t.c.trip!.itinerary.legs[0] as RideLeg), routeId: 'tpe:B' };
    await t.move(GAP, MOVE_MS / 1000);
    for (let i = 0; i < 5; i++) await flushMicrotasks();
    expect(t.sim.starts.at(-1)).toMatchObject({ sessionId: 's2', replaceSessionId: 's1' });
    expect(t.state()!.sessionId).toBe('s1'); // the page still shows the one before
    expect(t.journey.state.get().owned).toBe('s2');
    t.c.end();
    for (let i = 0; i < 9; i++) {
      read();
      await flushMicrotasks();
    }
    expect(t.state()).toMatchObject({ sessionId: 's2', state: 'cancelled' });
    expect(t.journey.state.get().owned).toBeUndefined();
  });

  it('keeps its words after "Turn on" until there is an answer', async () => {
    const t = await setup();
    await t.move(GAP);
    await t.start();
    await t.sim.stop({ sessionId: 's1' });
    await flushMicrotasks();
    t.alert.turnOn();
    t.c.relabel();
    expect(text(t)?.text).toBe('Alert turned off');
    await flushMicrotasks();
    expect(text(t)?.on).toBe(true);
  });
});

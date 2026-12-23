// features/trip/controller: a started trip stays the one its rider picked. The quiet re-plan before boarding gives it fresh times; it never
// turns to another way, however much sooner, and says so when the feed has no bus of it coming.
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type Itinerary } from '../src/core/planner/router';
import type { TripFix } from '../src/core/trip/trip';
import type { Arrival, ArrivalsResult, StaticIndex } from '../src/core/types';
import { TripController } from '../src/features/trip/controller';
import { tripMessage } from '../src/features/trip/model';

const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / (111_195 * Math.cos((25 * Math.PI) / 180)) });
const STOPS = {
  slow: at(100), // the slow bus, round by the north
  slow2: at(-500),
  north: at(3000, 6000),
  fast: at(-100), // the fast one, straight there
  q: at(6000),
  z: at(12000), // on from q: by B, or by the later but quicker C from across the road
  far: at(9000, 5000),
  q2: at(6000, 60),
  hop: at(0, -80), // one stop to `m`, which is also a walk away, and on from there
  m: at(0, -900),
  end: at(0, -9000),
};
const ROUTES: Record<string, (keyof typeof STOPS)[]> = {
  Slow: ['slow2', 'slow', 'north', 'q'],
  Fast: ['fast', 'q'],
  B: ['q', 'far', 'z'],
  C: ['q2', 'z'],
  Hop: ['hop', 'm'],
  On: ['m', 'end'],
};
const SVC = { first: '00:00', last: '23:59', peakHeadway: '0808', offPeakHeadway: '0808', note: null };
function indexOf(names: string[]): StaticIndex {
  const sequences: Record<string, unknown[]> = {};
  const visitsByLocation: Record<string, unknown[]> = {};
  for (const r of names)
    sequences[`tpe:${r}:0`] = ROUTES[r]!.map((s, i) => {
      const v = { routeId: `tpe:${r}`, direction: 0, stopId: `${r}:${s}`, seq: i + 1, locationId: `tpe:${s}`, name: s };
      (visitsByLocation[v.locationId] ??= []).push(v);
      return v;
    });
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      Object.entries(STOPS).map(([s, p]) => [`tpe:${s}`, { id: `tpe:${s}`, name: s, address: '', bearing: '', ...p }]),
    ),
    routes: Object.fromEntries(
      names.map(r => [`tpe:${r}`, { id: `tpe:${r}`, name: r, departure: '', destination: '', operator: '', service: { 0: SVC } }]),
    ),
    sequences,
    visitsByLocation,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  } as unknown as StaticIndex;
}
const INDEX = indexOf(Object.keys(ROUTES));
const NET = buildTransitNetwork(INDEX);
const T0 = Date.UTC(2026, 11, 11, 3, 0);
const YOU = at(0);

/** A trip by the routes `by`, started among all of them; `feed`: the arrivals of a poll, or null for one that fails. */
function start(by: string[], to: { lat: number; lon: number }, feed: (now: number) => Partial<Arrival>[] | null = () => []) {
  let now = T0;
  let fix: TripFix | null = { ...YOU, at: now, accuracy: 8 };
  let onFix: (f: TripFix) => void = () => {};
  let timers: { at: number; fn: () => void }[] = [];
  const only = plan(buildTransitNetwork(indexOf(by)), { from: YOU, to, departAt: now }).itineraries;
  const picked = only.find(i => ways(i).length === by.length)!;
  const best = plan(NET, { from: YOU, to, departAt: now }).itineraries[0]!;
  const c = new TripController({
    index: () => INDEX,
    network: () => NET,
    lang: () => 'en',
    now: () => now,
    arrivals: () => {
      const rows = feed(now);
      if (!rows) return Promise.reject(Error('offline'));
      const arrivals = rows.map(a => ({ sourceUpdatedAt: now, ...a }));
      return Promise.resolve({ arrivals, fetchedAt: now } as unknown as ArrivalsResult);
    },
    fix: () => fix,
    onFix: fn => ((onFix = fn), () => {}),
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(x => x !== t));
    },
  });
  c.start({ name: 'There', ...to }, picked);
  /** `n` polls with the rider at `p`. */
  const polls = async (n: number, p = YOU) => {
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 5; k++) await Promise.resolve();
      now += 20_000;
      onFix((fix = { ...p, at: now, accuracy: 8 }));
      const due = timers.filter(t => t.at <= now);
      timers = timers.filter(t => t.at > now);
      for (const t of due) t.fn();
      for (let k = 0; k < 5; k++) await Promise.resolve();
    }
    return { by: ways(c.trip!.itinerary), says: tripMessage(c.view.get()!), arrive: c.view.get()!.arrive };
  };
  return { c, picked, best, polls };
}
const ways = (it: Itinerary) => it.legs.flatMap(l => (l.kind === 'walk' ? [] : [l.routeId.replace('tpe:', '')]));
const eta = (route: string, stop: string, min: number) => ({
  routeId: `tpe:${route}`,
  stopId: `${route}:${stop}`,
  status: 'eta' as const,
  etaSeconds: min * 60,
});
const gone = { routeId: 'tpe:Slow', stopId: 'Slow:slow', status: 'not_in_service' as const };

describe('a started trip', () => {
  it('stays the slower bus the rider picked, with its fresh times', async () => {
    const t = start(['Slow'], STOPS.q, () => [eta('Slow', 'slow', 12)]);
    expect(ways(t.best)).toEqual(['Fast']);
    expect(t.picked.arriveAt - t.best.arriveAt).toBeGreaterThan(5 * 60_000);
    const v = await t.polls(1);
    expect(v).toMatchObject({ by: ['Slow'], says: null });
    const ride = t.c.trip!.itinerary.legs.find(l => l.kind === 'bus')!;
    expect(ride).toMatchObject({ wait: 'live', from: { locationId: 'tpe:slow' } });
    expect((await t.polls(8)).by).toEqual(['Slow']);
    expect((await t.polls(8, STOPS.slow)).by).toEqual(['Slow']);
    expect(t.c.trip!.stage).toBe('wait');
  });
  it('keeps its second ride too, though another line is sooner', async () => {
    const t = start(['Slow', 'B'], STOPS.z);
    expect(t.picked.arriveAt - t.best.arriveAt).toBeGreaterThan(5 * 60_000);
    expect((await t.polls(8)).by).toEqual(['Slow', 'B']);
  });
  it('keeps its first ride, though walking to the second has become quicker', async () => {
    const t = start(['Hop', 'On'], STOPS.end, () => [eta('Hop', 'hop', 25)]);
    const before = t.c.trip!.itinerary.arriveAt;
    expect((await t.polls(3)).by).toEqual(['Hop', 'On']);
    expect(t.c.trip!.itinerary.arriveAt - before).toBeGreaterThan(10 * 60_000); // with the time of its late bus
  });
  it('turns to another stop of the same bus only where that is clearly sooner, or its own is out of reach', async () => {
    const t = start(['Slow'], STOPS.q);
    await t.polls(3, at(-250));
    const from = () => (t.c.trip!.itinerary.legs.find(l => l.kind === 'bus') as { from: { locationId: string } }).from.locationId;
    expect(from()).toBe('tpe:slow');
    const v = await t.polls(3, at(-1200));
    expect(from()).toBe('tpe:slow2');
    expect(v).toMatchObject({ by: ['Slow'], says: null });
  });
  it('starting over 1 km from every stop it goes from, it says nothing and stays', async () => {
    const t = start(['Slow'], STOPS.q);
    expect(await t.polls(6, at(-2500))).toMatchObject({ by: ['Slow'], says: null });
  });
});

describe('when the feed says that its bus is not coming', () => {
  it('says so after a minute, stays the same trip, and takes it back at once', async () => {
    let off = true;
    const t = start(['Slow'], STOPS.q, () => (off ? [gone] : [eta('Slow', 'slow', 9)]));
    expect(await t.polls(1)).toMatchObject({ by: ['Slow'], says: null });
    expect(await t.polls(4)).toEqual({ by: ['Slow'], says: 'Your bus isn’t coming now', arrive: '' });
    off = false;
    const back = await t.polls(1);
    expect(back).toMatchObject({ by: ['Slow'], says: null });
    expect(back.arrive).toMatch(/^~/);
  });
  it('not for one odd answer', async () => {
    let n = 0;
    const t = start(['Slow'], STOPS.q, () => (n++ === 2 ? [gone] : [eta('Slow', 'slow', 9)]));
    for (let i = 0; i < 8; i++) expect(await t.polls(1)).toMatchObject({ by: ['Slow'], says: null });
  });
  it('nor for one odd answer and then an outage, or the same answer again and again', async () => {
    let n = 0;
    const lost = start(['Slow'], STOPS.q, () => (++n === 2 ? [gone] : n > 2 ? null : [eta('Slow', 'slow', 9)]));
    const same = start(['Slow'], STOPS.q, () => [{ ...gone, sourceUpdatedAt: T0 }]);
    for (let i = 0; i < 12; i++) for (const t of [lost, same]) expect((await t.polls(1)).says).toBeNull();
  });
  it('nor for an outage, or rows gone old', async () => {
    for (const feed of [() => null, () => [], (now: number) => [{ ...gone, sourceUpdatedAt: now - 3_600_000 }]])
      expect(await start(['Slow'], STOPS.q, feed).polls(10)).toMatchObject({ by: ['Slow'], says: null });
  });
});

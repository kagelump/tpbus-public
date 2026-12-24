// A started trip on another city's bus: its live site is asked on the page, apart from the city feeds (services/intercity), and a reading
// counts only once that site has answered. The real service and controller, over a stubbed TaiwanBus site.
import { beforeAll, describe, expect, it } from 'vitest';
import type { IntercityLivePath } from '../src/core/intercity';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan } from '../src/core/planner/router';
import { tbPath } from '../src/core/live-feed-ids';
import type { TripFix } from '../src/core/trip/trip';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { tripArrivals } from '../src/features/plan/live-sites';
import { ARRIVALS_POLL_MS, TripController } from '../src/features/trip/controller';
import type { PresenceEvent } from '../src/ports';
import { loadLiveFeedParser, IntercityService } from '../src/services/intercity';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const at = (x: number) => ({ lat: 25, lon: 121.5 + x / (111_195 * Math.cos((25 * Math.PI) / 180)) });
const T0 = Date.UTC(2026, 11, 11, 3, 0);
const MIN = 60_000;
/** One road, a stop every 500 m; the rider is at the second. A bus every 18 minutes. */
const visits = Array.from({ length: 12 }, (_, i) => ({
  routeId: 'hua:R301',
  direction: 0 as const,
  stopId: `hua:S${100 + i}.0`,
  seq: i,
  locationId: `hua:L${i}`,
  name: `站${i}`,
}));
const path: IntercityLivePath = { feed: 'tb', path: tbPath('030101'), goback: 0, subRoute: '030101', subs: ['030101'], seq: [] };
const service = { first: '00:00', last: '23:59', peakHeadway: '1818', offPeakHeadway: '1818', note: null };
const EVERY = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations: Object.fromEntries(
    visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', bearing: 'E', ...at(500 * (i - 1)) }]),
  ),
  routes: { 'hua:R301': { id: 'hua:R301', name: '301', departure: '', destination: '', operator: '', service: { 0: service } } },
  sequences: { 'hua:R301:0': visits },
  visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v]])),
  intercity: {
    live: { 'hua:R301:0': [path] },
    timetable: { 'hua:R301:0': { trips: [], headways: [], noService: [] } },
    regions: [],
    builds: {},
  },
  stats: {},
} as unknown as StaticIndex;

/** The same bus with no frequency, only the times it is due at the rider's stop, in minutes from T0. */
const timed = (...due: number[]) =>
  ({
    ...EVERY,
    routes: { 'hua:R301': { ...EVERY.routes['hua:R301'], service: undefined } },
    intercity: {
      ...EVERY.intercity,
      timetable: {
        'hua:R301:0': {
          trips: due.map(m => ({ days: 127, at: visits.map((_, i) => 11 * 60 + m + (i - 1) * 2), sub: '' })),
          headways: [],
          noService: [],
        },
      },
    },
  }) as unknown as StaticIndex;

/** `site`: what the site says of the rider's stop ("進站中", "18分"), or null when it is down. It takes a turn of the event loop. */
async function start(site: () => string | null, frozen = () => false, INDEX = EVERY) {
  let now = T0;
  let fix: TripFix = { ...at(0), at: now, accuracy: 8 };
  let onFix: (f: TripFix) => void = () => {};
  let timers: { at: number; fn: () => void }[] = [];
  let hidden = false;
  let tick = 0; // a site whose answer never changes counts as frozen (core/kl-eta)
  let tell: (e: PresenceEvent) => void = () => {};
  const settle = async () => {
    for (let k = 0; k < 3; k++) await new Promise(r => setTimeout(r, 0));
  };
  const svc = new IntercityService({
    clock: { now: () => now },
    mode: () => 'auto',
    transport: {
      fetchPath: async () => ({ body: {}, receivedAt: now }),
      fetchFeed: async () => {
        await new Promise(r => setTimeout(r, 0));
        const ptime = site();
        if (ptime === null) throw new Error('tb HTTP 500');
        const time = new Date(now + 8 * 3600_000).toISOString().slice(11, 19);
        return {
          body: {
            time,
            data: visits.map((v, i) => ({
              idx: i + 1,
              sid: String(100 + i),
              ptime: i === 11 ? `${(frozen() ? tick : tick++) % 60}分` : ptime,
            })),
            cars: [],
          },
          receivedAt: now,
        };
      },
    },
  });
  const net = buildTransitNetwork(INDEX);
  const c = new TripController({
    index: () => INDEX,
    network: () => net,
    lang: () => 'en',
    now: () => now,
    ...tripArrivals(
      svc,
      () => INDEX,
      ids => svc.augment({ arrivals: [], sourceUpdatedAt: null } as unknown as ArrivalsResult, INDEX, ids),
    ),
    fix: () => fix,
    onFix: fn => ((onFix = fn), () => {}),
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(x => x !== t));
    },
    presence: { hidden: () => hidden, subscribe: fn => ((tell = fn), () => {}) },
  });
  const to = at(5000);
  c.start({ name: 'There', ...to }, plan(net, { from: at(0), to, departAt: now }).itineraries[0]!);
  const first = c.view.get()!.now;
  await settle();
  /** `ms` later at the stop, in steps of 10 s; without a position while locked. */
  const pass = async (ms: number) => {
    for (const end = now + ms; now < end;) {
      now += 10_000;
      if (!hidden) onFix((fix = { ...at(0), at: now, accuracy: 8 }));
      const due = timers.filter(t => t.at <= now);
      timers = timers.filter(t => t.at > now);
      for (const t of due) t.fn();
      await settle();
    }
  };
  const seen = () => {
    const n = c.view.get()!.now;
    return n.kind === 'wait' ? { time: n.rows[0]?.time, note: n.note } : n.kind;
  };
  return { pass, seen, first, settle, lock: (on: boolean) => ((hidden = on), tell(on ? 'hidden' : 'visible')) };
}

describe("a started trip on another city's bus", () => {
  it('shows the live time from its first reading', async () => {
    const t = await start(() => '6分');
    expect(t.seen()).toEqual({ time: { kind: 'live', min: 6 }, note: undefined });
  });

  it('does not list a coach again that was seen to come and go, early or late, nor the last one', async () => {
    for (const came of [1, 3, 6])
      for (const due of [[3, 63], [3]]) {
        let site = '尚未發車';
        const t = await start(() => site, undefined, timed(...due));
        expect(t.seen()).toMatchObject({ time: { kind: 'listed', at: T0 + 3 * MIN } });
        await t.pass(came * MIN);
        site = '進站中';
        await t.pass(30_000);
        expect(t.seen()).toMatchObject({ time: { kind: 'arriving' } });
        site = '尚未發車';
        await t.pass(4 * MIN);
        const next = due[1] ? { kind: 'listed', at: T0 + 63 * MIN } : undefined;
        expect(t.seen(), `came ${came}, due ${due.join()}`).toEqual({ time: next, note: 'That bus has left' });
        if (!next) {
          await t.pass(3 * MIN);
          expect(t.seen()).toBe('missed');
        }
      }
  });

  it('unlocked with the bus still arriving, never says that it has left', async () => {
    const t = await start(() => '進站中');
    await t.pass(40_000);
    expect(t.seen()).toMatchObject({ time: { kind: 'arriving' } });
    t.lock(true);
    await t.pass(5 * MIN);
    t.lock(false);
    await t.settle();
    for (let i = 0; i < 4; i++) {
      expect(t.seen()).toEqual({ time: { kind: 'arriving' }, note: undefined });
      await t.pass(10_000);
    }
  });

  it('does not take a site that stopped answering for a bus that has left', async () => {
    let says: string | null = '進站中';
    const t = await start(() => says);
    await t.pass(40_000);
    says = null;
    for (let i = 0; i < 14; i++) {
      await t.pass(20_000);
      expect(t.seen()).toMatchObject({ note: undefined });
    }
    expect(t.seen()).toMatchObject({ time: { kind: 'every' } });
  });

  it('nor a site that goes on giving the same old answer', async () => {
    let frozen = false;
    const t = await start(
      () => '進站中',
      () => frozen,
    );
    await t.pass(40_000);
    frozen = true;
    for (let i = 0; i < 14; i++) {
      await t.pass(20_000);
      expect(t.seen()).toMatchObject({ note: undefined });
    }
  });

  it('says that it has left once the site has gone on to the next one', async () => {
    let says = '進站中';
    const t = await start(() => says);
    await t.pass(40_000);
    says = '18分';
    await t.pass(4 * MIN);
    expect(t.seen()).toEqual({ time: { kind: 'live', min: 18 }, note: 'That bus has left' });
  });
});

it('knows whether the site has answered: on its way, failed, or read', async () => {
  let answer!: (ok: boolean) => void;
  const svc = new IntercityService({
    clock: { now: () => T0 },
    mode: () => 'auto',
    transport: {
      fetchPath: async () => ({ body: {}, receivedAt: T0 }),
      fetchFeed: () =>
        new Promise((r, no) => {
          const data = visits.map((_, i) => ({ idx: i + 1, sid: String(100 + i), ptime: '6分' }));
          answer = ok => (ok ? r({ body: { time: '11:00:00', data, cars: [] }, receivedAt: T0 }) : no(new Error('tb HTTP 500')));
        }),
    },
  });
  const { arrivals, unread } = tripArrivals(
    svc,
    () => EVERY,
    async () => ({ arrivals: [] }) as unknown as ArrivalsResult,
  );
  const key = 'hua:R301:0';
  expect(unread(key)).toBe('waiting');
  const reading = arrivals(['hua:L1'], key);
  expect(unread(key)).toBe('waiting');
  answer(true);
  await reading;
  expect(unread(key)).toBeNull();
  expect(unread('tpe:A:0')).toBeNull(); // a city feed's: read with its answer
  const down = new IntercityService({
    clock: { now: () => T0 },
    mode: () => 'auto',
    transport: { fetchPath: async () => ({ body: {}, receivedAt: T0 }), fetchFeed: async () => Promise.reject(new Error('tb HTTP 500')) },
  });
  await down.settle(EVERY, ['hua:L1'], key, 1000);
  expect(down.unread(EVERY, key)).toBe('failed');
});

it('asks again soon while the site has not answered', async () => {
  const net = buildTransitNetwork(EVERY);
  const to = at(5000);
  const c = new TripController({
    index: () => EVERY,
    network: () => net,
    lang: () => 'en',
    now: () => T0,
    arrivals: async () => ({ arrivals: [], sourceUpdatedAt: null }) as unknown as ArrivalsResult,
    unread: () => 'waiting',
    fix: () => ({ ...at(0), at: T0, accuracy: 8 }),
    onFix: () => () => {},
    after: (ms, fn) => (delays.push(ms), void fn, () => {}),
  });
  const delays: number[] = [];
  c.start({ name: 'There', ...to }, plan(net, { from: at(0), to, departAt: T0 }).itineraries[0]!);
  await new Promise(r => setTimeout(r, 0));
  expect(delays.at(-1)).toBeLessThan(ARRIVALS_POLL_MS / 4);
});

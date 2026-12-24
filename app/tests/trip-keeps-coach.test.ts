// A started trip to a coach the rider may just miss: it stays the trip's while they can be about in time for it, and the next one is named.
import { describe, expect, it } from 'vitest';
import { distM } from '../src/core/geo';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type PlannerWalks } from '../src/core/planner/router';
import type { TripFix } from '../src/core/trip/trip';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { TripController } from '../src/features/trip/controller';

const MIN = 60_000;
/** Friday 2026-12-11, 21:19 in Taipei. */
const T0 = Date.UTC(2026, 11, 11, 13, 19);
const LEAVES = T0 + 11 * MIN; // 21:30
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / (111_195 * Math.cos((25 * Math.PI) / 180)) });
/** A coach from the stop at 0 at these minutes past T0, a stop every 9 km and 10 minutes. */
const coach = (...leaves: number[]) => {
  const visits = Array.from({ length: 6 }, (_, i) => ({
    routeId: 'thb:1571',
    direction: 0 as const,
    stopId: `s${i}`,
    seq: i,
    locationId: `L${i}`,
    name: `S${i}`,
  }));
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', bearing: 'E', ...at(9000 * i) }]),
    ),
    routes: { 'thb:1571': { id: 'thb:1571', name: '1571', departure: '', destination: '', operator: '' } },
    sequences: { 'thb:1571:0': visits },
    visitsByLocation: Object.fromEntries(visits.map(v => [v.locationId, [v]])),
    intercity: {
      live: {},
      timetable: {
        'thb:1571:0': {
          trips: leaves.map(m => ({ days: 127, at: visits.map((_, i) => 21 * 60 + 19 + m + i * 10), sub: '' })),
          headways: [],
          noService: [],
        },
      },
      regions: [],
      builds: {},
    },
    stats: {},
  } as unknown as StaticIndex;
};
/** The walking map: ways `detour` times as long as the straight line, at 1.25 m/s. */
const mapped = (detour: number): PlannerWalks => {
  const walk = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const m = distM(a.lat, a.lon, b.lat, b.lon) * detour;
    return { s: m / 1.25, m, source: 'routed' as const, uncertaintyS: 0 };
  };
  const reachTimes = (p: { lat: number; lon: number }) => {
    const target = [0, 1, 2, 3, 4, 5].filter(i => distM(p.lat, p.lon, at(9000 * i).lat, at(9000 * i).lon) < 2000);
    return { target, s: target.map(i => walk(p, at(9000 * i)).s), walkOf: (k: number) => walk(p, at(9000 * target[k]!)) };
  };
  return { targets: null, provider: { walk, reachTimes } } as unknown as PlannerWalks;
};

interface Ride {
  detour: number;
  mps?: number;
  /** The live site's seconds to the coach, or null while it says nothing. */
  live?: (now: number) => number | null;
  /** The time the live site itself lists for the coach. */
  site?: number;
  /** Where the phone says the rider is at the stop, in metres before it. */
  drift?: (now: number) => number;
  leaves?: number[];
  /** From when the phone gives no position (a locked phone). */
  silent?: number;
}
/** What the trip shows from 21:19:17, 10 minutes' walk away in a straight line; the walking map comes in 20 s later. */
async function ride({ detour, mps = 1.45, live = () => null, site, drift = () => 0, leaves = [11, 26, 41], silent = Infinity }: Ride) {
  const index = coach(...leaves);
  const net = buildTransitNetwork(index);
  let now = T0 + 17_000,
    x = -577,
    walks: PlannerWalks | undefined,
    onFix: (f: TripFix) => void = () => {},
    timers: { at: number; fn: () => void }[] = [];
  let seenAt: TripFix | null = null;
  const fix = (): TripFix => ({ ...at(x - (x ? 0 : drift(now))), at: now, accuracy: 20 });
  const c = new TripController({
    index: () => index,
    network: () => net,
    lang: () => 'en',
    now: () => now,
    walks: () => walks,
    arrivals: async () => {
      const etaSeconds = live(now);
      const row = { routeId: 'thb:1571', stopId: 's0', tier: 'mid', status: 'eta', etaSeconds, sourceUpdatedAt: now };
      const listed = { ...row, etaSeconds: null, tier: 'scheduled', scheduledAt: site, siteListed: true, fallback: 'none' };
      return { arrivals: site ? [listed] : etaSeconds === null ? [] : [row], sourceUpdatedAt: now } as unknown as ArrivalsResult;
    },
    fix: () => seenAt ?? fix(),
    onFix: fn => ((onFix = fn), () => {}),
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => void (timers = timers.filter(y => y !== t));
    },
  });
  const to = at(45_000);
  c.start({ name: 'Yilan', ...to }, plan(net, { from: at(x), to, departAt: now }).itineraries[0]!);
  const seen: {
    at: number;
    arrive: string;
    row: string;
    next: string | undefined;
    label: string | undefined;
    later?: string;
    counted?: string;
  }[] = [];
  while (now < LEAVES - 10_000) {
    now += 10_000;
    if (now >= T0 + 37_000) walks = mapped(detour);
    x = Math.min(0, x + (mps * 10) / detour);
    if (now < silent) onFix((seenAt = fix()));
    const due = timers.filter(t => t.at <= now);
    timers = timers.filter(t => t.at > now);
    for (const t of due) t.fn();
    for (let k = 0; k < 8; k++) await Promise.resolve();
    const v = c.view.get()!;
    const row = v.now.kind === 'walk' || v.now.kind === 'wait' ? v.now.rows[0] : undefined;
    seen.push({
      at: now,
      arrive: v.arrive,
      row: row?.timeText ?? '',
      next: row?.next,
      label: row?.label,
      later: row?.later,
      counted: row?.counted && `${row.counted.at}>${row.counted.arrive}`,
    });
  }
  return seen;
}
const distinct = <T>(all: readonly T[]) => [...new Set(all)];

describe('a coach the rider may just miss', () => {
  it('stays the trip’s when the walking map makes the walk a minute longer, and when the position drifts at the stop', async () => {
    const seen = await ride({ detour: 1.45, drift: now => (now > LEAVES - 70_000 && now < LEAVES - 20_000 ? 70 : 0) });
    expect(distinct(seen.map(s => s.row))).toEqual(['~21:30']);
    expect(distinct(seen.map(s => s.arrive))).toEqual(['~22:20']);
    expect(seen[0]!.next).toBe('next ~21:45');
    expect(seen.at(-1)!.next).toBeUndefined(); // at the stop, in time
  });
  it('and once its live time is out', async () => {
    const live = (now: number) => (now > LEAVES - 8 * MIN ? (LEAVES - now) / 1000 : null);
    const seen = await ride({ detour: 1.6, live });
    expect(seen.some(s => /^\d+ min$/.test(s.row))).toBe(true);
    expect(distinct(seen.map(s => s.arrive))).toEqual(['~22:20']);
  });
  it('out of reach, it is still shown, with the next one, whose arrival the trip gives', async () => {
    const seen = (await ride({ detour: 2, mps: 1.25 })).filter(s => s.at > T0 + MIN);
    expect(distinct(seen.map(s => [s.row, s.next, s.arrive].join('|')))).toEqual([
      '~21:30|next ~21:45|~22:35',
      '~21:45||~22:35', // too far off, however fast they went
    ]);
    expect(seen[0]!.label).toBe(
      '1571, timetabled about 21:30, you might miss it, the arrival time is for the 21:45, the next is timetabled about 21:45, Then the last, 22:00',
    );
    // The row's words say which coach the arrival is for.
    expect(distinct(seen.map(s => [s.row, s.later, s.counted].join('|')))).toEqual([
      '~21:30|Then the last, 22:00|21:45>22:35',
      '~21:45|Then the last, 22:00|',
    ]);
  });
  it('its row lists the coaches after it, and never a live one as its own later one', async () => {
    const seen = await ride({ detour: 1.45, leaves: [11, 26, 41, 56] });
    expect(seen.at(-1)).toMatchObject({ row: '~21:30', later: 'Then 21:45, 22:00 · last 22:15', counted: undefined });
    expect(seen[0]).toMatchObject({ next: 'next ~21:45', later: 'Then 22:00 · last 22:15' });
    const live = (now: number) => (LEAVES - 4 * MIN - now) / 1000;
    const early = await ride({ detour: 1, live, leaves: [1, 11, 41] });
    for (const s of early.filter(s => / min$/.test(s.row))) expect(s.later ?? '').not.toContain('21:30');
    // The one the arrival is for, further on than the two listed.
    const far = (await ride({ detour: 3.2, mps: 1.25, leaves: [11, 16, 21, 26, 31, 41] })).filter(s => s.counted);
    expect(distinct(far.map(s => s.later))).toContain('Then 21:35, 21:40 … 21:45 · last 22:00');
    // Close together: the arrival is said beside its own coach, or beside none.
    for (const leaves of [
      [7, 9, 11, 13, 15, 40],
      [11, 13, 30, 45],
      [11, 16, 21, 26, 31, 41],
    ])
      for (const detour of [1.45, 2, 2.6])
        for (const off of [null, -9, -4, 3]) {
          const seen = await ride({ detour, leaves, live: now => (off === null ? null : (LEAVES + off * MIN - now) / 1000) });
          for (const s of seen.filter(s => s.counted)) {
            const [bus, arrive] = s.counted!.split('>').map(c => Number(c.slice(0, 2)) * 60 + Number(c.slice(3)));
            expect(arrive! - bus!).toBe(50);
            expect(s.arrive).toBe(`~${s.counted!.slice(6)}`);
          }
        }
    expect(distinct((await ride({ detour: 1.45, leaves: [11] })).map(s => s.later))).toEqual([undefined]);
  });
  it('one that leaves long before they can be there gives way to the one they go for, unless it is the last', async () => {
    const early = await ride({ detour: 1.45, leaves: [2, 11, 26] }); // 21:21, two minutes after the start
    expect(distinct(early.map(s => s.row))).toEqual(['~21:30']);
    const last = await ride({ detour: 2.5, leaves: [11] });
    expect(distinct(last.map(s => s.row))).toEqual(['~21:30']);
  });
  it('stays while the phone in a pocket gives no position', async () => {
    for (const min of [2, 4]) {
      const seen = await ride({ detour: 1.3, silent: T0 + min * MIN });
      expect(distinct(seen.map(s => s.row + s.arrive))).toEqual(['~21:30~22:20']);
    }
  });
  it('names no bus as its own next, however early or late it runs', async () => {
    const next = async (offMin: number, leaves: number[]) => {
      const live = (now: number) => (now > T0 + 2 * MIN ? (LEAVES + offMin * MIN - now) / 1000 : null);
      const seen = await ride({ detour: 2.4, mps: 0.8, live, leaves });
      return distinct(seen.filter(s => / min$/.test(s.row) && s.label!.includes('might')).map(s => s.next));
    };
    for (const off of [-4, -1, 0, 3]) {
      expect(await next(off, [11]), `${off} min, the last one`).toEqual([undefined]);
      expect(await next(off, [11, 26]), `${off} min`).toEqual(['last ~21:45']);
    }
    // Half way between two: which one it is, nobody knows.
    expect(await next(7, [11, 26, 41])).toEqual([undefined]);
  });
  it('keeps the time its live site lists, a few minutes ahead of the timetable: that is no later coach', async () => {
    const slow = { detour: 2.4, mps: 0.6, site: LEAVES - 4 * MIN };
    const last = await ride({ ...slow, leaves: [11] });
    expect(distinct(last.filter(s => s.at < slow.site).map(s => `${s.row}|${s.next}`))).toEqual(['~21:26|undefined']);
    const more = await ride({ ...slow, leaves: [11, 26, 41] });
    expect(distinct(more.map(s => s.row))).toEqual(['~21:26', '~21:45']);
  });
  it('does not name the next where the trip counts on one later still', async () => {
    const seen = await ride({ detour: 2.6, mps: 1, leaves: [11, 16, 21, 26, 31] });
    const there = (s: string) => (Number(s.slice(-2)) + 50) % 60;
    const named = seen.filter(s => s.next);
    expect(named.length).toBeGreaterThan(0);
    for (const s of named) expect([there(s.row), there(s.next!)]).toContain(Number(s.arrive.slice(-2)));
  });
  it('comes back once the rider has caught up', async () => {
    const seen = await ride({ detour: 1.75, mps: 2.1 });
    const arrive = seen.map(s => s.arrive).filter((a, i, all) => a !== all[i - 1]);
    expect(arrive).toEqual(['~22:20', '~22:35', '~22:20']);
  });
  it('names the next one as the last of the day, and none after the last', async () => {
    expect((await ride({ detour: 1.45, leaves: [11, 26] }))[0]!.next).toBe('last ~21:45');
    expect((await ride({ detour: 1.45, leaves: [11] }))[0]!.next).toBeUndefined();
  });
});

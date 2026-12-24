// Taichung's bus site (feed `tc`, core/tc-eta): one GraphQL answer per route (route 300, 2026-12-15 about 21:06 Taipei, trimmed to the
// fields asked for), each direction reading its own `goBack` side, countdowns from the soonest `etaTime`, the schedule time only while
// it is still ahead, stale GPS fixes left off, rows mapped onto a pattern by stop id, and a failing site named in the notice.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { liveKey, withScheduled, type IntercityBundle, type IntercityLivePath } from '../src/core/intercity';
import { parseTcDirection, tcCode } from '../src/core/tc-eta';
import { tcQuery } from '../src/core/live-feed-ids';
import { intercityArrivals } from '../src/core/intercity-arrivals';
import { newsRow } from '../src/core/planner/live';
import { loadLiveFeedParser, IntercityService, type KlTransport } from '../src/services/intercity';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { presentLocation } from '../src/core/present';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const route300 = JSON.parse(readFileSync(new URL('./fixtures/taichung/route-300.json', import.meta.url), 'utf8'));
const T0 = 1797338410_000; // just after the newest bus fix in the answer (21:06:46 Taipei)
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(2026, 11, 15, h! - 8, m!);
};

describe('route(xno) rows', () => {
  it('asks for one route by its TDX RouteID', () => {
    expect(tcQuery(300).query).toContain('route(xno:300,lang:"zh")');
    expect(tcQuery(300.7).query).toContain('xno:300,');
  });

  it('reads the soonest bus, the schedule time only while ahead, not today and a stop its last bus has passed', () => {
    const now = at('21:00');
    expect(
      tcCode(
        {
          etas: [
            { etaTime: 7, busId: 'A' },
            { etaTime: 2, busId: 'KKA-5785' },
          ],
          comeTime: '21:30',
        },
        now,
      ),
    ).toEqual({
      code: 120,
      info: '',
      plate: null,
    });
    expect(tcCode({ etas: [{ etaTime: 0, busId: 'KKA-5785' }] }, now)).toEqual({ code: 0, info: '', plate: 'KKA-5785' });
    expect(tcCode({ etas: [], comeTime: '21:20' }, now)).toEqual({ code: -1, info: '21:20', plate: null });
    expect(tcCode({ etas: [], comeTime: '20:59' }, now + 30_000).info).toBe(''); // a minute gone is not ahead
    // A bus already gone: no time from the site, so the timetable says when the next one is.
    expect(tcCode({ etas: [], comeTime: '20:40' }, now)).toEqual({ code: -1, info: '', plate: null });
    expect(tcCode({ etas: [], isOperationDay: false }, now).code).toBe(-4);
    expect(tcCode({ etas: [{ etaTime: 3, busId: 'X' }], isSuspended: true }, now).code).toBe(-3); // its last bus has passed
  });

  it('reads each direction from its own side, in the order given, with fresh buses only', () => {
    const go = parseTcDirection(route300, 300, 0, '300', T0)!;
    const back = parseTcDirection(route300, 300, 1, '300', T0)!;
    expect(go.rows).toHaveLength(26);
    expect(back.rows).toHaveLength(24);
    expect(go.rows.slice(0, 2).map(r => r.stopId)).toEqual(['13567', '19437']); // TDX 300 Direction 0 starts 13567, 19437
    expect(back.rows[0]!.stopId).toBe('12251'); // and Direction 1 at 12251
    expect(go.rows.every((r, i) => r.seq === i && r.subRoute === '300')).toBe(true);
    const at19431 = go.rows.find(r => r.stopId === '19431')!;
    expect(at19431).toMatchObject({ code: 0, plate: 'KKA-5785' });
    expect(go.rows.find(r => r.stopId === '19430')!.code).toBe(120);
    expect(go.serverTime).toBe(T0);
    expect(go.buses.length).toBeGreaterThan(0);
    expect(parseTcDirection(route300, 300, 0, '300', T0 + 10 * 60_000)!.buses).toEqual([]); // ten minutes on, every fix is stale
  });

  it('turns down an answer with no route, an error or text that is not JSON', () => {
    expect(parseTcDirection({ data: { route: null } }, 1, 0, '1', T0)).toBeNull();
    expect(parseTcDirection({ errors: [{ message: 'x' }] }, 1, 0, '1', T0)).toBeNull();
    expect(parseTcDirection('<html>', 1, 0, '1', T0)).toBeNull();
    expect(parseTcDirection(JSON.stringify(route300), 300, 1, '300', T0)!.rows).toHaveLength(24);
  });
});

const path: IntercityLivePath = { feed: 'tc', path: 300, goback: 0, subRoute: '300', subs: ['300'], seq: [] };
const stops = ['13567', '19437', '19431', '19430'];
const visits = stops.map((sid, i) => ({
  routeId: 'txg:R300',
  stopId: `txg:S${sid}.0`,
  direction: 0 as const,
  seq: i,
  locationId: `txg:L${i}`,
  name: `站${i}`,
}));
const index = (): StaticIndex => {
  const base: StaticIndex = {
    version: 1,
    sources: ['tpe'],
    builtAt: 1,
    sourceUpdatedAt: 'x',
    locations: {},
    routes: {},
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
  };
  const b: IntercityBundle = {
    format: 'intercity/1',
    region: 'txg',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: Object.fromEntries(
      visits.map((v, i) => [v.locationId, { id: v.locationId, name: v.name, address: '', lat: 24.2 + i / 100, lon: 120.6, bearing: '' }]),
    ),
    routes: { 'txg:R300': { id: 'txg:R300', name: '300', departure: '靜宜大學', destination: '臺中車站', operator: '' } },
    // The coach ends its trip at a kerb past the stops under test (nobody boards there).
    sequences: {
      'txg:R300:0': [...visits, { ...visits[0]!, stopId: 'txg:Send', seq: visits.length, locationId: 'txg:Lend', name: '終點' }],
    },
    live: { 'txg:R300:0': [path] },
    timetable: { 'txg:R300:0': { trips: [], headways: [], noService: [] } },
  };
  return withScheduled(base, [b]);
};
const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
const settle = () => new Promise(r => setTimeout(r, 0));

describe('IntercityService with a Taichung direction', () => {
  it('asks the site for the route, then shows its countdowns at the mapped stops', async () => {
    const asked: string[] = [];
    const transport: KlTransport = {
      fetchPath: async () => {
        throw new Error('not Keelung');
      },
      fetchFeed: async (feed, route, goback) => {
        asked.push(`${feed}:${route}:${goback}`);
        return { body: route300, receivedAt: T0 };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => T0 }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['txg:L3']);
    await settle();
    expect(asked).toEqual(['tc:300:0']);
    expect(liveKey(path)).toBe('tc:300:0');
    const r = await svc.augment(empty(), idx, ['txg:L3']);
    expect(r.arrivals).toEqual([expect.objectContaining({ routeId: 'txg:R300', status: 'eta', etaSeconds: 120, tier: 'mid' })]);
  });

  it('answers the planner: asks about the patterns named, waits for them, and reads rows without asking', async () => {
    let asked = 0;
    let late = false;
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: T0 }),
      fetchFeed: async () => {
        asked++;
        if (late) await new Promise(() => {});
        return { body: route300, receivedAt: T0 };
      },
    };
    const make = (t: KlTransport | null, mode: 'auto' | 'schedule' = 'auto') =>
      new IntercityService({ transport: t, clock: { now: () => T0 }, mode: () => mode });
    const idx = index();
    const svc = make(transport);
    expect(svc.canAsk(idx, 'txg:R300:0')).toBe(true);
    expect(svc.canAsk(idx, 'txg:R1:0')).toBe(false);
    expect(make(null).canAsk(idx, 'txg:R300:0')).toBe(false);
    expect(make(transport, 'schedule').canAsk(idx, 'txg:R300:0')).toBe(false);
    expect(svc.rowsHeld(idx, ['txg:L3'], intercityArrivals).filter(newsRow)).toEqual([]);
    expect(asked).toBe(0);
    await svc.ask(idx, ['txg:R300:0', 'txg:R1:0'], 1000);
    expect(asked).toBe(1);
    expect(svc.rowsHeld(idx, ['txg:L3'], intercityArrivals).filter(newsRow)).toMatchObject([{ routeId: 'txg:R300', etaSeconds: 120 }]);
    late = true;
    const slow = make(transport);
    await slow.ask(idx, ['txg:R300:0'], 5); // a site that never answers holds nobody up
    expect(slow.rowsHeld(idx, ['txg:L3'], intercityArrivals).filter(newsRow)).toEqual([]);
  });

  it('shows the timetable, saying Taichung live times stopped, when the site fails', async () => {
    let ok = true;
    let now = T0;
    const transport: KlTransport = {
      fetchPath: async () => ({ body: {}, receivedAt: now }),
      fetchFeed: async () => {
        if (!ok) throw new Error('tc HTTP 502');
        return { body: route300, receivedAt: now };
      },
    };
    const svc = new IntercityService({ transport, clock: { now: () => now }, mode: () => 'auto' });
    const idx = index();
    await svc.augment(empty(), idx, ['txg:L3']);
    await settle();
    ok = false;
    now = T0 + 10 * 60_000;
    await svc.augment(empty(), idx, ['txg:L3']);
    await settle();
    const r = await svc.augment(empty(), idx, ['txg:L3']);
    expect(r.arrivals[0]).toMatchObject({ tier: 'scheduled', fallback: 'stale' });
    const notices = presentLocation({ result: r, locationId: 'txg:L3', now, lang: 'en' }).notices.map(n => n.text);
    expect(notices).toContain('Taichung bus live times are not updating; showing the timetable');
  });
});

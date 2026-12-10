// Recorded sessions and their replay (step 4.7): sim/session.ts (the format, the recorder), sim/replay-feeds.ts, the composition root's
// registries over them (src/app/session-feeds.ts), the page's replay clock and URL parameters (src/app/replay-clock.ts, dev-data.ts),
// and a whole data core answering from a session through DataClient, on VirtualClock with no stubbed fetch.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedSource } from '../src/ports';
import { DataClient, deferredWorkerHost } from '../src/data/client';
import { InProcessWorker } from '../src/data/in-process-worker';
import { createTransitFeeds, type SourceFeeds } from '../src/data/transit-feeds';
import { parseTaipeiTime, type Feed, type RawEta } from '../src/data/taipei-parse';
import { gpsBatch } from '../src/data/busfeeds/parse';
import { recordingTransitFeeds, replayTransitFeeds } from '../src/app/session-feeds';
import { installReplayClock } from '../src/app/replay-clock';
import { devDataMode } from '../src/app/dev-data';
import {
  MemoryKv,
  MemoryLog,
  ReplayFeeds,
  ReplayGapError,
  SessionRecorder,
  VirtualClock,
  flushMicrotasks,
  parseSession,
  sessionStart,
  type TpSession,
} from '../src/sim';

const fx = <T>(n: string): T => JSON.parse(readFileSync(new URL(`../public/fixtures/${n}.json`, import.meta.url), 'utf8')) as T;
/** 2026-11-15 10:58:30 Taipei: just after the fixture ETA's UpdateTime. */
const START = parseTaipeiTime('2026/11/15 10:58:30');
const RECORDED_AT = '2026-11-15T10:58:30+08:00';

const session = (o: Partial<TpSession> = {}): TpSession => ({ format: 'tpsession/1', recordedAt: RECORDED_AT, feeds: [], ...o });
const entry = (t: number, feed: 'static' | 'eta' | 'gps' | 'events', body: unknown, city: 'tpe' | 'ntpc' = 'tpe') => ({
  t,
  city,
  feed,
  receivedAt: START + t,
  body,
});

describe('the session format', () => {
  it('starts at recordedAt and sorts by t, downloads and failures each', () => {
    const s = parseSession(
      session({
        feeds: [entry(5000, 'eta', 'b'), entry(0, 'eta', 'a')],
        failures: [{ t: 9000, city: 'tpe', feed: 'gps', kind: 'error' }],
      }),
    );
    expect(sessionStart(s)).toBe(START);
    expect(s.feeds.map(e => e.body)).toEqual(['a', 'b']);
    expect(s.failures).toHaveLength(1);
  });
  it('rejects what is not a session, naming the first problem', () => {
    expect(() => parseSession(null)).toThrow(/not an object/);
    expect(() => parseSession({ ...session(), format: 'tpsession/2' })).toThrow(/format/);
    expect(() => parseSession({ ...session(), recordedAt: 'yesterday' })).toThrow(/recordedAt/);
    expect(() => parseSession(session({ feeds: [{ ...entry(0, 'eta', 1), city: 'tao' as 'tpe' }] }))).toThrow(/feeds\[0\]/);
    expect(() => parseSession(session({ feeds: [{ ...entry(0, 'eta', 1), feed: 'shapes' as 'eta' }] }))).toThrow(/feeds\[0\]/);
    expect(() => parseSession(session({ failures: [{ t: -1, city: 'tpe', feed: 'eta', kind: 'error' }] }))).toThrow(/failures\[0\]/);
    expect(() => parseSession(session({ device: [{ t: 0, fix: { lon: 200, lat: 25 } }] }))).toThrow(/device\[0\]/);
    expect(() => parseSession(session({ device: [{ t: 0, fix: { lon: 121, lat: 25, speedMps: '8' as unknown as number } }] }))).toThrow(
      /device\[0\]\.fix\.speedMps/,
    );
  });
  it('keeps the rider’s device track, sorted by t, and leaves it out when there is none (step 5.4)', () => {
    const fix = (t: number) => ({ t, fix: { lon: 121.5, lat: 25.04, accuracyM: 8 } });
    expect(parseSession(session({ device: [fix(3000), fix(0)] })).device?.map(d => d.t)).toEqual([0, 3000]);
    expect(parseSession(session({ device: [] }))).not.toHaveProperty('device');
  });
});

describe('SessionRecorder', () => {
  it('records each download with its time since the start and each failure, but not a cancelled one', async () => {
    const clock = new VirtualClock(START),
      rec = new SessionRecorder(clock, { source: 'test' });
    let n = 0;
    const live: FeedSource<unknown> = {
      fetch: async signal => {
        n++;
        if (n === 2) throw Object.assign(new Error('signal timed out'), { name: 'TimeoutError' });
        if (n === 3) throw new Error('HTTP 503');
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return { source: 'tpe', body: { n }, receivedAt: clock.now() };
      },
    };
    const feed = rec.wrap('tpe', 'eta', live);
    await feed.fetch();
    clock.advance(15_000);
    await expect(feed.fetch()).rejects.toThrow(/timed out/);
    clock.advance(15_000);
    await expect(feed.fetch()).rejects.toThrow(/503/);
    const c = new AbortController();
    c.abort();
    await expect(feed.fetch(c.signal)).rejects.toThrow();
    const s = rec.session();
    expect(s).toMatchObject({ format: 'tpsession/1', source: 'test', feeds: [{ t: 0, city: 'tpe', feed: 'eta', receivedAt: START }] });
    expect(s.failures).toEqual([
      { t: 15_000, city: 'tpe', feed: 'eta', kind: 'timeout', message: 'signal timed out' },
      { t: 30_000, city: 'tpe', feed: 'eta', kind: 'error', message: 'HTTP 503' },
    ]);
    expect(sessionStart(parseSession(JSON.parse(JSON.stringify(s))))).toBe(START);
  });
  it('starts on a whole second, so the start plus each t is its receipt time', async () => {
    const clock = new VirtualClock(START + 900),
      rec = new SessionRecorder(clock);
    await rec.wrap('tpe', 'eta', { fetch: async () => ({ source: 'tpe', body: 1, receivedAt: clock.now() }) }).fetch();
    const s = parseSession(JSON.parse(JSON.stringify(rec.session())));
    expect(sessionStart(s) + s.feeds[0]!.t).toBe(s.feeds[0]!.receivedAt);
  });
  it('stops at its cap and says the session is truncated', async () => {
    const clock = new VirtualClock(START),
      rec = new SessionRecorder(clock, { maxEntries: 2 });
    const feed = rec.wrap('tpe', 'gps', { fetch: async () => ({ source: 'tpe', body: 1, receivedAt: clock.now() }) });
    for (let i = 0; i < 3; i++) await feed.fetch();
    expect(rec.size).toBe(2);
    expect(rec.session().truncated).toBe(true);
  });
});

describe('ReplayFeeds', () => {
  const s = session({
    feeds: [
      entry(0, 'eta', { v: 1 }),
      entry(20_000, 'eta', { v: 2 }),
      entry(60_000, 'eta', { v: 3 }),
      entry(5000, 'gps', { g: 1 }, 'ntpc'),
    ],
    failures: [
      { t: 40_000, city: 'tpe', feed: 'eta', kind: 'timeout' },
      { t: 30_000, city: 'ntpc', feed: 'gps', kind: 'hang' },
    ],
  });
  it('answers with the latest download at or before the clock, its receipt time and a fresh copy', async () => {
    const clock = new VirtualClock(START),
      r = new ReplayFeeds(s, clock),
      eta = r.feed('tpe', 'eta');
    expect(await eta.fetch()).toEqual({ source: 'tpe', body: { v: 1 }, receivedAt: START });
    clock.advance(19_999);
    expect((await eta.fetch()).body).toEqual({ v: 1 });
    clock.advance(1);
    const a = await eta.fetch(),
      b = await eta.fetch();
    expect(a).toEqual({ source: 'tpe', body: { v: 2 }, receivedAt: START + 20_000 });
    expect(a.body).not.toBe(b.body);
    expect(r.fetches.map(f => f.answered)).toEqual([0, 0, 20_000, 20_000]);
    expect([r.startMs, r.endMs]).toEqual([START, START + 60_000]);
    expect(r.cities()).toEqual(['tpe', 'ntpc']);
    expect([r.has('tpe', 'eta'), r.has('tpe', 'static')]).toEqual([true, false]);
  });
  it('fails as the session did until a later download, and before any download says there is none', async () => {
    const clock = new VirtualClock(START),
      r = new ReplayFeeds(s, clock);
    await expect(r.feed('tpe', 'static').fetch()).rejects.toBeInstanceOf(ReplayGapError);
    await expect(r.feed('ntpc', 'gps').fetch()).rejects.toBeInstanceOf(ReplayGapError);
    clock.advance(40_000);
    await expect(r.feed('tpe', 'eta').fetch()).rejects.toMatchObject({ name: 'TimeoutError' });
    clock.advance(20_000);
    expect((await r.feed('tpe', 'eta').fetch()).body).toEqual({ v: 3 });
  });
  it('a hang answers only the caller aborting', async () => {
    const clock = new VirtualClock(START + 30_000),
      r = new ReplayFeeds(s, clock),
      c = new AbortController();
    let settled = false;
    const p = r.feed('ntpc', 'gps').fetch(c.signal);
    void p.catch(() => (settled = true));
    await flushMicrotasks();
    expect(settled).toBe(false);
    c.abort();
    await expect(p).rejects.toThrow();
  });
  it('replays what the recorder recorded, at the times it was recorded', async () => {
    const clock = new VirtualClock(START),
      rec = new SessionRecorder(clock);
    let n = 0;
    const live = createTransitFeeds(
      [
        {
          id: 'tpe',
          static: { fetch: async () => ({ source: 'tpe', body: { loc: n }, receivedAt: clock.now() }) } as unknown as SourceFeeds['static'],
          eta: { fetch: async () => ({ source: 'tpe', body: { n: ++n }, receivedAt: clock.now() }) },
          gps: { fetch: async () => Promise.reject(new Error('HTTP 404')) },
        },
      ],
      { simulated: false },
    );
    const recorded = recordingTransitFeeds(live, rec);
    expect(recorded.simulated).toBe(false);
    for (let i = 0; i < 3; i++) {
      await recorded.get('tpe')!.eta.fetch();
      await recorded
        .get('tpe')!
        .gps!.fetch()
        .catch(() => {});
      clock.advance(15_000);
    }
    expect(recorded.get('tpe')!.events).toBeUndefined();
    const replayClock = new VirtualClock(START),
      feeds = replayTransitFeeds(new ReplayFeeds(parseSession(JSON.parse(JSON.stringify(rec.session()))), replayClock));
    expect(feeds.simulated).toBe(true);
    expect(feeds.get('tpe')!.events).toBeUndefined(); // never recorded: absent, as for a source without stop events
    expect(feeds.all().map(f => f.id)).toEqual(['tpe']);
    const got: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      got.push((await feeds.get('tpe')!.eta.fetch()).body);
      await expect(feeds.get('tpe')!.gps!.fetch()).rejects.toThrow('HTTP 404');
      replayClock.advance(15_000);
    }
    expect(got).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });
});

describe('Keelung eBus in a session', () => {
  const kl = (t: number, path: number, data: unknown) => ({
    t,
    city: 'kl' as const,
    feed: 'eta' as const,
    receivedAt: START + t,
    body: { path, data },
  });

  it('keeps Keelung eBus downloads apart from the city feeds, and rejects one without its path', () => {
    const parsed = parseSession(session({ feeds: [entry(0, 'eta', { v: 1 }), kl(1000, 7, { time: 1 })] }));
    expect(parsed.feeds.map(e => e.city)).toEqual(['tpe', 'kl']);
    const replay = new ReplayFeeds(parsed, new VirtualClock(START));
    expect(replay.cities()).toEqual(['tpe']);
    expect(replay.hasIntercity()).toBe(true);
    expect(() => parseSession(session({ feeds: [{ ...kl(0, 7, {}), body: { data: {} } }] }))).toThrow('feeds[0]');
    expect(() => parseSession(session({ feeds: [{ ...kl(0, 7, {}), feed: 'gps' }] }))).toThrow('feeds[0]');
  });

  it("answers a direction with its latest download at the clock, and records the live feed's downloads", async () => {
    const clock = new VirtualClock(START);
    const replay = new ReplayFeeds(
      parseSession(session({ feeds: [kl(0, 7, { v: 1 }), kl(30_000, 7, { v: 2 }), kl(0, 8, { w: 1 })] })),
      clock,
    );
    expect(await replay.intercity(7)).toEqual({ body: { v: 1 }, receivedAt: START });
    clock.advance(30_000);
    expect(await replay.intercity(7)).toEqual({ body: { v: 2 }, receivedAt: START + 30_000 });
    expect((await replay.intercity(8)).body).toEqual({ w: 1 });
    await expect(replay.intercity(9)).rejects.toThrow('no Keelung eBus path 9');
    const rec = new SessionRecorder(clock);
    clock.advance(5000);
    rec.recordIntercity(7, '{"time":1}', clock.now());
    expect(parseSession(rec.session()).feeds).toEqual([
      { t: 5000, city: 'kl', feed: 'eta', receivedAt: START + 35_000, body: { path: 7, data: '{"time":1}' } },
    ]);
  });
});

describe('a data core on a recorded session', () => {
  beforeEach(() => vi.stubGlobal('location', { href: 'http://app.test/' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const etaAt = (t: number, minutes: number): Feed<RawEta> => {
    const f = fx<Feed<RawEta>>('GetEstimateTime');
    const update = new Date(START + t + 8 * 3600_000 - 5000).toISOString().replace(/-/g, '/').replace('T', ' ').slice(0, 19);
    return {
      ...f,
      EssentialInfo: { ...f.EssentialInfo, UpdateTime: update },
      BusInfo: f.BusInfo.map(r => ({ ...r, EstimateTime: String(minutes * 60) })),
    };
  };
  const tables = () => ({ loc: fx('GetStopLocation'), stop: fx('GetStop'), route: fx('GetRoute') });

  it("builds the index from the session's static tables and answers ETAs as they were at each moment, labelled simulated", async () => {
    const clock = new VirtualClock(START);
    // The providers' ETA gates read `Date` (as on the page, where ?replay= sets it to the session's time), so it follows the clock here.
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const step = async (ms: number) => {
      await clock.advanceAsync(ms);
      vi.setSystemTime(clock.now());
    };
    const s = session({
      feeds: [entry(0, 'static', tables()), entry(0, 'eta', etaAt(0, 5)), entry(30_000, 'eta', etaAt(30_000, 4))],
      failures: [{ t: 60_000, city: 'tpe', feed: 'eta', kind: 'error', message: 'HTTP 503' }],
    });
    const replay = new ReplayFeeds(s, clock);
    const worker = new InProcessWorker({
      clock,
      scheduler: clock,
      kv: new MemoryKv(),
      log: new MemoryLog(clock),
      feeds: replayTransitFeeds(replay),
      seed: async () => null,
    });
    const client = new DataClient(worker);
    const { index, source } = await client.init(false);
    expect(source).toBe('live');
    const loc = Object.keys(index.visitsByLocation).find(id => index.visitsByLocation[id]!.length > 1)!;
    const first = await client.arrivals([loc]);
    expect(first).toMatchObject({ provider: 'taipei-open-data', simulated: true });
    expect(first.arrivals.find(a => a.etaSeconds != null)?.etaSeconds).toBe(300);
    await step(30_000);
    const later = await client.arrivals([loc]);
    expect(later.arrivals.find(a => a.etaSeconds != null)?.etaSeconds).toBe(240);
    await step(30_000);
    // The live rules hold: the failed download backs the city off, and with nothing to reuse the call says why.
    await expect(client.arrivals([loc])).rejects.toThrow(/HTTP 503/);
    expect(replay.fetches.filter(f => f.feed === 'static')).toHaveLength(1);
    worker.terminate();
  });

  it('the page reaches it through a deferred host, which holds messages until the session is loaded', async () => {
    const clock = new VirtualClock(START);
    let ready!: (h: { start(): InProcessWorker }) => void;
    const host = deferredWorkerHost(new Promise(r => (ready = r)));
    const client = new DataClient(host);
    const init = client.init(false);
    await flushMicrotasks();
    const feeds = replayTransitFeeds(new ReplayFeeds(session({ feeds: [entry(0, 'static', tables())] }), clock));
    ready({
      start: () =>
        new InProcessWorker({ clock, scheduler: clock, kv: new MemoryKv(), log: new MemoryLog(clock), feeds, seed: async () => null }),
    });
    expect((await init).source).toBe('live');
  });

  it('a session that cannot be loaded fails the data load, as a worker that cannot start', async () => {
    const client = new DataClient(deferredWorkerHost(Promise.reject(new Error('session: not an object'))));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(client.init(false)).rejects.toThrow(/session: not an object/);
    await expect(client.init(false)).rejects.toThrow(/session: not an object/);
  });

  it('the bus GPS of a session reads as a batch, like a live download', async () => {
    const clock = new VirtualClock(START + 1000);
    const feeds = replayTransitFeeds(
      new ReplayFeeds(session({ feeds: [entry(0, 'gps', { EssentialInfo: { UpdateTime: '' }, BusInfo: [] })] }), clock),
    );
    const b = await gpsBatch('tpe', feeds.get('tpe')!.gps!, { routeIdByPath: {}, routes: {} });
    expect(b).toMatchObject({ source: 'tpe', receivedAt: START, fixes: [] });
  });
});

describe('the page replay clock and parameters', () => {
  it('runs Date from the session start at the given speed and shortens the timers, then puts them back', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const g = { Date: globalThis.Date, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
      const realDate = g.Date;
      const c = installReplayClock(START, 10, g);
      expect(g.Date.now()).toBe(START);
      expect(new g.Date().getTime()).toBe(START);
      expect(new g.Date(5).getTime()).toBe(5);
      let fired = 0;
      g.setTimeout(() => fired++, 15_000);
      vi.advanceTimersByTime(1500);
      expect(fired).toBe(1);
      expect(c.now()).toBe(START + 15_000);
      c.uninstall();
      expect(g.Date).toBe(realDate);
      expect(() => installReplayClock(START, 0, g)).toThrow(/speed/);
    } finally {
      vi.useRealTimers();
    }
  });
  it('reads ?replay=&speed= and ?record, and refuses a path or a speed out of range', () => {
    const q = (s: string) => devDataMode(new URLSearchParams(s));
    expect(q('')).toBeNull();
    expect(q('replay=xinyi-am')).toEqual({ kind: 'replay', name: 'xinyi-am', speed: 1 });
    expect(q('replay=xinyi-am&speed=10')).toEqual({ kind: 'replay', name: 'xinyi-am', speed: 10 });
    expect(q('record')).toEqual({ kind: 'record' });
    expect(() => q('replay=../secret')).toThrow(/file name/);
    expect(() => q('replay=a&speed=1000')).toThrow(/speed/);
    expect(() => q('replay=a&speed=fast')).toThrow(/speed/);
  });
});

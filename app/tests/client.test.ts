// DataClient ↔ worker failures: a lost reply must end in an error the poller can retry from, never an endless "loading".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARRIVALS_TIMEOUT_MS, DataClient, DataWorkerRestartedError, DataWorkerTimeoutError } from '../src/data/client';
import { Poller } from '../src/data/poller';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';
import { VirtualClock } from '../src/sim';
import { splitIndex } from '../src/data/index-transfer';
import { groupPlaces } from '../src/core/group';
import { sampleIndex } from './support/index-sample';

/** An index as data/worker-protocol.ts posts it: its parts, then `message(head)`. */
const posted = (index: StaticIndex, message: (head: unknown) => unknown) => {
  const { parts, head } = splitIndex(index, groupPlaces(Object.values(index.locations)), 10);
  return [...parts, message(head)].map(m => structuredClone(m));
};

class FakeWorker {
  static last: FakeWorker;
  posted: any[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: Partial<ErrorEvent>) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  terminated = false;
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: unknown) {
    this.onmessage?.({ data });
  }
}
const result = (): ArrivalsResult => ({
  provider: 'p',
  simulated: false,
  arrivals: [],
  sourceUpdatedAt: Date.now(),
  fetchedAt: Date.now(),
});
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('DataClient', () => {
  it('answers an arrivals call from the worker reply', async () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const p = c.arrivals(['tpe:L1']);
    const { id } = w.posted[0];
    expect(w.posted[0]).toMatchObject({ op: 'arrivals', locationIds: ['tpe:L1'] });
    const r = result();
    w.reply({ id, ok: r });
    await expect(p).resolves.toEqual(r);
    vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS); // the settled call's timer is gone
  });

  it('holds a failed or rejected stop-data refresh until a refresh lands', () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const seen: unknown[] = [];
    c.onRefreshProblem = () => seen.push(c.refreshProblem?.kind ?? null);
    w.reply({ event: 'refresh-failed', reason: 'TypeError: cut off' });
    expect(c.refreshProblem).toMatchObject({ kind: 'failed' });
    w.reply({ event: 'refresh-failed', reason: 'TypeError: cut off' }); // a retry failing the same way is no change
    w.reply({ event: 'refresh-rejected', reason: 'too small' });
    expect(c.refreshProblem).toMatchObject({ kind: 'rejected' });
    w.reply({ event: 'index', index: {} as StaticIndex, source: 'network' });
    expect(c.refreshProblem).toBeNull();
    w.reply({ event: 'index', index: {} as StaticIndex, source: 'network' });
    expect(seen).toEqual(['failed', 'rejected', null]);
  });

  it('carries the gate retry hint on a worker error reply', async () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const p = c.arrivals(['tpe:L1']);
    w.reply({ id: w.posted[0].id, error: 'BackoffError: ETA feed backing off for 20 s', retryAfterMs: 20_000 });
    await expect(p).rejects.toMatchObject({ retryAfterMs: 20_000 });
  });

  it('rejects an arrivals call the worker never answers after ARRIVALS_TIMEOUT_MS, and ignores the late reply', async () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const p = c.arrivals(['tpe:L1']);
    const caught = p.catch(e => e);
    vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS - 1);
    await flush();
    let settled = false;
    void p.then(
      () => (settled = true),
      () => (settled = true),
    );
    await flush();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await caught).toBeInstanceOf(DataWorkerTimeoutError);
    w.reply({ id: w.posted[0].id, ok: result() }); // late: no pending entry, nothing happens
    // the next call still works
    const next = c.arrivals(['tpe:L1']);
    w.reply({ id: w.posted[1].id, ok: result() });
    await expect(next).resolves.toBeTruthy();
  });

  it('a worker script error rejects every pending call, and later calls time out instead of hanging', async () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const a = c.arrivals(['x']).catch(e => e),
      b = c.arrivals(['y']).catch(e => e);
    w.onerror?.({ message: 'boom', filename: 'worker.ts', lineno: 1, colno: 1 });
    expect(String(await a)).toContain('Data worker failed: boom');
    expect(String(await b)).toContain('Data worker failed');
    const later = c.arrivals(['z']).catch(e => e); // the dead worker never answers
    vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS);
    expect(await later).toBeInstanceOf(DataWorkerTimeoutError);
  });

  it('a poller over a dead worker leaves "loading" and retries instead of hanging forever', async () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    const states: string[] = [];
    const p = new Poller(
      () => c.arrivals(['tpe:L1']),
      () => states.push('result'),
      () => states.push('error'),
      s => states.push(s.phase),
    );
    p.start();
    expect(p.busy).toBe(true);
    vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS);
    await flush();
    expect(p.busy).toBe(false);
    expect(states).toEqual(['loading', 'error', 'error']);
    await vi.advanceTimersByTimeAsync(20_000); // first backoff, then it asks again
    expect(w.posted.filter(m => m.op === 'arrivals')).toHaveLength(2);
    p.stop();
  });

  it('connectionRestored posts a fire-and-forget message the worker uses to clear the ETA backoff', () => {
    const c = new DataClient(),
      w = FakeWorker.last;
    c.connectionRestored();
    expect(w.posted).toEqual([{ op: 'connection-restored' }]);
  });

  // cache-upgrade flake: the worker's refresh can finish before boot sets onIndex (boot also waits for the map).
  it('hands a refreshed index that arrived before onIndex was set to the handler, after the setter returns', async () => {
    const c = new DataClient(),
      w = FakeWorker.last,
      idx = (builtAt: number) => ({ builtAt }) as unknown as StaticIndex;
    w.reply({ event: 'index', index: idx(1), source: 'refresh', sentAt: Date.now() });
    w.reply({ event: 'index', index: idx(2), source: 'refresh', sentAt: Date.now() }); // supersedes the first
    const got: [number, string][] = [];
    c.onIndex = (i, source) => got.push([i.builtAt, source]);
    expect(got).toEqual([]); // not inside the assignment: the code that set the handler finishes first
    await flush();
    expect(got).toEqual([[2, 'refresh']]);
    w.reply({ event: 'index', index: idx(3), source: 'refresh', sentAt: Date.now() }); // later ones go on a task of their own
    expect(got).toEqual([[2, 'refresh']]);
    vi.advanceTimersByTime(0);
    expect(got).toEqual([
      [2, 'refresh'],
      [3, 'refresh'],
    ]);
    await flush();
    expect(got).toHaveLength(2); // the held index is handed over once
  });

  it('keeps the newest index when another arrives while the held one waits for its microtask', async () => {
    const c = new DataClient(),
      w = FakeWorker.last,
      idx = (builtAt: number) => ({ builtAt }) as unknown as StaticIndex;
    w.reply({ event: 'index', index: idx(1), source: 'refresh' });
    const got: number[] = [];
    c.onIndex = i => got.push(i.builtAt);
    w.reply({ event: 'index', index: idx(2), source: 'refresh' }); // before the hand-over: must not jump ahead of it, nor be lost
    await flush();
    expect(got).toEqual([2]);
  });

  // A dead worker is replaced, not waited out call by call.
  describe('restart', () => {
    beforeEach(() => vi.stubGlobal('location', { href: 'http://localhost/' })); // init resolves the seed URL against the page
    const idx = (builtAt: number) => ({ builtAt }) as unknown as StaticIndex;
    const booted = async () => {
      const c = new DataClient(),
        w = FakeWorker.last;
      const init = c.init(false);
      w.reply({ id: w.posted[0].id, ok: { index: idx(1), source: 'cache' } });
      await init;
      return { c, w };
    };

    it('says the worker is lost when a call goes unanswered (on a later task), not on an error event alone', async () => {
      const c = new DataClient(),
        w = FakeWorker.last;
      const lost: string[] = [];
      c.onWorkerLost = r => lost.push(r);
      w.onerror?.({ message: 'boom', filename: 'worker.ts', lineno: 1, colno: 1 }); // a worker can throw and live on
      const late = c.arrivals(['x']).catch(e => e);
      vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS);
      expect(await late).toBeInstanceOf(DataWorkerTimeoutError);
      expect(lost).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(lost).toEqual(['arrivals timed out']);
    });

    it('a fresh worker that never answers its init is not waited on forever', async () => {
      const { c } = await booted();
      const lost: string[] = [];
      c.onWorkerLost = r => lost.push(r);
      const reinit = c.restart('arrivals timed out').catch(e => e);
      const next = c.arrivals(['tpe:L2']).catch(e => e);
      vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS);
      expect(await reinit).toBeInstanceOf(DataWorkerTimeoutError);
      await flush();
      vi.advanceTimersByTime(1);
      expect(lost).toEqual(['init timed out']); // the app may restart again
      vi.advanceTimersByTime(ARRIVALS_TIMEOUT_MS); // the waiting call was posted after the failed init, and times out on its own
      expect(await next).toBeInstanceOf(DataWorkerTimeoutError);
    });

    it('rejects the waiting calls at once, terminates the old worker and sends the last init to a new one', async () => {
      const { c, w } = await booted();
      const waiting = c.arrivals(['tpe:L1']).catch(e => e);
      const reinit = c.restart('arrivals timed out');
      expect(await waiting).toBeInstanceOf(DataWorkerRestartedError);
      expect(w.terminated).toBe(true);
      const fresh = FakeWorker.last;
      expect(fresh).not.toBe(w);
      expect(fresh.posted[0]).toMatchObject({ op: 'init', fixture: false });
      // a call made while the new worker loads waits for it, so it never reaches a core without an index
      const next = c.arrivals(['tpe:L2']);
      await flush();
      expect(fresh.posted.filter(m => m.op === 'arrivals')).toHaveLength(0);
      fresh.reply({ id: fresh.posted[0].id, ok: { index: idx(2), source: 'cache' } });
      await expect(reinit).resolves.toEqual({ index: idx(2), source: 'cache' });
      await flush();
      const asked = fresh.posted.find(m => m.op === 'arrivals');
      expect(asked).toMatchObject({ locationIds: ['tpe:L2'] });
      fresh.reply({ id: asked.id, ok: result() });
      await expect(next).resolves.toBeTruthy();
      // the old worker's late messages are ignored
      w.reply({ event: 'index', index: idx(9), source: 'refresh' });
      expect(c.refreshProblem).toBeNull();
    });

    it('a restart before any init answered starts a new worker and repeats nothing', async () => {
      const c = new DataClient(),
        w = FakeWorker.last;
      const init = c.init(false).catch(e => e);
      await expect(c.restart('error')).resolves.toBeNull();
      expect(await init).toBeInstanceOf(DataWorkerRestartedError);
      expect(FakeWorker.last).not.toBe(w);
      expect(FakeWorker.last.posted).toEqual([]);
    });

    it('cannot restart a worker given as a bare port', () => {
      const c = new DataClient(new FakeWorker());
      expect(() => c.restart('x')).toThrow(/cannot be restarted/);
    });
  });

  it('runs on the ports it is given: the call timeout and the worker-lost report on its scheduler, the seed URL, the problem date', async () => {
    const clock = new VirtualClock(Date.UTC(2026, 10, 20));
    const lost: string[] = [];
    const w = new FakeWorker();
    const c = new DataClient(w, { clock, scheduler: clock, seedUrl: () => 'http://kernel.test/seed-static.json.gz' });
    c.onWorkerLost = reason => void lost.push(reason);
    void c.init(true);
    expect(w.posted[0]).toMatchObject({ op: 'init', fixture: true, seedUrl: 'http://kernel.test/seed-static.json.gz' });
    const p = c.arrivals(['tpe:L1']);
    vi.advanceTimersByTime(2 * ARRIVALS_TIMEOUT_MS); // the device's timers are not the client's
    await flush();
    clock.advance(ARRIVALS_TIMEOUT_MS);
    await expect(p).rejects.toBeInstanceOf(DataWorkerTimeoutError);
    expect(lost).toEqual(['arrivals timed out']); // reported on a later timer, after the rejection
    w.reply({ event: 'refresh-failed', reason: 'x' });
    expect(c.refreshProblem).toEqual({ kind: 'failed', at: Date.UTC(2026, 10, 20) + ARRIVALS_TIMEOUT_MS });
  });

  describe('an index in parts (data/index-transfer.ts)', () => {
    it('answers init with the index and its places built from the parts before the reply', async () => {
      const c = new DataClient(undefined, { seedUrl: () => 'http://x/seed-static.json.gz' }),
        w = FakeWorker.last;
      const p = c.init(false);
      const { id } = w.posted[0];
      const index = sampleIndex();
      for (const m of posted(index, head => ({ id, ok: { source: 'seed', packs: [], head } }))) w.reply(m);
      const r = await p;
      expect(r.index).toEqual(index);
      expect(r.source).toBe('seed');
      expect(r.places).toEqual(groupPlaces(Object.values(index.locations)));
      for (const place of r.places!) for (const l of place.locations) expect(l).toBe(r.index.locations[l.id]);
    });

    it('hands a refreshed index to onIndex whole, and drops one whose parts did not all arrive', () => {
      const c = new DataClient(),
        w = FakeWorker.last;
      const got: [number, number | undefined][] = [];
      c.onIndex = (i, _s, _p, places) => got.push([i.builtAt, places?.length]);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const broken = posted({ ...sampleIndex(), builtAt: 5 }, head => ({ event: 'index', source: 'refresh', packs: [], head }));
      for (const m of broken.slice(1)) w.reply(m); // the first part lost
      expect(got).toEqual([]);
      expect(error).toHaveBeenCalled();
      for (const m of posted({ ...sampleIndex(), builtAt: 6 }, head => ({ event: 'index', source: 'refresh', packs: [], head })))
        w.reply(m);
      expect(w.posted.filter(m => m.op === 'index-ack')).toHaveLength(broken.length * 2 - 1); // each one read is acked
      vi.advanceTimersByTime(0);
      expect(got).toEqual([[6, groupPlaces(Object.values(sampleIndex().locations)).length]]);
      error.mockRestore();
    });

    it('fails an init whose parts did not all arrive', async () => {
      const c = new DataClient(undefined, { seedUrl: () => 'http://x/seed-static.json.gz' }),
        w = FakeWorker.last;
      const p = c.init(false);
      const { id } = w.posted[0];
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (const m of posted(sampleIndex(), head => ({ id, ok: { source: 'seed', head } })).slice(1)) w.reply(m);
      await expect(p).rejects.toThrow(/parts/);
      error.mockRestore();
    });
  });
});

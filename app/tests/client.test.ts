// DataClient ↔ worker failures (#35 D6): a lost reply must end in an error the poller can retry from, never an endless "loading".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARRIVALS_TIMEOUT_MS, DataClient, DataWorkerTimeoutError } from '../src/data/client';
import { Poller } from '../src/data/poller';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';

class FakeWorker {
  static last: FakeWorker;
  posted: any[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: Partial<ErrorEvent>) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(m: unknown) {
    this.posted.push(m);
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

  it('holds a failed or rejected stop-data refresh until a refresh lands (#453)', () => {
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

  // issue9-upgrade flake (#408): the worker's refresh can finish before boot sets onIndex (boot also waits for the map).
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
    w.reply({ event: 'index', index: idx(3), source: 'refresh', sentAt: Date.now() }); // later ones go straight through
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
});

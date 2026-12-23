import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EtaGate, BackoffError, REUSE_MS } from '../src/data/eta-gate';
import { Poller, PRESS_MS, type PollErrorMeta } from '../src/data/poller';
import type { ArrivalsResult } from '../src/core/types';

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
let vis: (() => void) | null = null,
  doc: { hidden: boolean };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000_000);
  vis = null;
  doc = {
    hidden: false,
    addEventListener: (t: string, cb: () => void) => {
      if (t === 'visibilitychange') vis = cb;
    },
    removeEventListener: () => {
      vis = null;
    },
  } as any;
  (globalThis as any).document = doc;
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as any).document;
});

/** A fake network: every download is a deferred the test settles by hand. */
function network() {
  const calls: ReturnType<typeof deferred<{ clock: number }>>[] = [];
  const download = () => {
    const d = deferred<{ clock: number }>();
    calls.push(d);
    return d.promise;
  };
  return { calls, download };
}
const arrivals = (feed: { clock: number }, fetchedAt: number): ArrivalsResult => ({
  provider: 'p',
  simulated: false,
  arrivals: [],
  sourceUpdatedAt: feed.clock,
  fetchedAt,
});
const viaGate = (gate: EtaGate<{ clock: number }>) => () => gate.get().then(g => arrivals(g.feed, g.fetchedAt));

describe('EtaGate: one shared feed request across all pollers', () => {
  it('coalesces concurrent callers (rapid navigation) onto one download, including late arrivals during a slow response', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const a = gate.get();
    vi.advanceTimersByTime(8_000);
    const b = gate.get();
    vi.advanceTimersByTime(8_000);
    const c = gate.get();
    expect(net.calls).toHaveLength(1);
    expect(gate.started).toBe(1);
    net.calls[0]!.resolve({ clock: 1 });
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(ra.feed).toBe(rb.feed);
    expect(rb.feed).toBe(rc.feed);
  });
  it('absorbs repeated refresh taps inside the reuse window and keeps the original fetch time', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const first = gate.get();
    net.calls[0]!.resolve({ clock: 1 });
    const r1 = await first;
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(500);
      const r = await gate.get();
      expect(r.fromReuse).toBe(true);
      expect(r.fetchedAt).toBe(r1.fetchedAt);
    }
    expect(net.calls).toHaveLength(1);
    vi.advanceTimersByTime(REUSE_MS);
    void gate.get();
    expect(net.calls).toHaveLength(2); // normal >=20 s polling always reaches the network
  });
  it('shares one backoff: a failure blocks every later caller without any network request, until the deadline', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const p = gate.get();
    net.calls[0]!.reject(new Error('HTTP 503'));
    await expect(p).rejects.toThrow('503');
    expect(gate.retryAt).toBe(Date.now() + 20_000);
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1_000);
      await expect(gate.get()).rejects.toBeInstanceOf(BackoffError);
    }
    expect(net.calls).toHaveLength(1);
    vi.advanceTimersByTime(20_000);
    gate.get().catch(() => {});
    expect(net.calls).toHaveLength(2); // deadline passed
    net.calls[1]!.reject(new Error('HTTP 503'));
    await flush();
    expect(gate.failures).toBe(2);
    expect(gate.retryAt).toBe(Date.now() + 40_000); // grows, capped at 5 min
  });
  it('does not retry before a Retry-After longer than the local five minute cap', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const first = gate.get();
    net.calls[0]!.reject(Object.assign(new Error('429'), { retryAfterMs: 600_000 }));
    await first.catch(() => {});
    vi.advanceTimersByTime(300_001);
    await expect(gate.get()).rejects.toBeInstanceOf(BackoffError);
    expect(net.calls).toHaveLength(1);
    vi.advanceTimersByTime(300_000);
    void gate.get();
    expect(net.calls).toHaveLength(2);
  });
  it('honours a transport retry hint and resets everything on success; a failure never serves stale bytes after the window', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const p = gate.get();
    net.calls[0]!.reject(Object.assign(new Error('429'), { retryAfterMs: 120_000 }));
    await p.catch(() => {});
    expect(gate.retryAt).toBe(Date.now() + 120_000);
    vi.advanceTimersByTime(120_000);
    const ok = gate.get();
    net.calls[1]!.resolve({ clock: 5 });
    await ok;
    expect(gate.failures).toBe(0);
    expect(gate.retryAt).toBeNull();
    vi.advanceTimersByTime(REUSE_MS + 1);
    const bad = gate.get();
    net.calls[2]!.reject(new Error('offline'));
    await expect(bad).rejects.toThrow('offline');
  });
});

describe('lifecycle simulation: real pollers over the shared gate', () => {
  it('rapid stop-to-stop navigation with a slow response makes one request, and old pollers never touch the new screen', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const seen: string[] = [];
    let current: Poller | null = null;
    for (let i = 1; i <= 5; i++) {
      // user taps five stops within a second
      current?.stop();
      current = new Poller(
        viaGate(gate),
        () => seen.push(`stop${i}`),
        () => seen.push(`err${i}`),
      );
      current.start();
      vi.advanceTimersByTime(200);
    }
    expect(net.calls).toHaveLength(1);
    net.calls[0]!.resolve({ clock: Date.now() });
    await flush();
    expect(seen).toEqual(['stop5']); // only the live screen is painted
    current!.stop();
  });
  it('A → B → A: the first A lifecycle reply never reaches the reopened A, and the reopened A gets its own result', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const seen: string[] = [];
    const open = (name: string) => {
      const p = new Poller(
        viaGate(gate),
        r => seen.push(`${name}@${r.sourceUpdatedAt}`),
        () => seen.push(`${name}:err`),
      );
      p.start();
      return p;
    };
    const a1 = open('A1');
    a1.stop();
    const b = open('B');
    b.stop();
    const a2 = open('A2');
    expect(net.calls).toHaveLength(1); // all three share the one slow download
    net.calls[0]!.resolve({ clock: 1 });
    await flush();
    expect(seen).toEqual(['A2@1']);
    a2.stop();
  });
  it('a failing feed is not re-hit by navigation, and every screen is told the shared retry time', async () => {
    const net = network(),
      gate = new EtaGate(net.download),
      metas: PollErrorMeta[] = [];
    const first = new Poller(
      viaGate(gate),
      () => {},
      (_e, m) => metas.push(m),
    );
    first.start();
    net.calls[0]!.reject(new Error('HTTP 503'));
    await flush();
    first.stop();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(1_000);
      const p = new Poller(
        viaGate(gate),
        () => {},
        (_e, m) => metas.push(m),
      );
      p.start();
      await flush();
      p.stop();
    }
    expect(net.calls).toHaveLength(1); // the original failure was the only request
    expect(metas).toHaveLength(6);
    for (const m of metas.slice(1)) expect(Math.round((m.retryAt - Date.now()) / 1000)).toBeGreaterThanOrEqual(14); // honours the gate's remaining backoff, not a reset 20 s
  });
  it('reports the shared deadline to a new poller when its download fails', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    for (let i = 0; i < 3; i++) {
      const p = gate.get();
      net.calls[i]!.reject(new Error('offline'));
      await p.catch(() => {});
      vi.advanceTimersByTime(gate.retryAt! - Date.now());
    }
    const metas: PollErrorMeta[] = [];
    const poller = new Poller(
      viaGate(gate),
      () => {},
      (_e, meta) => metas.push(meta),
    );
    poller.start();
    net.calls[3]!.reject(new Error('offline'));
    await flush();
    expect(metas).toHaveLength(1);
    expect(metas[0]!.retryAt).toBe(gate.retryAt);
    expect(metas[0]!.retryInMs).toBe(160_000);
    poller.stop();
  });
  it('the poller waits through a long shared Retry-After', async () => {
    const net = network(),
      gate = new EtaGate(net.download),
      metas: PollErrorMeta[] = [];
    const poller = new Poller(
      viaGate(gate),
      () => {},
      (_e, meta) => metas.push(meta),
    );
    poller.start();
    net.calls[0]!.reject(Object.assign(new Error('429'), { retryAfterMs: 600_000 }));
    await flush();
    expect(metas[0]!.retryInMs).toBe(600_000);
    vi.advanceTimersByTime(599_999);
    await flush();
    expect(net.calls).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await flush();
    expect(net.calls).toHaveLength(2);
    poller.stop();
  });
  it('retries do not burst: five minutes of a dead feed produces a handful of requests', async () => {
    const net = network(),
      gate = new EtaGate(() => {
        const d = deferred<{ clock: number }>();
        net.calls.push(d);
        d.reject(new Error('down'));
        return d.promise;
      });
    const p = new Poller(
      viaGate(gate),
      () => {},
      () => {},
    );
    p.start();
    for (let s = 0; s < 300; s++) {
      vi.advanceTimersByTime(1_000);
      await flush();
      if (s % 20 === 0) p.refresh();
    } // plus impatient manual taps
    expect(net.calls.length).toBeLessThanOrEqual(6);
    p.stop();
  });
  it('a route poller asks again in ~2 s after a result still waiting on an intercity direction, not after its 20 s floor', async () => {
    let calls = 0;
    // every answer says a Keelung download is still on its way (a slow or hanging one)
    const fetch = async (): Promise<ArrivalsResult> => {
      calls++;
      return { arrivals: [], sourceUpdatedAt: null, intercityPending: true } as unknown as ArrivalsResult;
    };
    const p = new Poller(
      fetch,
      () => {},
      () => {},
      undefined,
      20_000,
    );
    p.start();
    await flush();
    expect(calls).toBe(1);
    vi.advanceTimersByTime(2_600);
    await flush();
    expect(calls).toBe(2); // the quick follow-up that brings the live rows
    vi.advanceTimersByTime(17_000);
    await flush();
    expect(calls).toBe(2); // still pending: one quick follow-up only, then the route floor, so the city feed is not asked every 2 s
    vi.advanceTimersByTime(3_000);
    await flush();
    expect(calls).toBe(3); // at the floor, 20 s after the follow-up
    p.stop();
  });
  it('an unchanged feed clock is reported as unchanged and re-checked soon, without claiming fresh data', async () => {
    const net = network(),
      gate = new EtaGate(net.download),
      flags: boolean[] = [];
    const p = new Poller(
      viaGate(gate),
      (_r, m) => flags.push(m.unchanged),
      () => {},
    );
    p.start();
    const stamp = Date.now(); // a recent clock: unchanged reads as late, not stalled
    net.calls[0]!.resolve({ clock: stamp });
    await flush();
    vi.advanceTimersByTime(35_000); // the 30 s poll target plus jitter
    await flush();
    net.calls[1]!.resolve({ clock: stamp });
    await flush(); // new bytes, same source clock
    expect(flags).toEqual([false, true]);
    vi.advanceTimersByTime(21_000);
    await flush();
    expect(net.calls).toHaveLength(3); // unchanged → retry in ~15–20 s, not on the 30 s target
    p.stop();
  });
  it('background and resume: nothing is requested while hidden, one request on return, and the return does not stack on an in-flight one', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const p = new Poller(
      viaGate(gate),
      () => {},
      () => {},
    );
    p.start();
    net.calls[0]!.resolve({ clock: Date.now() });
    await flush();
    doc.hidden = true;
    vis?.();
    vi.advanceTimersByTime(10 * 60_000);
    await flush();
    expect(net.calls).toHaveLength(1);
    doc.hidden = false;
    vis?.();
    vis?.();
    await flush();
    expect(net.calls).toHaveLength(2);
    p.stop();
  });
  it('a slow response that outlives its screen is reused by the next screen instead of being re-requested', async () => {
    const net = network(),
      gate = new EtaGate(net.download),
      seen: string[] = [];
    const a = new Poller(
      viaGate(gate),
      () => seen.push('a'),
      () => {},
    );
    a.start();
    a.stop();
    const b = new Poller(
      viaGate(gate),
      () => seen.push('b'),
      () => {},
    );
    b.start();
    expect(net.calls).toHaveLength(1);
    net.calls[0]!.resolve({ clock: Date.now() });
    await flush();
    expect(seen).toEqual(['b']);
    b.stop();
  });
});

describe('a press on Retry or ↻', () => {
  it('asks at once during a long backoff; ten quick presses start one request, and the waits grow from the first step again', async () => {
    const net = network(),
      gate = new EtaGate(net.download),
      errors: PollErrorMeta[] = [];
    const poller = new Poller(
      viaGate(gate),
      () => {},
      (_e, m) => errors.push(m),
    );
    const press = () => poller.refresh(true, () => gate.clearBackoff());
    const failLast = async () => {
      net.calls.at(-1)!.reject(new TypeError('Failed to fetch'));
      await flush();
    };
    poller.start();
    await failLast();
    for (const wait of [20_000, 40_000, 80_000]) {
      expect(errors.at(-1)!.retryInMs).toBe(wait);
      await vi.advanceTimersByTimeAsync(wait);
      await failLast();
    }
    expect(net.calls).toHaveLength(4);
    expect(poller.refresh()).toBe('backoff'); // not a press: the wait stands
    expect(press()).toBe('started');
    expect(net.calls).toHaveLength(5);
    expect(press()).toBe('busy');
    await failLast();
    expect(errors.at(-1)!.retryInMs).toBe(20_000);
    for (let i = 0; i < 9; i++) expect(press()).toBe('backoff');
    expect(net.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(PRESS_MS);
    expect(press()).toBe('started');
    expect(net.calls).toHaveLength(6);
    net.calls.at(-1)!.resolve({ clock: 1 });
    await flush();
    expect(poller.retryAt).toBeNull();
    poller.stop();
  });
});

describe('reconnect fast path', () => {
  it('clearBackoff lets the next caller download at once and starts the count again, so a still-dead feed waits 20 s, 40 s and up', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    for (let i = 0; i < 3; i++) {
      const p = gate.get();
      net.calls[i]!.reject(new TypeError('Failed to fetch'));
      await p.catch(() => {});
      if (i < 2) vi.advanceTimersByTime(gate.retryAt! - Date.now());
    }
    expect(gate.failures).toBe(3);
    expect(gate.retryAt! - Date.now()).toBe(80_000);
    await expect(gate.get()).rejects.toBeInstanceOf(BackoffError);
    expect(net.calls).toHaveLength(3);
    gate.clearBackoff();
    expect(gate.retryAt).toBeNull();
    expect(gate.failures).toBe(0);
    const again = gate.get();
    expect(net.calls).toHaveLength(4);
    net.calls[3]!.reject(new TypeError('Failed to fetch'));
    await again.catch(() => {});
    expect(gate.retryAt! - Date.now()).toBe(20_000); // from the first step
    vi.advanceTimersByTime(20_000);
    const third = gate.get();
    net.calls[4]!.reject(new TypeError('Failed to fetch'));
    await third.catch(() => {});
    expect(gate.retryAt! - Date.now()).toBe(40_000);
  });
  it('clearBackoff keeps a wait the server asked for, and only that much of it', async () => {
    const net = network(),
      gate = new EtaGate(net.download);
    const fail = async (retryAfterMs?: number) => {
      const p = gate.get();
      net.calls.at(-1)!.reject(Object.assign(new Error('429'), { retryAfterMs }));
      await p.catch(() => {});
    };
    await fail(120_000);
    gate.clearBackoff();
    await expect(gate.get()).rejects.toMatchObject({ retryAfterMs: 120_000 });
    vi.advanceTimersByTime(120_000);
    await fail(5_000); // shorter than our own 20 s
    gate.clearBackoff();
    await expect(gate.get()).rejects.toMatchObject({ retryAfterMs: 5_000 });
    vi.advanceTimersByTime(5_000);
    await fail();
    gate.clearBackoff();
    void gate.get();
    expect(net.calls).toHaveLength(4);
  });
  it('a device clock set back after a failure: a healthy feed is still asked after clearBackoff', async () => {
    for (const hint of [undefined, 30_000]) {
      const net = network(),
        gate = new EtaGate(net.download);
      const bad = gate.get();
      net.calls[0]!.reject(Object.assign(new Error('down'), { retryAfterMs: hint }));
      await bad.catch(() => {});
      vi.advanceTimersByTime(30_000);
      const good = gate.get();
      net.calls[1]!.resolve({ clock: 1 });
      await good;
      vi.setSystemTime(Date.now() - 600_000);
      gate.clearBackoff();
      expect(gate.retryAt).toBeNull();
      void gate.get();
      expect(net.calls).toHaveLength(3);
    }
  });
  it('online while a request hangs: when that one fails, the waits still start from the first step', async () => {
    const net = network(),
      errors: PollErrorMeta[] = [];
    const poller = new Poller(
      () => net.download().then(f => arrivals(f, 0)),
      () => {},
      (_e, m) => errors.push(m),
    );
    poller.start();
    for (const wait of [20_000, 40_000, 80_000]) {
      net.calls.at(-1)!.reject(new TypeError('Failed to fetch'));
      await flush();
      expect(errors.at(-1)!.retryInMs).toBe(wait);
      await vi.advanceTimersByTimeAsync(wait);
    }
    expect(poller.retryNow()).toBe('busy');
    net.calls.at(-1)!.reject(new TypeError('Failed to fetch'));
    await flush();
    expect(errors.at(-1)!.retryInMs).toBe(20_000);
    poller.stop();
  });
  it('lifecycle: three offline failures, then online: exactly one request per city at once, and the screen updates', async () => {
    const tpe = network(),
      ntpc = network();
    const tGate = new EtaGate(tpe.download),
      nGate = new EtaGate(ntpc.download);
    const both = () => Promise.all([tGate.get(), nGate.get()]).then(([t]) => arrivals(t.feed, t.fetchedAt));
    const results: ArrivalsResult[] = [],
      errors: PollErrorMeta[] = [];
    const poller = new Poller(
      both,
      r => results.push(r),
      (_e, m) => errors.push(m),
    );
    poller.start();
    for (let i = 0; i < 3; i++) {
      tpe.calls.at(-1)!.reject(new TypeError('Failed to fetch'));
      ntpc.calls.at(-1)?.reject(new TypeError('Failed to fetch'));
      await flush();
      if (i < 2) await vi.advanceTimersByTimeAsync(Math.max(tGate.retryAt!, poller.retryAt!) - Date.now());
    }
    expect(errors).toHaveLength(3);
    const before = [tpe.calls.length, ntpc.calls.length];
    // 'online': bootstrap.ts clears the worker gates first, then asks the poller to retry now
    tGate.clearBackoff();
    nGate.clearBackoff();
    expect(poller.retryNow()).toBe('started');
    expect([tpe.calls.length, ntpc.calls.length]).toEqual([before[0]! + 1, before[1]! + 1]);
    expect(poller.retryNow()).toBe('busy'); // a second online event never doubles the request
    tpe.calls.at(-1)!.resolve({ clock: Date.now() });
    ntpc.calls.at(-1)!.resolve({ clock: Date.now() });
    await flush();
    expect(results).toHaveLength(1);
    expect(poller.failureCount).toBe(0);
    poller.stop();
  });
  it('online while the app is hidden: nothing is sent then, and coming back asks at once', async () => {
    const net = network(),
      poller = new Poller(
        () => net.download().then(f => arrivals(f, 0)),
        () => {},
        () => {},
      );
    poller.start();
    net.calls[0]!.reject(new TypeError('Failed to fetch'));
    await flush();
    expect(poller.retryAt).toBeGreaterThan(Date.now());
    doc.hidden = true;
    vis?.();
    expect(poller.retryNow()).toBe('inactive');
    expect(net.calls).toHaveLength(1);
    doc.hidden = false;
    vis?.();
    expect(net.calls).toHaveLength(2);
    poller.stop();
  });
});

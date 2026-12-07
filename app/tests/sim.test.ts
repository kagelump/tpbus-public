import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { VirtualClock, FRAME_MS, FakePresence, FakeHttp, MemoryKv, FixtureAssets, MemoryLog, flushMicrotasks } from '../src/sim';

describe('VirtualClock', () => {
  it('fires timers in due order with now() at each due time, ties in the order they were set', () => {
    const c = new VirtualClock(1000);
    const log: string[] = [];
    c.after(30, () => log.push(`b@${c.now()}`));
    c.after(10, () => log.push(`a@${c.now()}`));
    c.after(30, () => log.push(`c@${c.now()}`));
    c.advance(29);
    expect(log).toEqual(['a@1010']);
    expect(c.now()).toBe(1029);
    c.advance(1);
    expect(log).toEqual(['a@1010', 'b@1030', 'c@1030']);
  });

  it('fires a timer set while advancing when it falls due in the same advance, and cancels', () => {
    const c = new VirtualClock(0);
    const log: number[] = [];
    c.after(10, () => c.after(5, () => log.push(c.now())));
    const cancel = c.after(12, () => log.push(-1));
    cancel();
    cancel(); // twice is harmless
    c.advance(20);
    expect(log).toEqual([15]);
    expect(c.pending()).toBe(0);
    expect(c.now()).toBe(20);
  });

  it('runs frames on frame boundaries, reports the next due time, and refuses to go back', () => {
    const c = new VirtualClock(0);
    const frames: number[] = [];
    c.frame(t => frames.push(t));
    expect(c.nextAt()).toBeCloseTo(FRAME_MS);
    c.advance(100);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toBeCloseTo(FRAME_MS);
    expect(c.nextAt()).toBeNull();
    expect(() => c.runUntil(50)).toThrow(/cannot go back/);
  });

  it('runUntilAsync lets awaited work schedule its next timer between timers', async () => {
    const c = new VirtualClock(0);
    const ticks: number[] = [];
    const loop = async () => {
      await Promise.resolve(); // a fetch
      ticks.push(c.now());
      if (ticks.length < 3) c.after(100, loop);
    };
    c.after(0, loop);
    await c.advanceAsync(1000);
    expect(ticks).toEqual([0, 100, 200]);
  });
});

describe('FakePresence', () => {
  it('notifies on changes only, and unsubscribes', () => {
    const p = new FakePresence();
    const seen: string[] = [];
    const off = p.subscribe(e => seen.push(e));
    p.hide();
    p.hide();
    p.goOffline();
    p.show();
    p.goOnline();
    expect(seen).toEqual(['hidden', 'offline', 'visible', 'online']);
    expect([p.hidden(), p.online()]).toEqual([false, true]);
    off();
    expect(p.listeners()).toBe(0);
  });
});

describe('FakeHttp', () => {
  it('responds with a copy, receivedAt on the clock, records requests, and lets a newer route win', async () => {
    const c = new VirtualClock(5000);
    const body = { a: [1] };
    const h = new FakeHttp(c).respond('/feed', body).respond(/feed\.gz$/, { b: 2 });
    const r = await h.json<{ a: number[] }>('https://x/feed');
    expect(r).toEqual({ body: { a: [1] }, receivedAt: 5000 });
    expect(r.body).not.toBe(body);
    expect((await h.json('https://x/feed.gz')).body).toEqual({ b: 2 });
    expect(h.calls('/feed')).toHaveLength(2);
    await expect(h.json('https://x/other')).rejects.toThrow(/no route/);
  });

  it('fails, delays on the clock, hangs until aborted, and times out', async () => {
    const c = new VirtualClock(0);
    const h = new FakeHttp(c).fail('/down').respond('/slow', 1, { delayMs: 500 }).hang('/hang');
    await expect(h.json('/down')).rejects.toThrow('Failed to fetch');

    let slow: unknown = null;
    void h.json('/slow').then(r => (slow = r));
    await c.advanceAsync(499);
    expect(slow).toBeNull();
    await c.advanceAsync(1);
    expect(slow).toEqual({ body: 1, receivedAt: 500 });

    const ac = new AbortController();
    const hung = h.json('/hang', { signal: ac.signal });
    ac.abort();
    await expect(hung).rejects.toMatchObject({ name: 'AbortError' });

    const timed = h.json('/hang', { timeoutMs: 1000 });
    const settled = expect(timed).rejects.toMatchObject({ name: 'TimeoutError' });
    await c.advanceAsync(1000);
    await settled;
    expect(c.pending()).toBe(0);
  });
});

describe('MemoryKv', () => {
  it('stores copies, deletes, and has a sync face', async () => {
    const kv = new MemoryKv();
    const v = { n: 1 };
    await kv.put('k', v);
    v.n = 2;
    expect(await kv.get('k')).toEqual({ n: 1 });
    await kv.delete('k');
    expect(await kv.get('k')).toBeUndefined();
    kv.sync.setItem('s', 'x');
    expect(kv.sync.getItem('s')).toBe('x');
    kv.sync.removeItem('s');
    expect(kv.sync.getItem('s')).toBeNull();
  });
});

describe('FixtureAssets', () => {
  it('serves a table or a reader, null when missing or unreadable', async () => {
    const t = new FixtureAssets({ '/geo/a.json': { x: 1 } });
    expect(await t.json('/geo/a.json')).toEqual({ x: 1 });
    expect(await t.json('/geo/missing.json')).toBeNull();
    const disk = new FixtureAssets(async p => JSON.parse(await readFile(new URL(`../public${p}`, import.meta.url), 'utf8')));
    expect(await disk.json('/geo/does-not-exist.json')).toBeNull();
    expect(disk.requests).toEqual(['/geo/does-not-exist.json']);
  });
});

describe('MemoryLog', () => {
  it('records lines with the time since a mark on its clock', async () => {
    const c = new VirtualClock(0);
    const log = new MemoryLog(c);
    const t0 = log.mark();
    c.advance(25);
    log.line('fetch x', t0, { kb: 3 });
    log.line('plain');
    expect(log.lines).toEqual([{ label: 'fetch x', ms: 25, extra: { kb: 3 } }, { label: 'plain' }]);
    await flushMicrotasks();
  });
});

describe('sim edge cases', () => {
  it('VirtualClock clamps delays as the live scheduler does: Infinity waits 2^31-1 ms, NaN and negative fire at once', () => {
    const c = new VirtualClock(0);
    const log: string[] = [];
    c.after(Infinity, () => log.push('inf'));
    c.after(NaN, () => log.push('nan'));
    c.after(-5, () => log.push('neg'));
    c.advance(1);
    expect(log).toEqual(['nan', 'neg']);
    expect(c.nextAt()).toBe(2_147_483_647);
  });

  it('VirtualClock refuses to advance from inside a timer, and stays usable after', () => {
    const c = new VirtualClock(0);
    let err: unknown = null;
    c.after(10, () => {
      try {
        c.advance(100);
      } catch (e) {
        err = e;
      }
    });
    c.advance(50);
    expect(String(err)).toMatch(/inside a timer/);
    expect(c.now()).toBe(50);
    c.advance(10);
    expect(c.now()).toBe(60);
  });

  it('FakeHttp times out a hung request at the live default, and leaves no timer or listener behind on success', async () => {
    const c = new VirtualClock(0);
    const h = new FakeHttp(c).hang('/hang').respond('/ok', 1);
    const hung = expect(h.json('/hang')).rejects.toMatchObject({ name: 'TimeoutError' });
    await c.advanceAsync(19_999);
    expect(c.pending()).toBe(1);
    await c.advanceAsync(1);
    await hung;
    const ac = new AbortController();
    let removed = 0;
    const remove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = ((...a: Parameters<AbortSignal['removeEventListener']>) => {
      removed++;
      remove(...a);
    }) as AbortSignal['removeEventListener'];
    await h.json('/ok', { signal: ac.signal, timeoutMs: 1000 });
    expect(c.pending()).toBe(0);
    expect(removed).toBe(1);
  });
});

describe('VirtualClock.setTime', () => {
  it('moves now() without firing anything; timers keep their due times', () => {
    const c = new VirtualClock(0);
    const log: number[] = [];
    c.after(100, () => log.push(c.now()));
    c.setTime(150);
    expect(log).toEqual([]);
    expect(c.nextAt()).toBe(100);
    c.advance(1);
    expect(log).toEqual([150]); // overdue: fires on the next advance at the current time, never back at 100
    c.setTime(50); // a clock stepped back
    expect(c.now()).toBe(50);
  });
});

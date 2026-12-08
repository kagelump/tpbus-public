// Transport failure modes of the ETA/static fetch (#35 scenario matrix 3a): every one must reject (so the gate backs off and the
// UI keeps its last rows with an error), never resolve with something that looks like a successful update, and never hang.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { anySignal, fetchJsonGz, fetchJsonGzTimed } from '../src/data/gunzip';
import { withoutAbortSignalTimeout } from './support/no-abort-timeout';

const body = (bytes: Uint8Array<ArrayBuffer> | string, status = 200) => new Response(bytes, { status });
function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const f = vi.fn(impl);
  vi.stubGlobal('fetch', f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

const feed = { EssentialInfo: { UpdateTime: '2026-11-30 09:00:00' }, BusInfo: [{ RouteID: 1, StopID: 2, EstimateTime: '60' }] };

describe('fetchJsonGzTimed', () => {
  it('inflates gzip bytes served without Content-Encoding, and accepts plain JSON with a BOM', async () => {
    stubFetch(async () => body(new Uint8Array(gzipSync(JSON.stringify(feed)))));
    expect(await fetchJsonGz('https://x/GetEstimateTime.gz')).toEqual(feed);
    stubFetch(async () => body('﻿' + JSON.stringify(feed)));
    const { json, receivedAt } = await fetchJsonGzTimed('https://x/GetEstimateTime.gz');
    expect(json).toEqual(feed);
    expect(receivedAt).toBeGreaterThan(0);
  });

  it.each([429, 500, 503])('rejects HTTP %i without a retry hint (the gate applies its own backoff)', async status => {
    stubFetch(async () => body('busy', status));
    const e = await fetchJsonGz('https://x/a.gz').catch(e => e);
    expect(e).toBeInstanceOf(Error);
    expect(String(e)).toContain(`HTTP ${status}`);
    expect((e as { retryAfterMs?: number }).retryAfterMs).toBeUndefined();
  });

  it('rejects a captive-portal HTML page served with 200', async () => {
    stubFetch(async () => body('<!doctype html><html><body>Sign in to Wi-Fi</body></html>'));
    await expect(fetchJsonGz('https://x/a.gz')).rejects.toThrow();
  });

  it('rejects corrupt and truncated gzip', async () => {
    const gz = new Uint8Array(gzipSync(JSON.stringify(feed)));
    const corrupt = gz.slice();
    corrupt.fill(0x41, 10, 30);
    stubFetch(async () => body(corrupt));
    await expect(fetchJsonGz('https://x/a.gz')).rejects.toThrow();
    stubFetch(async () => body(gz.slice(0, Math.floor(gz.length / 2))));
    await expect(fetchJsonGz('https://x/a.gz')).rejects.toThrow();
  });

  it('rejects malformed JSON', async () => {
    stubFetch(async () => body('{"EssentialInfo": {"UpdateTime": '));
    await expect(fetchJsonGz('https://x/a.gz')).rejects.toThrow(SyntaxError);
  });

  it('rejects a connection error (DNS, refused, TLS) as it comes', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchJsonGz('https://x/a.gz')).rejects.toThrow('Failed to fetch');
  });

  it('aborts a request whose headers never arrive', async () => {
    stubFetch(
      (_url, init) => new Promise((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason), { once: true })),
    );
    const t = Date.now();
    await expect(fetchJsonGz('https://x/a.gz', undefined, 50)).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(5_000);
  });

  it('aborts a stalled body (headers, then nothing)', async () => {
    stubFetch(async (_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array([0x1f, 0x8b]));
          init!.signal!.addEventListener('abort', () => c.error(init!.signal!.reason), { once: true });
        },
      });
      return new Response(stream, { status: 200 });
    });
    await expect(fetchJsonGz('https://x/a.gz', undefined, 50)).rejects.toThrow();
  });

  it('passes the caller signal through, and works where AbortSignal.any is missing (iOS 16.4–17.3, D1)', async () => {
    const original = (AbortSignal as { any?: unknown }).any;
    delete (AbortSignal as { any?: unknown }).any;
    try {
      const seen: AbortSignal[] = [];
      stubFetch((_url, init) => {
        seen.push(init!.signal!);
        return new Promise((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason), { once: true }));
      });
      const caller = new AbortController();
      const p = fetchJsonGz('https://x/GetRoute.gz', caller.signal, 60_000);
      await Promise.resolve();
      caller.abort(new Error('refresh timed out'));
      await expect(p).rejects.toThrow('refresh timed out');
      expect(seen[0]!.aborted).toBe(true);
      // and the transport timeout still applies when the caller signal never fires
      await expect(fetchJsonGz('https://x/GetRoute.gz', new AbortController().signal, 50)).rejects.toThrow();
    } finally {
      (AbortSignal as { any?: unknown }).any = original;
    }
  });
});

describe('anySignal', () => {
  it('aborts when either input aborts, with that input reason, using the fallback', () => {
    const original = (AbortSignal as { any?: unknown }).any;
    delete (AbortSignal as { any?: unknown }).any;
    try {
      const a = new AbortController(),
        b = new AbortController();
      const { signal: s } = anySignal([a.signal, b.signal]);
      expect(s.aborted).toBe(false);
      b.abort('second');
      expect(s.aborted).toBe(true);
      expect(s.reason).toBe('second');
      a.abort('first'); // a later abort changes nothing
      expect(s.reason).toBe('second');
      const pre = new AbortController();
      pre.abort('already');
      expect(anySignal([new AbortController().signal, pre.signal]).signal.reason).toBe('already');
    } finally {
      (AbortSignal as { any?: unknown }).any = original;
    }
  });

  it('uses the native AbortSignal.any when present', () => {
    const a = new AbortController();
    const { signal: s } = anySignal([a.signal]);
    a.abort('x');
    expect(s.aborted).toBe(true);
  });

  it('the fallback removes its listeners on dispose, and fetchJsonGz disposes once the download settles', async () => {
    const original = (AbortSignal as { any?: unknown }).any;
    delete (AbortSignal as { any?: unknown }).any;
    try {
      const caller = new AbortController();
      const { signal, dispose } = anySignal([caller.signal]);
      dispose();
      caller.abort('late');
      expect(signal.aborted).toBe(false); // disposed: no longer linked
      for (const respond of [() => body(JSON.stringify(feed)), () => body('busy', 503)]) {
        const owner = new AbortController();
        const on = vi.spyOn(owner.signal, 'addEventListener'),
          off = vi.spyOn(owner.signal, 'removeEventListener');
        stubFetch(async () => respond());
        await fetchJsonGz('https://x/a.gz', owner.signal).catch(() => {});
        expect(on).toHaveBeenCalledTimes(1);
        expect(off).toHaveBeenCalledWith('abort', on.mock.calls[0]![1]); // success or failure: nothing left on the caller signal
      }
    } finally {
      (AbortSignal as { any?: unknown }).any = original;
    }
  });
});

describe('a WebView without AbortSignal.timeout', () => {
  withoutAbortSignalTimeout();
  it('fetches as usual, and a stalled download still rejects once its time is up', async () => {
    stubFetch(async () => body(JSON.stringify(feed)));
    expect(await fetchJsonGz('https://x/a.gz')).toEqual(feed);
    stubFetch(
      (_url, init) => new Promise((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason), { once: true })),
    );
    await expect(fetchJsonGz('https://x/a.gz', undefined, 30)).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});

// platform/timeout-signal: the one timeout every network fetch uses, with its fallback for WebViews without AbortSignal.timeout.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeoutSignal } from '../src/platform/timeout-signal';
import { liveGeoFetch } from '../src/platform/assets';
import { withoutAbortSignalTimeout } from './support/no-abort-timeout';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('timeoutSignal', () => {
  it('uses AbortSignal.timeout where there is one', () => {
    const native = AbortSignal.timeout(1),
      spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(native);
    expect(timeoutSignal(8000)).toBe(native);
    expect(spy).toHaveBeenCalledWith(8000);
  });

  describe('a WebView without AbortSignal.timeout', () => {
    withoutAbortSignalTimeout();
    it('still gives a signal, which aborts with a TimeoutError once its time is up', () => {
      vi.useFakeTimers();
      const s = timeoutSignal(20_000);
      vi.advanceTimersByTime(19_999);
      expect(s.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(s.aborted).toBe(true);
      expect((s.reason as DOMException).name).toBe('TimeoutError');
    });
  });
});

describe('liveGeoFetch (the geo bundles live fetch)', () => {
  withoutAbortSignalTimeout();
  afterEach(() => vi.unstubAllGlobals());
  it('fetches the file with a signal on a WebView without AbortSignal.timeout', async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', f);
    expect((await liveGeoFetch('/geo/crossings.json', { timeoutMs: 15_000 })).ok).toBe(true);
    expect(f.mock.calls[0]?.[0]).toMatch(/\/geo\/crossings\.json$/);
    expect(f.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

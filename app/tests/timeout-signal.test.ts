// platform/timeout-signal: the one timeout every network fetch uses, with its fallback for WebViews without AbortSignal.timeout.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeoutSignal } from '../src/platform/timeout-signal';
import { withoutAbortSignalTimeout } from './support/no-abort-timeout';

afterEach(() => vi.useRealTimers());

describe('timeoutSignal', () => {
  it('uses AbortSignal.timeout where there is one', () => {
    const native = AbortSignal.timeout(1),
      spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(native);
    expect(timeoutSignal(8000)).toBe(native);
    expect(spy).toHaveBeenCalledWith(8000);
    spy.mockRestore();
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

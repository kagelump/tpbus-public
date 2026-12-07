import { describe, it, expect, vi, afterEach } from 'vitest';
import { liveClock, liveScheduler, livePresence, liveSyncKv } from '../src/platform';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('live ports', () => {
  it('read Date and the timers at call time, so fake timers installed later apply', () => {
    vi.useFakeTimers({ now: 1_000 });
    expect(liveClock.now()).toBe(1_000);
    const fn = vi.fn();
    const cancel = liveScheduler.after(50, fn);
    vi.advanceTimersByTime(49);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledOnce();
    liveScheduler.after(10, fn)();
    vi.advanceTimersByTime(20);
    expect(fn).toHaveBeenCalledOnce();
    cancel();
  });

  it('clamp a delay past 2^31-1 ms instead of firing at once', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    liveScheduler.after(Number.MAX_SAFE_INTEGER, fn);
    vi.advanceTimersByTime(60_000);
    expect(fn).not.toHaveBeenCalled();
  });

  it('approximate a frame without requestAnimationFrame', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    liveScheduler.frame(fn);
    vi.advanceTimersByTime(16);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('presence: visible and online without a document or navigator.onLine; follows them when present', () => {
    expect(livePresence.hidden()).toBe(false);
    expect(typeof livePresence.online()).toBe('boolean');
    const doc = new EventTarget() as EventTarget & { hidden: boolean };
    doc.hidden = true;
    vi.stubGlobal('document', doc);
    expect(livePresence.hidden()).toBe(true);
    const seen: string[] = [];
    const off = livePresence.subscribe(e => seen.push(e));
    doc.dispatchEvent(new Event('visibilitychange'));
    off();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(seen).toEqual(['hidden']);
  });

  it('sync kv fails soft without storage or when it throws', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(liveSyncKv.getItem('k')).toBeNull();
    liveSyncKv.setItem('k', 'v');
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    });
    expect(liveSyncKv.getItem('k')).toBeNull();
    expect(() => liveSyncKv.setItem('k', 'v')).not.toThrow();
    expect(() => liveSyncKv.removeItem('k')).not.toThrow();
  });
});

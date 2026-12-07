import { afterEach, describe, expect, it, vi } from 'vitest';
import { displayRefreshTarget, refreshStatusText, startDisplayRefresh, type DisplayRefreshInput } from '../src/core/refresh';

const t0 = Date.UTC(2026, 10, 15, 2, 58, 25);
const stopOnly: DisplayRefreshInput = {
  screen: 'stop',
  stopOpen: true,
  stopResult: false,
  stopRefresh: null,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('visible display refresh', () => {
  it('counts down the first-load stop retry even though no result exists', () => {
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    const state: DisplayRefreshInput = {
      ...stopOnly,
      stopRefresh: { phase: 'backoff', retryAt: t0 + 20_000 },
    };
    const paints: string[] = [];
    const stop = startDisplayRefresh(() => state, {
      stop: () => paints.push(refreshStatusText(state.stopRefresh, Date.now(), null) ?? ''),
    });

    expect(refreshStatusText(state.stopRefresh, Date.now(), null)).toBe('更新暫停，約 20 秒後自動重試');
    vi.advanceTimersByTime(10_000);
    expect(paints).toEqual(['更新暫停，約 10 秒後自動重試']);
    vi.advanceTimersByTime(10_000);
    expect(paints[1]).toBe('更新暫停，將自動重試');
    stop();
  });

  it('keeps prior rows aging and skips invisible or nothing-aging surfaces', () => {
    expect(displayRefreshTarget({ ...stopOnly, stopResult: true })).toBe('stop');
    expect(displayRefreshTarget({ ...stopOnly, screen: 'map' })).toBeNull();
    expect(displayRefreshTarget({ ...stopOnly, stopOpen: false, stopResult: true })).toBeNull();
    expect(displayRefreshTarget({ ...stopOnly, stopRefresh: { phase: 'loading' } })).toBeNull();
    expect(displayRefreshTarget({ screen: 'route', routeResult: true })).toBe('route');
    expect(displayRefreshTarget({ screen: 'route', routeResult: false })).toBeNull();
  });
});

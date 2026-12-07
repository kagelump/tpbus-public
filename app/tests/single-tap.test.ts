import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOUBLE_TAP_MS, TAP_SLOP_PX, TAP_WAIT_MS, secondTapGuard, singleTap } from '../src/core/single-tap';

describe('a tap that waits out a double tap', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const setup = () => {
    const run = vi.fn(),
      taps = singleTap(undefined, () => Date.now());
    return { run, tap: () => taps.tap(run), taps };
  };

  it('acts once the window has passed with no second tap', () => {
    const { run, tap } = setup();
    tap();
    vi.advanceTimersByTime(TAP_WAIT_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a double tap, or further taps in the same burst', () => {
    const { run, tap } = setup();
    for (let i = 0; i < 3; i++) {
      tap();
      vi.advanceTimersByTime(200);
    }
    vi.advanceTimersByTime(2000);
    expect(run).not.toHaveBeenCalled();
    tap();
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('treats a quick tap somewhere else as a tap of its own', () => {
    const run = vi.fn(),
      other = vi.fn(),
      taps = singleTap(undefined, () => Date.now());
    taps.tap(run, { clientX: 100, clientY: 100 });
    vi.advanceTimersByTime(150);
    taps.tap(other, { clientX: 100 + TAP_SLOP_PX + 1, clientY: 100 });
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(run).not.toHaveBeenCalled(); // the later tap replaces the waiting one
    expect(other).toHaveBeenCalledTimes(1);
    taps.tap(run, { clientX: 300, clientY: 300 });
    vi.advanceTimersByTime(150);
    taps.tap(other, { clientX: 310, clientY: 305 }); // close by: the second half of a double tap
    vi.advanceTimersByTime(TAP_WAIT_MS * 2);
    expect(run).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('is dropped when cancelled', () => {
    const { run, tap, taps } = setup();
    tap();
    taps.cancel();
    vi.advanceTimersByTime(2000);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('the second touch of a double tap', () => {
  const at = (clientX: number, clientY = 100) => [{ clientX, clientY }];
  const tapped = () => {
    const guard = secondTapGuard();
    expect(guard.start(at(100), 0)).toBe(false);
    guard.end(at(102)[0]!, 80);
    return guard;
  };

  it('is one finger landing close to a tap that just ended', () => {
    expect(tapped().start(at(110), 250)).toBe(true);
  });

  it('is not a late touch, a distant one, or a second finger', () => {
    expect(tapped().start(at(110), 80 + DOUBLE_TAP_MS)).toBe(false);
    expect(tapped().start(at(102 + TAP_SLOP_PX + 1), 250)).toBe(false);
    expect(tapped().start([...at(100), ...at(140)], 250)).toBe(false);
  });

  it('does not follow a drag or a cancelled touch', () => {
    const guard = secondTapGuard();
    guard.start(at(100), 0);
    guard.end(at(300)[0]!, 80);
    expect(guard.start(at(300), 200)).toBe(false);
    const cancelled = tapped();
    cancelled.reset();
    expect(cancelled.start(at(102), 200)).toBe(false);
  });
});

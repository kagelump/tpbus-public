import { describe, expect, it, vi } from 'vitest';
import { planHere, waitForFix } from '../src/features/plan/here';
import { store } from '../src/core/store';
import { LAST_FIX_MAX_MS, USER_FIX_MAX_AGE_MS } from '../src/core/user-fix';

const NOW = Date.UTC(2026, 11, 13, 8);
const on = { supported: true, watching: false, permission: 'granted' };
const fix = (ageMs: number, accuracy: number | null = 10) => ({ lat: 25.04, lon: 121.53, accuracy, at: NOW - ageMs });

describe('planHere', () => {
  it('plans from a fresh fix', () => {
    expect(planHere(fix(1000), NOW, on)).toEqual({ kind: 'fresh', lat: 25.04, lon: 121.53 });
  });
  it('lets an older precise fix stand in, with its time, up to LAST_FIX_MAX_MS', () => {
    const age = USER_FIX_MAX_AGE_MS + 60_000;
    expect(planHere(fix(age), NOW, on)).toEqual({ kind: 'last', lat: 25.04, lon: 121.53, at: NOW - age });
    expect(planHere(fix(age, null), NOW, on).kind).toBe('last'); // no accuracy reported: taken as precise
    expect(planHere(fix(LAST_FIX_MAX_MS + 1), NOW, on).kind).toBe('none');
  });
  it('never uses a coarse fix, fresh or old', () => {
    expect(planHere(fix(1000, 500), NOW, on).kind).toBe('none');
    expect(planHere(fix(USER_FIX_MAX_AGE_MS + 60_000, 500), NOW, { ...on, watching: true }).kind).toBe('locating');
  });
  it('says a fix is on its way while watching, and why there is none otherwise', () => {
    expect(planHere(null, NOW, { ...on, watching: true })).toEqual({ kind: 'locating' });
    expect(planHere(null, NOW, on)).toEqual({ kind: 'none', denied: false });
    expect(planHere(null, NOW, { ...on, permission: 'denied' })).toEqual({ kind: 'none', denied: true });
    expect(planHere(null, NOW, { ...on, supported: false, watching: true })).toEqual({ kind: 'none', denied: true });
  });
});

describe('waitForFix', () => {
  it('answers when the fix changes, and only once', async () => {
    const s = store({ fix: null as object | null, other: 0 });
    const here = vi.fn(() => ({ kind: 'locating' }) as const);
    const p = waitForFix(s, here, 10_000);
    s.set({ fix: null, other: 1 }); // not the fix
    expect(here).not.toHaveBeenCalled();
    s.set({ fix: {}, other: 1 });
    await expect(p).resolves.toEqual({ kind: 'locating' });
    s.set({ fix: {}, other: 2 });
    expect(here).toHaveBeenCalledTimes(1);
  });
  it('answers after the wait with no new fix', async () => {
    vi.useFakeTimers();
    try {
      const p = waitForFix(store({ fix: null }), () => ({ kind: 'none', denied: false }), 4000);
      vi.advanceTimersByTime(4000);
      await expect(p).resolves.toEqual({ kind: 'none', denied: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

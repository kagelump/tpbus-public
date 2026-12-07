import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationTracker, type LocationProvider, type PermissionState } from '../src/data/location-tracker';
import { LocateError, type LocationFix } from '../src/data/location';
import { ACCURACY_M, PageLocationService } from '../src/services/location';
import type { LocationState } from '../src/ports/location';
import { LAST_FIX_KEY, serializeLastFix } from '../src/core/fix-policy';

// services/location (step 1.4) over the real tracker and a fake device: the store it publishes, and what main.ts relies on.
const T = Date.UTC(2026, 11, 6, 8);
const HERE = { lat: 25.052, lon: 121.544 };
let now = T;
const fix = (accuracy: number | null, takenAt = now, extra: Partial<LocationFix> = {}): LocationFix => ({
  ...HERE,
  accuracy,
  takenAt,
  ...extra,
});

function device(perm: PermissionState) {
  const state = { perm, onces: [] as { resolve: (f: LocationFix) => void; reject: (e: LocateError) => void }[] };
  let push: ((f: LocationFix) => void) | null = null,
    fail: ((e: LocateError) => void) | null = null;
  const p: LocationProvider = {
    supported: () => true,
    permission: async () => state.perm,
    once: () => new Promise((resolve, reject) => state.onces.push({ resolve, reject })),
    watch: (onFix, onError) => {
      push = onFix;
      fail = onError;
      return () => {
        push = null;
      };
    },
  };
  return { p, state, push: (f: LocationFix) => push?.(f), fail: (e: LocateError) => fail?.(e) };
}
function doc() {
  const d = { hidden: false, handlers: [] as (() => void)[], addEventListener: (_: string, h: () => void) => void d.handlers.push(h) };
  return {
    d,
    set: async (hidden: boolean) => {
      d.hidden = hidden;
      for (const h of d.handlers) h();
      await flush();
    },
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  now = T;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => vi.useRealTimers());

function make(perm: PermissionState) {
  const dev = device(perm),
    vis = doc(),
    tracker = new LocationTracker(
      dev.p,
      null,
      () => now,
      () => {},
      vis.d as unknown as Document,
    ),
    svc = new PageLocationService(tracker, { now: () => now });
  const states: LocationState[] = [];
  svc.state.subscribe(s => states.push(s));
  return { dev, vis, tracker, svc, states };
}
const fixChanges = (states: LocationState[]) => states.filter((s, i) => s.fix !== (i ? states[i - 1]!.fix : null));

describe('services/location', () => {
  it('publishes each accepted fix once, as a DeviceFix that keeps its identity', async () => {
    const { dev, svc, states } = make('granted');
    await svc.start();
    expect(svc.state.get()).toMatchObject({ fix: null, watching: true, permission: 'granted' });
    dev.push(fix(30, now, { speed: 2, course: 90 }));
    const f = svc.state.get().fix!;
    expect(f).toEqual({ ...HERE, accuracyM: 30, takenAt: T, source: 'watch', speedMps: 2, courseDeg: 90 });
    expect(svc.state.get().fix).toBe(f); // same object on every read
    dev.push(fix(80, now - 1000)); // older than the current fix: rejected by the policy, nothing published
    expect(svc.state.get().fix).toBe(f);
    expect(fixChanges(states)).toHaveLength(1);
  });

  it('maps the quick and once sources to request and keeps saved as saved', async () => {
    const saved = serializeLastFix({ ...HERE, accuracy: 40, takenAt: T - 60_000 })!;
    const dev = device('granted'),
      store = { getItem: (k: string) => (k === LAST_FIX_KEY ? saved : null), setItem: () => {}, removeItem: () => {} },
      tracker = new LocationTracker(
        dev.p,
        store,
        () => now,
        () => {},
        doc().d as unknown as Document,
      ),
      svc = new PageLocationService(tracker, { now: () => now });
    await svc.start();
    expect(svc.state.get().fix).toMatchObject({ source: 'saved', accuracyM: 40 });
    dev.state.onces[0]!.resolve(fix(500)); // the launch's quick one-shot
    await flush();
    expect(svc.state.get().fix).toMatchObject({ source: 'request', accuracyM: 500 });
  });

  it('a course sets the heading and courseAt with the fix; the compass writes the heading alone', async () => {
    const { dev, svc, states } = make('granted');
    await svc.start();
    svc.setHeading(10);
    expect(svc.state.get().heading).toBe(10);
    expect(svc.courseAt).toBe(0);
    const before = states.length;
    svc.setHeading(10); // no change, no notification
    expect(states.length).toBe(before);
    now += 1000;
    dev.push(fix(20, now, { course: 270 }));
    expect(svc.state.get()).toMatchObject({ heading: 270, fix: { courseDeg: 270 } });
    expect(svc.courseAt).toBe(now);
    now += 1000;
    dev.push(fix(20, now)); // no course: the heading stays
    expect(svc.state.get().heading).toBe(270);
    expect(fixChanges(states)).toHaveLength(2);
  });

  it('revoked: one state with no fix, denied and not watching', async () => {
    const { dev, svc, states } = make('granted');
    await svc.start();
    dev.push(fix(20));
    const n = states.length;
    dev.fail(new LocateError(1, 'denied'));
    const after = states.slice(n);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ fix: null, watching: false, permission: 'denied', problem: 'denied' });
  });

  it('publishes the watch stopping in the background and resuming in view, without a fix change', async () => {
    const { dev, vis, svc, states } = make('granted');
    await svc.start();
    dev.push(fix(20));
    await vis.set(true);
    expect(svc.state.get()).toMatchObject({ watching: false, permission: 'unknown' });
    expect(svc.state.get().fix).not.toBeNull(); // the fix is kept
    await vis.set(false);
    expect(svc.state.get().watching).toBe(true);
    expect(fixChanges(states)).toHaveLength(1);
  });

  it('request: passes the ◎ options to the tracker and answers with the published fix object', async () => {
    const { tracker, svc } = make('granted');
    await svc.start();
    const spy = vi.spyOn(tracker, 'request');
    const answer = svc.request({
      purpose: 'locate',
      accuracy: 'fine',
      maxAgeMs: 15_000,
      intervalMs: 0,
      runs: 'foreground',
      timeoutMs: 12_000,
      fallbackMaxAgeMs: 120_000,
      prompt: true,
    });
    expect(spy).toHaveBeenCalledWith({
      maxAgeMs: 15_000,
      maxAccuracyM: ACCURACY_M.fine,
      timeoutMs: 12_000,
      fallbackMaxAgeMs: 120_000,
      prompt: true,
    });
    expect(ACCURACY_M.fine).toBe(100); // ◎'s bar before step 1.4
    // Nothing fresh yet: after the timeout, with no fix in the last two minutes either, it rejects as a timeout.
    const err = answer.catch(e => e);
    now += 12_000;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await err).toMatchObject({ code: 3 });
  });

  it('request: a qualifying fix answers at once, as the same DeviceFix the state holds', async () => {
    const { dev, svc } = make('granted');
    await svc.start();
    dev.push(fix(20));
    const got = await svc.request({
      purpose: 'nearby',
      accuracy: 'fine',
      maxAgeMs: 15_000,
      intervalMs: 0,
      runs: 'foreground',
      timeoutMs: 12_000,
    });
    expect(got).toBe(svc.state.get().fix);
  });

  it('request: prompt defaults to false, so a silent request without permission rejects with the problem', async () => {
    const { svc } = make('prompt');
    await svc.start();
    const p = svc.request({
      purpose: 'search-context',
      accuracy: 'coarse',
      maxAgeMs: 60_000,
      intervalMs: 0,
      runs: 'foreground',
      timeoutMs: 5000,
    });
    const err = p.catch(e => e);
    await flush();
    expect(await err).toMatchObject({ code: 1 });
  });

  it('lease: records foreground needs and refuses background for anything but the journey', () => {
    const { svc } = make('granted');
    const need = { purpose: 'you-dot', accuracy: 'fine', maxAgeMs: 60_000, intervalMs: 1000, runs: 'foreground' } as const;
    const a = svc.lease(need),
      b = svc.lease({ ...need, purpose: 'heading-follow', heading: true });
    expect(svc.leased.map(l => l.purpose)).toEqual(['you-dot', 'heading-follow']);
    a.release();
    a.release(); // harmless twice
    expect(svc.leased.map(l => l.purpose)).toEqual(['heading-follow']);
    b.release();
    expect(() => svc.lease({ ...need, runs: 'background' })).toThrow(/background/);
    expect(() => svc.lease({ ...need, purpose: 'journey', runs: 'background' }).release()).not.toThrow();
  });

  it('starts from a fix the tracker already holds', async () => {
    const dev = device('granted'),
      tracker = new LocationTracker(
        dev.p,
        null,
        () => now,
        () => {},
        doc().d as unknown as Document,
      );
    await tracker.start();
    dev.push(fix(20));
    const svc = new PageLocationService(tracker, { now: () => now });
    expect(svc.state.get()).toMatchObject({ fix: { accuracyM: 20, source: 'watch' }, watching: true, permission: 'granted' });
  });
});

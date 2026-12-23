import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationTracker, type LocationProvider, type PermissionState } from '../src/data/location-tracker';
import { InvalidFixError, LocateError, LocationOffError, NotAllowedError, type LocationFix } from '../src/data/location';
import { acceptFix, LAST_FIX_KEY, LAST_FIX_MAX_AGE_MS, readLastFix, serializeLastFix, type Fix } from '../src/core/fix-policy';

const T = Date.UTC(2026, 10, 25, 8);
const HERE = { lat: 25.052, lon: 121.544 };
const fix = (accuracy: number | null, takenAt: number, d = 0): LocationFix => ({ lat: HERE.lat + d, lon: HERE.lon, accuracy, takenAt });

function kv(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
/** A controllable device: permission, one-shot answers and a watch the test pushes fixes into. */
function device(perm: PermissionState) {
  const state = {
    perm,
    watching: 0,
    watchStarts: 0,
    onces: [] as { quick: boolean; resolve: (f: LocationFix) => void; reject: (e: LocateError) => void }[],
  };
  let push: ((f: LocationFix) => void) | null = null,
    fail: ((e: LocateError) => void) | null = null;
  const p: LocationProvider = {
    supported: () => true,
    permission: async () => state.perm,
    once: o => new Promise((resolve, reject) => state.onces.push({ quick: o.quick, resolve, reject })),
    watch: (onFix, onError) => {
      state.watching++;
      state.watchStarts++;
      push = onFix;
      fail = onError;
      return () => {
        state.watching--;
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

let now = T;
beforeEach(() => {
  now = T;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => vi.useRealTimers());
const tick = async (ms: number) => {
  now += ms;
  await vi.advanceTimersByTimeAsync(ms);
};
const make = (perm: PermissionState, store = kv()) => {
  const dev = device(perm),
    vis = doc(),
    tracker = new LocationTracker(
      dev.p,
      store,
      () => now,
      () => {},
      vis.d as unknown as Document,
    );
  const seen: (string | null)[] = [];
  tracker.subscribe(f => seen.push(f ? `${f.source}:${f.accuracy}` : null));
  return { dev, vis, tracker, seen, store };
};

describe('fix policy', () => {
  const f = (accuracy: number | null, takenAt: number): Fix => ({ ...HERE, accuracy, takenAt });
  it('rejects invalid, future, too-old and out-of-order fixes', () => {
    expect(acceptFix(null, { ...f(10, T), lat: Number.NaN }, T)).toBe(false);
    expect(acceptFix(null, f(10, T + 60_000), T)).toBe(false);
    expect(acceptFix(null, f(10, T - 7 * 3600_000), T)).toBe(false);
    expect(acceptFix(f(10, T), f(5, T - 1000), T)).toBe(false);
    expect(acceptFix({ ...f(25, T) }, f(25, T), T)).toBe(true); // the saved fix delivered again, live
    expect(acceptFix(f(25, T), f(60, T), T)).toBe(false);
  });
  it('lets a newer fix win even when coarser, except right after a precise one', () => {
    expect(acceptFix(f(10, T), f(300, T + 5000), T + 5000)).toBe(false); // the OS answering from its cache
    expect(acceptFix(f(10, T), f(300, T + 40_000), T + 40_000)).toBe(true); // you may have moved
    expect(acceptFix(f(500, T), f(800, T + 1000), T + 1000)).toBe(true);
    expect(acceptFix(f(100, T), f(20, T + 1000), T + 1000)).toBe(true);
  });
  it('keeps the last-known fix only while recent, by its own measurement time', () => {
    const s = serializeLastFix(f(30, T - 1000))!;
    expect(readLastFix(s, T)).toEqual({ ...HERE, accuracy: 30, takenAt: T - 1000 });
    expect(readLastFix(s, T - 1000 + LAST_FIX_MAX_AGE_MS + 1)).toBeNull();
    expect(readLastFix('{bad', T)).toBeNull();
    expect(serializeLastFix(f(5000, T))).toBeNull(); // too coarse to keep
  });
});

describe('location tracker', () => {
  it('cached → coarse → fine: shows the saved fix at once, then refines without waiting on a one-shot', async () => {
    const store = kv({ [LAST_FIX_KEY]: serializeLastFix({ ...HERE, accuracy: 40, takenAt: T - 20 * 60_000 })! });
    const { dev, tracker, seen } = make('granted', store);
    await tracker.start();
    expect(seen).toEqual(['saved:40']);
    expect(dev.state.watching).toBe(1); // the watch starts at once, not after the one-shot
    expect(dev.state.onces.map(o => o.quick)).toEqual([true]);
    dev.state.onces[0]!.resolve(fix(800, now));
    await flush();
    dev.push(fix(12, now + 1000));
    await flush();
    expect(seen).toEqual(['saved:40', 'quick:800', 'watch:12']);
    expect(JSON.parse(store.m.get(LAST_FIX_KEY)!).accuracy).toBe(12); // the saved copy follows the best recent fix
  });
  it('cold launch with no saved fix and permission granted: nothing shown until the first real fix', async () => {
    const { dev, tracker, seen } = make('granted');
    await tracker.start();
    expect(seen).toEqual([]);
    dev.push(fix(30, now));
    expect(seen).toEqual(['watch:30']);
  });
  it('ignores a stale saved fix', async () => {
    const store = kv({ [LAST_FIX_KEY]: serializeLastFix({ ...HERE, accuracy: 20, takenAt: T - LAST_FIX_MAX_AGE_MS - 1 })! });
    const { tracker, seen } = make('granted', store);
    await tracker.start();
    expect(seen).toEqual([]);
  });
  it('drops an out-of-order fix and a coarse fix right after a precise one', async () => {
    const { dev, tracker, seen } = make('granted');
    await tracker.start();
    dev.push(fix(10, now));
    dev.push(fix(5, now - 2000)); // measured earlier: a late callback
    dev.push(fix(400, now + 2000)); // coarse, 2 s after a 10 m fix
    expect(seen).toEqual(['watch:10']);
  });
  it('does not ask at launch when permission is not decided; ◎ asks, then follows', async () => {
    const { dev, tracker, seen } = make('prompt');
    await tracker.start();
    await flush();
    expect(dev.state.onces).toHaveLength(0); // no prompt at launch
    expect(dev.state.watching).toBe(0);
    const located = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    await flush();
    dev.state.onces[0]!.resolve(fix(60, now));
    await expect(located).resolves.toMatchObject({ accuracy: 60 });
    expect(seen).toEqual(['once:60']);
    expect(dev.state.watching).toBe(1);
  });
  it('◎ does not time out while the rider is still answering the permission prompt', async () => {
    const { dev, tracker } = make('prompt');
    await tracker.start();
    const located = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    await flush();
    await tick(30_000); // the prompt stays up for 30 s
    dev.state.perm = 'granted';
    dev.state.onces[0]!.resolve(fix(40, now));
    await expect(located).resolves.toMatchObject({ accuracy: 40 });
  });
  it('◎ with permission denied before still times out on its own clock when the one-shot never answers', async () => {
    const { dev, tracker } = make('granted');
    dev.state.perm = 'denied';
    const located = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    const settled = expect(located).rejects.toMatchObject({ code: 3 });
    await flush();
    expect(dev.state.onces).toHaveLength(1);
    await tick(10_000);
    await settled;
  });
  it('◎ whose one-shot answers with invalid coordinates rejects at once as invalid, not after a timeout (#423)', async () => {
    const { dev, tracker, seen } = make('prompt');
    await tracker.start();
    const located = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    const settled = expect(located).rejects.toMatchObject({ name: 'InvalidFixError', invalid: true, code: 2 });
    await flush();
    dev.state.perm = 'granted';
    dev.state.onces[0]!.resolve({ lat: Number.NaN, lon: HERE.lon, accuracy: 10, takenAt: now });
    await flush();
    await settled; // no timer advanced
    expect(seen).toEqual([]); // the invalid fix is never shown
    expect(tracker.latest).toBeNull();
  });
  it('◎ with permission granted and no watch yet: an invalid one-shot rejects at once instead of after the 12 s timer', async () => {
    const { dev, tracker } = make('granted');
    const located = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 12_000, prompt: true });
    const settled = expect(located).rejects.toBeInstanceOf(InvalidFixError);
    await flush();
    dev.state.onces[0]!.resolve({ lat: 91, lon: HERE.lon, accuracy: 10, takenAt: now });
    await flush();
    await settled;
  });
  it('an invalid one-shot alongside a quiet watch answers with the fallback fix when there is one, else invalid', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    dev.push(fix(300, now));
    await tick(30_000);
    const withFallback = tracker.request({
      maxAgeMs: 15_000,
      maxAccuracyM: 100,
      timeoutMs: 10_000,
      fallbackMaxAgeMs: 60_000,
      prompt: true,
    });
    await flush();
    dev.state.onces.at(-1)!.resolve({ lat: HERE.lat, lon: Number.POSITIVE_INFINITY, accuracy: 10, takenAt: now });
    await expect(withFallback).resolves.toMatchObject({ accuracy: 300 });
    const strict = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    const settled = expect(strict).rejects.toBeInstanceOf(InvalidFixError);
    await flush();
    dev.state.onces.at(-1)!.resolve({ lat: Number.NaN, lon: Number.NaN, accuracy: 10, takenAt: now });
    await flush();
    await settled;
  });
  it('location services off beside a running watch: rejects at once as off, never with the old fix as the fallback', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    dev.push(fix(30, now));
    await tick(30_000);
    const req = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 12_000, fallbackMaxAgeMs: 120_000, prompt: true });
    const settled = expect(req).rejects.toBeInstanceOf(LocationOffError);
    await flush();
    dev.state.onces.at(-1)!.reject(new LocationOffError());
    await flush();
    await settled;
    // Any other one-shot failure still waits for the watch or the fallback.
    const other = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 12_000, fallbackMaxAgeMs: 120_000, prompt: true });
    await flush();
    dev.state.onces.at(-1)!.reject(new LocateError(3, 'slow'));
    await tick(12_000);
    await expect(other).resolves.toMatchObject({ accuracy: 30 });
  });
  it('only an approximate location allowed: ◎ takes the one-shot answer at once, however coarse and old, beside a running watch', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    const locate = () =>
      tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 12_000, fallbackMaxAgeMs: 120_000, prompt: true });
    const req = locate();
    await flush();
    dev.state.onces.at(-1)!.resolve({ ...fix(2000, now - 9 * 60_000), approximate: true });
    await expect(req).resolves.toMatchObject({ accuracy: 2000, approximate: true });
    // The same position again (the phone has no newer one).
    const again = locate();
    await flush();
    dev.state.onces.at(-1)!.resolve({ ...fix(2000, now - 9 * 60_000), approximate: true });
    await expect(again).resolves.toMatchObject({ approximate: true });
    // None to give: says so at once, not a timeout.
    await tick(300_000);
    const none = locate();
    const settled = expect(none).rejects.toMatchObject({ code: 3, approximate: true });
    await flush();
    dev.state.onces.at(-1)!.reject(Object.assign(new LocateError(3, 'Location timed out'), { approximate: true }));
    await flush();
    await settled;
    // Precise again: a coarse one-shot no longer ends the wait.
    const precise = locate();
    await flush();
    dev.state.onces.at(-1)!.resolve(fix(300, now));
    await flush();
    dev.push(fix(12, now + 1));
    const got = await precise;
    expect(got.accuracy).toBe(12);
    expect(got.approximate).toBeUndefined();
  });
  it('an approximate fix takes over from a saved one measured after it, whether that was precise or not marked', async () => {
    // The phone dates the same measurement anew each launch, so it can come out a millisecond earlier; a precise fix from before the
    // person allowed only an approximate location can be minutes newer.
    for (const [accuracy, laterMs] of [
      [2000, 1],
      [12, 5 * 60_000],
    ] as const) {
      const takenAt = now - 8 * 60_000;
      const { dev, tracker } = make(
        'granted',
        kv({ [LAST_FIX_KEY]: serializeLastFix({ ...HERE, accuracy, takenAt: takenAt + laterMs })! }),
      );
      await tracker.start();
      expect(tracker.latest).toMatchObject({ source: 'saved', accuracy });
      const req = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 12_000, fallbackMaxAgeMs: 120_000, prompt: true });
      await flush();
      dev.state.onces.at(-1)!.resolve({ ...fix(2000, takenAt), approximate: true });
      await expect(req).resolves.toMatchObject({ approximate: true, takenAt });
      // Among approximate fixes the newer one stays.
      dev.push({ ...fix(2000, takenAt - 60_000), approximate: true });
      expect(tracker.latest!.takenAt).toBe(takenAt);
    }
  });
  it('a saved approximate fix is still marked at the next launch', () => {
    const f: Fix = { ...HERE, accuracy: 2000, takenAt: T, approximate: true };
    expect(readLastFix(serializeLastFix(f), T)).toEqual(f);
    expect(readLastFix(serializeLastFix({ ...HERE, accuracy: 20, takenAt: T }), T)).toEqual({ ...HERE, accuracy: 20, takenAt: T });
  });
  it('denied at launch: no fix, no watch, and the saved fix is deleted', async () => {
    const store = kv({ [LAST_FIX_KEY]: serializeLastFix({ ...HERE, accuracy: 20, takenAt: T - 1000 })! });
    const { dev, tracker, seen } = make('denied', store);
    await tracker.start();
    expect(seen).toEqual([]);
    expect(dev.state.watching).toBe(0);
    expect(store.m.has(LAST_FIX_KEY)).toBe(false);
  });
  it('revoked while away: on return the dot and the saved fix are cleared', async () => {
    const { dev, vis, tracker, seen, store } = make('granted');
    await tracker.start();
    dev.push(fix(15, now));
    expect(store.m.has(LAST_FIX_KEY)).toBe(true);
    await vis.set(true);
    expect(dev.state.watching).toBe(0); // no GPS in the background
    dev.state.perm = 'denied';
    await vis.set(false);
    expect(seen.at(-1)).toBeNull();
    expect(tracker.latest).toBeNull();
    expect(store.m.has(LAST_FIX_KEY)).toBe(false);
    expect(dev.state.watching).toBe(0);
  });
  it('revoked while following (the watch reports denied): forgets the fix', async () => {
    const { dev, tracker, seen } = make('granted');
    await tracker.start();
    dev.push(fix(15, now));
    dev.fail(new LocateError(1, 'denied'));
    expect(seen.at(-1)).toBeNull();
    expect(dev.state.watching).toBe(0);
  });
  it('Location Services off for the whole phone is not a refusal: no fix and no watch, and following again once it is back on', async () => {
    const store = kv({ [LAST_FIX_KEY]: serializeLastFix({ ...HERE, accuracy: 20, takenAt: T - 1000 })! });
    const { dev, vis, tracker, seen } = make('off', store);
    await tracker.start();
    expect([tracker.denied, tracker.watching, tracker.latest]).toEqual([false, false, null]);
    expect(store.m.has(LAST_FIX_KEY)).toBe(false);
    await expect(tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: false })).rejects.toBeInstanceOf(
      LocationOffError,
    );
    dev.state.perm = 'granted';
    await vis.set(true);
    await vis.set(false);
    dev.push(fix(15, now));
    expect([tracker.watching, seen.at(-1)]).toEqual([true, 'watch:15']);
    // Switched off while away: the old position goes, and the app still does not claim it was refused.
    await vis.set(true);
    dev.state.perm = 'off';
    await vis.set(false);
    expect([tracker.denied, tracker.watching, tracker.latest, seen.at(-1)]).toEqual([false, false, null, null]);
  });
  it('a refusal says whether the OS would ask again: Android after one, or a permission set back to ask in Settings', async () => {
    const { dev, vis, tracker } = make('prompt');
    await tracker.start();
    const ask = async (e: LocateError) => {
      const r = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true }).catch(() => {});
      await flush();
      dev.state.onces.at(-1)!.reject(e);
      await r;
      return [tracker.denied, tracker.askAgain];
    };
    expect(await ask(new NotAllowedError('prompt'))).toEqual([true, true]);
    expect(await ask(new NotAllowedError('denied'))).toEqual([true, false]);
    expect(await ask(new LocateError(1, 'denied'))).toEqual([true, false]);
    await vis.set(true);
    await vis.set(false); // back from Settings, where it was set to ask
    expect([tracker.denied, tracker.askAgain]).toEqual([true, true]);
  });
  it('observe: hears the watch start and stop, and a revoke once, after the fix is forgotten and before listeners hear null', async () => {
    const { dev, vis, tracker, seen } = make('granted');
    const heard: string[] = [];
    tracker.observe(() => heard.push(`${tracker.watching}/${tracker.denied}/${tracker.latest ? 'fix' : 'none'}/${seen.length}`));
    await tracker.start();
    expect(heard.at(-1)).toBe('true/false/none/0');
    dev.push(fix(15, now));
    await vis.set(true);
    expect(heard.at(-1)).toBe('false/false/fix/1');
    await vis.set(false);
    expect(heard.at(-1)).toBe('true/false/fix/1');
    const n = heard.length;
    dev.fail(new LocateError(1, 'denied'));
    expect(heard.slice(n)).toEqual(['false/true/none/1']); // one call, before the null reaches the listener
    expect(seen.at(-1)).toBeNull();
  });
  it('background and foreground repeatedly: one watch at a time', async () => {
    const { dev, vis, tracker } = make('granted');
    await tracker.start();
    for (let i = 0; i < 3; i++) {
      await vis.set(true);
      expect(dev.state.watching).toBe(0);
      expect(tracker.watching).toBe(false); // hidden: the last fix is no longer being kept current
      await vis.set(false);
      expect(dev.state.watching).toBe(1);
      expect(tracker.watching).toBe(true);
    }
    expect(dev.state.watchStarts).toBe(4);
  });
  it('Locate during an active watch reuses a fresh fix without a new request', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    dev.push(fix(25, now));
    const onces = dev.state.onces.length;
    await expect(tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true })).resolves.toMatchObject({
      accuracy: 25,
    });
    expect(dev.state.onces.length).toBe(onces);
  });
  it('Locate with only a stale fix waits for the watch, and falls back to a recent coarse fix at the timeout', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    dev.push(fix(300, now));
    const p = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, fallbackMaxAgeMs: 120_000, prompt: true });
    await flush();
    expect(dev.state.onces.at(-1)!.quick).toBe(false); // one fresh fix asked for alongside the watch
    await tick(5000);
    dev.push(fix(40, now));
    await expect(p).resolves.toMatchObject({ accuracy: 40, source: 'watch' });
    const q = tracker.request({ maxAgeMs: 1000, maxAccuracyM: 10, timeoutMs: 10_000, fallbackMaxAgeMs: 120_000, prompt: true });
    await tick(10_000);
    await expect(q).resolves.toMatchObject({ accuracy: 40 }); // the best recent fix rather than nothing
  });
  it('a silent refresh never prompts', async () => {
    const { dev, tracker } = make('prompt'); // not started, permission not decided
    await expect(tracker.request({ maxAgeMs: 30_000, maxAccuracyM: 120, timeoutMs: 6000, prompt: false })).rejects.toMatchObject({
      code: 1,
    });
    expect(dev.state.onces.length).toBe(0);
    expect(dev.state.watching).toBe(0);
  });
  it('a silent refresh with permission granted waits on the watch instead of a new request', async () => {
    const { dev, tracker } = make('granted');
    const r = tracker.request({ maxAgeMs: 30_000, maxAccuracyM: 120, timeoutMs: 6000, prompt: false });
    await flush();
    expect(dev.state.watching).toBe(1);
    expect(dev.state.onces.length).toBe(0);
    dev.push(fix(20, now));
    await expect(r).resolves.toMatchObject({ accuracy: 20, source: 'watch' });
  });
  it('a stale fix with the watch quiet: the fresh one-shot answers', async () => {
    const { dev, tracker } = make('granted');
    await tracker.start();
    dev.push(fix(30, now));
    await tick(60_000); // the watch said nothing for a minute (a still phone)
    const r = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    await flush();
    dev.state.onces.at(-1)!.resolve(fix(12, now));
    await expect(r).resolves.toMatchObject({ accuracy: 12, source: 'once' });
  });
  it('◎ after a denial asks again and starts following on success', async () => {
    const { dev, tracker } = make('denied');
    await tracker.start();
    const r = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 100, timeoutMs: 10_000, prompt: true });
    await flush();
    expect(dev.state.onces.at(-1)!.quick).toBe(false);
    dev.state.onces.at(-1)!.resolve(fix(18, now));
    await expect(r).resolves.toMatchObject({ accuracy: 18, source: 'once' });
    expect(dev.state.watching).toBe(1);
    expect(tracker.denied).toBe(false);
  });
});

// Today's tracker serves several consumers from one watch (bootstrap.ts: the dot and launch through subscribe, ◎ and route ◎ through request,
// the stop view's silent refresh): no consumer owns a lease. This pins that sharing before every consumer moves onto one owner.
describe('location tracker: a request that finds no fix', () => {
  const ask = { maxAgeMs: 10_000, maxAccuracyM: 100, timeoutMs: 12_000, prompt: true };
  const watched = (perm: PermissionState) => {
    const m = make(perm);
    const failed: unknown[] = [];
    m.tracker.onFailed = e => void failed.push(e);
    return { ...m, failed };
  };

  it('is told to onFailed, and still rejects; the watch beside it is not', async () => {
    const { tracker, dev, failed } = watched('granted');
    await tracker.start();
    dev.fail(new LocateError(2, 'location unknown')); // a passing gap: the watch keeps trying
    const r = tracker.request(ask).catch(e => e as LocateError);
    await tick(12_000);
    expect(await r).toMatchObject({ code: 3 });
    expect(failed).toEqual([expect.objectContaining({ code: 3 })]);
  });

  it('is not told when a fix answers, the older fallback fix included', async () => {
    const { tracker, dev, failed } = watched('granted');
    await tracker.start();
    dev.push(fix(500, now));
    const r = tracker.request({ ...ask, fallbackMaxAgeMs: 60_000 });
    await tick(12_000);
    expect(await r).toMatchObject({ accuracy: 500 });
    expect(failed).toEqual([]);
  });

  it('is not told when permission is refused, nor when the app was left meanwhile', async () => {
    const refused = watched('prompt');
    await refused.tracker.start();
    const r = refused.tracker.request(ask).catch(() => 'refused');
    await flush();
    refused.dev.state.onces.at(-1)!.reject(new LocateError(1, 'denied'));
    expect(await r).toBe('refused');
    expect(refused.failed).toEqual([]);
    // Asked again and allowed, but no fix comes: that is a failure.
    const again = refused.tracker.request(ask).catch(() => 'late');
    await flush();
    refused.dev.state.onces.at(-1)!.reject(new LocateError(3, 'timeout'));
    expect(await again).toBe('late');
    expect(refused.failed).toEqual([expect.objectContaining({ code: 3 })]);
    const left = watched('granted');
    await left.tracker.start();
    const l = left.tracker.request(ask).catch(() => 'left');
    await left.vis.set(true);
    await tick(12_000);
    expect(await l).toBe('left');
    expect(left.failed).toEqual([]);
    await left.vis.set(false);
    const back = left.tracker.request(ask).catch(() => 'back'); // left and back before the time is up
    await left.vis.set(true);
    await tick(10_000);
    await left.vis.set(false);
    await tick(2_000);
    expect(await back).toBe('back');
    expect(left.failed).toEqual([]);
  });
});

describe('location tracker with several consumers', () => {
  it('a watching subscriber and a one-shot Locate share one watch; one leaving keeps the other; background and resume serve both', async () => {
    const { dev, vis, tracker, seen } = make('granted');
    await tracker.start();
    const dot: string[] = [];
    const leaveDot = tracker.subscribe(f => dot.push(f ? `${f.source}:${f.accuracy}` : 'none'));
    dev.push(fix(30, now));
    expect(dot).toEqual(['watch:30']);

    // ◎ wants better than the watch has: one fresh one-shot alongside the same watch; its answer reaches every subscriber.
    const locate = tracker.request({ maxAgeMs: 15_000, maxAccuracyM: 20, timeoutMs: 10_000, prompt: true });
    await flush();
    expect(dev.state.watchStarts).toBe(1);
    dev.state.onces.at(-1)!.resolve(fix(10, now + 500));
    await expect(locate).resolves.toMatchObject({ accuracy: 10, source: 'once' });
    expect(dot).toEqual(['watch:30', 'once:10']);
    expect(seen.at(-1)).toBe('once:10');

    // A late subscriber gets the latest fix at once; one leaving neither stops the watch nor the others' fixes.
    const late: string[] = [];
    tracker.subscribe(f => late.push(f ? `${f.source}:${f.accuracy}` : 'none'));
    expect(late).toEqual(['once:10']);
    leaveDot();
    await tick(31_000);
    dev.push(fix(15, now));
    expect(dev.state.watching).toBe(1);
    expect(dot).toEqual(['watch:30', 'once:10']);
    expect(late).toEqual(['once:10', 'watch:15']);

    // Hidden: the one watch stops for everyone, and a Locate asked meanwhile settles on the recent fix at its timeout.
    await vis.set(true);
    expect(dev.state.watching).toBe(0);
    const away = tracker.request({ maxAgeMs: 1000, maxAccuracyM: 5, timeoutMs: 5000, fallbackMaxAgeMs: 120_000, prompt: false });
    await flush();
    expect(dev.state.watching).toBe(0); // a request does not restart the watch in the background
    await tick(5000);
    await expect(away).resolves.toMatchObject({ accuracy: 15, source: 'watch' });

    // Resumed: one watch again (and a quick one-shot), whose fixes reach the remaining subscribers.
    await vis.set(false);
    expect(dev.state.watching).toBe(1);
    expect(dev.state.watchStarts).toBe(2);
    expect(dev.state.onces.at(-1)!.quick).toBe(true);
    await tick(31_000);
    dev.push(fix(25, now));
    expect(late.at(-1)).toBe('watch:25');
    expect(seen.at(-1)).toBe('watch:25');
    expect(dot).toHaveLength(2);
  });
});

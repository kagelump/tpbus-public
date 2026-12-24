import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { NEARBY_MAX_RADIUS_M, NEARBY_RADIUS_M, type NearbyResult } from '../src/core/nearby';
import { FIX_STALE_MS, failureRepeat, nearbyWithin, youDot, YouDotPainter, type YouDot } from '../src/features/location/model';
import { NEARBY_WATCHDOG_MS, NearbyController, type NearbyDeps } from '../src/features/location/nearby';
import type { HintView } from '../src/ui/nearby';
import type { DeviceFix } from '../src/ports/location';
import { InvalidFixError, LocationOffError, NotAllowedError } from '../src/data/location';

const res = (o: Partial<NearbyResult>): NearbyResult => ({
  status: 'ok',
  radiusM: NEARBY_RADIUS_M,
  limit: 8,
  items: [],
  nearestM: null,
  nearestIndexedM: null,
  ...o,
});
const item = {} as NearbyResult['items'][number];
const fix = (o: Partial<DeviceFix> = {}): DeviceFix =>
  ({ lat: 25.04, lon: 121.51, accuracyM: 30, takenAt: 0, source: 'request', ...o }) as DeviceFix;

describe('features/location model', () => {
  it('counts a repeated failure', () => {
    expect(failureRepeat(null, 0, 'denied')).toBe(0);
    expect(failureRepeat('denied', 0, 'denied')).toBe(1);
    expect(failureRepeat('denied', 3, 'timeout')).toBe(0);
  });

  it('widens once when nothing is near but a stop is within reach', () => {
    const asked: number[] = [];
    const find = (r: number) => (
      asked.push(r),
      r === NEARBY_MAX_RADIUS_M ? res({ items: [item] }) : res({ status: 'none', nearestIndexedM: 1200 })
    );
    expect(nearbyWithin(find, NEARBY_RADIUS_M)).toMatchObject({ radiusM: NEARBY_MAX_RADIUS_M, result: { items: [item] } });
    expect(asked).toEqual([NEARBY_RADIUS_M, NEARBY_MAX_RADIUS_M]);
    const far = res({ status: 'outside', nearestIndexedM: NEARBY_MAX_RADIUS_M + 1 });
    expect(nearbyWithin(() => far, NEARBY_RADIUS_M)).toEqual({ result: far, radiusM: NEARBY_RADIUS_M });
    const invalid = res({ status: 'invalid-origin', nearestIndexedM: 1200 });
    expect(nearbyWithin(() => invalid, NEARBY_RADIUS_M)).toEqual({ result: invalid, radiusM: NEARBY_RADIUS_M });
  });

  it('shows the live fix over the search origin, provisional when saved or old', () => {
    const origin = { lat: 1, lon: 2 };
    expect(youDot({ live: null, fix: null, origin: null, originAccuracyM: null, now: 0 })).toBeNull();
    expect(youDot({ live: null, fix: null, origin, originAccuracyM: 50, now: 0 })).toEqual({ lonLat: [2, 1], accuracyM: 50, stale: false });
    const f = { lat: 3, lon: 4, accuracy: 10, at: 0 };
    expect(youDot({ live: { source: 'watch', takenAt: 0 }, fix: f, origin, originAccuracyM: 50, now: FIX_STALE_MS })).toEqual({
      lonLat: [4, 3],
      accuracyM: 10,
      stale: false,
    });
    expect(youDot({ live: { source: 'watch', takenAt: 0 }, fix: f, origin, originAccuracyM: 50, now: FIX_STALE_MS + 1 })?.stale).toBe(true);
    expect(youDot({ live: { source: 'saved', takenAt: 0 }, fix: f, origin, originAccuracyM: 50, now: 0 })?.stale).toBe(true);
  });
});

describe('YouDotPainter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const setupDot = () => {
    let live: { source: string; takenAt: number } | null = null;
    const painted: (YouDot | null)[] = [];
    const p = new YouDotPainter(
      () => ({
        live,
        fix: live && { lat: 3, lon: 4, accuracy: 10, at: live.takenAt },
        origin: null,
        originAccuracyM: null,
        now: Date.now(),
      }),
      you => painted.push(you),
    );
    return { p, stale: () => painted.map(y => y && y.stale), fix: (l: typeof live) => ((live = l), p.paint()) };
  };

  it('turns grey by itself when fixes stop, counted from when the last one was measured', () => {
    const { stale, fix } = setupDot();
    fix({ source: 'watch', takenAt: Date.now() - 10_000 });
    vi.advanceTimersByTime(FIX_STALE_MS - 10_000);
    expect(stale()).toEqual([false]);
    vi.advanceTimersByTime(1);
    expect(stale()).toEqual([false, true]);
    vi.advanceTimersByTime(10 * FIX_STALE_MS);
    expect(stale()).toEqual([false, true]); // once: nothing more to say until a fix
    fix({ source: 'watch', takenAt: Date.now() });
    expect(stale()).toEqual([false, true, false]);
  });

  it('stays live while fixes come, and has nothing to wait for with a saved fix or none', () => {
    const { stale, fix } = setupDot();
    for (let i = 0; i < 5; i++) {
      fix({ source: 'watch', takenAt: Date.now() });
      vi.advanceTimersByTime(FIX_STALE_MS - 1000);
    }
    expect(stale()).toEqual([false, false, false, false, false]);
    fix({ source: 'saved', takenAt: Date.now() });
    fix(null);
    expect(vi.getTimerCount()).toBe(0);
    expect(stale().slice(-2)).toEqual([true, null]);
  });
});

function setup(over: Partial<NearbyDeps> = {}) {
  const calls: string[] = [];
  let answer: { ok: (f: DeviceFix) => void; fail: (e: unknown) => void } | null = null;
  const timers: (() => void)[] = [];
  let hintFocus = false;
  const deps: NearbyDeps = {
    view: {
      show: (v: HintView | null, a: boolean) =>
        calls.push(`hint ${v ? `${v.kind}${v.kind === 'error' ? ` ${v.reason} ${v.repeat}` : ''}` : 'none'}${a ? '' : ' quiet'}`),
      busy: on => calls.push(`busy ${on}`),
      hasFocus: () => hintFocus,
      focusAction: () => calls.push('focus action'),
    },
    lang: () => 'en',
    native: () => null,
    supported: () => true,
    request: purpose => (calls.push(`request ${purpose}`), new Promise((ok, fail) => (answer = { ok, fail }))),
    find: () => res({ items: [item] }),
    loading: () => null,
    afterData: () => false,
    inRoute: () => false,
    leave: () => calls.push('leave'),
    afterClear: () => calls.push('after clear'),
    centre: (o, zoom) => calls.push(`centre ${o.lat},${o.lon}${zoom ? ` z${zoom.toFixed(1)}` : ''}`),
    routeLocated: f => calls.push(`route located ${f.lat}`),
    paintYou: () => calls.push('you'),
    clearStopsContext: () => calls.push('stops'),
    syncHome: () => calls.push('home'),
    forceHomeOrigin: o => calls.push(`origin ${o.accuracy}`),
    announce: t => calls.push(`say ${t}`),
    toast: t => calls.push(`toast ${t}`),
    timer: (ms, f) => {
      expect(ms).toBe(NEARBY_WATCHDOG_MS);
      timers.push(f);
      return () => calls.push('cancel');
    },
    ...over,
  };
  return {
    ctl: new NearbyController(deps),
    calls,
    answer: () => answer!,
    timers,
    focusHint: (f: boolean) => (hintFocus = f),
  };
}
const flush = () => new Promise(r => setTimeout(r));

describe('NearbyController', () => {
  it('◎ leaves, clears, asks, then ranks and recentres', async () => {
    const { ctl, calls, answer } = setup();
    ctl.locate();
    expect(calls).toEqual([
      'leave',
      'you',
      'busy false',
      'stops',
      'hint none',
      'after clear',
      'busy true',
      'home',
      'say Getting your location…',
      'request nearby',
    ]);
    expect(ctl.pending).toBe(true);
    ctl.locate(); // a second press while pending does nothing
    expect(calls.filter(c => c === 'request nearby')).toHaveLength(1);
    calls.length = 0;
    answer().ok(fix());
    await flush();
    expect(calls.slice(0, -1)).toEqual(['cancel', 'busy false', 'origin 30', 'home', 'you', 'centre 25.04,121.51', 'hint none']);
    expect(calls.at(-1)).toMatch(/^say 1 nearby/);
    expect([ctl.pending, ctl.origin, ctl.accuracy]).toEqual([false, { lat: 25.04, lon: 121.51 }, 30]);
  });

  it('a miss gets no toast (the sheet says it) and the map still goes to you; a stale answer is dropped', async () => {
    const { ctl, calls, answer } = setup({ find: () => res({ status: 'none' }) });
    ctl.locate();
    const first = answer();
    ctl.clear(); // ✕ before the fix came
    calls.length = 0;
    first.ok(fix());
    await flush();
    expect(calls).toEqual(['cancel']);
    ctl.locate();
    calls.length = 0;
    answer().ok(fix());
    await flush();
    expect(calls).toContain('centre 25.04,121.51');
    expect(calls.filter(c => c.startsWith('toast'))).toHaveLength(0);
    expect(calls.filter(c => c.startsWith('say'))).toHaveLength(1);
  });

  it('while the stops here load, the map goes to you and nobody says there are none; abroad it stays', async () => {
    let status: NearbyResult['status'] = 'none'; // a coach stop 4.7 km away is loaded
    let loading: 'loading' | 'failed' | null = 'loading';
    const { ctl, calls, answer } = setup({ find: () => res({ status, nearestIndexedM: 4_700 }), loading: () => loading });
    ctl.locate();
    answer().ok(fix({ lat: 22.6874, lon: 120.3075 })); // Zuoying, Kaohsiung
    await flush();
    expect(calls).toContain('centre 22.6874,120.3075');
    expect(calls.at(-1)).toBe('say Map moved to your location. Loading stops…');
    loading = 'failed';
    ctl.locate();
    answer().ok(fix({ lat: 22.6874, lon: 120.3075 }));
    await flush();
    expect(calls.at(-1)).toBe("say Map moved to your location. Some stops here couldn't be loaded");
    loading = null; // all here, and none near
    ctl.locate();
    answer().ok(fix({ lat: 23.47, lon: 120.9575 })); // Yushan
    await flush();
    expect(calls.at(-1)).toMatch(/^say Map moved to your location\. No boarding sides/);
    calls.length = 0;
    [status, loading] = ['outside', 'loading'];
    ctl.locate();
    answer().ok(fix({ lat: 35.68, lon: 139.77 })); // Tokyo
    await flush();
    expect(calls.some(c => c.startsWith('centre'))).toBe(false);
    expect(calls.at(-1)).toMatch(/^say .*far from the boarding sides/);
  });

  it('failures: the hint, its repeat count, focus on a retry from the hint, the watchdog', async () => {
    const { ctl, calls, answer, timers, focusHint } = setup();
    ctl.locate();
    answer().fail({ code: 1 });
    await flush();
    expect(calls).toContain('hint error denied 0');
    expect(ctl.lastFailure).toBe('denied');
    focusHint(true);
    ctl.locate(); // a retry keeps the failure memory, so the same failure again is a repeat
    answer().fail({ code: 1 });
    await flush();
    expect(calls.slice(-2)).toEqual(['hint error denied 1', 'focus action']);
    ctl.locate();
    timers.at(-1)!();
    expect(calls.slice(-2)).toEqual(['hint error timeout 0', 'focus action']);
    expect(ctl.pending).toBe(false);
  });

  it('the failure memory survives a retry, and resets on success or ✕', async () => {
    const { ctl, calls, answer } = setup();
    ctl.locate();
    answer().fail({ code: 3 });
    await flush();
    ctl.locate();
    answer().fail({ code: 3 });
    await flush();
    expect(calls.slice(-1)).toEqual(['hint error timeout 1']);
    ctl.closeHint();
    expect(ctl.lastFailure).toBeNull();
    ctl.locate();
    answer().fail({ code: 3 });
    await flush();
    expect(calls.slice(-1)).toEqual(['hint error timeout 0']);
    ctl.locate();
    answer().ok(fix());
    await flush();
    expect(ctl.lastFailure).toBeNull();
    ctl.locate();
    answer().fail({ code: 3 });
    await flush();
    expect(calls.slice(-1)).toEqual(['hint error timeout 0']);
  });

  it('unsupported, invalid and unloaded data', async () => {
    let retry: (() => void) | null = null;
    const a = setup({ afterData: r => ((retry = r), true) });
    a.ctl.locate();
    expect(a.calls).toEqual([]);
    expect(retry).not.toBeNull();
    const b = setup({ supported: () => false });
    b.ctl.locate();
    expect(b.calls.slice(-1)).toEqual(['hint error unsupported 0']);
    const c = setup();
    c.ctl.locate();
    c.answer().ok(fix({ lat: NaN }));
    await flush();
    expect(c.calls.slice(-1)).toEqual(['hint error invalid 0']);
    // The tracker rejects a one-shot with invalid coordinates (InvalidFixError, #423): the same card, at once, not the watchdog's timeout.
    const d = setup();
    d.ctl.locate();
    d.answer().fail(new InvalidFixError());
    await flush();
    expect(d.calls.at(-1)).toBe('hint error invalid 0');
    expect(d.ctl.pending).toBe(false);
  });

  it('on a route ◎ only moves the map, and an error is a toast', async () => {
    const { ctl, calls, answer } = setup({ inRoute: () => true });
    ctl.locate();
    expect(calls).toEqual(['busy true', 'say Getting your location…', 'request locate']);
    answer().ok(fix());
    await flush();
    expect(calls.slice(-2)).toEqual(['busy false', 'route located 25.04']);
    ctl.locateInRoute();
    answer().fail({ code: 3 });
    await flush();
    expect(calls.at(-1)).toMatch(/^toast /);
    expect(ctl.hint).toBeNull();
  });

  it('on a route the watchdog frees ◎ when the request never answers; a late answer is ignored', async () => {
    const { ctl, calls, answer, timers } = setup({ inRoute: () => true });
    ctl.locate();
    expect(timers).toHaveLength(1);
    calls.length = 0;
    timers[0]!();
    expect(calls).toEqual(['busy false', 'you', 'toast Location timed out.']);
    expect(ctl.pending).toBe(false);
    answer().ok(fix());
    await flush();
    expect(calls.filter(c => c.startsWith('route located'))).toHaveLength(0);
    // An answer in time cancels the watchdog, which then does nothing.
    ctl.locateInRoute();
    answer().ok(fix());
    await flush();
    expect(calls.slice(-3)).toEqual(['cancel', 'busy false', 'route located 25.04']);
    calls.length = 0;
    timers[1]!();
    expect(calls).toEqual([]);
  });

  it('location off is its own failure, on the free map and on a route', async () => {
    const d = setup();
    d.ctl.locate();
    d.answer().fail(new LocationOffError());
    await flush();
    expect(d.calls.at(-1)).toBe('hint error off 0');
    expect(d.ctl.lastFailure).toBe('off');
    // ◎ stays off until a fix measured after the failure: an older fix is not you now; a fresh one means location is back.
    const failedAt = Date.now();
    expect(d.ctl.isOff()).toBe(true);
    expect(d.ctl.isOff(failedAt - 60_000)).toBe(true);
    expect(d.ctl.isOff(failedAt + 1_000)).toBe(false);
    d.ctl.locate();
    expect(d.ctl.isOff()).toBe(false); // a request on its way is not off
    const r = setup({ inRoute: () => true });
    r.ctl.locate();
    r.answer().fail(new LocationOffError());
    await flush();
    expect(r.calls.at(-1)).toBe('toast Location is off.');
  });

  it('a refusal reaches the hint with the platform and the permission state after the request', async () => {
    const shown: HintView[] = [];
    const view = { show: (v: HintView | null) => void (v && shown.push(v)), busy: () => {}, hasFocus: () => false, focusAction: () => {} };
    const d = setup({ native: () => 'android', view });
    const ctl = d.ctl;
    ctl.locate();
    d.answer().fail(new NotAllowedError('prompt'));
    await flush();
    expect(shown.at(-1)).toEqual({ kind: 'error', reason: 'denied', repeat: 0, native: true, platform: 'android', permission: 'prompt' });
    ctl.locate();
    d.answer().fail(new NotAllowedError('denied'));
    await flush();
    expect(shown.at(-1)).toMatchObject({ reason: 'denied', repeat: 1, permission: 'denied' });
    // On a route the toast takes the same wording: Android that can still ask is the short line.
    const r = setup({ inRoute: () => true, native: () => 'android' });
    r.ctl.locate();
    r.answer().fail(new NotAllowedError('prompt'));
    await flush();
    expect(r.calls.at(-1)).toBe('toast Location not allowed.');
  });

  it('a fix that arrives after a failed ◎ takes the card away, without moving the map', async () => {
    const { ctl, calls, answer } = setup();
    ctl.locate();
    answer().fail({ code: 3 });
    await flush();
    expect([ctl.hint?.kind, ctl.lastFailure]).toEqual(['error', 'timeout']);
    calls.length = 0;
    ctl.fixArrived({ takenAt: Date.now() });
    expect([ctl.hint, ctl.lastFailure]).toEqual([null, null]);
    expect(calls).toEqual(['hint none']);
    ctl.fixArrived({ takenAt: Date.now() }); // the next fix has nothing to do
    expect(calls).toEqual(['hint none']);
  });

  it('only an approximate location allowed: the area, its stops, and a card that says so until a precise fix comes', async () => {
    const { ctl, calls, answer } = setup({ native: () => 'android' });
    ctl.locate();
    calls.length = 0;
    answer().ok(fix({ accuracyM: 2000, approximate: true }));
    await flush();
    expect(calls).toEqual([
      'cancel',
      'busy false',
      'origin 2000',
      'home',
      'you',
      'centre 25.04,121.51 z12.3',
      'hint error approximate 0', // announced; the nearest stop is not, since the fix cannot tell which it is
    ]);
    expect(ctl.lastFailure).toBeNull();
    calls.length = 0;
    ctl.fixArrived({ takenAt: Date.now(), approximate: true });
    expect(calls).toEqual([]);
    ctl.fixArrived({ takenAt: Date.now() });
    expect(calls).toEqual(['hint none']);
    // ◎ again, now precise: as ever.
    ctl.locate();
    answer().ok(fix());
    await flush();
    expect(calls).toContain('centre 25.04,121.51');
    expect(calls.at(-2)).toBe('hint none');
  });

  it('only an approximate location allowed and no fix at all: the same card, not a timeout', async () => {
    const { ctl, calls, answer } = setup({ native: () => 'ios' });
    ctl.locate();
    answer().fail({ code: 3, approximate: true });
    await flush();
    expect(calls.at(-1)).toBe('hint error approximate 0');
  });

  it('an approximate fix on a route, or asked for by another screen: the same words in a toast', async () => {
    const said = 'toast Precise Location is off. Turn it on in Settings.';
    const r = setup({ inRoute: () => true, native: () => 'ios' });
    r.ctl.locate();
    r.answer().ok(fix({ approximate: true }));
    await flush();
    expect(r.calls.slice(-2)).toEqual(['route located 25.04', said]);
    const p = setup({ native: () => 'ios' });
    p.ctl.locateThen(() => p.calls.push('then'));
    p.answer().ok(fix({ approximate: true }));
    await flush();
    expect(p.calls).toEqual(['request locate', said, 'then']);
  });

  it('a failed request from another screen says why in a toast, with no card, and carries on', async () => {
    const { ctl, calls, answer } = setup({ native: () => 'ios' });
    ctl.locateThen(() => calls.push('then'));
    answer().fail(new LocationOffError());
    await flush();
    expect(calls).toEqual([
      'request locate',
      'toast Location Services is off. Turn it on in Settings → Privacy & Security → Location Services.',
      'then',
    ]);
    expect(ctl.hint).toBeNull();
  });

  it('"location is off" stays until a fix measured after it; a ◎ in flight keeps its own answer', async () => {
    const { ctl, answer } = setup();
    ctl.locate();
    answer().fail(new LocationOffError());
    await flush();
    ctl.fixArrived({ takenAt: Date.now() - 5000 });
    expect(ctl.lastFailure).toBe('off');
    ctl.fixArrived({ takenAt: Date.now() + 1000 });
    expect([ctl.hint, ctl.lastFailure]).toEqual([null, null]);
    ctl.locate();
    ctl.fixArrived({ takenAt: Date.now() + 2000 });
    expect(ctl.pending).toBe(true);
  });

  it('the hint ✕ and a language change', async () => {
    const { ctl, calls, answer } = setup();
    ctl.locate();
    answer().fail({ code: 1 });
    await flush();
    calls.length = 0;
    ctl.relocalize();
    expect(calls).toEqual(['hint error denied 0 quiet']);
    ctl.closeHint();
    expect(calls.slice(1)).toEqual(['hint none', 'you', 'stops']);
    ctl.locate();
    calls.length = 0;
    ctl.relocalize();
    expect(calls).toEqual(['say Getting your location…']);
    ctl.closeHint(); // a request in flight: cleared
    expect(ctl.pending).toBe(false);
  });
});

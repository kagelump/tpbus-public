// `ui_stall`'s attribution of start-up stalls that used to read `work: none` (mostly iOS): the renderer's start-up state, the oldest
// unanswered native call, the first launch of a native build, the span just before the stall, and the turns that name code resumed
// after a native or worker reply.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import { TICK_MS, watchStalls } from '../src/measurement/responsiveness';
import {
  bridgeWaitBucket,
  oldestNativeCall,
  resetNativeCalls,
  watchNativeCalls,
  type CapacitorBridge,
} from '../src/measurement/native-calls';
import {
  firstLaunchOfBuild,
  LAST_BUILD_KEY,
  noteFreshBuild,
  noteRendererState,
  rendererStartup,
  rendererStateOf,
  resetStartupState,
  startupState,
} from '../src/measurement/startup-state';
import { MIN_SPAN_MS, recordWork, work, workDuring, workEndedIn, workTurn } from '../src/measurement/work';

let t = 0;
const busy = (ms: number) => (t += ms);
/** Lets every queued microtask (promise continuations, a turn's hops) run. */
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  t = 0;
  recordWork(true, () => t);
});
afterEach(() => {
  recordWork(false);
  resetNativeCalls();
  resetStartupState();
});

function stallWatch() {
  let tick: (() => void) | undefined;
  const tracked: AnalyticsEvent[] = [];
  watchStalls({
    analytics: { track: e => tracked.push(e) },
    now: () => t,
    setInterval: fn => ((tick = fn), 1),
    clearInterval: () => {},
    visible: () => true,
    onVisibilityChange: () => () => {},
  });
  return { tick: () => tick!(), tracked };
}

/** A fake native bridge: calls wait until `answer` runs, as the native side's reply through `fromNative` does. */
function fakeBridge() {
  const waiting = new Map<number, (v: unknown) => void>();
  let next = 0;
  const cap: CapacitorBridge = {
    nativePromise: () => new Promise(resolve => waiting.set(++next, resolve)),
    fromNative: (...args: unknown[]) => {
      const { id, data } = args[0] as { id: number; data: unknown };
      waiting.get(id)?.(data);
      waiting.delete(id);
    },
  };
  watchNativeCalls(cap, () => t);
  return { cap, answer: (id: number, data: unknown) => cap.fromNative!({ id, data }) };
}

describe('ui_stall start-up context', () => {
  it('a stall while the renderer is initializing and its initialize call is unanswered says so', () => {
    const { cap } = fakeBridge();
    noteRendererState('initializing');
    void cap.nativePromise!('TPBusRenderer', 'initialize', {});
    const s = stallWatch();
    busy(TICK_MS);
    s.tick();
    busy(TICK_MS + 600); // nothing in this page ran: the native side was busy
    s.tick();
    expect(s.tracked[0]?.properties).toMatchObject({
      work: 'none',
      renderer_state: 'initializing',
      bridge_wait: '1s_plus',
      fresh_build: 'unknown',
    });
    expect(cleanEvent(s.tracked[0]!)).toEqual(s.tracked[0]);
  });

  it('an answered call leaves no wait; a page without the native bridge reads unknown', async () => {
    expect(oldestNativeCall()).toBeUndefined();
    expect(bridgeWaitBucket(oldestNativeCall())).toBe('unknown');
    const { cap, answer } = fakeBridge();
    const reply = cap.nativePromise!('TPBusLocation', 'current', {});
    busy(100);
    expect(oldestNativeCall()).toBe(100);
    expect(bridgeWaitBucket(oldestNativeCall())).toBe('under_250ms');
    answer(1, 'ok');
    await expect(reply).resolves.toBe('ok');
    expect(oldestNativeCall()).toBe(0);
    expect(bridgeWaitBucket(0)).toBe('none');
    expect([249, 250, 999, 1000].map(bridgeWaitBucket)).toEqual(['under_250ms', '250ms_1s', '250ms_1s', '1s_plus']);
  });

  it('wraps the bridge once, and leaves a bridge without its functions alone', () => {
    const { cap } = fakeBridge();
    const wrapped = cap.nativePromise;
    watchNativeCalls(cap, () => t);
    expect(cap.nativePromise).toBe(wrapped);
    const bare: CapacitorBridge = {};
    expect(() => watchNativeCalls(bare)).not.toThrow();
    expect(bare).toEqual({});
  });

  it('the renderer state follows its status: initializing, first frame pending, ready, recovering, failed', () => {
    expect(rendererStateOf(null, false)).toBe('initializing');
    expect(rendererStateOf({ phase: 'ready', basemap: 'loading' }, false)).toBe('initializing');
    expect(rendererStateOf(null, true)).toBe('first_frame_pending');
    expect(rendererStateOf({ phase: 'ready', basemap: 'loading' }, true)).toBe('first_frame_pending');
    expect(rendererStateOf({ phase: 'ready', basemap: 'usable' }, true)).toBe('ready');
    expect(rendererStateOf({ phase: 'ready', basemap: 'unavailable' }, true)).toBe('ready');
    expect(rendererStateOf({ phase: 'recovering', basemap: 'usable' }, true)).toBe('recovering');
    expect(rendererStateOf({ phase: 'failed', basemap: 'loading' }, true)).toBe('failed');
    // the map host's probe, as app/platform.ts wires it
    rendererStartup.state(false, null);
    expect(startupState().renderer_state).toBe('initializing');
    rendererStartup.state(true, { phase: 'ready', basemap: 'loading' });
    expect(startupState().renderer_state).toBe('first_frame_pending');
    rendererStartup.state(true, null, true);
    expect(startupState().renderer_state).toBe('failed');
  });

  it('the first launch of a native build is yes once, then no; without a build or storage, unknown', () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(firstLaunchOfBuild(storage, { app_version: '1.2.4', app_build: 1020401 })).toBe('yes');
    expect(kept.get(LAST_BUILD_KEY)).toBe('1020401');
    expect(firstLaunchOfBuild(storage, { app_version: '1.2.4', app_build: 1020401 })).toBe('no');
    expect(firstLaunchOfBuild(storage, { app_version: '1.2.5', app_build: 1020501 })).toBe('yes');
    expect(firstLaunchOfBuild(storage, undefined)).toBe('unknown');
    // Only a version (the shell's build info timed out): unknown, and nothing kept that would read as a new build next launch.
    expect(firstLaunchOfBuild(storage, { app_version: '1.2.5' })).toBe('unknown');
    expect(kept.get(LAST_BUILD_KEY)).toBe('1020501');
    expect(firstLaunchOfBuild(storage, { app_version: '1.2.5', app_build: 1020501 })).toBe('no');
    expect(firstLaunchOfBuild(null, { app_build: 1 })).toBe('unknown');
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
    };
    expect(firstLaunchOfBuild(broken, { app_build: 1 })).toBe('unknown');
    noteFreshBuild('yes');
    const s = stallWatch();
    busy(TICK_MS);
    s.tick();
    busy(TICK_MS + 300);
    s.tick();
    expect(s.tracked[0]?.properties).toMatchObject({ fresh_build: 'yes', renderer_state: 'not_started' });
  });
});

describe('turns: code resumed after a reply', () => {
  it('names the start-up that resumes after a native reply as native_reply', async () => {
    const { cap, answer } = fakeBridge();
    const s = stallWatch();
    busy(TICK_MS);
    s.tick();
    const start = async () => {
      await cap.nativePromise!('TPBusRenderer', 'initialize', {});
      busy(150); // the renderer client's own continuation
      await Promise.resolve();
      busy(300); // the app's start-up after `await mapReady`
    };
    const started = start();
    answer(1, {});
    await started;
    await settle();
    busy(TICK_MS);
    s.tick();
    expect(s.tracked[0]?.properties).toMatchObject({ duration: '200_500ms', work: 'native_reply' });
  });

  it('a newer turn takes over, and a work() span inside a turn keeps its own name', async () => {
    workTurn('native_reply');
    busy(20);
    workTurn('map_init');
    busy(40);
    work('renderer_update', () => busy(100));
    busy(30);
    await settle();
    expect(workDuring(0, 20)).toBe('native_reply');
    expect(workDuring(20, 200)).toBe('renderer_update');
    expect(workDuring(20, 60)).toBe('map_init');
    expect(workDuring(160, 190)).toBe('map_init');
  });

  it('a turn ends after its hops, so a later task is not named by it', async () => {
    workTurn('worker_reply');
    busy(MIN_SPAN_MS + 4);
    await settle();
    busy(500); // a later task
    expect(workDuring(MIN_SPAN_MS + 4, MIN_SPAN_MS + 504)).toBeUndefined();
    expect(workDuring(0, MIN_SPAN_MS)).toBe('worker_reply');
  });

  it('records nothing while recording is off', async () => {
    recordWork(false, () => t);
    workTurn('native_reply');
    busy(100);
    await settle();
    recordWork(true, () => t);
    expect(workDuring(0, 100)).toBeUndefined();
  });

  it('work_before names the span that ended just before a stall no span overlapped', () => {
    const s = stallWatch();
    busy(TICK_MS);
    s.tick();
    busy(100);
    work('quick_stops', () => busy(40));
    busy(TICK_MS - 140);
    s.tick();
    busy(TICK_MS + 300); // unnamed work resumed after the quick stops' read
    s.tick();
    expect(s.tracked[0]?.properties).toMatchObject({ work: 'none', work_before: 'quick_stops' });
    expect(workEndedIn(0, TICK_MS)).toBeUndefined();
  });
});

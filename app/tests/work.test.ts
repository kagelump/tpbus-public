import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import { TICK_MS, watchStalls } from '../src/measurement/responsiveness';
import { instrumentMethod, onOwnTask, recordWork, work, workDuring } from '../src/measurement/work';

let t = 0;
const busy = (ms: number) => (t += ms);
afterEach(() => recordWork(false));

describe('work spans', () => {
  it('records nothing while recording is off, and still runs the work', () => {
    recordWork(false, () => t);
    expect(work('search_index', () => 42)).toBe(42);
    recordWork(true, () => t);
    expect(workDuring(-Infinity, Infinity)).toBeUndefined();
  });

  it('names the work that overlapped a window the most, keeping only the outermost span', () => {
    recordWork(true, () => t);
    t = 0;
    work('eta_apply', () => busy(50));
    work('screen_change', () => {
      busy(10);
      work('stop_sheet', () => busy(300)); // nested: the caller is named
    });
    expect(workDuring(0, 400)).toBe('screen_change');
    expect(workDuring(0, 50)).toBe('eta_apply');
    expect(workDuring(1000, 2000)).toBeUndefined();
  });

  it('keeps the heavy job when many short ones run after it, and drops spans too short to matter', () => {
    recordWork(true, () => t);
    t = 0;
    work('catalog_build', () => busy(600));
    for (let i = 0; i < 40; i++) work('native_event', () => busy(1)); // queued behind the stall, run before the timer check
    expect(workDuring(0, 640)).toBe('catalog_build');
    expect(workDuring(600, 640)).toBeUndefined();
  });

  it('keeps the span when the work throws, and rethrows', () => {
    recordWork(true, () => t);
    t = 0;
    expect(() =>
      work('catalog_build', () => {
        busy(400);
        throw new Error('bad pack');
      }),
    ).toThrow('bad pack');
    expect(workDuring(0, 400)).toBe('catalog_build');
  });

  it('onOwnTask hands a value on in a later task, whose work is named by the turn', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    recordWork(true, () => t);
    t = 0;
    const seen: string[] = [];
    const resumed = Promise.resolve('index')
      .then(onOwnTask('worker_reply'))
      .then(v => {
        busy(100);
        seen.push(v);
      });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(seen).toEqual([]); // not in the settling task's microtasks
    vi.advanceTimersByTime(0);
    await resumed;
    expect(seen).toEqual(['index']);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(workDuring(0, 100)).toBe('worker_reply');
  });

  it('wraps a prototype method, keeping this and the return value', () => {
    class Sheet {
      rows = 3;
      render(extra: number) {
        busy(250);
        return this.rows + extra;
      }
    }
    instrumentMethod(Sheet.prototype, 'render', 'stop_sheet');
    recordWork(true, () => t);
    t = 0;
    expect(new Sheet().render(1)).toBe(4);
    expect(workDuring(0, 250)).toBe('stop_sheet');
  });
});

it('a stall carries the work it overlapped and the app state', () => {
  recordWork(true, () => t);
  t = 0;
  let tick: (() => void) | undefined;
  const tracked: AnalyticsEvent[] = [];
  watchStalls({
    analytics: { track: e => tracked.push(e) },
    now: () => t,
    setInterval: fn => ((tick = fn), 1),
    clearInterval: () => {},
    visible: () => true,
    onVisibilityChange: () => () => {},
    context: () => ({ screen: 'stop', riding: 'no', camera_moving: 'yes', catalog: 'ready' }),
  });
  t += TICK_MS;
  tick!();
  work('worker_message', () => busy(700)); // the timer could not run meanwhile
  t += TICK_MS;
  tick!();
  expect(tracked).toEqual([
    {
      name: 'ui_stall',
      properties: {
        duration: '500ms_1s',
        phase: 'startup',
        work: 'worker_message',
        screen: 'stop',
        riding: 'no',
        camera_moving: 'yes',
        catalog: 'ready',
        work_before: 'worker_message',
        renderer_state: 'not_started',
        bridge_wait: 'unknown',
        fresh_build: 'unknown',
      },
    },
  ]);
  expect(cleanEvent(tracked[0]!)).toEqual(tracked[0]);
});

it('a context read that throws still sends the stall, as unknown', () => {
  recordWork(true, () => t);
  t = 0;
  let tick: (() => void) | undefined;
  const tracked: AnalyticsEvent[] = [];
  watchStalls({
    analytics: { track: e => tracked.push(e) },
    now: () => t,
    setInterval: fn => ((tick = fn), 1),
    clearInterval: () => {},
    visible: () => true,
    onVisibilityChange: () => () => {},
    context: () => {
      throw new Error('not ready');
    },
  });
  t += TICK_MS;
  tick!();
  t += TICK_MS + 300;
  tick!();
  expect(tracked[0]).toMatchObject({ properties: { work: 'none', screen: 'unknown', riding: 'unknown', catalog: 'unknown' } });
  expect(cleanEvent(tracked[0]!)).not.toBeNull();
});

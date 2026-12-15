// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import {
  MAX_STALLS,
  MAX_TAPS,
  STARTUP_MS,
  TICK_MS,
  phaseAt,
  stallBucket,
  watchSearchTaps,
  watchStalls,
} from '../src/measurement/responsiveness';

function clock(track: (e: AnalyticsEvent) => void = () => {}) {
  let t = 0;
  let tick: (() => void) | undefined;
  let visibility: (() => void) | undefined;
  let visible = true;
  const tracked: AnalyticsEvent[] = [];
  const watch = watchStalls({
    analytics: {
      track: e => {
        track(e);
        tracked.push(e);
      },
    },
    now: () => t,
    setInterval: fn => ((tick = fn), 1),
    clearInterval: () => (tick = undefined),
    visible: () => visible,
    onVisibilityChange: fn => ((visibility = fn), () => (visibility = undefined)),
  });
  /** The next timer check runs `ms` after the previous one. */
  const run = (ms: number) => {
    t += ms;
    tick?.();
  };
  const hide = (hidden: boolean) => {
    visible = !hidden;
    visibility?.();
  };
  /** The page is frozen without a visibility event (iOS can suspend a visible WebView). */
  const freeze = (frozen: boolean) => (visible = !frozen);
  return {
    watch,
    run,
    hide,
    freeze,
    tracked,
    advance: (ms: number) => (t += ms),
    running: () => tick !== undefined,
    listening: () => visibility !== undefined,
  };
}

describe('stall watch', () => {
  it('buckets durations and names the phase', () => {
    expect([199, 200, 499, 500, 999, 1000, 60_000].map(ms => (ms >= 200 ? stallBucket(ms) : 'none'))).toEqual([
      'none',
      '200_500ms',
      '200_500ms',
      '500ms_1s',
      '500ms_1s',
      '1s_plus',
      '1s_plus',
    ]);
    expect([phaseAt(0), phaseAt(STARTUP_MS - 1), phaseAt(STARTUP_MS)]).toEqual(['startup', 'startup', 'running']);
  });

  it('reports a timer check that lands 200 ms late or more, with the phase it started in', () => {
    const c = clock();
    c.run(TICK_MS);
    c.run(TICK_MS + 199); // under the bar
    expect(c.tracked).toEqual([]);
    c.run(TICK_MS + 700);
    for (let i = 0; i <= STARTUP_MS / TICK_MS; i++) c.run(TICK_MS); // into the running phase, without stalls
    c.run(TICK_MS + 1500);
    expect(c.tracked).toMatchObject([
      { name: 'ui_stall', properties: { duration: '500ms_1s', phase: 'startup' } },
      { name: 'ui_stall', properties: { duration: '1s_plus', phase: 'running' } },
    ]);
    expect(c.tracked.every(e => cleanEvent(e) !== null)).toBe(true);
  });

  it('sends at most a few stalls per page load', () => {
    const c = clock();
    for (let i = 0; i < MAX_STALLS + 3; i++) c.run(TICK_MS + 600);
    expect(c.tracked).toHaveLength(MAX_STALLS);
  });

  it('stops while the page is hidden, and a background gap is not a stall', () => {
    const c = clock();
    c.run(TICK_MS);
    c.hide(true);
    expect(c.running()).toBe(false);
    c.advance(30_000);
    c.hide(false);
    c.run(TICK_MS);
    expect(c.running()).toBe(true);
    expect(c.tracked).toEqual([]);
    c.watch.stop();
    expect(c.running()).toBe(false);
    expect(c.listening()).toBe(false);
  });

  it('does not count a suspension as a stall, with or without a visibility event', () => {
    const c = clock();
    c.run(TICK_MS);
    c.run(TICK_MS + 60_000); // resumed after a long freeze while still "visible"
    c.freeze(true);
    c.run(TICK_MS + 900); // a check while frozen measures nothing
    c.freeze(false);
    c.run(TICK_MS);
    c.run(TICK_MS);
    expect(c.tracked).toEqual([]);
  });

  it('keeps going when analytics throws, without repeating the stall or spending the cap', () => {
    let fail = true;
    const c = clock(() => {
      if (fail) throw new Error('down');
    });
    c.run(TICK_MS);
    c.run(TICK_MS + 600);
    c.run(TICK_MS);
    fail = false;
    for (let i = 0; i < MAX_STALLS; i++) c.run(TICK_MS + 600);
    expect(c.tracked).toHaveLength(MAX_STALLS); // the failed attempt neither repeated nor counted: the full cap still delivered
  });
});

describe('search tap watch', () => {
  function setup(engagedAfterTap = true) {
    const input = document.createElement('input');
    let t = 1000;
    let engaged = false;
    const timers: (() => void)[] = [];
    const tracked: AnalyticsEvent[] = [];
    const watch = watchSearchTaps({
      analytics: { track: e => tracked.push(e) },
      input,
      now: () => t,
      setTimeout: fn => timers.push(fn),
      engaged: () => engaged,
    });
    /** A tap that happened at `at` and that the page handles now. */
    const tap = (at: number, handledAt: number) => {
      t = handledAt;
      const event = new PointerEvent('pointerup', { isPrimary: true, button: 0 });
      Object.defineProperty(event, 'timeStamp', { value: at });
      input.dispatchEvent(event);
      engaged = engagedAfterTap;
      timers.splice(0).forEach(fn => fn());
    };
    return { tap, tracked, watch, setEngaged: (v: boolean) => (engaged = v) };
  }

  it('says nothing about a tap that opened search promptly', () => {
    const s = setup();
    s.tap(1000, 1050);
    expect(s.tracked).toEqual([]);
  });

  it('reports a tap the page handled late', () => {
    const s = setup();
    s.tap(2000, 2400);
    expect(s.tracked).toEqual([{ name: 'search_tap_unresponsive', properties: { symptom: 'late', phase: 'startup', work: 'none' } }]);
    expect(cleanEvent(s.tracked[0]!)).not.toBeNull();
  });

  it('reports a tap that did not open search', () => {
    const s = setup(false);
    s.tap(STARTUP_MS + 1, STARTUP_MS + 20);
    expect(s.tracked).toEqual([{ name: 'search_tap_unresponsive', properties: { symptom: 'no_focus', phase: 'running', work: 'none' } }]);
  });

  it('does not trust a timestamp on another clock', () => {
    const s = setup();
    s.tap(Date.now(), 2000); // an epoch timestamp: hugely negative delay
    s.tap(-60_000, 2000); // or a skewed one: a huge delay
    expect(s.tracked).toEqual([]);
  });

  it('sends at most a few tap events per page load', () => {
    const s = setup(false);
    for (let i = 0; i < MAX_TAPS + 3; i++) s.tap(1000, 1600);
    expect(s.tracked).toHaveLength(MAX_TAPS);
  });

  it('ignores taps while search is already in use, and stops listening', () => {
    const s = setup(false);
    s.setEngaged(true);
    s.tap(1000, 1600);
    expect(s.tracked).toEqual([]);
    s.watch.stop();
    s.setEngaged(false);
    s.tap(1000, 1600);
    expect(s.tracked).toEqual([]);
  });
});

it('the analytics port tracks the new events', () => {
  const track = vi.fn();
  watchSearchTaps({ analytics: { track }, input: document.createElement('input'), now: () => 0, setTimeout: () => 0, engaged: () => true });
  const stall = {
    duration: '1s_plus',
    phase: 'running',
    work: 'none',
    screen: 'map',
    riding: 'no',
    camera_moving: 'no',
    catalog: 'ready',
    work_before: 'native_reply',
    renderer_state: 'first_frame_pending',
    bridge_wait: '250ms_1s',
    fresh_build: 'yes',
  } as const;
  expect(cleanEvent({ name: 'ui_stall', properties: stall })).not.toBeNull();
  expect(
    cleanEvent({ name: 'search_tap_unresponsive', properties: { symptom: 'no_focus', phase: 'startup', work: 'none' } }),
  ).not.toBeNull();
  expect(track).not.toHaveBeenCalled();
});

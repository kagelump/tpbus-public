import { describe, expect, it } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import { SessionSummary, durationBucket, formFactor, launchBucket } from '../src/measurement/session-summary';

function setup() {
  const events: AnalyticsEvent[] = [];
  let t = 0;
  const state = { location: 'ok' as const, lang: 'zh' as const, lowPower: false, favorites: 3 };
  const summary = new SessionSummary({ analytics: { track: e => void events.push(e) }, now: () => t, state: () => state });
  return { summary, events, advance: (ms: number) => (t += ms) };
}

const stall = (duration: '200_500ms' | '500ms_1s' | '1s_plus', work: 'search_index' | 'none' = 'none'): AnalyticsEvent => ({
  name: 'ui_stall',
  properties: {
    duration,
    phase: 'startup',
    work,
    screen: 'map',
    riding: 'no',
    camera_moving: 'no',
    catalog: 'ready',
    work_before: 'map_init',
    renderer_state: 'initializing',
    bridge_wait: '1s_plus',
    fresh_build: 'yes',
  },
});
const searchEnded: AnalyticsEvent = {
  name: 'search_ended',
  properties: { mode: 'text', outcome: 'chose', chosen: 'stop', rank: '1', last: 'results', saw_empty: 'no' },
};

describe('session summary', () => {
  it('buckets durations and launch times', () => {
    expect([-1, 0, 9_999, 10_000, 60_000, 300_000, 900_000].map(durationBucket)).toEqual([
      'unknown',
      'under_10s',
      'under_10s',
      '10s_1m',
      '1_5m',
      '5_15m',
      '15m_plus',
    ]);
    expect([undefined, 999, 1000, 2000, 4000].map(launchBucket)).toEqual(['unknown', 'under_1s', '1_2s', '2_4s', '4s_plus']);
  });

  it('folds stalls and search taps into one app_session, passes every other event on, and sends once per session', () => {
    const { summary, events, advance } = setup();
    summary.launched(1500);
    summary.launched(9000); // a later renderer fallback keeps the first
    summary.track(stall('200_500ms', 'search_index'));
    summary.track(stall('1s_plus', 'search_index'));
    summary.track(stall('500ms_1s'));
    summary.track({ name: 'search_tap_unresponsive', properties: { symptom: 'late', phase: 'startup', work: 'none' } });
    summary.track(searchEnded);
    summary.use('route');
    summary.use('timetable');
    summary.use('map'); // not a feature
    advance(90_000);
    summary.end();
    summary.end(); // pagehide after visibilitychange: still one
    expect(events.map(e => e.name)).toEqual(['search_ended', 'app_session']);
    const session = events[1]!;
    expect(session.properties).toEqual({
      start: 'cold',
      duration: '1_5m',
      launch: '1_2s',
      used_search: 'yes',
      used_stop: 'no',
      used_route: 'yes',
      used_plan: 'no',
      used_timetable: 'yes',
      used_bikes: 'no',
      used_metro: 'no',
      used_reminder: 'no',
      searches: '1',
      stalls: '2_4',
      worst_stall: '1s_plus',
      stall_work: 'search_index',
      stall_screen: 'map',
      stall_phase: 'startup',
      stall_before: 'map_init',
      stall_renderer: 'initializing',
      stall_bridge: '1s_plus',
      stall_fresh: 'yes',
      tap_issues: '1_plus',
      location: 'ok',
      lang: 'zh',
      low_power: 'no',
      favorites: '1_5',
      ended: 'hidden',
      form_factor: 'unknown',
      reduced_motion: 'no',
      clock_off: 'unknown',
    });
    expect(cleanEvent(session)).toEqual(session);
  });

  it('starts a warm session on resume with fresh counts and no launch time', () => {
    const { summary, events, advance } = setup();
    summary.use('stop');
    summary.track(stall('1s_plus'));
    summary.end();
    summary.resume();
    summary.resume();
    advance(5_000);
    summary.track({
      name: 'reminder_start_failed',
      properties: { cause: 'permission' },
    });
    summary.end();
    expect(events.filter(e => e.name === 'app_session').map(e => e.properties)).toMatchObject([
      { start: 'cold', launch: 'unknown', used_stop: 'yes', stalls: '1' },
      { start: 'warm', launch: 'none', duration: 'under_10s', used_stop: 'no', used_reminder: 'yes', stalls: '0', worst_stall: 'none' },
    ]);
  });

  it('buckets the screen and reads the display and device clock', () => {
    expect([NaN, 0, 390, 479, 480, 599, 600, 1024].map(formFactor)).toEqual([
      'unknown',
      'unknown',
      'phone',
      'phone',
      'large',
      'large',
      'tablet',
      'tablet',
    ]);
    const events: AnalyticsEvent[] = [];
    const clock = { offsetMs: 5 * 60_000, errorMs: 1000, at: 0 };
    const summary = new SessionSummary({
      analytics: { track: e => void events.push(e) },
      now: () => 0,
      state: () => ({ location: 'ok', lang: 'en', lowPower: false, favorites: 0, clock }),
      display: () => ({ shortSide: 700, reducedMotion: true }),
    });
    summary.end('left');
    expect(events[0]!.properties).toMatchObject({ ended: 'left', form_factor: 'tablet', reduced_motion: 'yes', clock_off: 'yes' });
  });

  it('keeps a copy of the open session and sends it at the next launch when the app was killed in the foreground', () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (v: string | null) => void (kept = v) };
    const first: AnalyticsEvent[] = [];
    let t = 0;
    const state = () => ({ location: 'ok' as const, lang: 'zh' as const, lowPower: false, favorites: 0 });
    const killed = new SessionSummary({ analytics: { track: e => void first.push(e) }, now: () => t, state, store });
    killed.launched(800);
    t = 120_000;
    killed.use('plan');
    expect(kept).not.toBeNull(); // nothing sent: the process dies here
    expect(first).toEqual([]);

    const events: AnalyticsEvent[] = [];
    const next = new SessionSummary({ analytics: { track: e => void events.push(e) }, now: () => t, state, store });
    next.sendRestored();
    next.sendRestored(); // once
    expect(events).toHaveLength(1);
    expect(events[0]!.properties).toMatchObject({
      ended: 'restored',
      start: 'cold',
      launch: 'under_1s',
      used_plan: 'yes',
      duration: '1_5m',
    });
    expect(cleanEvent(events[0]!)).toEqual(events[0]);
    // The new session sends normally and drops its copy.
    next.end();
    expect(events.map(e => e.properties)).toMatchObject([{ ended: 'restored' }, { ended: 'hidden', used_plan: 'no' }]);
    expect(kept).toBeNull();
  });

  it('sends a kept session first if the new one ends before the restore timer; a damaged copy is dropped on the way out', () => {
    for (const damaged of [JSON.stringify({ start: 'cold' }), '{not json', '3']) {
      let kept: string | null = damaged;
      const store = { read: () => kept, write: (v: string | null) => void (kept = v) };
      const events: AnalyticsEvent[] = [];
      const state = () => ({ location: 'ok' as const, lang: 'zh' as const, lowPower: false, favorites: 0 });
      // The release build's analytics port cleans every event (analytics/index.ts): a partial summary does not pass.
      const analytics = { track: (e: AnalyticsEvent) => void (cleanEvent(e) && events.push(e)) };
      new SessionSummary({ analytics, now: () => 0, state, store }).end();
      expect(events.map(e => e.properties)).toMatchObject([{ ended: 'hidden' }]);
      expect(kept).toBeNull();
    }
  });

  it('does not send a restored session twice when the next launch is killed before it changes', () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (v: string | null) => void (kept = v) };
    const state = () => ({ location: 'ok' as const, lang: 'zh' as const, lowPower: false, favorites: 0 });
    const sent: AnalyticsEvent[] = [];
    const analytics = { track: (e: AnalyticsEvent) => void sent.push(e) };
    new SessionSummary({ analytics, now: () => 0, state, store }).use('stop'); // killed
    new SessionSummary({ analytics, now: () => 0, state, store }).sendRestored(); // killed again, nothing used
    new SessionSummary({ analytics, now: () => 0, state, store }).sendRestored();
    expect(sent.map(e => e.properties)).toMatchObject([
      { ended: 'restored', used_stop: 'yes' },
      { ended: 'restored', used_stop: 'no' },
    ]);
    expect(sent).toHaveLength(2);
  });
});

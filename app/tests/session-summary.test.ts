import { describe, expect, it } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import { SessionSummary, durationBucket, launchBucket } from '../src/measurement/session-summary';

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
});

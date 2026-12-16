// One `app_session` per foreground session: sent when the app goes to the background (or the page is left), it says how long the
// session was, how fast a cold launch reached the map, which parts of the app were used, how many searches ran, and how the page
// held up (stalls and unanswered search taps, folded in here instead of one event each). Chosen by Ryan on 2026-12-15 to answer
// active users, feature use and responsiveness for about one event a session. Every field is a fixed bucket or yes/no: never a
// place, a route, a stop, a query or a time of day.
import type { Analytics, AnalyticsEvent } from '../analytics';
import type { LocateAvailability } from '../core/location/locate-cycle';

type Props = Extract<AnalyticsEvent, { name: 'app_session' }>['properties'];
type Stall = Extract<AnalyticsEvent, { name: 'ui_stall' }>['properties'];

/** What the session can say it used. Screens come from the router; the rest from the feature that owns them. */
export type SessionFeature = 'search' | 'stop' | 'route' | 'plan' | 'timetable' | 'bikes' | 'metro' | 'reminder';
const FEATURES: readonly SessionFeature[] = ['search', 'stop', 'route', 'plan', 'timetable', 'bikes', 'metro', 'reminder'];

export interface SessionSummaryDeps {
  /** Where `app_session` and every other event goes (the release build's analytics port). */
  analytics: Analytics;
  /** Milliseconds on a steady clock (performance.now). */
  now(): number;
  /** Settings and state read once, when the session is sent. */
  state(): { location: LocateAvailability | 'unknown'; lang: 'zh' | 'en'; lowPower: boolean; favorites: number };
}

const STALL_ORDER: readonly Stall['duration'][] = ['200_500ms', '500ms_1s', '1s_plus'];

export const durationBucket = (ms: number): Props['duration'] =>
  !(ms >= 0) ? 'unknown' : ms < 10_000 ? 'under_10s' : ms < 60_000 ? '10s_1m' : ms < 300_000 ? '1_5m' : ms < 900_000 ? '5_15m' : '15m_plus';
export const launchBucket = (ms: number | undefined): Props['launch'] =>
  ms === undefined ? 'unknown' : !(ms >= 0) ? 'unknown' : ms < 1000 ? 'under_1s' : ms < 2000 ? '1_2s' : ms < 4000 ? '2_4s' : '4s_plus';
export const countBucket = (n: number): Props['searches'] => (n < 1 ? '0' : n < 2 ? '1' : n < 5 ? '2_4' : '5_plus');
const favoritesBucket = (n: number): Props['favorites'] => (n < 1 ? '0' : n < 6 ? '1_5' : '6_plus');

/**
 * An Analytics port in front of the release build's: it passes every event on except the per-stall and per-tap responsiveness events,
 * which it counts into the session's summary, and sends `app_session` at each session's end.
 */
export class SessionSummary implements Analytics {
  private cold = true;
  private startedAt: number;
  private launchMs: number | undefined;
  private used = new Set<SessionFeature>();
  private searches = 0;
  private stalls = 0;
  private worst: Stall | null = null;
  private taps = 0;
  private open = true;

  constructor(private readonly d: SessionSummaryDeps) {
    this.startedAt = d.now();
  }

  track(event: AnalyticsEvent): void {
    if (event.name === 'ui_stall') {
      this.stalls++;
      if (!this.worst || STALL_ORDER.indexOf(event.properties.duration) > STALL_ORDER.indexOf(this.worst.duration))
        this.worst = event.properties;
      return;
    }
    if (event.name === 'search_tap_unresponsive') {
      this.taps++;
      return;
    }
    if (event.name === 'search_ended') this.searches++;
    if (event.name === 'reminder_ride' || event.name === 'reminder_start_failed') this.used.add('reminder');
    this.d.analytics.track(event);
  }

  /** A part of the app was used in this session. */
  use(feature: SessionFeature | string): void {
    if ((FEATURES as readonly string[]).includes(feature)) this.used.add(feature as SessionFeature);
  }

  /** The cold launch reached the map, `ms` after the page started. Later calls (a renderer fallback) keep the first. */
  launched(ms: number): void {
    this.launchMs ??= ms;
  }

  /** The app came to the foreground: a new (warm) session starts, unless one is already open. */
  resume(): void {
    if (this.open) return;
    this.open = true;
    this.startedAt = this.d.now();
  }

  /** The app went to the background or the page is going away: send this session's summary once, and start counting afresh. */
  end(): void {
    if (!this.open) return;
    this.open = false;
    let state: ReturnType<SessionSummaryDeps['state']>;
    try {
      state = this.d.state();
    } catch {
      state = { location: 'unknown', lang: 'zh', lowPower: false, favorites: 0 };
    }
    const flag = (f: SessionFeature) => (this.used.has(f) ? 'yes' : 'no');
    const properties: Props = {
      start: this.cold ? 'cold' : 'warm',
      duration: durationBucket(this.d.now() - this.startedAt),
      launch: this.cold ? launchBucket(this.launchMs) : 'none',
      used_search: this.searches > 0 ? 'yes' : flag('search'),
      used_stop: flag('stop'),
      used_route: flag('route'),
      used_plan: flag('plan'),
      used_timetable: flag('timetable'),
      used_bikes: flag('bikes'),
      used_metro: flag('metro'),
      used_reminder: flag('reminder'),
      searches: countBucket(this.searches),
      stalls: countBucket(this.stalls),
      worst_stall: this.worst?.duration ?? 'none',
      stall_work: this.worst?.work ?? 'none',
      stall_screen: this.worst?.screen ?? 'none',
      stall_phase: this.worst?.phase ?? 'none',
      stall_before: this.worst?.work_before ?? 'none',
      stall_renderer: this.worst?.renderer_state ?? 'none',
      stall_bridge: this.worst?.bridge_wait ?? 'none',
      stall_fresh: this.worst?.fresh_build ?? 'none',
      tap_issues: this.taps ? '1_plus' : '0',
      location: state.location,
      lang: state.lang,
      low_power: state.lowPower ? 'yes' : 'no',
      favorites: favoritesBucket(state.favorites),
    };
    this.cold = false;
    this.used = new Set();
    this.searches = this.stalls = this.taps = 0;
    this.worst = null;
    try {
      this.d.analytics.track({ name: 'app_session', properties });
    } catch {
      // telemetry only
    }
  }
}

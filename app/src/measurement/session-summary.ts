// One `app_session` per foreground session: sent when the app goes to the background (or the page is left), it says how long the
// session was, how fast a cold launch reached the map, which parts of the app were used, how many searches ran, and how the page
// held up (stalls and unanswered search taps, folded in here instead of one event each). Chosen by Ryan on 2026-12-15 to answer
// active users, feature use and responsiveness for about one event a session. Every field is a fixed bucket or yes/no: never a
// place, a route, a stop, a query or a time of day.
import type { Analytics, AnalyticsEvent } from '../analytics';
import type { LocateAvailability } from '../core/location/locate-cycle';
import { deviceClockAhead, deviceClockBehind, type DeviceClockEstimate } from '../core/device-clock';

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
  /** Settings and state read when the session is sent (and for the copy kept while it runs). `clock`: the device clock estimate, if any. */
  state(): {
    location: LocateAvailability | 'unknown';
    lang: 'zh' | 'en';
    lowPower: boolean;
    favorites: number;
    clock?: DeviceClockEstimate | null;
  };
  /** The screen's shorter side (CSS px) and the reduced-motion setting; the page's own by default. */
  display?(): { shortSide: number; reducedMotion: boolean };
  /**
   * Where the open session's copy is kept, so a session the app never got to send (killed or crashed in the foreground) is sent at the
   * next launch. `read` gives what the previous page load left; `write(null)` drops it.
   */
  store?: { read(): string | null; write(value: string | null): void };
}

type State = ReturnType<SessionSummaryDeps['state']>;
const NO_STATE: State = { location: 'unknown', lang: 'zh', lowPower: false, favorites: 0 };

const pageDisplay = () => ({
  shortSide: typeof screen === 'object' ? Math.min(screen.width, screen.height) : NaN,
  reducedMotion: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
});
export const formFactor = (shortSide: number): Props['form_factor'] =>
  !(shortSide > 0) ? 'unknown' : shortSide < 480 ? 'phone' : shortSide < 600 ? 'large' : 'tablet';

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
  /** The summary a previous page load kept but never sent, until `sendRestored`. */
  private restored: AnalyticsEvent | null = null;

  constructor(private readonly d: SessionSummaryDeps) {
    this.startedAt = d.now();
    try {
      const kept = d.store?.read();
      // Sent through analytics, whose cleanEvent drops a copy this bundle cannot read whole (an older bundle's, a damaged one).
      const properties: unknown = kept ? JSON.parse(kept) : null;
      this.restored =
        properties && typeof properties === 'object'
          ? { name: 'app_session', properties: { ...(properties as Props), ended: 'restored' } }
          : null;
    } catch {
      this.restored = null;
    }
  }

  /** Send the session a previous page load kept but never sent (once analytics has started; dropped if it is off). */
  sendRestored(): void {
    const event = this.restored;
    this.restored = null;
    if (!event) return;
    this.send(event);
    // Its copy is replaced now, so a kill before this session's first change cannot send it twice.
    if (this.open) this.checkpoint();
    else
      try {
        this.d.store?.write(null);
      } catch {
        // telemetry only
      }
  }

  /** Keep a copy of the open session (its summary as of now), so it outlives a kill. Called on each change and now and then. */
  checkpoint(): void {
    if (!this.open || !this.d.store) return;
    try {
      this.d.store.write(JSON.stringify(this.summary('restored')));
    } catch {
      // telemetry only
    }
  }

  track(event: AnalyticsEvent): void {
    if (event.name === 'ui_stall') {
      this.stalls++;
      if (!this.worst || STALL_ORDER.indexOf(event.properties.duration) > STALL_ORDER.indexOf(this.worst.duration))
        this.worst = event.properties;
      return this.checkpoint();
    }
    if (event.name === 'search_tap_unresponsive') {
      this.taps++;
      return this.checkpoint();
    }
    if (event.name === 'search_ended') this.searches++;
    if (event.name === 'reminder_ride' || event.name === 'reminder_start_failed') this.used.add('reminder');
    this.d.analytics.track(event);
    this.checkpoint();
  }

  /** A part of the app was used in this session. */
  use(feature: SessionFeature | string): void {
    if (!(FEATURES as readonly string[]).includes(feature) || this.used.has(feature as SessionFeature)) return;
    this.used.add(feature as SessionFeature);
    this.checkpoint();
  }

  /** The cold launch reached the map, `ms` after the page started. Later calls (a renderer fallback) keep the first. */
  launched(ms: number): void {
    if (this.launchMs !== undefined) return;
    this.launchMs = ms;
    this.checkpoint();
  }

  /** The app came to the foreground: a new (warm) session starts, unless one is already open. */
  resume(): void {
    if (this.open) return;
    this.open = true;
    this.startedAt = this.d.now();
    this.checkpoint();
  }

  /**
   * The app went to the background (`hidden`) or the page is going away (`left`): send this session's summary once, and start counting
   * afresh. A session kept by a previous page load goes first.
   */
  end(how: 'hidden' | 'left' = 'hidden'): void {
    if (!this.open) return;
    this.sendRestored();
    const properties = this.summary(how);
    this.open = false;
    this.cold = false;
    this.used = new Set();
    this.searches = this.stalls = this.taps = 0;
    this.worst = null;
    try {
      this.d.store?.write(null);
    } catch {
      // telemetry only
    }
    this.send({ name: 'app_session', properties });
  }

  private send(event: AnalyticsEvent): void {
    try {
      this.d.analytics.track(event);
    } catch {
      // telemetry only
    }
  }

  /** The open session's summary as of now. */
  private summary(ended: Props['ended']): Props {
    let state: State;
    try {
      state = this.d.state();
    } catch {
      state = NO_STATE;
    }
    let display: { shortSide: number; reducedMotion: boolean };
    try {
      display = (this.d.display ?? pageDisplay)();
    } catch {
      display = { shortSide: NaN, reducedMotion: false };
    }
    const flag = (f: SessionFeature) => (this.used.has(f) ? 'yes' : 'no');
    return {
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
      ended,
      form_factor: formFactor(display.shortSide),
      reduced_motion: display.reducedMotion ? 'yes' : 'no',
      clock_off: state.clock == null ? 'unknown' : deviceClockAhead(state.clock) || deviceClockBehind(state.clock) ? 'yes' : 'no',
    };
  }
}

/** Where the open session's copy is kept between page loads (`SessionSummaryDeps.store`). */
export const OPEN_SESSION_KEY = 'tpbus.analytics.open-session';
/** The kept session of a previous page load is sent this long after start, when the sharing switch has been read (up to 3 s). */
export const RESTORED_SEND_MS = 10_000;
/** How often the open session's copy is refreshed while the app is in view, so a killed session's duration stays close. */
export const CHECKPOINT_MS = 60_000;

/** The page's own storage for the open session's copy. */
export const pageStore: NonNullable<SessionSummaryDeps['store']> = {
  read: () => localStorage.getItem(OPEN_SESSION_KEY),
  write: v => (v === null ? localStorage.removeItem(OPEN_SESSION_KEY) : localStorage.setItem(OPEN_SESSION_KEY, v)),
};

/** On the page: send a previous page load's kept session once analytics has started, and refresh the open one's copy while in view. */
export function keepSession(s: Pick<SessionSummary, 'sendRestored' | 'checkpoint'>): void {
  setTimeout(() => s.sendRestored(), RESTORED_SEND_MS);
  setInterval(() => document.visibilityState === 'visible' && s.checkpoint(), CHECKPOINT_MS);
}

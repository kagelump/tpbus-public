// The release build's usage summary (measurement/session-summary) and responsiveness watches (measurement/responsiveness), wired to
// the page: the app's foreground sessions follow page visibility, screens come from the router, and the stall and search-tap watches
// run only while analytics is on. Moved out of bootstrap.ts so the app root stays within its size limit.
import type { Analytics, AnalyticsEvent } from '../analytics';
import type { SessionFeature, SessionSummary, SessionSummaryDeps } from '../measurement/session-summary';
import { watchSearchTaps, watchStalls, type StallContext } from '../measurement/responsiveness';
import { recordWork } from '../measurement/work';

export interface UsageDeps {
  /** The release build's analytics, and `onLeave` to send the summary as the page is left, before telemetry stops. */
  telemetry: { analytics: Analytics; onLeave(fn: () => void): void };
  state: SessionSummaryDeps['state'];
  /** The mounted screen, and its changes. */
  screen: { get(): { mounted: string }; subscribe(fn: (s: { mounted: string }) => void): unknown };
}

/** The usage port feature owners get instead of the release build's own analytics. */
export interface Usage extends Analytics {
  use(feature: SessionFeature): void;
  launched(ms: number): void;
}

/**
 * The session summary, loaded as its own chunk so the launch bundle carries none of it; until it is in (a few milliseconds), what it
 * is told waits in order.
 */
export function wireUsage(d: UsageDeps, load = () => import('../measurement/session-summary')): Usage {
  let summary: SessionSummary | null = null;
  const waiting: ((s: SessionSummary) => void)[] = [];
  const later = (fn: (s: SessionSummary) => void) => (summary ? fn(summary) : void waiting.push(fn));
  void load().then(
    m => {
      summary = new m.SessionSummary({
        analytics: d.telemetry.analytics,
        now: () => performance.now(),
        state: d.state,
        store: m.pageStore,
      });
      for (const fn of waiting.splice(0)) fn(summary);
      m.keepSession(summary);
    },
    () => {
      // No summary this page load: events go straight on, as they did before the summary existed.
      summary = passThrough(d.telemetry.analytics);
      for (const fn of waiting.splice(0)) fn(summary);
    },
  );
  later(s => s.use(d.screen.get().mounted));
  d.screen.subscribe(st => later(s => s.use(st.mounted)));
  // A warm session starts on the screen that was left open, so that screen counts as used.
  document.addEventListener('visibilitychange', () =>
    later(s => (document.visibilityState === 'visible' ? (s.resume(), s.use(d.screen.get().mounted)) : s.end('hidden'))),
  );
  d.telemetry.onLeave(() => later(s => s.end('left')));
  // The route sheet's "Today's timetable" is a <details>: its toggle does not bubble, so listen while it is captured.
  document.addEventListener(
    'toggle',
    e => (e.target as HTMLDetailsElement)?.matches?.('details[data-route-timetable][open]') && later(s => s.use('timetable')),
    true,
  );
  return {
    track: event => later(s => s.track(event)),
    use: feature => later(s => s.use(feature)),
    launched: ms => later(s => s.launched(ms)),
  };
}

/** Stands in for the summary when its chunk cannot load: forwards events, folds nothing, sends no app_session. */
function passThrough(analytics: Analytics): SessionSummary {
  const noop = () => {};
  return {
    track: (event: AnalyticsEvent) => analytics.track(event),
    use: noop,
    launched: noop,
    resume: noop,
    end: noop,
    sendRestored: noop,
    checkpoint: noop,
  } as unknown as SessionSummary;
}

export interface ResponsivenessDeps {
  analytics: Analytics;
  /** Whether analytics is on now. */
  on(): boolean;
  searchInput: HTMLElement;
  searchEngaged(): boolean;
  stallContext(): Partial<StallContext>;
}

/** Start or stop the stall and search-tap watches to match analytics; call again whenever it may have changed. */
export function responsivenessSync(d: ResponsivenessDeps): () => void {
  let stops: (() => void)[] = [];
  return () => {
    const on = d.on();
    if (on && !stops.length) {
      recordWork(true);
      const stalls = watchStalls({
        analytics: d.analytics,
        now: () => performance.now(),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
        visible: () => document.visibilityState === 'visible',
        onVisibilityChange: fn => {
          document.addEventListener('visibilitychange', fn);
          return () => document.removeEventListener('visibilitychange', fn);
        },
        context: d.stallContext,
      });
      const taps = watchSearchTaps({
        analytics: d.analytics,
        input: d.searchInput,
        now: () => performance.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        engaged: d.searchEngaged,
      });
      stops = [stalls.stop, taps.stop];
    } else if (!on && stops.length) {
      for (const stop of stops) stop();
      stops = [];
      recordWork(false);
    }
  };
}

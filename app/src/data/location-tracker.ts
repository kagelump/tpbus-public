// One owner of the device location: a single foreground watch, the latest believable fix, and the last-known fix kept between
// launches. Launch, the blue dot, ◎ nearby and the stop view's silent refresh all read from it instead of starting their own requests.
//
// Launch: when permission is already granted, the saved last-known fix (if recent) shows at once, the watch starts at once, and a quick
// coarse/cached one-shot runs alongside it; whichever fix arrives is offered to the fix policy (core/fix-policy). When permission is
// not decided yet, launch does not ask: the first ◎ press asks (the OS prompt is the consent gate), then the watch starts.
// The watch stops while the app is in the background; on return, permission is checked again, so a revoked permission clears the
// saved fix and the dot. Coordinates are never logged or sent anywhere; only states, ages, accuracies and durations are logged.
import { acceptFix, fixMeets, LAST_FIX_KEY, readLastFix, serializeLastFix, type FixSource, type TrackedFix } from '../core/fix-policy';
import { isValidCoordinate } from '../core/nearby';
import {
  InvalidFixError,
  isLocationOff,
  LocateError,
  LocationOffError,
  locateOnce,
  locationPermission,
  locationSupported,
  watchLocation,
  type LocationFix,
} from './location';

/** `off`: location is switched off for the whole device; the app was not refused. */
export type PermissionState = 'granted' | 'denied' | 'prompt' | 'off' | 'unknown';
export interface LocationProvider {
  supported(): boolean;
  /** Never prompts. */
  permission(): Promise<PermissionState>;
  /** May prompt. `quick`: a cached or coarse answer is fine. */
  once(opts: { timeoutMs: number; quick: boolean }): Promise<LocationFix>;
  /** Only after permission is granted; returns a stop function. */
  watch(onFix: (f: LocationFix) => void, onError: (e: LocateError) => void): () => void;
}
interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}
export interface LocationRequest {
  /** A fix at most this old and this accurate is answered at once, else the next one that is. */
  maxAgeMs: number;
  maxAccuracyM: number;
  /** How long to wait for such a fix. Then the latest fix up to `fallbackMaxAgeMs` old is answered (if any), else a timeout. */
  timeoutMs: number;
  fallbackMaxAgeMs?: number;
  /** May this request show the OS permission prompt? (◎ may; a silent refresh may not.) */
  prompt: boolean;
}

const QUICK_TIMEOUT_MS = 3000;
/** The saved fix is rewritten at most this often (and on every better fix): no write per watch tick. */
const SAVE_EVERY_MS = 15_000;

export class LocationTracker {
  latest: TrackedFix | null = null;
  denied = false;
  /** Refused (`denied`), but the OS will show its prompt again: Android after one "Don't allow", or "ask every time" set in Settings. */
  askAgain = false;
  /** A request for a fix ended with none (a timeout, an invalid answer, …). The watch's own errors are not
   *  told: it keeps trying, and what it reports is a passing gap or location switched off. */
  onFailed: ((e: unknown) => void) | null = null;
  private listeners = new Set<(f: TrackedFix | null) => void>();
  private observers = new Set<() => void>();
  private stopWatch: (() => void) | null = null;
  private started = false;
  /** How many times the app went to the background. */
  private left = 0;
  private savedAt = 0;
  private waiters = new Set<{ req: LocationRequest; resolve: (f: TrackedFix) => void }>();
  private t0 = 0;
  private firstLogged = new Set<string>();

  constructor(
    private provider: LocationProvider,
    private store: KV | null,
    private now: () => number = () => Date.now(),
    private log: (event: string, extra?: Record<string, unknown>) => void = () => {},
    private doc: Pick<Document, 'hidden' | 'addEventListener'> | null = typeof document !== 'undefined' ? document : null,
  ) {}

  /** Called with every accepted fix, and with null when the fix is forgotten (permission revoked). A late subscriber gets the latest at once. */
  /** The foreground watch is running: its latest fix is current even when no new one comes (a phone standing still sends none). */
  get watching(): boolean {
    return this.stopWatch !== null;
  }
  subscribe(fn: (f: TrackedFix | null) => void): () => void {
    this.listeners.add(fn);
    if (this.latest) fn(this.latest);
    return () => this.listeners.delete(fn);
  }
  /** Called when `watching` or `denied` may have changed (services/location publishes them). A revoke calls it once, after the fix is
   *  forgotten and before the fix listeners hear null, so no observer sees a fix beside `denied`. */
  observe(fn: () => void): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }
  private changed() {
    for (const fn of this.observers) fn();
  }

  /** Launch: show the saved fix and start following, or ask for permission. Safe to call once; resumes are handled internally. */
  async start(): Promise<void> {
    if (this.started || !this.provider.supported()) return;
    this.started = true;
    this.t0 = this.now();
    this.doc?.addEventListener('visibilitychange', () => void this.onVisibility());
    const perm = await this.provider.permission();
    this.log('location: permission', { state: perm, ms: this.now() - this.t0 });
    if (perm === 'denied') return this.revoked();
    if (perm === 'off') return this.switchedOff();
    if (perm === 'granted') {
      const saved = readLastFix(this.store?.getItem(LAST_FIX_KEY) ?? null, this.now());
      if (saved) {
        this.offer({ ...saved }, 'saved');
        this.log('location: saved fix shown', {
          ageS: Math.round((this.now() - saved.takenAt) / 1000),
          accM: saved.accuracy === null ? 'n/a' : Math.round(saved.accuracy),
        });
      } else this.log('location: no saved fix');
      this.follow();
      this.quick();
      return;
    }
    // Not decided yet: launch never asks. The first ◎ (a prompting request) or the get-off bell asks, in context; until
    // then the map and the zero-state sheet work from the map centre.
    this.log('location: not decided, waiting for ◎');
  }

  /** A fix good enough for `req` (`answer`); a request that ends with none is also told to `onFailed`. */
  request(req: LocationRequest): Promise<TrackedFix> {
    const { denied, left } = this,
      p = this.answer(req);
    p.catch(e => {
      // Permission revoked, or the app left (its watch stops), while waiting: no failure (nor is a refusal, code 1, however it gets here).
      if (this.left === left && (denied || !this.denied)) this.onFailed?.(e);
    });
    return p;
  }
  /** The latest fix at once if it qualifies, else the next one, else (after the timeout) a looser one or an error. */
  private answer(req: LocationRequest): Promise<TrackedFix> {
    if (fixMeets(this.latest, this.now(), req.maxAgeMs, req.maxAccuracyM)) return Promise.resolve(this.latest!);
    return new Promise<TrackedFix>((resolve, reject) => {
      const w = { req, resolve };
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(w);
      };
      /** Give up waiting: the latest fix up to `fallbackMaxAgeMs` old answers, else `err`. */
      const settle = (err: LocateError) => {
        done();
        const fb = req.fallbackMaxAgeMs;
        if (fb !== undefined && fixMeets(this.latest, this.now(), fb, Infinity)) resolve(this.latest!);
        else reject(err);
      };
      const timer = setTimeout(() => settle(new LocateError(3, 'no location fix in time')), req.timeoutMs);
      w.resolve = f => {
        done();
        resolve(f);
      };
      this.waiters.add(w);
      /** This request's own one-shot answered with coordinates that are not a place (NaN, out of range): the device has nothing
       *  usable, so say so now instead of waiting out the timer (or, while the OS prompt held the clock, the caller's watchdog). */
      const invalid = (f: LocationFix) => {
        if (isValidCoordinate(f.lat, f.lon) || !this.waiters.has(w)) return false;
        this.log('location: one-shot fix had invalid coordinates');
        settle(new InvalidFixError());
        return true;
      };
      if (this.stopWatch) {
        // The watch is running but has nothing fresh enough (a still phone may report rarely): ask for one fresh fix alongside it;
        // permission is granted, so this never prompts. Whichever qualifying fix comes first answers.
        this.provider.once({ timeoutMs: req.timeoutMs, quick: false }).then(
          f => {
            this.offer(f, 'once');
            // Only an approximate location is allowed: this is the best there will be, however coarse or old.
            if (!invalid(f) && f.approximate && this.latest) w.resolve(this.latest);
          },
          (e: LocateError) => {
            // Location services are off: no fix is coming, and an old one must not answer as if it were where you are now. The same when
            // only an approximate location is allowed and the phone has none to give.
            if (!isLocationOff(e) && !e.approximate) return; // otherwise the watch, or the timeout's fallback, still answers
            this.log('location: no fix to wait for');
            done();
            reject(e);
          },
        );
        return;
      }
      if (!req.prompt) {
        // Never prompt: follow only if permission is already granted.
        void this.provider.permission().then(p => {
          if (p === 'granted') {
            this.denied = false;
            this.follow();
          } else {
            done();
            reject(p === 'off' ? new LocationOffError() : new LocateError(1, 'location permission not granted'));
          }
        });
        return;
      }
      // ◎ with no watch running (never granted, denied before, or returning from Settings): ask, then follow.
      void this.provider.permission().then(perm => {
        // While the OS prompt is open the rider is deciding, not waiting for a fix: the request's clock stops, and the one-shot (whose
        // own timeout starts once permission is granted) settles it. Launch no longer asks, so ◎ is where this prompt shows.
        if (perm === 'prompt') clearTimeout(timer);
        this.provider.once({ timeoutMs: req.timeoutMs, quick: false }).then(
          f => {
            this.denied = false;
            this.offer(f, 'once');
            this.follow();
            if (invalid(f)) return;
            if (this.waiters.has(w)) {
              // The fix did not meet the request's bar, but it is the best the device has right now.
              const l = this.latest;
              if (l) w.resolve(l);
            }
          },
          (e: LocateError & { permission?: string }) => {
            done();
            if (e?.code === 1) this.revoked(e.permission === 'prompt');
            reject(e);
          },
        );
      });
    });
  }

  private quick() {
    this.provider.once({ timeoutMs: QUICK_TIMEOUT_MS, quick: true }).then(
      f => this.offer(f, 'quick'),
      () => {}, // the watch keeps trying
    );
  }

  private follow() {
    if (!this.stopWatch && !this.denied && !this.doc?.hidden)
      this.stopWatch = this.provider.watch(
        f => this.offer(f, 'watch'),
        e => {
          if (e.code === 1) this.revoked();
        },
      );
    this.changed(); // also publishes a `denied = false` set just before
  }

  private unfollow(notify = true) {
    this.stopWatch?.();
    this.stopWatch = null;
    if (notify) this.changed();
  }

  private async onVisibility() {
    if (this.doc?.hidden) {
      this.left++;
      return this.unfollow(); // no GPS use in the background
    }
    if (!this.started) return;
    const perm = await this.provider.permission();
    if (perm === 'denied') return this.revoked();
    if (perm === 'off') return this.switchedOff();
    if (perm === 'prompt' && this.denied) {
      this.askAgain = true;
      this.changed();
    }
    if (perm !== 'granted') return; // not decided: ◎ asks
    this.denied = false;
    this.follow();
    this.quick();
  }

  /** Permission denied or revoked (`askAgain`: a prompting request would still be asked). */
  private revoked(askAgain = false) {
    this.denied = true;
    this.askAgain = askAgain;
    this.forget('location: denied or revoked');
  }
  /** Location is off for the whole device, seen at launch or on return: as after a refusal there is no dot, but the app was not refused. */
  private switchedOff() {
    this.denied = false;
    this.forget('location: services off');
  }
  /** Stop, and forget every fix (memory and the saved one). */
  private forget(event: string) {
    this.unfollow(false);
    try {
      this.store?.removeItem(LAST_FIX_KEY);
    } catch {
      /* unavailable */
    }
    const had = !!this.latest;
    this.latest = null;
    this.log(event);
    this.changed();
    if (had) for (const fn of this.listeners) fn(null);
  }

  private offer(f: LocationFix, source: FixSource) {
    const now = this.now();
    const fix: TrackedFix = {
      lat: f.lat,
      lon: f.lon,
      accuracy: f.accuracy,
      takenAt: f.takenAt ?? now,
      source,
      ...(f.course !== undefined ? { course: f.course } : {}),
      ...(f.speed !== undefined ? { speed: f.speed } : {}),
      ...(f.approximate ? { approximate: true } : {}),
    };
    // The first approximate fix replaces a precise (or saved, unmarked) one even if measured earlier: the person has since allowed no better.
    if (!acceptFix(fix.approximate && !this.latest?.approximate ? null : this.latest, fix, now)) return;
    const better = !this.latest || (fix.accuracy ?? Infinity) < (this.latest.accuracy ?? Infinity);
    this.latest = fix;
    if (source !== 'saved') {
      this.logFirst(source, fix);
      if (better || now - this.savedAt >= SAVE_EVERY_MS) {
        const s = serializeLastFix(fix);
        if (s) {
          try {
            this.store?.setItem(LAST_FIX_KEY, s);
            this.savedAt = now;
          } catch {
            /* not kept: the next launch waits for a fresh fix */
          }
        }
      }
    }
    for (const fn of this.listeners) fn(fix);
    for (const w of [...this.waiters]) if (fixMeets(fix, now, w.req.maxAgeMs, w.req.maxAccuracyM)) w.resolve(fix);
  }

  private logFirst(source: FixSource, f: TrackedFix) {
    const accM = f.accuracy === null ? Infinity : f.accuracy;
    const mark = (key: string, event: string) => {
      if (this.firstLogged.has(key)) return;
      this.firstLogged.add(key);
      this.log(event, {
        source,
        ms: this.now() - this.t0,
        accM: Number.isFinite(accM) ? Math.round(accM) : 'n/a',
        ageS: Math.round((this.now() - f.takenAt) / 1000),
      });
    };
    mark('first', 'location: first fix');
    if (accM <= 20) mark('precise', 'location: first precise fix (≤20 m)');
  }
}

/** The device: the native plugin in the iOS app, the browser's geolocation elsewhere (data/location). */
export const deviceLocation: LocationProvider = {
  supported: locationSupported,
  permission: locationPermission,
  once: o => locateOnce(o),
  watch: watchLocation,
};

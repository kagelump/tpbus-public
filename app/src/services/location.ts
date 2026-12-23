// services/location: the page's one owner of the device location, behind the agreed port (ports/location.ts).
// Phase 1 step 1.4 (docs/architecture/migration-plan.md). It wraps today's LocationTracker (data/location-tracker), which keeps the
// watch, the fix policy, the saved last-known fix and the visibility lifecycle unchanged; this layer publishes them as one store.
//
// What 1.4 does not change yet (recorded in the plan row): `lease` only records the need (the tracker runs its one foreground watch
// whatever is leased, and a release stops nothing); `request` takes `prompt` and `fallbackMaxAgeMs` beside the agreed fields; the
// composition root calls `start()` at launch; and the compass heading is written here by bootstrap.ts, which keeps the compass and its
// course-hold rule.
//
// The tracker is taken by its shape (services/ imports only core/ and ports/). No coordinate is logged here.

import type { FixSource, TrackedFix } from '../core/fix-policy';
import { store, type ReadStore, type Store } from '../core/store';
import type { Clock } from '../ports';
import type { DeviceFix, LocationLease, LocationNeed, LocationRequestNeed, LocationService, LocationState } from '../ports/location';

/** What the service needs from data/location-tracker's LocationTracker. */
export interface FixTracker {
  readonly latest: TrackedFix | null;
  readonly denied: boolean;
  /** Denied, but a prompting request would show the OS prompt again. */
  readonly askAgain: boolean;
  readonly watching: boolean;
  /** Every accepted fix, and null when the fix is forgotten (permission revoked). */
  subscribe(fn: (f: TrackedFix | null) => void): () => void;
  /** `watching` or `denied` may have changed. */
  observe(fn: () => void): () => void;
  start(): Promise<void>;
  request(req: {
    maxAgeMs: number;
    maxAccuracyM: number;
    timeoutMs: number;
    fallbackMaxAgeMs?: number;
    prompt: boolean;
  }): Promise<TrackedFix>;
}

/** The accuracy each class asks of a one-shot request: `fine` is ◎'s 100 m bar. */
export const ACCURACY_M: Record<LocationNeed['accuracy'], number> = { fine: 100, coarse: Infinity };

const SOURCE: Record<FixSource, DeviceFix['source']> = { saved: 'saved', watch: 'watch', quick: 'request', once: 'request' };

export class PageLocationService implements LocationService {
  readonly state: ReadStore<LocationState>;
  private readonly writable: Store<LocationState>;
  private readonly leases = new Set<LocationNeed>();
  /** One DeviceFix per tracker fix, so a fix keeps its identity however often it is read (a request's answer included). */
  private readonly projected = new WeakMap<TrackedFix, DeviceFix>();
  private courseAtMs = 0;

  constructor(
    private readonly tracker: FixTracker,
    private readonly clock: Clock,
  ) {
    this.writable = store<LocationState>(this.snapshot(this.state0()));
    this.state = { get: this.writable.get, subscribe: this.writable.subscribe };
    tracker.subscribe(f => {
      const fix = this.project(f);
      const heading = fix?.courseDeg != null ? fix.courseDeg : this.writable.get().heading;
      if (fix?.courseDeg != null) this.courseAtMs = this.clock.now(); // moving: the direction of travel beats the compass
      this.publish(fix, heading);
    });
    // The tracker's own fix, not the published one: a revoke has already forgotten it, so `denied` never shows beside a fix.
    tracker.observe(() => this.publish(this.project(this.tracker.latest), this.writable.get().heading));
  }

  /** Launch (the composition root's call, not a consumer's): show the saved fix and follow, or wait for ◎. Safe to call again. */
  start(): Promise<void> {
    return this.tracker.start();
  }

  /** When a GPS course last set the heading (Clock time; 0 before any). */
  get courseAt(): number {
    return this.courseAtMs;
  }

  /** The compass heading, from bootstrap.ts's compass (which applies the course-hold rule before calling this). */
  setHeading(deg: number): void {
    const s = this.writable.get();
    if (s.heading !== deg) this.writable.set({ ...s, heading: deg });
  }

  lease(need: LocationNeed): LocationLease {
    // The page runs only while in view: a background lease is the native reminder's, for a running journey only.
    if (need.runs === 'background' && need.purpose !== 'journey')
      throw new Error(`location: a '${need.purpose}' lease cannot run in the background`);
    const held = { ...need };
    this.leases.add(held);
    return { release: () => void this.leases.delete(held) };
  }

  /** The live leases (for diagnostics and tests). */
  get leased(): readonly LocationNeed[] {
    return [...this.leases];
  }

  request(need: LocationRequestNeed): Promise<DeviceFix> {
    return this.tracker
      .request({
        maxAgeMs: need.maxAgeMs,
        maxAccuracyM: ACCURACY_M[need.accuracy],
        timeoutMs: need.timeoutMs,
        ...(need.fallbackMaxAgeMs !== undefined ? { fallbackMaxAgeMs: need.fallbackMaxAgeMs } : {}),
        prompt: need.prompt ?? false,
      })
      .then(f => this.project(f)!);
  }

  private state0(): LocationState {
    return { fix: this.project(this.tracker.latest), heading: null, permission: 'unknown', watching: false };
  }

  private snapshot(base: LocationState): LocationState {
    const t = this.tracker;
    const next: LocationState = {
      fix: base.fix,
      heading: base.heading,
      permission: t.denied ? (t.askAgain ? 'prompt' : 'denied') : t.watching ? 'granted' : 'unknown',
      watching: t.watching,
    };
    if (t.denied) next.problem = 'denied';
    return next;
  }

  private publish(fix: DeviceFix | null, heading: number | null) {
    const prev = this.writable.get();
    const next = this.snapshot({ ...prev, fix, heading });
    if (
      next.fix === prev.fix &&
      next.heading === prev.heading &&
      next.permission === prev.permission &&
      next.watching === prev.watching &&
      next.problem === prev.problem
    )
      return;
    this.writable.set(next);
  }

  private project(f: TrackedFix | null): DeviceFix | null {
    if (!f) return null;
    const known = this.projected.get(f);
    if (known) return known;
    const fix: DeviceFix = {
      lon: f.lon,
      lat: f.lat,
      accuracyM: f.accuracy,
      takenAt: f.takenAt,
      source: SOURCE[f.source],
      ...(f.speed != null ? { speedMps: f.speed } : {}),
      ...(f.course != null ? { courseDeg: f.course } : {}),
      ...(f.approximate ? { approximate: true } : {}),
    };
    this.projected.set(f, fix);
    return fix;
  }
}

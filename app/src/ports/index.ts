// The ports (architecture: docs/architecture/data-services.md#ports): interfaces only, no runtime. Services and the pollers take these
// instead of reaching for `Date.now`, timers, `document`, `fetch` or storage, so the same code runs live (platform/), on fakes in vitest
// (sim/) and on a recorded session at any speed. Phase 0 step 0.1; the ports for the worker, location, reminders and haptics come with
// the modules that use them.

import type { StorageLike } from '../core/home-store';

/** The one spelling of a city (Taipei, New Taipei). `core/types` re-exports it; `SourceId`, `CityFeedId`, `Ns` and `BusSource` alias it. */
export type City = 'tpe' | 'ntpc';

/** Undoes what returned it (a timer, a frame, a subscription). Calling it twice is harmless. */
export type Cancel = () => void;

/** Device epoch milliseconds: `Date.now()` live, virtual in tests and replay. */
export interface Clock {
  now(): number;
}

export interface Scheduler {
  /** Run `fn` once, `ms` from now on the Clock (`setTimeout`). */
  after(ms: number, fn: () => void): Cancel;
  /**
   * Run `fn` on the next frame with the frame time (`requestAnimationFrame`); UI and runtimes only, never in services. A frame time is
   * comparable only with other frame times (live it is performance.now(), not Clock time).
   */
  frame(fn: (t: number) => void): Cancel;
}

export type PresenceEvent = 'hidden' | 'visible' | 'online' | 'offline';
/** Whether the app is in view and the device thinks it is online. */
export interface Presence {
  hidden(): boolean;
  online(): boolean;
  subscribe(fn: (e: PresenceEvent) => void): Cancel;
}

export interface HttpOptions {
  /** The body may be gzip bytes served without Content-Encoding (the Taipei blob); plain JSON still parses. */
  gz?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface Http {
  /** A JSON body and the Clock time it finished arriving. Rejects on a network error, a timeout or a non-2xx status. */
  json<T>(url: string, o?: HttpOptions): Promise<{ body: T; receivedAt: number }>;
}

/** The synchronous key/value face (`localStorage`): the `StorageLike` that `core/home-store` and `core/settings` already take, plus removal. */
export interface SyncKv extends StorageLike {
  removeItem(key: string): void;
}
/** IndexedDB (structured values, async) and localStorage (strings, sync) behind one port. Failures read as absent, never throw. */
export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  sync: SyncKv;
}

/** A JSON file the app ships in `public/` (e.g. `/geo/crossings.json`), resolved against the base path. Null when missing or unreadable. */
export interface Assets {
  json<T>(path: string, o?: { signal?: AbortSignal }): Promise<T | null>;
}

/**
 * The upstream feeds a source publishes (data/transit-feeds.ts): its static tables, the citywide ETAs, the bus GPS and the stop events
 * (A2). A recorded session (sim/session.ts) keeps each download under one of these.
 */
export type FeedKind = 'static' | 'eta' | 'gps' | 'events';
/** One download: the body as published and the Clock time it finished arriving. */
export interface FeedSnapshot<T> {
  source: City;
  body: T;
  receivedAt: number;
}
/** One feed of one source: live, the `?fixture` samples, or a recorded session (sim/replay-feeds.ts). */
export interface FeedSource<T> {
  /** Rejects when the download fails (live: a network error, a timeout, a non-2xx status) or the payload has the wrong shape. */
  fetch(signal?: AbortSignal): Promise<FeedSnapshot<T>>;
}

/** The local timing log (`perf.ts`'s `tlog`): console lines for perf runs. Not observability; it sends nothing. */
export interface Log {
  /** A monotonic millisecond reading for `since` (performance.now() live). */
  mark(): number;
  /** One line, with the time since `since` when given. */
  line(label: string, since?: number, extra?: Record<string, unknown>): void;
}

/** What the data worker's client talks to: a `Worker` running data/worker.ts, or an in-process one (tests, replay). */
export interface DataWorkerPort {
  postMessage(message: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  /** Stop it for good (`Worker.terminate`); a restart replaces it with a fresh one. */
  terminate?(): void;
}
/** Starts a data worker, so a dead one can be replaced (#261) or one run in-process. */
export interface WorkerHost {
  start(): DataWorkerPort;
}

// ReplayFeeds (Phase 4 step 4.7, docs/architecture/testing-and-simulation.md#recorded-sessions): every feed of a recorded session
// (sim/session.ts) as a FeedSource. A fetch answers with the latest download of that feed at or before the Clock's time, or fails as
// the session's latest failure of it did. Nothing is pushed: the app polls on its own cadence, so cadence bugs show in a replay instead
// of being hidden by a player. The Clock is the session's own time (a VirtualClock in tests, the page's replay clock in `?replay=`).
import type { City, Clock, FeedKind, FeedSnapshot, FeedSource } from '../ports';
import {
  INTERCITY_SESSION_SOURCE,
  SESSION_CITIES,
  SESSION_FEEDS,
  sessionStart,
  type IntercitySessionBody,
  type SessionEntry,
  type SessionFailure,
  type TpSession,
} from './session';

/** How many fetches `ReplayFeeds.fetches` keeps. */
export const REPLAY_FETCH_LOG = 1000;

/** A fetch made before the session has any download of that feed. */
export class ReplayGapError extends Error {
  constructor(city: City, feed: FeedKind, at: number) {
    super(`replay: no ${city} ${feed} download at ${new Date(at).toISOString()}`);
    this.name = 'ReplayGapError';
  }
}

/** One fetch, for tests and the dev log: when, which feed, and the `t` of the download it answered with (null: it failed). */
export interface ReplayFetch {
  at: number;
  city: City;
  feed: FeedKind;
  answered: number | null;
}

type Event = { at: number; entry: SessionEntry; failure?: undefined } | { at: number; failure: SessionFailure; entry?: undefined };

const abortError = (signal: AbortSignal) =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');

export class ReplayFeeds {
  /** The session's start and its last event, device epoch ms. */
  readonly startMs: number;
  readonly endMs: number;
  /** The fetches so far, in order: the last REPLAY_FETCH_LOG (a page replaying for hours would keep every one). */
  readonly fetches: ReplayFetch[] = [];
  private readonly events = new Map<string, Event[]>();
  /** Keelung eBus downloads by path id, in order. */
  private readonly klPaths = new Map<number, { at: number; receivedAt: number; data: unknown }[]>();

  constructor(
    readonly session: TpSession,
    private readonly clock: Clock,
  ) {
    this.startMs = sessionStart(session);
    let end = this.startMs;
    const add = (city: City, feed: FeedKind, ev: Event) => {
      const key = `${city}/${feed}`;
      const list = this.events.get(key) ?? [];
      list.push(ev);
      this.events.set(key, list);
      end = Math.max(end, ev.at);
    };
    for (const entry of session.feeds) {
      if (entry.city === INTERCITY_SESSION_SOURCE) {
        const b = entry.body as IntercitySessionBody,
          list = this.klPaths.get(b.path) ?? [];
        list.push({ at: this.startMs + entry.t, receivedAt: entry.receivedAt, data: b.data });
        this.klPaths.set(b.path, list);
        end = Math.max(end, this.startMs + entry.t);
      } else add(entry.city, entry.feed, { at: this.startMs + entry.t, entry });
    }
    for (const failure of session.failures ?? []) add(failure.city, failure.feed, { at: this.startMs + failure.t, failure });
    // Stable: at the same time a failure comes after the download (failures are added last), so the failure answers.
    for (const list of this.events.values()) list.sort((a, b) => a.at - b.at);
    for (const list of this.klPaths.values()) list.sort((a, b) => a.at - b.at);
    this.endMs = end;
  }

  /** The cities the session has any download or failure of. */
  cities(): City[] {
    return SESSION_CITIES.filter(c => SESSION_FEEDS.some(f => this.has(c, f)));
  }

  /** Whether the session has any download or failure of this feed. */
  has(city: City, feed: FeedKind): boolean {
    return (this.events.get(`${city}/${feed}`)?.length ?? 0) > 0;
  }

  /** The latest event of a feed at `at`, or null. */
  private latest(city: City, feed: FeedKind, at: number): Event | null {
    const list = this.events.get(`${city}/${feed}`) ?? [];
    let found: Event | null = null;
    for (const ev of list) {
      if (ev.at > at) break;
      found = ev;
    }
    return found;
  }

  /** Whether the session has Keelung eBus downloads. */
  hasIntercity(): boolean {
    return this.klPaths.size > 0;
  }

  /**
   * The latest Keelung eBus download of route direction `path` at the Clock's time (a body cloned for each fetch); rejects with a gap
   * when there is none yet. The shape of services/intercity's KlTransport.
   */
  intercity(path: number, signal?: AbortSignal): Promise<{ body: unknown; receivedAt: number }> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const at = this.clock.now();
    let found: { receivedAt: number; data: unknown } | null = null;
    for (const d of this.klPaths.get(path) ?? []) {
      if (d.at > at) break;
      found = d;
    }
    if (!found) return Promise.reject(new Error(`replay: no Keelung eBus path ${path} download at ${new Date(at).toISOString()}`));
    return Promise.resolve({ body: structuredClone(found.data), receivedAt: found.receivedAt });
  }

  /** One feed of one city. A body is cloned for each fetch, as a download is new each time. */
  feed<T = unknown>(city: City, feed: FeedKind): FeedSource<T> {
    return {
      fetch: (signal?: AbortSignal) => {
        if (signal?.aborted) return Promise.reject(abortError(signal));
        const at = this.clock.now(),
          ev = this.latest(city, feed, at);
        this.fetches.push({ at, city, feed, answered: ev?.entry ? ev.entry.t : null });
        if (this.fetches.length > REPLAY_FETCH_LOG) this.fetches.splice(0, this.fetches.length - REPLAY_FETCH_LOG);
        if (!ev) return Promise.reject(new ReplayGapError(city, feed, at));
        if (ev.entry) {
          const snap: FeedSnapshot<T> = { source: city, body: structuredClone(ev.entry.body) as T, receivedAt: ev.entry.receivedAt };
          return Promise.resolve(snap);
        }
        const f = ev.failure;
        if (f.kind === 'hang')
          return new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(abortError(signal)), { once: true }));
        const err = new Error(f.message ?? `replay: ${city} ${feed} ${f.kind}`);
        if (f.kind === 'timeout') err.name = 'TimeoutError';
        return Promise.reject(err);
      },
    };
  }
}

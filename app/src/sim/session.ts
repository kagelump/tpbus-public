// Recorded sessions (Phase 4 step 4.7, docs/architecture/testing-and-simulation.md#recorded-sessions): a replayable record of what the
// app downloaded, every feed of every source (data/transit-feeds.ts: static, eta, gps, events), in the order it arrived, with the
// failures. `SessionRecorder` wraps feeds and appends to one; `parseSession` checks a file before ReplayFeeds (sim/replay-feeds.ts)
// answers from it. Plain JSON, gzipped on disk (`*.tpsession.json.gz`).
//
// Keelung eBus downloads (the Taipei–Keelung intercity buses) are entries of source `kl`, feed `eta`, one per route direction: `{ path, data }`, the path id and the
// answer as it arrived. They are not a city feed (no FeedSource reads them): the page's intercity layer asks for them by path
// (ReplayFeeds.intercity, SessionRecorder.recordIntercity).
//
// The rider's device track (`device`, step 5.4) is optional: the location fixes the device gave, which the journey scenario plays into the
// simulated reminder (sim/device-track.ts). Not in the format yet: the geo bundle versions and an inline or trimmed index in place of the
// static feeds; they come with the scenarios that need them.
import type { City, Clock, FeedKind, FeedSnapshot, FeedSource } from '../ports';

export const SESSION_FORMAT = 'tpsession/1';
export const SESSION_CITIES: readonly City[] = ['tpe', 'ntpc'];
export const SESSION_FEEDS: readonly FeedKind[] = ['static', 'eta', 'gps', 'events'];
/** Keelung eBus, the intercity live feed: not a city (ports City), so its entries are kept apart from the city feeds. */
export const INTERCITY_SESSION_SOURCE = 'kl';
/** Where a download came from: a city's feed, or Keelung eBus. */
export type SessionSource = City | typeof INTERCITY_SESSION_SOURCE;
/** A Keelung eBus entry's body: the route direction's path id and the answer (JSON text or parsed). */
export interface IntercitySessionBody {
  path: number;
  data: unknown;
}

/** One download, `t` ms after the session started; `receivedAt` is the Clock time it finished arriving (normally start + t). */
export interface SessionEntry {
  t: number;
  city: SessionSource;
  feed: FeedKind;
  receivedAt: number;
  body: unknown;
}
/**
 * One download that failed, `t` ms after the start: `error` rejects at once with `message`, `timeout` rejects as the transport's
 * timeout does, `hang` never answers until the caller aborts. Until a later entry for the same feed, every fetch fails the same way.
 */
export interface SessionFailure {
  t: number;
  city: City;
  feed: FeedKind;
  kind: 'error' | 'timeout' | 'hang';
  message?: string;
}
/** One location fix of the rider's device, `t` ms after the start (its own time is start + t). */
export interface SessionFix {
  t: number;
  fix: { lon: number; lat: number; accuracyM?: number; speedMps?: number; headingDegrees?: number };
}

export interface TpSession {
  format: typeof SESSION_FORMAT;
  /** When the recording started, ISO 8601 with its offset. Entry times count from here. */
  recordedAt: string;
  /** What recorded it, free text (`dev recorder`, a script's name). */
  source?: string;
  /** In order of `t`. */
  feeds: SessionEntry[];
  failures?: SessionFailure[];
  /** The rider's device track, in order of `t` (optional: a recording from `?record` has none yet). */
  device?: SessionFix[];
  /** The recorder hit its entry cap and dropped later downloads. */
  truncated?: boolean;
}

/** The session's start, device epoch ms. */
export const sessionStart = (s: Pick<TpSession, 'recordedAt'>): number => Date.parse(s.recordedAt);

const isCity = (v: unknown): v is City => SESSION_CITIES.includes(v as City);
const isIntercityEntry = (e: SessionEntry): boolean =>
  e.city === INTERCITY_SESSION_SOURCE &&
  e.feed === 'eta' &&
  !!e.body &&
  typeof e.body === 'object' &&
  Number.isInteger((e.body as IntercitySessionBody).path) &&
  'data' in e.body;
const isFeed = (v: unknown): v is FeedKind => SESSION_FEEDS.includes(v as FeedKind);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A session read from a file, checked and sorted by `t` (stable). Throws with the first problem found. */
export function parseSession(raw: unknown): TpSession {
  const s = raw as Partial<TpSession> | null;
  if (!s || typeof s !== 'object') throw new Error('session: not an object');
  if (s.format !== SESSION_FORMAT) throw new Error(`session: format ${JSON.stringify(s.format)}, expected ${SESSION_FORMAT}`);
  if (typeof s.recordedAt !== 'string' || !Number.isFinite(Date.parse(s.recordedAt))) throw new Error('session: recordedAt is not a date');
  if (!Array.isArray(s.feeds)) throw new Error('session: feeds is not a list');
  s.feeds.forEach((e, i) => {
    if (!e || !isTime(e.t) || !isFeed(e.feed) || typeof e.receivedAt !== 'number' || !('body' in e))
      throw new Error(`session: feeds[${i}] is not an entry`);
    if (!isCity(e.city) && !isIntercityEntry(e)) throw new Error(`session: feeds[${i}] is not an entry`);
  });
  const failures = s.failures ?? [];
  if (!Array.isArray(failures)) throw new Error('session: failures is not a list');
  failures.forEach((f, i) => {
    if (!f || !isTime(f.t) || !isCity(f.city) || !isFeed(f.feed) || !['error', 'timeout', 'hang'].includes(f.kind))
      throw new Error(`session: failures[${i}] is not a failure`);
  });
  const device = s.device ?? [];
  if (!Array.isArray(device)) throw new Error('session: device is not a list');
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  device.forEach((d, i) => {
    const f = d?.fix;
    if (!d || !isTime(d.t) || !f || !num(f.lon) || !num(f.lat) || Math.abs(f.lon) > 180 || Math.abs(f.lat) > 90)
      throw new Error(`session: device[${i}] is not a fix`);
    for (const k of ['accuracyM', 'speedMps', 'headingDegrees'] as const)
      if (f[k] !== undefined && !num(f[k])) throw new Error(`session: device[${i}].fix.${k} is not a number`);
  });
  const byT = <T extends { t: number }>(xs: readonly T[]) => [...xs].sort((a, b) => a.t - b.t);
  return {
    format: SESSION_FORMAT,
    recordedAt: s.recordedAt,
    ...(s.source ? { source: s.source } : {}),
    feeds: byT(s.feeds),
    ...(failures.length ? { failures: byT(failures) } : {}),
    ...(device.length ? { device: byT(device) } : {}),
    ...(s.truncated ? { truncated: true } : {}),
  };
}

/** `2026-12-02T08:10:00+08:00`: an ISO time with the device's own offset, so a session reads in local time. */
export function isoWithOffset(ms: number): string {
  const d = new Date(ms),
    off = -d.getTimezoneOffset(),
    local = new Date(ms + off * 60_000).toISOString().slice(0, 19),
    sign = off >= 0 ? '+' : '-',
    hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0'),
    mm = String(Math.abs(off) % 60).padStart(2, '0');
  return `${local}${sign}${hh}:${mm}`;
}

/**
 * At most this many downloads in one recording (about an hour of both cities' ETA, GPS and stop events; each body is kept, up to a few MB);
 * later ones are dropped and the session says `truncated`.
 */
export const RECORDER_MAX_ENTRIES = 2000;

/**
 * Appends what wrapped feeds download to one session. A download the caller cancelled is not a failure and is not recorded. The bodies
 * are kept as they arrived (the feeds hand each download to one reader), so a long recording holds every download in memory.
 */
export class SessionRecorder {
  private readonly start: number;
  private readonly entries: SessionEntry[] = [];
  private readonly failures: SessionFailure[] = [];
  private truncated = false;

  constructor(
    private readonly clock: Clock,
    private readonly o: { source?: string; maxEntries?: number } = {},
  ) {
    this.start = Math.floor(clock.now() / 1000) * 1000; // recordedAt keeps whole seconds: start + t is each receipt
  }

  /** Downloads and failures so far. */
  get size(): number {
    return this.entries.length + this.failures.length;
  }

  private room(): boolean {
    if (this.size < (this.o.maxEntries ?? RECORDER_MAX_ENTRIES)) return true;
    this.truncated = true;
    return false;
  }

  record(feed: FeedKind, snap: FeedSnapshot<unknown>): void {
    if (!this.room()) return;
    this.entries.push({
      t: Math.max(0, this.clock.now() - this.start),
      city: snap.source,
      feed,
      receivedAt: snap.receivedAt,
      body: snap.body,
    });
  }

  /** One Keelung eBus download (path `path`), as it arrived. A failure is not recorded: the replay answers with the last download. */
  recordIntercity(path: number, data: unknown, receivedAt: number): void {
    if (!this.room()) return;
    const body: IntercitySessionBody = { path, data };
    this.entries.push({ t: Math.max(0, this.clock.now() - this.start), city: INTERCITY_SESSION_SOURCE, feed: 'eta', receivedAt, body });
  }

  fail(city: City, feed: FeedKind, error: unknown): void {
    if (!this.room()) return;
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || /timed? ?out/i.test(error.message));
    this.failures.push({
      t: Math.max(0, this.clock.now() - this.start),
      city,
      feed,
      kind: timeout ? 'timeout' : 'error',
      message: String(error instanceof Error ? error.message : error).slice(0, 200),
    });
  }

  /** `source` with every download and failure recorded. */
  wrap<T>(city: City, feed: FeedKind, source: FeedSource<T>): FeedSource<T> {
    return {
      fetch: async signal => {
        try {
          const snap = await source.fetch(signal);
          this.record(feed, snap);
          return snap;
        } catch (e) {
          if (!signal?.aborted) this.fail(city, feed, e);
          throw e;
        }
      },
    };
  }

  /** The recording so far, as a session (the arrays are copies; the bodies are shared). */
  session(): TpSession {
    return {
      format: SESSION_FORMAT,
      recordedAt: isoWithOffset(this.start),
      ...(this.o.source ? { source: this.o.source } : {}),
      feeds: [...this.entries],
      ...(this.failures.length ? { failures: [...this.failures] } : {}),
      ...(this.truncated ? { truncated: true } : {}),
    };
  }
}

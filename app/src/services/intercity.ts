// services/intercity: the intercity layer of every arrivals request (the Taipei–Keelung intercity buses). The data worker answers for the city feeds; this adds the
// intercity rows at the same locations: Keelung eBus live rows (one request per route direction in view, on the page, because the native
// HTTP plugin that reaches it lives here), then core/intercity-arrivals picks live or timetable per stop. A direction's download is
// reused for REUSE_MS and backs off after a failure; a failed direction keeps its last rows, which age on their own change clock. An
// answer never waits for Keelung eBus: the downloads it needs start, and it answers from the rows already held. A direction still on
// its first download shows the timetable (or "loading"), marked as loading, and the result says so (`intercityPending`), so the poller
// asks again in a couple of seconds, by when the download has usually landed. The city rows are never held up by it.
//
// The transport is taken by shape: platform/kl-transport (native: CapacitorHttp; the dev server: its proxy), a replayed session, or none
// (a web build: the timetable only, which the stop says).
//
// Tainan's bus site (2384.tainan.gov.tw, `feed` 'tn') runs the same vendor API: its directions are asked by route id and `goback`
// (`fetchFeed`), and its rows, which name TDX's SubRouteID and StopID, are mapped onto the pattern by stop id rather than by `seq`.
// Taoyuan's bus site (tao.ibus.lhy.com.tw, `feed` 'ty') has its own JSON API (core/ty-eta), one route id per direction; its rows name
// TDX's StopID and are mapped the same way, under the direction's own sub-route. Hsinchu City's and County's sites (`feed` 'hz', 'hq')
// answer one direction per site route id (core/hc-eta) and are read and mapped like Taoyuan's.
// Taichung's (`feed` 'tc', core/tc-eta) answers both directions of a route in one GraphQL request; each direction reads its own side, its
// rows naming TDX's StopID, mapped like Taoyuan's.
// TaiwanBus (`feed` 'tb', core/tb-eta) carries other counties' city buses: one GET per direction, keyed by the TDX SubRouteID, its rows
// naming TDX's StopID, mapped the same way.
import type { IntercityLive, IntercityLiveRow, IntercityMode } from '../core/intercity-arrivals';
import { isScheduledId, liveKey, patternKey, type IntercityLivePath, type LiveFeed } from '../core/intercity';
import { KlSnapshots } from '../core/kl-snapshots';
import { isTbAnswer } from '../core/live-feed-ids';
import type { ArrivalScope, ArrivalsResult, Id, StaticIndex } from '../core/types';
import type { Clock, Log } from '../ports';

/** What builds the rows (the timetable, the live rows, the last bus): a chunk of its own, off the launch path. */
type RowsCode = Pick<typeof import('../core/intercity-arrivals'), 'intercityArrivals'>;
const importRows = (): Promise<RowsCode> => import('../core/intercity-arrivals');
/** What reads the sites' answers: a chunk of its own, asked for with the first request; again after a failure. */
type ParseCode = typeof import('../core/live-feed-parse');
let parseCode: ParseCode | null = null;
let parseLoading: Promise<ParseCode> | null = null;
export const loadLiveFeedParser = (): Promise<ParseCode> =>
  (parseLoading ??= import('../core/live-feed-parse').then(
    m => (parseCode = m),
    e => {
      parseLoading = null;
      throw e;
    },
  ));
/** The city rows wait this long for that code; then they show, and the poller asks again soon for the rest (`intercityPending`). */
export const ROWS_WAIT_MS = 2000;

/** One Keelung eBus direction's download: the body (JSON text or parsed) and the device time it arrived. */
export interface KlTransport {
  fetchPath(path: number, signal?: AbortSignal): Promise<{ body: unknown; receivedAt: number }>;
  /** One direction of another live site (Tainan: `tn`, by route and goback; Taoyuan: `ty`, by route alone; Hsinchu: `hz`, `hq`, by
   *  route and goback); absent where that site
   *  cannot be reached. */
  fetchFeed?(feed: LiveFeed, route: number, goback: 0 | 1, signal?: AbortSignal): Promise<{ body: unknown; receivedAt: number }>;
}
export interface IntercityDeps {
  /** Null: this platform cannot reach the live feed. */
  transport: KlTransport | null;
  clock: Clock;
  /** Which sources to use (a dev build's switch; `auto` otherwise). Read at each request. */
  mode: () => IntercityMode;
  log?: Log;
  /** Whether the device says that it has a network (default: yes): a try that fails without one says nothing about the site. */
  online?: () => boolean;
  /** Loads the code that builds the rows (default: its own chunk). */
  rows?: () => Promise<RowsCode>;
}

/** Consecutive failures of one direction's download that count as its feed being down (about a minute with the backoff). */
export const FEED_DOWN_AFTER = 3;

/**
 * A direction's download is reused this long: the site caches about 30 s and its trunk rows change about once a minute. Kept under the
 * poller's 20 s route floor (data/poller MIN_DELAY_MS), so a poll at that floor downloads afresh instead of landing a moment inside the
 * window and reusing a ~20 s old answer until the next poll (one download about every 50 s on a route page instead of every 20–30 s).
 */
export const REUSE_MS = 15_000;
/** After a failed download, wait this long (doubling, up to the cap) before asking that direction again. */
export const FAIL_BACKOFF_MS = 15_000,
  FAIL_BACKOFF_MAX_MS = 120_000;
/** At most this many directions are asked at once. */
export const MAX_PARALLEL = 4;
/**
 * Feeds whose site blocks an address that asks too often (TaiwanBus: about 45 a minute). This device sends at most `perMin` of their
 * requests in any minute (the rest wait for a later poll), and a failure that looks site-wide (an HTTP or network error, or a page
 * that is no answer) holds every direction of the feed, from FEED_HOLD_MS doubling up to FEED_HOLD_MAX_MS, so a blocked phone goes
 * quiet instead of keeping the block alive.
 */
export const FEED_LIMITS: Partial<Record<LiveFeed, { perMin: number; isAnswer: (body: unknown) => boolean }>> = {
  tb: { perMin: 30, isAnswer: isTbAnswer },
};
/** Of a limited feed's requests a minute, this many are kept for the stop cards: the planner (`ask`) leaves them. */
export const CARDS_RESERVE = 10;
export const FEED_HOLD_MS = 60_000,
  FEED_HOLD_MAX_MS = 600_000;

interface FeedState {
  /** When this minute's requests were sent. */
  sent: number[];
  fails: number;
  holdUntil: number;
}

/** A failure that is not the site's: an answer that names nothing for this direction, or our own parser not loading. */
class DirectionError extends Error {}

interface PathState {
  fetchedAt: number | null;
  inflight: Promise<void> | null;
  fails: number;
  retryAt: number;
  /** The last download failed (its last good rows, if any, are kept). */
  failed: boolean;
  /** Its feed's request budget was spent when it was due (shown as the plain timetable until it is asked). */
  capped: boolean;
}

export class IntercityService {
  /** A live feed failed FEED_DOWN_AFTER times in a row (`kl`: Keelung's eBus); the app reports it as `feed_unavailable`, with the feed. */
  onFeedDown: (feed: LiveFeed | 'kl', error: unknown) => void = () => {};
  private readonly snaps = new KlSnapshots();
  private readonly paths = new Map<string, PathState>();
  /** Counts `ask` calls: a new one ends the one before. */
  private asks = 0;
  private readonly feeds = new Map<LiveFeed, FeedState>();
  private code: Promise<RowsCode> | null = null;
  constructor(private readonly d: IntercityDeps) {}

  /** The rows' code, asked for once; again after a failure. Null: still loading after ROWS_WAIT_MS. */
  private async rowsCode(): Promise<RowsCode | null> {
    this.code ??= (this.d.rows ?? importRows)().catch(e => {
      this.code = null;
      throw e;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(resolve => (timer = setTimeout(() => resolve(null), ROWS_WAIT_MS)));
    try {
      return await Promise.race([this.code, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The live directions serving the intercity visits a request covers, once each. */
  private pathsFor(index: StaticIndex, locationIds: readonly Id[], scope?: ArrivalScope): IntercityLivePath[] {
    const live = index.intercity?.live;
    if (!live) return [];
    const keys = new Set<string>();
    if (scope) {
      if (isScheduledId(scope.routeId)) keys.add(patternKey(scope.routeId, scope.direction));
    } else
      for (const lid of locationIds)
        for (const v of index.visitsByLocation[lid] ?? []) if (isScheduledId(v.routeId)) keys.add(patternKey(v.routeId, v.direction));
    const out = new Map<string, IntercityLivePath>();
    for (const k of keys) for (const p of live[k] ?? []) if (!out.has(liveKey(p))) out.set(liveKey(p), p);
    return [...out.values()];
  }

  private state(key: string): PathState {
    let s = this.paths.get(key);
    if (!s) this.paths.set(key, (s = { fetchedAt: null, inflight: null, fails: 0, retryAt: 0, failed: false, capped: false }));
    return s;
  }

  private feedState(feed: LiveFeed): FeedState {
    let f = this.feeds.get(feed);
    if (!f) this.feeds.set(feed, (f = { sent: [], fails: 0, holdUntil: 0 }));
    return f;
  }

  /** Whether a rate-limited feed is held after a site-wide failure. */
  private held(p: IntercityLivePath, now: number): boolean {
    return !!p.feed && !!FEED_LIMITS[p.feed] && now < this.feedState(p.feed).holdUntil;
  }

  /** Whether `t` can ask for this direction at all (a feed's site needs `fetchFeed`). */
  private static reaches(t: KlTransport | null, p: IntercityLivePath): boolean {
    return !!t && (!p.feed || !!t.fetchFeed);
  }

  private download(p: IntercityLivePath, t: KlTransport): Promise<void> {
    const key = liveKey(p),
      path = p.path;
    const s = this.state(key),
      now = this.d.clock.now();
    if (s.inflight) return s.inflight;
    if (s.fetchedAt !== null && now - s.fetchedAt < REUSE_MS && !s.failed) return Promise.resolve();
    if (s.failed && now < s.retryAt) return Promise.resolve();
    const limit = p.feed ? FEED_LIMITS[p.feed] : undefined;
    const feed = limit ? this.feedState(p.feed!) : null;
    if (feed) {
      if (now < feed.holdUntil) return Promise.resolve();
      feed.sent = feed.sent.filter(at => now - at < 60_000);
      if (feed.sent.length >= limit!.perMin) {
        s.capped = true; // over this minute's budget: a later poll asks
        return Promise.resolve();
      }
      feed.sent.push(now);
    }
    s.capped = false;
    const sentAt = now,
      sentOffline = this.d.online?.() === false;
    const ask = p.feed ? t.fetchFeed!(p.feed, path, p.goback ?? 0) : t.fetchPath(path);
    const loaded = loadLiveFeedParser().catch(e => {
      throw new DirectionError(`parser: ${String(e)}`); // ours, not the site's: its feed is neither held nor reported down
    });
    loaded.catch(() => {}); // heard below, if the request itself succeeds
    s.inflight = ask
      .then(answer => (parseCode ? answer : loaded.then(() => answer)))
      .then(({ body, receivedAt }) => {
        const dir = parseCode!.parseLiveDirection(p, body, receivedAt);
        if (!dir) {
          const msg = `${p.feed ?? 'Keelung eBus'} ${key}: unusable answer`;
          throw limit && !limit.isAnswer(body) ? new Error(msg) : new DirectionError(msg);
        }
        this.snaps.ingest(dir, receivedAt, key);
        // the reuse window runs from when we asked, so a slow answer does not push the next download past the route floor; but a very
        // slow answer is still reused for a few seconds, so a struggling site is not asked again on the very next poll
        s.fetchedAt = Math.max(now, receivedAt - REUSE_MS + 5_000);
        s.fails = 0;
        s.failed = false;
        if (feed) feed.fails = 0;
      })
      .catch(e => {
        if (sentOffline || this.d.online?.() === false) {
          // Not the site's failure: no hold, no backoff that grows, and its request is not of this minute's. Still asked now and then, for
          // some devices say so wrongly.
          if (feed) feed.sent = feed.sent.filter(at => at !== sentAt);
          s.failed = true;
          s.retryAt = this.d.clock.now() + FAIL_BACKOFF_MS;
          return;
        }
        // A thrown transport error (HTTP status, network) or a page that is no answer: the site's, so the whole feed waits.
        // Requests sent before the hold began (in flight together) count once, so one block does not double the hold for each.
        if (feed && !(e instanceof DirectionError) && sentAt >= feed.holdUntil) {
          feed.fails++;
          feed.holdUntil = this.d.clock.now() + Math.min(FEED_HOLD_MAX_MS, FEED_HOLD_MS * 2 ** (feed.fails - 1));
        }
        s.fails++;
        s.failed = true;
        if (s.fails === FEED_DOWN_AFTER && !(e instanceof DirectionError)) this.onFeedDown(p.feed ?? 'kl', e);
        s.retryAt = this.d.clock.now() + Math.min(FAIL_BACKOFF_MAX_MS, FAIL_BACKOFF_MS * 2 ** (s.fails - 1));
        this.d.log?.line(p.feed ? `${p.feed} eta failed` : 'kl eta failed', undefined, { path: key, err: String(e).slice(0, 80) });
      })
      .finally(() => {
        s.inflight = null;
      });
    return s.inflight;
  }

  /** `go`: asked before each download; false leaves that one out. */
  private async refresh(paths: IntercityLivePath[], go: (p: IntercityLivePath) => boolean = () => true): Promise<void> {
    const t = this.d.transport;
    if (!t || !paths.length) return;
    // Least recently fetched first (never fetched before all), so a feed's request budget reaches every direction in turn.
    const last = (p: IntercityLivePath) => this.paths.get(liveKey(p))?.fetchedAt ?? -Infinity;
    const queue = paths.filter(p => IntercityService.reaches(t, p)).sort((a, b) => last(a) - last(b));
    const worker = async () => {
      for (let p = queue.shift(); p !== undefined; p = queue.shift()) if (go(p)) await this.download(p, t);
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, queue.length) }, worker));
  }

  /** Whether a rate-limited feed has more of this minute's requests left than the CARDS_RESERVE. */
  private spare(p: IntercityLivePath): boolean {
    const limit = p.feed ? FEED_LIMITS[p.feed] : undefined;
    if (!limit) return true;
    const now = this.d.clock.now();
    return this.feedState(p.feed!).sent.filter(at => now - at < 60_000).length < limit.perMin - CARDS_RESERVE;
  }

  /** Whether this device can ask a live site about this pattern now. */
  canAsk(index: StaticIndex, key: string): boolean {
    const now = this.d.clock.now();
    return (
      this.d.mode() !== 'schedule' &&
      (index.intercity?.live[key] ?? []).some(p => IntercityService.reaches(this.d.transport, p) && !this.held(p, now) && this.spare(p))
    );
  }

  /**
   * Ask about these patterns and wait for the answers, at most `ms` (one that lands later is kept for the next reader). What is not sent
   * by then, or when the next `ask` begins, is not sent; nor what the stop cards need of a site's request budget. Never rejects.
   */
  async ask(index: StaticIndex, keys: readonly string[], ms: number): Promise<void> {
    const mine = ++this.asks;
    let late = false;
    const go = (p: IntercityLivePath) => mine === this.asks && !late && this.spare(p);
    const paths = new Map(keys.flatMap(k => index.intercity?.live[k] ?? []).map(p => [liveKey(p), p]));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.refresh([...paths.values()], go), new Promise<void>(r => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
    late = true;
  }

  /** Ask what is due at these stops, pattern `first` before the rest, and wait for the answers, at most `ms`. Never rejects. */
  async settle(index: StaticIndex, locationIds: readonly Id[], first: string, ms: number): Promise<void> {
    if (this.d.mode() === 'schedule') return;
    const own = this.refresh([...(index.intercity?.live[first] ?? [])]);
    const all = Promise.all([own, this.refresh(this.pathsFor(index, locationIds))]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>(r => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
  }

  /**
   * Whether the rows held for a pattern are older than the last try to read its site: an answer is on its way (`waiting`), or the try
   * failed or could not be sent (`failed`). Null: they are from its site's latest answer, or it has no live site to ask.
   */
  unread(index: StaticIndex, key: string): 'waiting' | 'failed' | null {
    if (this.d.mode() === 'schedule') return null;
    const now = this.d.clock.now();
    const paths = (index.intercity?.live[key] ?? []).filter(p => IntercityService.reaches(this.d.transport, p));
    const states = paths.map(p => this.paths.get(liveKey(p)));
    if (states.some(s => s?.inflight)) return 'waiting';
    if (states.some(s => s?.failed || s?.capped) || paths.some(p => this.held(p, now))) return 'failed';
    // Due, and still queued behind the others.
    return states.some(s => !s || s.fetchedAt === null || now - s.fetchedAt > 2 * REUSE_MS) ? 'waiting' : null;
  }

  /** The rows at these stops from the answers already here, made by `build` (the caller, off the launch path, brings the code). Asks nothing. */
  rowsHeld(index: StaticIndex, locationIds: readonly Id[], build: RowsCode['intercityArrivals']) {
    if (!index.intercity || this.d.mode() === 'schedule') return [];
    return build(index, locationIds, key => this.live(index, key), this.d.clock.now(), { mode: this.d.mode() });
  }

  /** The rider pressed Retry, or the device is back online: ask every failed direction at the next answer, as if for the first time (so
   *  that answer is `intercityPending` and the poller fetches the rows soon after). A feed's own hold (FEED_LIMITS) stands. */
  retry(): void {
    for (const s of this.paths.values())
      if (s.failed) {
        s.failed = false;
        s.fetchedAt = null;
      }
  }

  /** The live state of one pattern from the held rows. */
  private live(index: StaticIndex, key: string): IntercityLive {
    const paths = index.intercity?.live[key] ?? [];
    if (!paths.length) return { state: 'none' };
    if (!paths.some(p => IntercityService.reaches(this.d.transport, p))) return { state: 'unavailable' };
    const rows: (IntercityLiveRow | undefined)[][] = [];
    let any = false;
    for (const p of paths) {
      const snap = this.snaps.get(liveKey(p));
      if (!snap) continue;
      any = true;
      const at = p.feed ? byStop(index.sequences[key] ?? [], p, snap.direction.rows) : snap.direction.rows.map(r => p.seq[r.seq]);
      snap.direction.rows.forEach((r, j) => {
        const i = at[j];
        if (i === undefined || i < 0) return;
        (rows[i] ??= []).push({ code: r.code, info: r.info, plate: r.plate, clock: snap.clock, ...(p.feed ? { feed: p.feed } : {}) });
      });
    }
    if (!any) {
      const states = paths.map(p => this.paths.get(liveKey(p)));
      if (states.some(s => s?.failed) || paths.some(p => this.held(p, this.d.clock.now()))) return { state: 'failed' };
      // Never downloaded yet (asked now, or queued behind MAX_PARALLEL): its first download is on its way.
      return states.some(s => s && s.fetchedAt === null && !s.capped) ? { state: 'loading' } : { state: 'none' };
    }
    return { state: 'ok', rows };
  }

  /**
   * `result` (the city feeds' answer for these locations) with the intercity rows added. A request with no intercity visit is returned
   * as it is. Never waits for Keelung eBus: a direction still downloading or failed falls back to the timetable, with the reason on its
   * rows. Waits at most ROWS_WAIT_MS for the rows' own code, and rejects only when that cannot be loaded.
   */
  async augment(result: ArrivalsResult, index: StaticIndex | null | undefined, locationIds: readonly Id[], scope?: ArrivalScope) {
    if (!index?.intercity) return result;
    const mode = this.d.mode();
    const paths = mode === 'schedule' ? [] : this.pathsFor(index, locationIds, scope);
    const hasVisits = scope
      ? isScheduledId(scope.routeId)
      : locationIds.some(id => (index.visitsByLocation[id] ?? []).some(v => isScheduledId(v.routeId)));
    if (!hasVisits) return result;
    const code = await this.rowsCode();
    if (!code) return { ...result, intercityPending: true };
    // Started, not awaited: each download records itself as it lands (`download` never rejects), for the next poll to use.
    if (paths.length) {
      for (const p of paths) if (IntercityService.reaches(this.d.transport, p)) this.state(liveKey(p));
      void this.refresh(paths);
    }
    const rows = code.intercityArrivals(index, locationIds, key => this.live(index, key), this.d.clock.now(), { mode, scope });
    if (!rows.length) return result;
    const pending = rows.some(a => a.fallback === 'loading');
    return { ...result, arrivals: [...result.arrivals, ...rows], ...(pending ? { intercityPending: true } : {}) };
  }
}

/** The stop id a scheduled stop id names: `tnn:S34845.0` → `34845`. */
const tdxStopId = (stopId: Id): string => {
  const i = stopId.indexOf(':');
  const rest = stopId.slice(i + 2);
  const dot = rest.lastIndexOf('.');
  return dot > 0 ? rest.slice(0, dot) : rest;
};

/**
 * For each of a feed direction's rows (in `seq` order), the index into the pattern's sequence it stands for, or -1. Only rows naming one
 * of the pattern's sub-routes count (one answer holds every sub-route of the route, and branches share stops). A stop the pattern visits
 * once takes that visit, whatever order the rows come in; a stop it visits twice (a loop) takes the first such visit after the one its
 * sub-route's row before took.
 */
export function byStop(
  visits: readonly { stopId: Id }[],
  p: IntercityLivePath,
  rows: readonly { stopId: string; subRoute: string | null }[],
) {
  const subs = new Set(p.subs ?? [p.subRoute]);
  const at = new Map<string, number[]>();
  visits.forEach((v, i) => {
    const sid = tdxStopId(v.stopId);
    const l = at.get(sid);
    if (l) l.push(i);
    else at.set(sid, [i]);
  });
  const last = new Map<string, number>(); // per sub-route: a pattern can merge several, each in its own run of rows
  return rows.map(r => {
    if (r.subRoute === null || !subs.has(r.subRoute)) return -1;
    const cands = at.get(r.stopId);
    if (!cands) return -1;
    const after = last.get(r.subRoute) ?? -1;
    const i = cands.length === 1 ? cands[0]! : (cands.find(c => c > after) ?? -1);
    if (i >= 0) last.set(r.subRoute, i);
    return i;
  });
}

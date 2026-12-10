// services/intercity: the intercity layer of every arrivals request (the Taipei–Keelung intercity buses). The data worker answers for the city feeds; this adds the
// intercity rows at the same locations: Keelung eBus live rows (one request per route direction in view, on the page, because the native
// HTTP plugin that reaches it lives here), then core/intercity-arrivals picks live or timetable per stop. A direction's download is
// reused for REUSE_MS and backs off after a failure; a failed direction keeps its last rows, which age on their own change clock. An
// answer waits for Keelung eBus at most LIVE_WAIT_MS, so the city rows are never held up by it.
//
// The transport is taken by shape: platform/kl-transport (native: CapacitorHttp; the dev server: its proxy), a replayed session, or none
// (a web build: the timetable only, which the stop says).
import { intercityArrivals, type IntercityLive, type IntercityLiveRow, type IntercityMode } from '../core/intercity-arrivals';
import { isIntercityId, patternKey } from '../core/intercity';
import { KlSnapshots, parseKlDirection } from '../core/kl-eta';
import type { ArrivalScope, ArrivalsResult, Id, StaticIndex } from '../core/types';
import type { Clock, Log, Scheduler } from '../ports';

/** One Keelung eBus direction's download: the body (JSON text or parsed) and the device time it arrived. */
export interface KlTransport {
  fetchPath(path: number, signal?: AbortSignal): Promise<{ body: unknown; receivedAt: number }>;
}
export interface IntercityDeps {
  /** Null: this platform cannot reach the live feed. */
  transport: KlTransport | null;
  clock: Clock;
  /** Which sources to use (a dev build's switch; `auto` otherwise). Read at each request. */
  mode: () => IntercityMode;
  log?: Log;
  /** Timers (default: setTimeout), for the LIVE_WAIT_MS cap. */
  scheduler?: Pick<Scheduler, 'after'>;
}

/** A direction's download is reused this long: the site caches about 30 s and its trunk rows change about once a minute. */
export const REUSE_MS = 20_000;
/** After a failed download, wait this long (doubling, up to the cap) before asking that direction again. */
export const FAIL_BACKOFF_MS = 15_000,
  FAIL_BACKOFF_MAX_MS = 120_000;
/** At most this many directions are asked at once. */
export const MAX_PARALLEL = 4;
/**
 * An arrivals answer waits at most this long for Keelung eBus: the city rows are never held up by it. Downloads still running go on, and
 * the next poll uses them; meanwhile the stop shows the rows already held, or the timetable.
 */
export const LIVE_WAIT_MS = 1500;

interface PathState {
  fetchedAt: number | null;
  inflight: Promise<void> | null;
  fails: number;
  retryAt: number;
  /** The last download failed (its last good rows, if any, are kept). */
  failed: boolean;
}

export class IntercityService {
  private readonly snaps = new KlSnapshots();
  private readonly paths = new Map<number, PathState>();
  constructor(private readonly d: IntercityDeps) {}

  /** The paths serving the intercity visits a request covers. */
  private pathsFor(index: StaticIndex, locationIds: readonly Id[], scope?: ArrivalScope): number[] {
    const live = index.intercity?.live;
    if (!live) return [];
    const keys = new Set<string>();
    if (scope) {
      if (isIntercityId(scope.routeId)) keys.add(patternKey(scope.routeId, scope.direction));
    } else
      for (const lid of locationIds)
        for (const v of index.visitsByLocation[lid] ?? []) if (isIntercityId(v.routeId)) keys.add(patternKey(v.routeId, v.direction));
    return [...new Set([...keys].flatMap(k => (live[k] ?? []).map(p => p.path)))];
  }

  private state(path: number): PathState {
    let s = this.paths.get(path);
    if (!s) this.paths.set(path, (s = { fetchedAt: null, inflight: null, fails: 0, retryAt: 0, failed: false }));
    return s;
  }

  private download(path: number, t: KlTransport): Promise<void> {
    const s = this.state(path),
      now = this.d.clock.now();
    if (s.inflight) return s.inflight;
    if (s.fetchedAt !== null && now - s.fetchedAt < REUSE_MS && !s.failed) return Promise.resolve();
    if (s.failed && now < s.retryAt) return Promise.resolve();
    s.inflight = t
      .fetchPath(path)
      .then(({ body, receivedAt }) => {
        const dir = parseKlDirection(body, path);
        if (!dir) throw new Error(`Keelung eBus ${path}: unusable answer`);
        this.snaps.ingest(dir, receivedAt);
        s.fetchedAt = receivedAt;
        s.fails = 0;
        s.failed = false;
      })
      .catch(e => {
        s.fails++;
        s.failed = true;
        s.retryAt = this.d.clock.now() + Math.min(FAIL_BACKOFF_MAX_MS, FAIL_BACKOFF_MS * 2 ** (s.fails - 1));
        this.d.log?.line('kl eta failed', undefined, { path, err: String(e).slice(0, 80) });
      })
      .finally(() => {
        s.inflight = null;
      });
    return s.inflight;
  }

  private async refresh(paths: number[]): Promise<void> {
    const t = this.d.transport;
    if (!t || !paths.length) return;
    const queue = [...paths];
    const worker = async () => {
      for (let p = queue.shift(); p !== undefined; p = queue.shift()) await this.download(p, t);
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, queue.length) }, worker));
  }

  /** The live state of one pattern from the held rows. */
  private live(index: StaticIndex, key: string): IntercityLive {
    const paths = index.intercity?.live[key] ?? [];
    if (!paths.length) return { state: 'none' };
    if (!this.d.transport) return { state: 'unavailable' };
    const rows: (IntercityLiveRow | undefined)[][] = [];
    let any = false;
    for (const p of paths) {
      const snap = this.snaps.get(p.path);
      if (!snap) continue;
      any = true;
      for (const r of snap.direction.rows) {
        const i = p.seq[r.seq];
        if (i === undefined || i < 0) continue;
        (rows[i] ??= []).push({ code: r.code, info: r.info, plate: r.plate, clock: snap.clock });
      }
    }
    if (!any) return paths.some(p => this.paths.get(p.path)?.failed) ? { state: 'failed' } : { state: 'none' };
    return { state: 'ok', rows };
  }

  /**
   * `result` (the city feeds' answer for these locations) with the intercity rows added. A request with no intercity visit is returned
   * as it is. Never rejects for the intercity part: a failed direction falls back to the timetable, with the reason on its rows.
   */
  async augment(result: ArrivalsResult, index: StaticIndex | null | undefined, locationIds: readonly Id[], scope?: ArrivalScope) {
    if (!index?.intercity) return result;
    const mode = this.d.mode();
    const paths = mode === 'schedule' ? [] : this.pathsFor(index, locationIds, scope);
    const hasVisits = scope
      ? isIntercityId(scope.routeId)
      : locationIds.some(id => (index.visitsByLocation[id] ?? []).some(v => isIntercityId(v.routeId)));
    if (!hasVisits) return result;
    if (paths.length) {
      const after = this.d.scheduler?.after ?? ((ms: number, fn: () => void) => clearTimeout.bind(null, setTimeout(fn, ms)));
      let cancel: (() => void) | null = null;
      await Promise.race([this.refresh(paths), new Promise<void>(resolve => (cancel = after(LIVE_WAIT_MS, resolve)))]);
      (cancel as (() => void) | null)?.();
    }
    const rows = intercityArrivals(index, locationIds, key => this.live(index, key), this.d.clock.now(), { mode, scope });
    return rows.length ? { ...result, arrivals: [...result.arrivals, ...rows] } : result;
  }
}

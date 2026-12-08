import type { StaticIndex, ArrivalsResult, ArrivalScope } from '../core/types';
import { tlog, perfOn } from '../perf';
import { asset } from './asset';
type Pending = { res: (v: any) => void; rej: (e: Error) => void };
/**
 * Longest an arrivals call may wait for the worker (#35 D6): above Taipei's and New Taipei's 20 s transport timeouts plus the
 * grace. Without it a reply lost with a dead worker left the poller "loading" forever (it never overlaps, so it never asked again).
 */
export const ARRIVALS_TIMEOUT_MS = 60_000;
export class DataWorkerTimeoutError extends Error {
  constructor(op: string, ms: number) {
    super(`Data worker did not answer ${op} within ${Math.round(ms / 1000)} s`);
    this.name = 'DataWorkerTimeoutError';
  }
}
/** What DataClient talks to: the data worker (data/worker.ts), or an InProcessWorker (data/in-process-worker.ts) in tests and replay. */
export interface DataWorkerPort {
  postMessage(message: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}
const startWorker = (): DataWorkerPort => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
/** Main-thread proxy to the data worker. */
export class DataClient {
  private n = 0;
  private pending = new Map<number, Pending>();
  private indexHandler: ((i: StaticIndex, source: string) => void) | null = null;
  /** A refreshed index that arrived before the app installed its handler (the newest one only; an older one is superseded). */
  private heldIndex: { index: StaticIndex; source: string } | null = null;
  /**
   * The last stop-data refresh failed (a download cut off, corrupt, the host down) or was rejected by validation, and none has
   * succeeded since: the app is on the data it had, which the UI says (#453). Null until then, and again after a refresh lands.
   */
  refreshProblem: { kind: 'failed' | 'rejected'; at: number } | null = null;
  /**
   * Called when `refreshProblem` changes (a retry failing the same way is no change). Covers this session only: a rejection saved by an
   * earlier launch shows again at the worker's next attempt, after its rejection window.
   */
  onRefreshProblem: () => void = () => {};
  /**
   * The handler for refreshed indexes the worker pushes after init. The app sets it only once boot has applied the init index, and a
   * fast refresh can land before that (it starts with init, and boot also waits for the map): such an index is held, not dropped, and
   * handed to the handler on a microtask once it is set, after the code that set it has run. Without this the session kept the
   * pre-refresh index (e.g. no English names after the #9 upgrade) until the next refresh, a day later.
   */
  get onIndex(): (i: StaticIndex, source: string) => void {
    return this.indexHandler ?? (() => {}); // e2e flows call it to stand in for a worker refresh
  }
  set onIndex(fn: (i: StaticIndex, source: string) => void) {
    this.indexHandler = fn;
    if (!this.heldIndex) return;
    queueMicrotask(() => {
      const held = this.heldIndex;
      this.heldIndex = null;
      if (held && this.indexHandler) this.indexHandler(held.index, held.source);
    });
  }
  constructor(private readonly w: DataWorkerPort = startWorker()) {
    this.w.onerror = e => {
      const error = new Error(`Data worker failed: ${e.message || 'unknown error'} (${e.filename}:${e.lineno}:${e.colno})`);
      console.error('[tpbus] ' + error.message);
      for (const p of this.pending.values()) p.rej(error);
      this.pending.clear();
    };
    this.w.onmessage = e => {
      const m = e.data;
      if (m.event === 'log') {
        console.info(m.line);
        return;
      }
      if (typeof m.sentAt === 'number') tlog(`ipc worker->main ${m.event ?? 'reply'}`, undefined, { delayMs: Date.now() - m.sentAt });
      if (m.event === 'index') {
        if (this.refreshProblem) {
          this.refreshProblem = null;
          this.onRefreshProblem();
        }
        if (this.indexHandler && !this.heldIndex) this.indexHandler(m.index, m.source);
        else this.heldIndex = { index: m.index, source: m.source }; // not handed over yet (a held one is superseded)
        return;
      }
      if (m.event === 'refresh-failed' || m.event === 'refresh-rejected') {
        console.warn(`[tpbus] stop data ${m.event}: ${m.reason} (the worker will try again)`); // the app keeps the index it has
        const kind = m.event === 'refresh-failed' ? 'failed' : 'rejected';
        if (this.refreshProblem?.kind === kind) return;
        this.refreshProblem = { kind, at: Date.now() };
        this.onRefreshProblem();
        return;
      }
      if (m.event) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error
        ? p.rej(Object.assign(new Error(m.error), typeof m.retryAfterMs === 'number' ? { retryAfterMs: m.retryAfterMs } : {}))
        : p.res(m.ok);
    };
  }
  private call<T>(msg: { op: string; [k: string]: unknown }, timeoutMs?: number): Promise<T> {
    const id = ++this.n;
    return new Promise((res, rej) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle =
        <A>(f: (a: A) => void) =>
        (a: A) => {
          clearTimeout(timer);
          f(a);
        };
      this.pending.set(id, { res: settle(res), rej: settle(rej) });
      if (timeoutMs !== undefined)
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          rej(new DataWorkerTimeoutError(msg.op, timeoutMs)); // a late reply finds no pending entry and is dropped
        }, timeoutMs);
      this.w.postMessage({ id, ...msg });
    });
  }
  init(fixture: boolean | 'long') {
    return this.call<{ index: StaticIndex; source: string }>({
      op: 'init',
      fixture,
      perf: perfOn(),
      seedUrl: new URL(asset('/seed-static.json.gz'), location.href).href,
    });
  }
  /** Start the ETA downloads for a place early; the answer is not awaited and a failure is the first poll's to report. */
  prefetch(locationIds: string[]) {
    this.w.postMessage({ op: 'prefetch', locationIds });
  }
  /** Rejects after ARRIVALS_TIMEOUT_MS. (init has no timeout: the seed is local and the live fallback has its own fetch timeouts.) */
  arrivals(locationIds: string[], scope?: ArrivalScope) {
    return this.call<ArrivalsResult>({ op: 'arrivals', locationIds, scope }, ARRIVALS_TIMEOUT_MS);
  }
  /** The device came back online: clear the worker's ETA failure backoff so the pollers' retryNow() can download at once. */
  connectionRestored() {
    this.w.postMessage({ op: 'connection-restored' });
  }
}

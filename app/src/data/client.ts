import type { StaticIndex, ArrivalsResult, ArrivalScope, Place } from '../core/types';
import { tlog, perfOn } from '../perf';
import { work, workTurn } from '../measurement/work';
import { asset } from './asset';
import type { Clock, DataWorkerPort, Scheduler, WorkerHost } from '../ports';
import { liveClock, liveScheduler } from '../platform/clock';
import type { PackRef } from '../core/packs';
import type { EnsureRegionsResult } from './data-core';
import { IndexAssembler, isIndexPart, type IndexHead } from './index-transfer';
type Pending = { res: (v: any) => void; rej: (e: Error) => void };
/**
 * Longest an arrivals call may wait for the worker: above Taipei's and New Taipei's 20 s transport timeouts plus the
 * grace. Without it a reply lost with a dead worker left the poller "loading" forever (it never overlaps, so it never asked again).
 */
export const ARRIVALS_TIMEOUT_MS = 60_000;
/**
 * Longest an ensureRegions call may wait: several region downloads on a slow link can take minutes, and its timeout never counts as a
 * lost worker (the worker answers arrivals meanwhile).
 */
export const ENSURE_REGIONS_TIMEOUT_MS = 180_000;
export class DataWorkerTimeoutError extends Error {
  constructor(op: string, ms: number) {
    super(`Data worker did not answer ${op} within ${Math.round(ms / 1000)} s`);
    this.name = 'DataWorkerTimeoutError';
  }
}
export class DataWorkerRestartedError extends Error {
  constructor(reason: string) {
    super(`Data worker restarted (${reason}) before it answered`);
    this.name = 'DataWorkerRestartedError';
  }
}
/** What DataClient talks to (ports/): the data worker (data/worker.ts), or an InProcessWorker (data/in-process-worker.ts) in tests and replay. */
export type { DataWorkerPort, WorkerHost };
/** The live host: each start is a new module worker running data/worker.ts. */
export const liveWorkerHost: WorkerHost = {
  start: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
};
/**
 * A WorkerHost whose workers come from a host that is not ready yet (`?replay=` loads its session first, src/app/dev-data.ts; here, not beside InProcessWorker, so the page's bundle does not take the
 * data core with it): each
 * start gives a port at once that holds its messages until the host is there, then starts a worker and forwards them in order. If the
 * host never comes, the port reports an error, as a worker that failed to start does, and drops what it held.
 */
export function deferredWorkerHost(host: Promise<WorkerHost>): WorkerHost {
  return {
    start(): DataWorkerPort {
      const held: unknown[] = [];
      let worker: DataWorkerPort | null = null,
        failed: { error: unknown } | null = null,
        stopped = false;
      const fail = () => {
        if (!stopped && failed)
          port.onerror?.({
            message: String(failed.error),
            error: failed.error,
            filename: 'deferred host',
            lineno: 0,
            colno: 0,
          } as ErrorEvent);
      };
      const port: DataWorkerPort = {
        onmessage: null,
        onerror: null,
        postMessage(m) {
          if (stopped) return;
          if (worker) worker.postMessage(m);
          else if (failed)
            queueMicrotask(fail); // every message to a host that never came fails, as to a dead worker
          else held.push(m);
        },
        terminate() {
          stopped = true;
          held.length = 0;
          worker?.terminate?.();
        },
      };
      host.then(
        h => {
          if (stopped) return;
          worker = h.start();
          worker.onmessage = e => port.onmessage?.(e);
          worker.onerror = e => port.onerror?.(e);
          for (const m of held.splice(0)) worker.postMessage(m);
        },
        error => {
          failed = { error };
          held.length = 0;
          fail();
        },
      );
      return port;
    },
  };
}
/**
 * The worker's init reply: the index, where it came from, the packs it was built from (step 4.4a), and its places as the worker grouped
 * them (data/worker-protocol.ts `serveDataCore`; absent from a port that does not group).
 */
type InitReply = { index: StaticIndex; source: string; packs?: PackRef[]; places?: Place[] };
/** A refreshed index's handler; `packs` and `places` are absent when a browser flow stands in for a refresh. */
type IndexHandler = (i: StaticIndex, source: string, packs?: PackRef[], places?: Place[]) => void;
/** The time, timers and seed URL a client runs on: the page's by default, a VirtualClock's in the L3 kernel (step 4.8). */
export interface DataClientPorts {
  /** Dates a refresh problem. */
  clock: Clock;
  /** A call's timeout and the worker-lost report after it. */
  scheduler: Pick<Scheduler, 'after'>;
  /** The bundled seed's URL (the fixture files sit next to it), read at each init. */
  seedUrl(): string;
}
const LIVE_CLIENT_PORTS: DataClientPorts = {
  clock: liveClock,
  scheduler: liveScheduler,
  seedUrl: () => new URL(asset('/seed-static.json.gz'), location.href).href,
};
/** Main-thread proxy to the data worker. */
export class DataClient {
  private n = 0;
  private pending = new Map<number, Pending>();
  private indexHandler: IndexHandler | null = null;
  /** A refreshed index that arrived before the app installed its handler (the newest one only; an older one is superseded). */
  private heldIndex: { index: StaticIndex; source: string; packs?: PackRef[]; places?: Place[] } | null = null;
  /**
   * The last stop-data refresh failed (a download cut off, corrupt, the host down) or was rejected by validation, and none has
   * succeeded since: the app is on the data it had, which the UI says. Null until then, and again after a refresh lands.
   */
  refreshProblem: { kind: 'failed' | 'rejected'; at: number } | null = null;
  /**
   * Called when `refreshProblem` changes (a retry failing the same way is no change). Covers this session only: a rejection saved by an
   * earlier launch shows again at the worker's next attempt, after its rejection window.
   */
  onRefreshProblem: () => void = () => {};
  /** The data worker threw (its script failed or crashed); pending requests have been rejected. */
  onWorkerError: () => void = () => {};
  /**
   * The handler for refreshed indexes the worker pushes after init. The app sets it only once boot has applied the init index, and a
   * fast refresh can land before that (it starts with init, and boot also waits for the map): such an index is held, not dropped, and
   * handed to the handler on a microtask once it is set, after the code that set it has run. Without this the session kept the
   * pre-refresh index (e.g. no English names after the #9 upgrade) until the next refresh, a day later.
   */
  get onIndex(): IndexHandler {
    return this.indexHandler ?? (() => {}); // e2e flows call it to stand in for a worker refresh
  }
  set onIndex(fn: IndexHandler) {
    this.indexHandler = fn;
    if (!this.heldIndex) return;
    queueMicrotask(() => {
      const held = this.heldIndex;
      this.heldIndex = null;
      if (held && this.indexHandler) this.indexHandler(held.index, held.source, held.packs, held.places);
    });
  }
  /**
   * The worker left a call unanswered for ARRIVALS_TIMEOUT_MS: it is stuck or dead, and the app may restart it
   * (StaticCatalog.restart). Called on a later task, once per timeout, after the call has been rejected. An error event alone is not
   * taken as death (a worker can throw and live on): it rejects the waiting calls as before, and a dead worker's next call times out.
   */
  onWorkerLost: (reason: string) => void = () => {};
  private w: DataWorkerPort;
  private readonly host: WorkerHost | null;
  /** The last init that answered, sent again to a restarted worker. */
  private lastInit: { op: 'init'; [k: string]: unknown } | null = null;
  /** A restarted worker's init: calls wait for it, so none reaches a core without an index. */
  private reinit: Promise<unknown> | null = null;

  private readonly ports: DataClientPorts;
  /** A host (default: the live worker) can be restarted; a bare port (a test's) cannot. `ports` default to the page's. */
  constructor(worker: DataWorkerPort | WorkerHost = liveWorkerHost, ports: Partial<DataClientPorts> = {}) {
    this.ports = { ...LIVE_CLIENT_PORTS, ...ports };
    this.host = 'start' in worker && typeof worker.start === 'function' ? worker : null;
    this.w = this.host ? this.host.start() : (worker as DataWorkerPort);
    this.attach(this.w);
  }
  private attach(w: DataWorkerPort) {
    w.onerror = e => {
      if (w !== this.w) return;
      const error = new Error(`Data worker failed: ${e.message || 'unknown error'} (${e.filename}:${e.lineno}:${e.colno})`);
      console.error('[tpbus] ' + error.message);
      this.rejectPending(error);
      this.onWorkerError();
    };
    // An index comes in parts (data/index-transfer.ts), each its own message: they are kept until the message that carries the index.
    const assembler = new IndexAssembler();
    // Reading e.data deserializes the message on the main thread: one span covers it and its handling.
    w.onmessage = e =>
      work('worker_message', () => {
        if (w !== this.w) return; // a replaced worker's late message
        let m = e.data;
        if (isIndexPart(m)) {
          assembler.add(m);
          return w.postMessage({ op: 'index-ack', n: m.n }); // read: the worker may post the next one (data/worker-protocol.ts)
        }
        if (m.head || m.ok?.head) w.postMessage({ op: 'index-ack', n: m.n });
        try {
          if (m.head) m = this.assemble(assembler, m);
          else if (m.ok?.head) m = { ...m, ok: this.assemble(assembler, m.ok) };
        } catch (error) {
          console.error(`[tpbus] ${String(error)}`);
          if (m.event) return; // a refresh that did not arrive whole is dropped: the app keeps its index, and the next one comes whole
          m = { id: m.id, error: String(error) };
        }
        if (m.event === 'log') {
          console.info(m.line);
          return;
        }
        if (typeof m.sentAt === 'number')
          tlog(`ipc worker->main ${m.event ?? 'reply'}`, undefined, { delayMs: this.ports.clock.now() - m.sentAt });
        if (m.event === 'index') {
          if (this.refreshProblem) {
            this.refreshProblem = null;
            this.onRefreshProblem();
          }
          if (this.indexHandler && !this.heldIndex) {
            // On a task of its own, so the page's timers and frames get a turn first, and adopting it (building and applying the catalog)
            // is reported as `catalog_build`, not as this message's work.
            const { index, source, packs, places } = m;
            this.ports.scheduler.after(0, () => work('catalog_build', () => this.indexHandler?.(index, source, packs, places)));
          } else this.heldIndex = { index: m.index, source: m.source, packs: m.packs, places: m.places }; // not handed over yet (a held one is superseded)
          return;
        }
        if (m.event === 'refresh-failed' || m.event === 'refresh-rejected') {
          console.warn(`[tpbus] stop data ${m.event}: ${m.reason} (the worker will try again)`); // the app keeps the index it has
          const kind = m.event === 'refresh-failed' ? 'failed' : 'rejected';
          if (this.refreshProblem?.kind === kind) return;
          this.refreshProblem = { kind, at: this.ports.clock.now() };
          this.onRefreshProblem();
          return;
        }
        if (m.event) return;
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        workTurn('worker_reply'); // the caller resumes after this handler's span: name its code too
        m.error
          ? p.rej(Object.assign(new Error(m.error), typeof m.retryAfterMs === 'number' ? { retryAfterMs: m.retryAfterMs } : {}))
          : p.res(m.ok);
      });
  }
  /** A message with an index head, with the index (and its places) built from it and the parts before it in place of the head. */
  private assemble<M extends { head: IndexHead }>(assembler: IndexAssembler, m: M) {
    const t = performance.now();
    const { head, ...rest } = m;
    const out = { ...rest, ...assembler.finish(head) };
    tlog('ipc index assembled', t, { parts: head.parts });
    return out;
  }
  private rejectPending(error: Error) {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.rej(error);
  }
  /**
   * Replace the worker with a fresh one: every call still waiting is rejected now (a poller retries on its backoff instead of
   * timing out at ARRIVALS_TIMEOUT_MS), and the last init that answered is sent again; the calls made meanwhile wait for it. Resolves
   * with that init's reply, or null when there was none to repeat. Throws when the worker was given as a bare port (no host).
   */
  restart(reason: string): Promise<InitReply | null> {
    if (!this.host) throw new Error('DataClient: a worker given without a host cannot be restarted');
    const old = this.w;
    old.onmessage = null;
    old.onerror = null;
    old.terminate?.();
    this.w = this.host.start();
    this.attach(this.w);
    this.rejectPending(new DataWorkerRestartedError(reason));
    this.reinit = null;
    if (!this.lastInit) return Promise.resolve(null);
    const reinit = this.post<InitReply>(this.lastInit, ARRIVALS_TIMEOUT_MS); // a fresh worker that never answers is not waited on forever
    this.reinit = reinit;
    const clear = () => {
      if (this.reinit === reinit) this.reinit = null;
    };
    reinit.then(clear, clear);
    return reinit;
  }
  private call<T>(msg: { op: string; [k: string]: unknown }, timeoutMs?: number, lostOnTimeout = true): Promise<T> {
    const reinit = this.reinit;
    if (!reinit) return this.post<T>(msg, timeoutMs, lostOnTimeout);
    // A restarted worker is still loading its index: ask once it has (or has failed; the call then fails on its own).
    const settled = () => this.post<T>(msg, timeoutMs, lostOnTimeout);
    return reinit.then(settled, settled);
  }
  /** `lostOnTimeout`: a timeout also reports the worker lost (`onWorkerLost`); false for a call whose own work may be slow. */
  private post<T>(msg: { op: string; [k: string]: unknown }, timeoutMs?: number, lostOnTimeout = true): Promise<T> {
    const id = ++this.n;
    return new Promise((res, rej) => {
      let cancel: (() => void) | undefined;
      const settle =
        <A>(f: (a: A) => void) =>
        (a: A) => {
          cancel?.();
          f(a);
        };
      this.pending.set(id, { res: settle(res), rej: settle(rej) });
      if (timeoutMs !== undefined)
        cancel = this.ports.scheduler.after(timeoutMs, () => {
          if (!this.pending.delete(id)) return;
          rej(new DataWorkerTimeoutError(msg.op, timeoutMs)); // a late reply finds no pending entry and is dropped
          // A live worker answers within its transports' timeouts: this one is stuck or dead. On a later task, so a restart whose re-init
          // this was has finished settling first.
          if (lostOnTimeout) this.ports.scheduler.after(0, () => this.onWorkerLost(`${msg.op} timed out`));
        });
      this.w.postMessage({ id, ...msg });
    });
  }
  init(fixture: boolean | 'long') {
    const msg = { op: 'init', fixture, perf: perfOn(), seedUrl: this.ports.seedUrl() } as const;
    return this.call<InitReply>(msg).then(r => {
      this.lastInit = msg;
      return r;
    });
  }
  /** Start the ETA downloads for a place early; the answer is not awaited and a failure is the first poll's to report. */
  prefetch(locationIds: string[]) {
    if (this.reinit) return; // a restarted worker has no index yet; the first poll downloads
    this.w.postMessage({ op: 'prefetch', locationIds });
  }
  /** Rejects after ARRIVALS_TIMEOUT_MS. (init has no timeout: the seed is local and the live fallback has its own fetch timeouts.) */
  arrivals(locationIds: string[], scope?: ArrivalScope) {
    return this.call<ArrivalsResult>({ op: 'arrivals', locationIds, scope }, ARRIVALS_TIMEOUT_MS);
  }
  /**
   * Load these scheduled regions (core/sched-regions.ts) in the worker, if not loaded yet. The index with them laid arrives as an `index`
   * event (`region`) before this resolves. Rejects after ENSURE_REGIONS_TIMEOUT_MS, which is not taken as a lost worker.
   */
  ensureRegions(ids: string[]) {
    return this.call<EnsureRegionsResult>({ op: 'ensure-regions', ids }, ENSURE_REGIONS_TIMEOUT_MS, false);
  }
  /** The device came back online: clear the worker's ETA failure backoff so the pollers' retryNow() can download at once. */
  connectionRestored() {
    this.w.postMessage({ op: 'connection-restored' });
  }
}

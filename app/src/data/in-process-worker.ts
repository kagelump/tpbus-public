// A data worker in the same thread (Phase 4 step 4.3): a DataCore over the ports a test or a replay gives it, served with the worker's
// own protocol (data/worker-protocol.ts) and handed to DataClient in place of a `Worker`. Messages are structured-cloned and delivered on
// a microtask each way, as a worker's are. `core` is there for tests that want to look inside; `terminate()` stops it, as a dead worker.
// It lives in data/ while DataCore does (sim/ may not import data/).
import { DataCore, type DataCoreDeps } from './data-core';
import type { DataWorkerPort, WorkerHost } from './client';
import { serveDataCore, type DataRequest } from './worker-protocol';

export class InProcessWorker implements DataWorkerPort {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly core: DataCore;
  /** Every request posted to the core, in order (after cloning). */
  readonly requests: DataRequest[] = [];
  private readonly serve: (m: DataRequest) => Promise<void>;
  private terminated = false;

  constructor(deps: DataCoreDeps) {
    this.core = new DataCore(deps);
    this.serve = serveDataCore(this.core, m => this.reply(m), deps.clock);
  }
  postMessage(message: unknown): void {
    if (this.terminated) return;
    const m = structuredClone(message) as DataRequest;
    this.requests.push(m);
    queueMicrotask(() => void this.serve(m));
  }
  /** Like `Worker.terminate`: nothing more is answered or emitted, and the core's refresh timer is stopped. */
  terminate(): void {
    this.terminated = true;
    this.core.dispose();
  }
  private reply(m: unknown) {
    if (this.terminated) return;
    const data = structuredClone(m);
    queueMicrotask(() => {
      if (!this.terminated) this.onmessage?.({ data } as MessageEvent);
    });
  }
}

/**
 * A WorkerHost whose workers come from a host that is not ready yet (`?replay=` loads its session first, src/app/dev-data.ts): each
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
        if (!stopped && failed) port.onerror?.({ message: String(failed.error), error: failed.error } as ErrorEvent);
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

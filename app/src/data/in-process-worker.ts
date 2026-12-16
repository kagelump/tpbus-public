// A data worker in the same thread (Phase 4 step 4.3): a DataCore over the ports a test or a replay gives it, served with the worker's
// own protocol (data/worker-protocol.ts) and handed to DataClient in place of a `Worker`. Messages are structured-cloned and delivered on
// a microtask each way, as a worker's are. `core` is there for tests that want to look inside; `terminate()` stops it, as a dead worker.
// It lives in data/ while DataCore does (sim/ may not import data/).
import { DataCore, type DataCoreDeps } from './data-core';
import type { DataWorkerPort } from './client';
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
    this.serve = serveDataCore(this.core, m => this.reply(m), deps.clock, deps.scheduler);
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

// Shared Worker-wrapping fixture for browser flows (issues #10 and #35). Pass it to page.addInitScript before boot: it wraps only
// the app's data worker (`data/worker.ts`; MapLibre's workers are untouched) and rewrites its `arrivals` replies before DataClient
// sees them, so the real pollers, rendering and timers run unchanged and the fixture feed files are never edited.
// window.__workerControl:
//   remove / removeAll   drop one logical row / every row of a boarding side from the next successful replies
//   turnRound            the times of each successful reply in the opposite order, the last bus first
//   failNext             replace the next arrivals reply with an error carrying a 15 s retry hint (one shot)
//   failAll              replace every arrivals reply with an error without a hint, like a dead connection (until cleared)
//   dropNext             never deliver the next arrivals reply (a lost worker reply; one shot)
//   untimed              { routeId, direction, locationId }: that route has not departed, in each successful reply
//   delay                hold the next successful arrivals reply this many ms (one shot)
//   kill()               terminate the current data worker silently, as the OS does (no error event): calls to it are never answered
//   started / killed     how many data workers were started (the app's restarts included) / killed
//   requests             every arrivals request posted: { at, id, locationIds, scope }
//   responses / errors / dropped / delivered   what happened to the replies
// It must stay self-contained: addInitScript serializes the function source, so it cannot close over module scope.
/** Wrap only the app data worker; rewrite its arrivals result before the main thread receives it. */
export function installWorkerFixture() {
  const NativeWorker = window.Worker;
  const control = (window.__workerControl = {
    remove: null,
    removeAll: null,
    turnRound: false,
    untimed: null,
    failNext: false,
    failAll: false,
    dropNext: false,
    delay: 0,
    requests: [],
    dropped: [],
    responses: [],
    removed: [],
    errors: [],
    delivered: 0,
    started: 0,
    killed: 0,
    kill: () => {
      const w = workers[workers.length - 1];
      if (!w) return false;
      w._w.terminate();
      control.killed++;
      return true;
    },
  });
  const workers = [];
  class WorkerFixture {
    constructor(url, opts) {
      if (!String(url).includes('data/worker')) return new NativeWorker(url, opts);
      this._w = new NativeWorker(url, opts);
      workers.push(this);
      control.started++;
      this._ops = new Map();
      this._listeners = new Map();
      this.onmessage = null;
      this.onerror = null;
      this._w.onmessage = event => {
        let data = event.data;
        if (!data || typeof data !== 'object' || data.event) {
          this.onmessage?.({ data, target: this });
          return;
        }
        const op = this._ops.get(data.id);
        if (op === 'arrivals') {
          control.responses.push({ at: performance.now(), fail: !data.ok, delayed: control.delay });
          if (data.ok) {
            if (control.turnRound) {
              const last = Math.max(0, ...data.ok.arrivals.map(a => a.etaSeconds ?? 0)) + 120;
              data.ok = {
                ...data.ok,
                arrivals: data.ok.arrivals.map(a => (a.etaSeconds === null ? a : { ...a, etaSeconds: last - a.etaSeconds })),
              };
            }
            if (control.untimed) {
              const match = control.untimed;
              data.ok = {
                ...data.ok,
                arrivals: data.ok.arrivals.map(a =>
                  a.routeId === match.routeId && a.direction === match.direction && a.locationId === match.locationId
                    ? { ...a, etaSeconds: null, status: 'not_departed' }
                    : a,
                ),
              };
            }
            if (control.remove) {
              const match = control.remove;
              const before = data.ok.arrivals.length;
              data.ok = {
                ...data.ok,
                arrivals: data.ok.arrivals.filter(
                  a => !(a.routeId === match.routeId && a.direction === match.direction && a.locationId === match.locationId),
                ),
              };
              control.removed.push({ mode: 'one', before, after: data.ok.arrivals.length });
            } else if (control.removeAll) {
              const locationId = control.removeAll;
              const before = data.ok.arrivals.length;
              data.ok = { ...data.ok, arrivals: data.ok.arrivals.filter(a => a.locationId !== locationId) };
              control.removed.push({ mode: 'all', before, after: data.ok.arrivals.length });
            }
          }
          if (control.dropNext) {
            control.dropNext = false;
            control.dropped.push({ at: performance.now(), id: data.id });
            return;
          }
          if (control.failNext) {
            control.failNext = false;
            control.errors.push({ at: performance.now() });
            data = { id: data.id, error: 'simulated fixture source failure', retryAfterMs: 15000 };
          } else if (control.failAll) {
            control.errors.push({ at: performance.now() });
            data = { id: data.id, error: 'TypeError: Failed to fetch (simulated)' };
          }
          const delay = data.ok === undefined ? 0 : control.delay;
          control.delay = 0;
          if (delay) {
            setTimeout(() => {
              this.onmessage?.({ data, target: this });
              control.delivered++;
            }, delay);
            return;
          }
        }
        this.onmessage?.({ data, target: this });
        if (op === 'arrivals') control.delivered++;
      };
      this._w.onerror = event => this.onerror?.(event);
    }
    postMessage(message) {
      if (message && typeof message === 'object' && message.id !== undefined) this._ops.set(message.id, message.op);
      if (message?.op === 'arrivals')
        control.requests.push({ at: performance.now(), id: message.id, locationIds: message.locationIds, scope: message.scope ?? null });
      this._w.postMessage(message);
    }
    terminate() {
      this._w.terminate();
    }
    addEventListener(type, fn) {
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type) ?? [];
      this._listeners.set(
        type,
        list.filter(x => x !== fn),
      );
    }
  }
  window.Worker = WorkerFixture;
}

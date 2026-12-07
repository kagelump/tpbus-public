// FakeHttp: a route table a test fills (respond, fail, hang, delay) in place of `vi.stubGlobal('fetch')`. Delays and timeouts run on the
// test's VirtualClock, with the live default timeout (a hung request times out after FETCH_TIMEOUT_MS, as it does live; a reply
// delayed past it times out too unless the request passes a longer `timeoutMs`).
// Matching: a string matches a URL that contains it (`/a` matches `/ab` too), a RegExp tests the URL; the newest matching route wins, so
// a test can override an earlier one, and a broad route added later shadows narrower ones.
import type { Clock, Http, HttpOptions, Scheduler } from '../ports';
import { FETCH_TIMEOUT_MS } from '../core/transport';

export type FakeReply =
  { kind: 'respond'; body: unknown; delayMs?: number } | { kind: 'fail'; error: unknown; delayMs?: number } | { kind: 'hang' };

export interface FakeRequest {
  url: string;
  at: number;
  options: HttpOptions;
}

const abortError = (signal: AbortSignal) =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');

export class FakeHttp implements Http {
  private routes: { match: string | RegExp; reply: FakeReply | ((url: string) => FakeReply) }[] = [];
  /** Every request, in order. */
  readonly requests: FakeRequest[] = [];

  constructor(private clock: Clock & Scheduler) {}

  on(match: string | RegExp, reply: FakeReply | ((url: string) => FakeReply)): this {
    this.routes.push({ match, reply });
    return this;
  }
  respond(match: string | RegExp, body: unknown, o: { delayMs?: number } = {}): this {
    return this.on(match, { kind: 'respond', body, delayMs: o.delayMs });
  }
  fail(match: string | RegExp, error: unknown = new TypeError('Failed to fetch'), o: { delayMs?: number } = {}): this {
    return this.on(match, { kind: 'fail', error, delayMs: o.delayMs });
  }
  hang(match: string | RegExp): this {
    return this.on(match, { kind: 'hang' });
  }
  /** Requests whose URL matches. */
  calls(match: string | RegExp): FakeRequest[] {
    return this.requests.filter(r => matches(match, r.url));
  }

  json<T>(url: string, options: HttpOptions = {}): Promise<{ body: T; receivedAt: number }> {
    this.requests.push({ url, at: this.clock.now(), options });
    const route = [...this.routes].reverse().find(r => matches(r.match, url));
    if (!route) return Promise.reject(new Error(`FakeHttp: no route for ${url}`));
    const reply = typeof route.reply === 'function' ? route.reply(url) : route.reply;
    const { signal, timeoutMs = FETCH_TIMEOUT_MS } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError(signal));
      const cancels: (() => void)[] = [];
      const settle = (fn: () => void) => {
        for (const c of cancels) c();
        fn();
      };
      if (signal) {
        const onAbort = () => settle(() => reject(abortError(signal)));
        signal.addEventListener('abort', onAbort);
        cancels.push(() => signal.removeEventListener('abort', onAbort));
      }
      cancels.push(this.clock.after(timeoutMs, () => settle(() => reject(new DOMException('The operation timed out.', 'TimeoutError')))));
      if (reply.kind === 'hang') return;
      const finish = () =>
        settle(() =>
          reply.kind === 'respond'
            ? resolve({ body: JSON.parse(JSON.stringify(reply.body ?? null)) as T, receivedAt: this.clock.now() })
            : reject(reply.error),
        );
      if (reply.delayMs && reply.delayMs > 0) cancels.push(this.clock.after(reply.delayMs, finish));
      else queueMicrotask(finish);
    });
  }
}

const matches = (m: string | RegExp, url: string) => (typeof m === 'string' ? url === m || url.includes(m) : m.test(url));

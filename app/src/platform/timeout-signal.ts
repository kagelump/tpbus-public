// The timeout for the app's network fetches (the static refresh in data/worker.ts still calls AbortSignal.timeout itself, for now).
// `AbortSignal.timeout` where the WebView has it; on one that lacks it, an AbortController aborted by a timer, so the fetch still runs
// with the same deadline instead of throwing before it starts. The timer is not cleared when the fetch ends: aborting a finished fetch
// does nothing. Engines too old for `abort(reason)` abort with a plain AbortError instead of a TimeoutError.

/** A signal that aborts (with a `TimeoutError` where the engine supports a reason) after `ms`. */
export function timeoutSignal(ms: number): AbortSignal {
  const native = (AbortSignal as { timeout?: (ms: number) => AbortSignal }).timeout;
  if (typeof native === 'function') return native.call(AbortSignal, ms);
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return c.signal;
}

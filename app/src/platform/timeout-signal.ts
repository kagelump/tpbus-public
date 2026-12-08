// The timeout every network fetch in the app uses. `AbortSignal.timeout` where the WebView has it; on one that lacks it, an
// AbortController aborted by a timer, so the fetch still runs (with the same deadline) instead of throwing before it starts.

/** A signal that aborts with a `TimeoutError` after `ms`. */
export function timeoutSignal(ms: number): AbortSignal {
  const native = (AbortSignal as { timeout?: (ms: number) => AbortSignal }).timeout;
  if (typeof native === 'function') return native.call(AbortSignal, ms);
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return c.signal;
}

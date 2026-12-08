// A WebView without `AbortSignal.timeout`, for the tests of the fetches that take their timeout from platform/timeout-signal.
import { afterEach, beforeEach } from 'vitest';

/** Inside the calling describe (or file): `AbortSignal.timeout` is missing in every test, and put back after each. */
export function withoutAbortSignalTimeout(): void {
  const native = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  beforeEach(() => {
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true, writable: true });
  });
  afterEach(() => {
    if (native) Object.defineProperty(AbortSignal, 'timeout', native);
    else delete (AbortSignal as { timeout?: unknown }).timeout;
  });
}

import { nowMs, tlog } from '../perf';
import { FETCH_TIMEOUT_MS } from '../core/transport';
import { timeoutSignal } from '../platform/timeout-signal';
export { FETCH_TIMEOUT_MS };
/**
 * A signal that aborts when any input aborts. `AbortSignal.any` is Safari 17.4+, and the app supports iOS 16.4: without this
 * fallback every request that passed a signal (the static refresh) threw a TypeError on iOS 16.4–17.3. Call `dispose`
 * once the work it guards has settled: the fallback then removes its listeners from the inputs (a long-lived caller signal would
 * otherwise keep one per request).
 */
export function anySignal(signals: AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === 'function') return { signal: any.call(AbortSignal, signals), dispose: () => {} };
  const c = new AbortController();
  const done = signals.find(s => s.aborted);
  if (done) {
    c.abort(done.reason);
    return { signal: c.signal, dispose: () => {} };
  }
  const dispose = () => {
    for (const s of signals) s.removeEventListener('abort', onAbort);
  };
  const onAbort = (e: Event) => {
    dispose();
    c.abort((e.target as AbortSignal).reason);
  };
  for (const s of signals) s.addEventListener('abort', onAbort);
  return { signal: c.signal, dispose };
}
/** Taipei blob serves gzip bytes WITHOUT Content-Encoding, so the client must inflate. Falls back to plain JSON if already inflated. */
export async function fetchJsonGz<T>(url: string, signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS): Promise<T> {
  return (await fetchJsonGzTimed<T>(url, signal, timeoutMs)).json;
}
/** Same, also reporting the DEVICE clock at the moment the body finished downloading (the receipt time a clock-skew estimate needs). */
export async function fetchJsonGzTimed<T>(
  url: string,
  signal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<{ json: T; receivedAt: number }> {
  const timeout = timeoutSignal(timeoutMs),
    { signal: sig, dispose } = signal ? anySignal([signal, timeout]) : { signal: timeout, dispose: () => {} };
  const name = url.split('/').pop()!.split('?')[0],
    t0 = nowMs();
  let res: Response, buf: Uint8Array<ArrayBuffer>, tHead: number;
  try {
    res = await fetch(url, { signal: sig, cache: 'no-cache' });
    tHead = nowMs();
    if (!res.ok) {
      tlog(`fetch ${name} HTTP ${res.status}`, t0);
      throw new Error(`HTTP ${res.status} ${url}`);
    }
    buf = new Uint8Array(await res.arrayBuffer());
  } finally {
    dispose(); // the signal only guards the download; inflating and parsing are local
  }
  const tBody = nowMs(),
    receivedAt = Date.now();
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b;
  const text = isGz
    ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(buf);
  const tInflate = nowMs();
  const json = JSON.parse(text.replace(/^﻿/, '')) as T;
  tlog(`fetch ${name}`, t0, {
    ttfb: Math.round(tHead - t0),
    body: Math.round(tBody - tHead),
    inflate: Math.round(tInflate - tBody),
    parse: Math.round(nowMs() - tInflate),
    kb: Math.round(buf.length / 1024),
    jsonKb: Math.round(text.length / 1024),
  });
  return { json, receivedAt };
}

/** A gzip blob file (no Content-Encoding, like the JSON feeds) as text: the XML feeds (fares, service alerts). */
export async function fetchGzText(url: string, signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS): Promise<string> {
  const timeout = timeoutSignal(timeoutMs),
    { signal: sig, dispose } = signal ? anySignal([signal, timeout]) : { signal: timeout, dispose: () => {} };
  let buf: Uint8Array<ArrayBuffer>;
  try {
    const res = await fetch(url, { signal: sig, cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    buf = new Uint8Array(await res.arrayBuffer());
  } finally {
    dispose();
  }
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b;
  return isGz
    ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(buf);
}

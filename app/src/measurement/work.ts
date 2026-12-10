// Main-thread work spans, for naming what a UI stall overlapped (measurement/responsiveness.ts). A leaf module with no imports:
// owners wrap a known heavy, synchronous job in `work(kind, fn)`. While recording is off (sharing off, no telemetry, the web) it is a
// plain call. Spans stay in memory, in a small ring; nothing here sends anything.

/** The jobs that can block the page for 100 ms or more (docs/architecture/analytics-and-observability.md, `ui_stall`). */
export const WORK_KINDS = [
  'worker_message',
  'catalog_build',
  'search_index',
  'search_render',
  'eta_apply',
  'fleet_ingest',
  'renderer_update',
  'native_event',
  'stop_sheet',
  'route_sheet',
  'home_sheet',
  'screen_change',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

const RING = 32;
/**
 * Shorter spans are not kept: per-frame work (native events, renderer transactions) queued behind a stall runs before the timer
 * check that finds it, and would otherwise push the job that caused it out of the ring.
 */
export const MIN_SPAN_MS = 16;
const spans: { kind: WorkKind; start: number; end: number }[] = [];
let recording = false;
let depth = 0;
let clock: () => number = () => performance.now();

/** Turn recording on or off (responsiveness wiring); `now` is injectable for tests. */
export function recordWork(on: boolean, now?: () => number): void {
  recording = on;
  if (now) clock = now;
  if (!on) spans.length = 0;
}

/** Runs `fn`, recording how long it held the main thread. Only the outermost span is kept, so nested work names its caller. */
export function work<T>(kind: WorkKind, fn: () => T): T {
  if (!recording) return fn();
  const start = clock();
  depth++;
  try {
    return fn();
  } finally {
    depth--;
    const end = clock();
    if (depth === 0 && end - start >= MIN_SPAN_MS) {
      spans.push({ kind, start, end });
      if (spans.length > RING) spans.shift();
    }
  }
}

/** The kind of work that overlapped [from, to] the most, or undefined when none did. */
export function workDuring(from: number, to: number): WorkKind | undefined {
  let best: WorkKind | undefined;
  let most = 0;
  for (const s of spans) {
    const overlap = Math.min(s.end, to) - Math.max(s.start, from);
    if (overlap > most) {
      most = overlap;
      best = s.kind;
    }
  }
  return best;
}

/** Wraps a synchronous method on a class prototype in `work` (for owners whose method is the choke point). Never an async one. */
export function instrumentMethod(proto: object, method: string, kind: WorkKind): void {
  const target = proto as Record<string, unknown>;
  const original = target[method];
  if (typeof original !== 'function') return;
  const call = original as (...a: unknown[]) => unknown;
  target[method] = function (this: unknown, ...args: unknown[]) {
    // While recording is off (most of the time for many people), a plain call with no extra closure on these hot paths.
    if (!recording) return call.apply(this, args);
    return work(kind, () => call.apply(this, args));
  };
}

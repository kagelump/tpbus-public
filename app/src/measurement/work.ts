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
  // Startup and bridge jobs that used to read `none` (most iOS stalls): see docs/architecture/analytics-and-observability.md.
  'map_init',
  'base_style',
  'quick_stops',
  'route_keys',
  'fleet_push',
  'native_reply',
  'worker_reply',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

const RING = 32;
/**
 * Shorter spans are not kept: per-frame work (native events, renderer transactions) queued behind a stall runs before the timer
 * check that finds it, and would otherwise push the job that caused it out of the ring.
 */
export const MIN_SPAN_MS = 16;
/** A `workTurn` span (`turn`) names only the time no `work()` span inside it already names. */
interface Span {
  kind: WorkKind;
  start: number;
  end: number;
  turn?: true;
}
const spans: Span[] = [];
let recording = false;
let depth = 0;
let clock: () => number = () => performance.now();
/** The open `workTurn`, closed after `TURN_HOPS` microtasks or by the next turn. */
let turn: Span | null = null;

/** Turn recording on or off (responsiveness wiring); `now` is injectable for tests. */
export function recordWork(on: boolean, now?: () => number): void {
  recording = on;
  if (now) clock = now;
  if (!on) {
    spans.length = 0;
    turn = null;
  }
}

function keep(span: Span): void {
  if (span.end - span.start < MIN_SPAN_MS) return;
  spans.push(span);
  if (spans.length > RING) spans.shift();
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
    if (depth === 0) keep({ kind, start, end: clock() });
  }
}

/**
 * Promise hops a turn stays open for. Code resumed by a settled promise (`await`, `.then`) runs in microtasks after the call that
 * settled it returned, outside its `work()` span; each `await` between the settling call and that code is one to three hops.
 */
export const TURN_HOPS = 16;

/**
 * Names the rest of this turn of the event loop, the code that resumes from here through the promise chain (the startup that follows
 * a native reply, a worker reply's awaiting caller), as `kind`. It ends after `TURN_HOPS` microtasks, when the next turn starts, or
 * at the latest when the task ends. A `work()` span inside it keeps its own name: the turn counts only the time around it.
 */
export function workTurn(kind: WorkKind): void {
  if (!recording) return;
  closeTurn();
  const t: Span = { kind, start: clock(), end: 0, turn: true };
  turn = t;
  let hops = TURN_HOPS;
  const hop = () => {
    if (turn !== t) return;
    if (--hops > 0) queueMicrotask(hop);
    else closeTurn();
  };
  queueMicrotask(hop);
}

/**
 * For a promise chain (`.then(onOwnTask(kind))`): hands the value on in a task of its own, a turn named `kind`, so what resumes with it
 * does not add to the task that settled the promise and the page's timers, taps and frames get in between.
 */
export const onOwnTask =
  (kind: WorkKind) =>
  <T>(value: T): Promise<T> =>
    new Promise(resolve =>
      setTimeout(() => {
        workTurn(kind);
        resolve(value);
      }, 0),
    );

function closeTurn(): void {
  const t = turn;
  if (!t) return;
  turn = null;
  t.end = clock();
  keep(t);
}

const overlap = (s: { start: number; end: number }, from: number, to: number) => Math.max(0, Math.min(s.end, to) - Math.max(s.start, from));

/** The kind of work that overlapped [from, to] the most, or undefined when none did. A turn counts only the time no span names. */
export function workDuring(from: number, to: number): WorkKind | undefined {
  let best: WorkKind | undefined;
  let most = 0;
  for (const s of spans) {
    let time = overlap(s, from, to);
    if (s.turn && time > 0) {
      const a = Math.max(s.start, from),
        b = Math.min(s.end, to);
      for (const o of spans) if (!o.turn) time -= overlap(o, a, b);
    }
    if (time > most) {
      most = time;
      best = s.kind;
    }
  }
  return best;
}

/**
 * The kind of the span that ended last in [from, to], or undefined. For a stall no span overlapped, the work just before it: the code
 * after an `await` that resumed once that span ended.
 */
export function workEndedIn(from: number, to: number): WorkKind | undefined {
  let last: Span | undefined;
  for (const s of spans) if (s.end >= from && s.end <= to && (!last || s.end >= last.end)) last = s;
  return last?.kind;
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

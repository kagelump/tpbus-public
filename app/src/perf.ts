/**
 * Timing log for the load critical path. One line per event on console.info, greppable by "[tpbus:t]".
 * Works on the main thread and in the worker: each line carries wall-clock time (so the two threads
 * interleave correctly), the thread, the time since that thread started, and an optional duration.
 */
const T0 = typeof performance !== 'undefined' ? performance.now() : 0;
const thread = typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined' ? 'worker' : 'main';
const clock = () => {
  const d = new Date();
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
export const nowMs = () => performance.now();
/**
 * Timing logs and the stall detector cost scheduling, IPC (every worker line is relayed to the main thread) and console noise, so they are
 * off in the shipping app. On when running the dev server, or a build with `VITE_PERF=1`; the main thread
 * decides and tells the worker (see `enablePerf`).
 */
let on = false;
export function enablePerf(v: boolean) {
  on = v;
}
export function perfRequested(): boolean {
  // Release builds ignore ?perf and localStorage; use VITE_PERF=1 to build a profiling binary.
  if (import.meta.env.DEV || import.meta.env.VITE_PERF === '1') return true;
  return false;
}
export const perfOn = () => on;
/** Main-thread lines logged before a log forwarder attached: in dev builds the device console reaches the terminal only once ui/devlog has
 *  loaded, after boot has started, so it replays these. Kept only until taken, and at most EARLY_MAX. */
const early: string[] = [];
let earlyOpen = true;
const EARLY_MAX = 300;
export function takeEarlyLines(): string[] {
  earlyOpen = false;
  return early.splice(0);
}
/** Log one event. `since` is a nowMs() taken at the start of the thing being measured. */
export function tlog(label: string, since?: number, extra?: Record<string, unknown>) {
  if (!on) return;
  const dur = since === undefined ? '' : ` took=${Math.round(performance.now() - since)}ms`;
  const more = extra
    ? ' ' +
      Object.entries(extra)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')
    : '';
  const line = `[tpbus:t] ${clock()} ${thread}+${Math.round(performance.now() - T0)}ms ${label}${dur}${more}`;
  console.info(line);
  if (earlyOpen && thread === 'main' && early.length < EARLY_MAX) early.push(line);
  // Worker consoles are not forwarded by the native shell, so relay the line to the main thread, which prints it.
  if (thread === 'worker') (self as unknown as { postMessage(m: unknown): void }).postMessage({ event: 'log', line });
}
/** Main thread only: log every stretch where the event loop was blocked >= `minMs` (a 25 ms heartbeat that fires late). Shows what a quiet timeline hides. */
export function startStallWatch(minMs = 80) {
  if (thread !== 'main' || !on) return;
  let last = performance.now();
  const stalled = stallJudge(minMs);
  setInterval(() => {
    const n = performance.now(),
      late = n - last - 25;
    last = n;
    if (stalled(late, document.visibilityState !== 'visible')) tlog('MAIN BLOCKED', undefined, { ms: Math.round(late) });
  }, 25);
}
/**
 * Whether one late heartbeat is a real stall worth logging. A hidden page's timers are not a stall, and neither is a run of
 * ~1 s gaps: WebKit clamps a hidden or idle page's timers to about one a second (a backgrounded app, a simulator left running),
 * so only the first gap of such a run is reported, since a single ~1 s gap can still be a real stall.
 */
export function stallJudge(minMs: number) {
  let clamped = 0;
  return (lateMs: number, hidden: boolean): boolean => {
    if (hidden) {
      clamped = 0;
      return false;
    }
    clamped = lateMs >= 900 && lateMs <= 1100 ? clamped + 1 : 0;
    return lateMs >= minMs && clamped < 2;
  };
}
/**
 * Main thread only: name every animation-frame, timer or event callback that runs >= `minMs`, so a device log says what a MAIN BLOCKED
 * stretch was without a profiler (Safari's can crash on a phone). A callback is named by its function name, else the start of its source.
 */
/** What one reportWindow() is collecting: display frames, map renders and callback time by callback. */
const win = {
  on: false,
  frames: 0,
  lastFrame: 0,
  maxGap: 0,
  renders: 0,
  renderMs: 0,
  maxRenderMs: 0,
  byFn: new Map<string, { ms: number; n: number; max: number }>(),
};
const names = new WeakMap<object, string>();
const callbackName = (fn: unknown): string => {
  if (fn && typeof fn === 'object' && !(typeof fn === 'function'))
    return `handleEvent ${callbackName((fn as { handleEvent?: unknown }).handleEvent)}`;
  if (typeof fn !== 'function') return String(fn);
  let n = names.get(fn);
  if (n === undefined) names.set(fn, (n = fn.name || String(fn).replace(/\s+/g, ' ').slice(0, 90)));
  return n;
};
/**
 * Main thread, perf builds: for `ms` after now, collect frame gaps, map render time (installRenderProbe) and time per callback
 * (startSlowCallbackWatch), then log one line. Says whether a janky transition was the map's own render, app code, or neither (the GPU).
 */
export function reportWindow(label: string, ms = 2500) {
  if (thread !== 'main' || !on || win.on) return;
  Object.assign(win, { on: true, frames: 0, lastFrame: 0, maxGap: 0, renders: 0, renderMs: 0, maxRenderMs: 0 });
  win.byFn.clear();
  const t0 = performance.now(),
    raf = rawRaf ?? window.requestAnimationFrame.bind(window);
  const tick = (t: number) => {
    if (!win.on) return;
    if (win.lastFrame) win.maxGap = Math.max(win.maxGap, t - win.lastFrame);
    win.lastFrame = t;
    win.frames++;
    if (t - t0 < ms) raf(tick);
  };
  raf(tick);
  setTimeout(() => {
    win.on = false;
    const r = (v: number) => Math.round(v * 10) / 10,
      top = [...win.byFn]
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 6)
        .map(([n, v]) => `${Math.round(v.ms)}ms/${v.n}x max${Math.round(v.max)} ${n.slice(0, 60)}`);
    tlog(`WINDOW ${label}`, undefined, {
      fps: r((win.frames * 1000) / ms),
      maxGap: Math.round(win.maxGap),
      renders: win.renders,
      renderMs: Math.round(win.renderMs),
      avgRender: r(win.renderMs / Math.max(1, win.renders)),
      maxRender: r(win.maxRenderMs),
    });
    for (const line of top) tlog(`WINDOW ${label} callback`, undefined, { top: JSON.stringify(line) });
  }, ms);
}
let rawRaf: ((cb: FrameRequestCallback) => number) | null = null;
/**
 * Perf builds: main-thread time per callback (startSlowCallbackWatch, every callback however short) and map render time
 * (installRenderProbe) over a stretch the caller chooses, such as a perf scenario phase. Unlike reportWindow it runs no frame loop, so
 * an idle page stays idle. `jsMs` is top-level callback time; a map render runs inside a frame callback, so it is part of `jsMs`.
 */
const phaseAcc = {
  on: false,
  jsMs: 0,
  renders: 0,
  renderMs: 0,
  maxRenderMs: 0,
  byFn: new Map<string, { ms: number; n: number; max: number }>(),
};
export function phaseStatsStart() {
  Object.assign(phaseAcc, { on: true, jsMs: 0, renders: 0, renderMs: 0, maxRenderMs: 0 });
  phaseAcc.byFn.clear();
}
export function phaseStatsTake(top = 10) {
  phaseAcc.on = false;
  return {
    jsMs: phaseAcc.jsMs,
    renders: phaseAcc.renders,
    renderMs: phaseAcc.renderMs,
    maxRenderMs: phaseAcc.maxRenderMs,
    callbacks: phaseAcc.byFn.size,
    top: [...phaseAcc.byFn]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, top)
      .map(([fn, v]) => ({ fn, ...v })),
  };
}
export function startSlowCallbackWatch(minMs = 100) {
  if (thread !== 'main' || !on) return;
  const name = callbackName;
  const timedCall = (kind: string, fn: unknown, self: unknown, args: unknown[]) => {
    const t = performance.now();
    try {
      return typeof fn === 'function'
        ? (fn as (...a: unknown[]) => unknown).apply(self, args)
        : (fn as { handleEvent(...a: unknown[]): unknown }).handleEvent(...args);
    } finally {
      const ms = performance.now() - t;
      if (ms >= minMs) tlog('SLOW CALLBACK', undefined, { kind, ms: Math.round(ms), fn: JSON.stringify(name(fn)) });
      if (phaseAcc.on) {
        phaseAcc.jsMs += ms;
        const k = `${kind} ${name(fn)}`,
          v = phaseAcc.byFn.get(k) ?? { ms: 0, n: 0, max: 0 };
        v.ms += ms;
        v.n++;
        v.max = Math.max(v.max, ms);
        phaseAcc.byFn.set(k, v);
      }
      if (win.on && ms >= 1) {
        const k = `${kind} ${name(fn)}`,
          v = win.byFn.get(k) ?? { ms: 0, n: 0, max: 0 };
        v.ms += ms;
        v.n++;
        v.max = Math.max(v.max, ms);
        win.byFn.set(k, v);
      }
    }
  };
  const raf = window.requestAnimationFrame.bind(window);
  rawRaf = raf;
  window.requestAnimationFrame = cb => raf(t => timedCall('frame', cb, window, [t]));
  for (const k of ['setTimeout', 'setInterval'] as const) {
    const orig = window[k].bind(window) as (h: unknown, ms?: number, ...a: unknown[]) => number;
    (window as unknown as Record<string, unknown>)[k] = (h: unknown, ms?: number, ...a: unknown[]) =>
      typeof h === 'function' ? orig((...x: unknown[]) => timedCall(k, h, window, x), ms, ...a) : orig(h, ms, ...a);
  }
  // Events the app and MapLibre act on: worker replies, taps and gestures. A listener keeps its wrapper so it can still be removed.
  const kinds = new Set(['message', 'click', 'pointerdown', 'pointerup', 'pointermove', 'touchstart', 'touchmove', 'touchend', 'wheel']);
  const wrapped = new WeakMap<object, (e: Event) => unknown>();
  const add = EventTarget.prototype.addEventListener,
    remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, l, o) {
    if (!l || !kinds.has(type)) return add.call(this, type, l, o);
    let w = wrapped.get(l);
    if (!w) wrapped.set(l, (w = e => timedCall(type, l, this, [e])));
    return add.call(this, type, w, o);
  };
  EventTarget.prototype.removeEventListener = function (type, l, o) {
    return remove.call(this, type, (l && wrapped.get(l)) || l, o);
  };
}
/** Run `fn`, log how long it took (also on failure), and return its result. */
export async function timed<T>(label: string, fn: () => Promise<T>, extra?: (r: T) => Record<string, unknown>): Promise<T> {
  const t = nowMs();
  try {
    const r = await fn();
    tlog(label, t, extra?.(r));
    return r;
  } catch (e) {
    tlog(`${label} FAILED`, t, { err: String(e).slice(0, 120) });
    throw e;
  }
}

/**
 * Diagnostic switches for drag profiling, each on by any of: `?name` in the URL, localStorage `perf.name` = 1, or the build env
 * `VITE_PERF_FLAGS=name1,name2` (the way to turn one on in a simulator/device build, which has no URL bar). Dev and debug builds can
 * also switch them in ⋯ → Settings → Developer options (stored in localStorage; they take effect on reload). PERF_FLAGS lists them.
 */
export const PERF_FLAGS: readonly { name: string; desc: string }[] = [
  {
    name: 'nomarch',
    desc: 'Never animate the chevron march (a canvas redraw every 50 ms; with nochevoverlay, a setData and a map repaint)',
  },
  { name: 'nochevoverlay', desc: 'March the selected chevrons through the chevs GeoJSON source instead of the canvas overlay (A/B)' },
  { name: 'debugsignals', desc: 'Show and inspect signal research layers outside the active route' },
  { name: 'nooverlay', desc: 'Draw the mid-zoom fleet with the old MapLibre GeoJSON sources instead of the screen-space canvas (A/B)' },
  {
    name: 'shadowfull',
    desc: 'Native-map builds: the shadow map gets every native camera frame and keeps its symbol fades (the shadow before its cuts, A/B)',
  },
  { name: 'webbuses', desc: 'iOS on MapLibre Native: draw the buses on the web canvas instead of natively (A/B)' },
  { name: 'allnativebuses', desc: 'iOS on MapLibre Native: use native bus dots in every view (A/B)' },
  {
    name: 'bridgelog',
    desc: 'Native-map builds: log every message across the renderer bridge (BRIDGE > / <), not only the per-interaction summary',
  },
  { name: 'nobuses', desc: 'Perf scenario builds: leave predicted buses off (they are turned on otherwise), to measure what they cost' },
];
/** Where a flag is turned on: the URL or the build (fixed for this page) or a saved switch; null when off. */
export function perfFlagSource(name: string): 'url' | 'env' | 'saved' | null {
  try {
    if (new RegExp(`[?&]${name}\\b`).test(location.search)) return 'url';
    if (
      String(import.meta.env.VITE_PERF_FLAGS ?? '')
        .split(',')
        .map(x => x.trim())
        .includes(name)
    )
      return 'env';
    if (localStorage.getItem(`perf.${name}`) === '1') return 'saved';
  } catch {
    /* no location or storage */
  }
  return null;
}
export const perfFlag = (name: string): boolean => perfFlagSource(name) !== null;
/** Save a flag's switch (localStorage). Flags are read at startup, so the page must reload for it to apply. */
export function setPerfFlag(name: string, on: boolean) {
  try {
    if (on) localStorage.setItem(`perf.${name}`, '1');
    else localStorage.removeItem(`perf.${name}`);
  } catch {
    /* storage unavailable */
  }
}
/** MapLibre frame stats, accumulated until `renderStatsTake()`: how many map frames were drawn, what each cost on the CPU, and the longest gap between them. */
const rs = { n: 0, cpu: 0, maxCpu: 0, last: 0, maxGap: 0 };
export function renderStatsTake() {
  const o = { ...rs };
  Object.assign(rs, { n: 0, cpu: 0, maxCpu: 0, last: 0, maxGap: 0 });
  return o;
}
/** Wrap MapLibre's private `_render` (the whole per-frame update + draw) to time it. No-op if the hook is missing in this MapLibre version. GPU time is not observable from the page (gl.finish() returns at once in WKWebView): use Instruments' Metal System Trace. */
export function installRenderProbe(map: any) {
  const orig = map?._render;
  if (typeof orig !== 'function') {
    tlog('render probe unavailable (map._render missing)');
    return;
  }
  map._render = function (...a: unknown[]) {
    const s = nowMs();
    try {
      return orig.apply(this, a);
    } finally {
      const cpu = nowMs() - s;
      if (rs.last) rs.maxGap = Math.max(rs.maxGap, s - rs.last);
      rs.last = s;
      rs.n++;
      rs.cpu += cpu;
      rs.maxCpu = Math.max(rs.maxCpu, cpu);
      if (phaseAcc.on) {
        phaseAcc.renders++;
        phaseAcc.renderMs += cpu;
        phaseAcc.maxRenderMs = Math.max(phaseAcc.maxRenderMs, cpu);
      }
      if (win.on) {
        win.renders++;
        win.renderMs += cpu;
        win.maxRenderMs = Math.max(win.maxRenderMs, cpu);
      }
    }
  };
  tlog('render probe installed');
}

// Debug builds: two numbers over the bus view, frames per second and main-thread busy %, coloured green / amber / red (core/loadmeter).
import { LoadMeter, busyLevel, fpsLevel, type LoadLevel } from '../core/loadmeter';

const COLOURS: Record<LoadLevel, string> = { ok: '#5ee08a', warn: '#ffc94d', high: '#ff6b6b' };
const BEAT_MS = 20;
/** Timers run a few ms late even on an idle phone: only lateness above this counts as a blocked main thread. */
const JITTER_MS = 12;

export interface LoadHud {
  /** Report drawing time spent outside the map's own render. */
  work(ms: number): void;
  stop(): void;
}

/** `map`: its private `_render` (the whole map update and draw) is timed when this MapLibre version has it. */
export function startLoadHud(map: unknown): LoadHud {
  const el = document.createElement('div');
  el.id = 'load-hud';
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText =
    'position:fixed;left:8px;z-index:50;display:flex;gap:8px;font:700 13px/1.4 ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums;background:rgba(20,26,32,.82);color:#fff;padding:2px 8px;border-radius:6px;pointer-events:none';
  const fps = document.createElement('span'),
    busy = document.createElement('span');
  fps.textContent = '– fps';
  busy.textContent = '–%';
  el.append(fps, busy);
  document.body.appendChild(el);
  const meter = new LoadMeter(performance.now());
  const m = map as { _render?: (...a: unknown[]) => unknown };
  const render = m._render;
  let timed: typeof render;
  if (typeof render === 'function')
    m._render = timed = function (this: unknown, ...a: unknown[]) {
      const t = performance.now();
      try {
        return render.apply(this, a);
      } finally {
        meter.work(performance.now() - t);
      }
    };
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now(),
      late = now - last - BEAT_MS;
    last = now;
    if (late >= JITTER_MS && !document.hidden) meter.stall(late);
  }, BEAT_MS);
  let raf = requestAnimationFrame(function tick(now) {
    meter.frame();
    const s = meter.sample(now);
    if (s) {
      fps.textContent = `${s.fps} fps`;
      fps.style.color = COLOURS[fpsLevel(s.fps)];
      busy.textContent = `${s.busy}%`;
      busy.style.color = COLOURS[busyLevel(s.busy)];
    }
    raf = requestAnimationFrame(tick);
  });
  return {
    work: ms => meter.work(ms),
    stop() {
      cancelAnimationFrame(raf);
      clearInterval(beat);
      el.remove();
      if (timed && m._render === timed) m._render = render;
    },
  };
}

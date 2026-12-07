// Perf scenario builds only (VITE_PERF_SCENARIO): plays the scripted scenarios (core/perf-scenario) against the running app and logs a
// `[tpbus:perf]` marker at every phase boundary with the device's real clock. The host (scripts/perf-ios.mjs) slices its CPU trace by
// them. Per phase it also logs the frames the map presented (`renders=`), a cheap count that needs no animation-frame loop (a loop would
// keep an idle page ticking). With the map switched off (VITE_PERF_MAP=none, ui/perf-nomap) each phase-end also says how many WebGL calls
// it made (`gl=`, expected 0). In perf builds (VITE_PERF=1, used for profiled runs) it also logs main-thread time per callback and map
// render time (`phase-js`).
// The runner knows no map implementation: PerfApi moves the camera and counts presented frames, and both the GL JS map and the native
// map (VITE_NATIVE_MAP=1, ui/native-map) implement it.
import type { Direction, Place, StaticIndex } from '../core/types';
import type { FleetLine } from '../core/synthetic-fleet';
import {
  marker,
  offsetCenter,
  pickTargets,
  scenariosFor,
  timeline,
  BRIDGE_STEP_MS,
  type BridgeStep,
  type ScenarioAction,
  type MarkerFields,
} from '../core/perf-scenario';
import { realNow } from '../perf-clock';
import { perfFlag, perfOn, phaseStatsStart, phaseStatsTake } from '../perf';

export interface PerfCamera {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}
export interface PerfApi {
  /** Jump the map's camera (no animation). */
  jumpTo(c: PerfCamera): void;
  /** Animate the camera over `ms` with CSS `ease` (GL JS's default easing; the native map uses Core Animation's default, the same curve). */
  easeTo(c: PerfCamera, ms: number): void;
  /** Frames the map has presented since it started (GL JS: renders; native: frames MLNMapView rendered). */
  frames(): number | Promise<number>;
  /** Extra phase-end fields from the map implementation (native: shadow renders, operations sent). */
  phaseExtras?(): MarkerFields | Promise<MarkerFields>;
  /** One bridge benchmark step (perf scenario `bridge`); absent where there is no native bridge. */
  bridge?(step: BridgeStep, ms: number): Promise<MarkerFields>;
  home: PerfCamera;
  index(): StaticIndex;
  places(): readonly Place[];
  fleet(): FleetLine[];
  selectPlace(id: string): void;
  openRoute(routeId: string, dir: Direction, contextLocationId: string): void;
  rideReady(): boolean;
  riding(): boolean;
  /** Starts following a bus; says how it was chosen. */
  startRide(): string;
  /** Leave whatever is open (ride, route, stop) for the plain map. */
  closeToMap(): void;
  /** `gl` (MapLibre draws, the default), `none` (VITE_PERF_MAP=none: ui/perf-nomap) or `native` (VITE_NATIVE_MAP=1: ui/native-map). */
  mapMode: string;
  /** On a native map: whether the buses are drawn natively (`on`, VITE_NATIVE_BUSES=1) or on the WebView's canvas (`off`). */
  buses?: 'on' | 'off';
  /** With the map switched off: WebGL calls so far, logged per phase as `gl=` (expected 0). */
  glCalls?: () => number;
}

const log = (event: string, fields: MarkerFields = {}) => console.info(marker(event, { t: realNow(), ...fields }));
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function runPerfScenarios(api: PerfApi, spec: string, buildId: string): Promise<void> {
  const scenarios = scenariosFor(spec);
  const plan = timeline(scenarios);
  const lines = api.fleet();
  const targets = pickTargets(api.places(), api.index(), lines, api.home.center);
  log('run-start', {
    build: buildId,
    scenarios: scenarios.map(s => s.name).join(','),
    map: api.mapMode,
    ...(api.buses ? { buses: api.buses } : {}),
    phases: plan.length,
    fleetLines: lines.length,
    stop: targets?.placeId ?? 'none',
    route: targets ? `${targets.routeId}:${targets.dir}` : 'none',
    ua: navigator.userAgent,
    dpr: devicePixelRatio,
    w: innerWidth,
    h: innerHeight,
  });
  // A dimmed or locked screen suspends the page and invalidates the run: ask WebKit to keep the screen on (Screen Wake Lock; the phone's
  // Auto-Lock setting still wins if WebKit refuses), and log every visibility change so the host can reject a run that slept.
  const wake = async () => {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<unknown> } };
      if (!nav.wakeLock) return log('wake-lock', { ok: false, why: 'unsupported' });
      await nav.wakeLock.request('screen');
      log('wake-lock', { ok: true });
    } catch (e) {
      log('wake-lock', { ok: false, why: String(e) });
    }
  };
  await wake();
  document.addEventListener('visibilitychange', () => {
    log('visibility', { hidden: document.hidden });
    if (!document.hidden) void wake(); // the lock is released while hidden
  });

  const act = (a: ScenarioAction) => {
    const { home } = api;
    switch (a.do) {
      case 'home':
        api.closeToMap();
        api.jumpTo(home);
        return;
      case 'camera':
        api.easeTo(
          {
            center: offsetCenter(home.center, a.to.east, a.to.north),
            zoom: a.to.zoom ?? home.zoom,
            pitch: a.to.pitch ?? home.pitch,
            bearing: a.to.bearing ?? home.bearing,
          },
          a.ms,
        );
        return;
      case 'bridge': {
        const { do: _do, ...step } = a;
        if (!api.bridge) return log('skip', { action: 'bridge', why: 'no-native-bridge' });
        void api.bridge(step, BRIDGE_STEP_MS).then(r => log('bridge-stats', { ...step, ...r }));
        return;
      }
      case 'openStop':
        if (targets) api.selectPlace(targets.placeId);
        else log('skip', { action: 'openStop', why: 'no-target' });
        return;
      case 'openRoute':
        if (targets) api.openRoute(targets.routeId, targets.dir, targets.locationId);
        else log('skip', { action: 'openRoute', why: 'no-target' });
        return;
      case 'ride':
        void (async () => {
          const until = realNow() + 15_000;
          while (!api.rideReady() && realNow() < until) await sleep(250);
          if (!api.rideReady()) return log('skip', { action: 'ride', why: 'no-bus-to-follow' });
          const via = api.startRide();
          log('ride-started', { riding: api.riding(), via });
        })();
        return;
      case 'closeToMap':
        api.closeToMap();
        return;
    }
  };

  const t0 = realNow();
  for (const p of plan) {
    const wait = t0 + p.start - realNow();
    if (wait > 0) await sleep(wait);
    const frames0 = await api.frames();
    await api.phaseExtras?.(); // resets its counters
    const gl0 = api.glCalls?.() ?? 0;
    if (perfOn()) phaseStatsStart();
    log('phase-start', { scenario: p.scenario, pass: p.pass, warmup: p.warmup, phase: p.phase });
    for (const a of p.actions) {
      const d = t0 + a.at - realNow();
      setTimeout(
        () => {
          try {
            act(a.action);
          } catch (e) {
            log('action-error', { action: a.action.do, error: String(e) });
          }
        },
        Math.max(0, d),
      );
    }
    await sleep(Math.max(0, t0 + p.end - realNow()));
    if (p.pass === 0 && perfFlag('shots') && ['map-idle', 'stop', 'route', 'ride'].includes(p.phase)) {
      try {
        const cap = (
          window as unknown as {
            Capacitor?: { Plugins?: { TPBusRenderer?: { captureScreenshot?: (o: { name: string }) => Promise<{ bytes: number }> } } };
          }
        ).Capacitor?.Plugins?.TPBusRenderer?.captureScreenshot;
        if (cap) {
          const shotName = `${api.mapMode}-${p.phase}`;
          const res = await cap({ name: shotName });
          log('screenshot', { name: shotName, bytes: res.bytes });
        }
      } catch (e) {
        log('screenshot-error', { phase: p.phase, error: String(e) });
      }
    }
    // the frame count is read when the phase ends (a native read is a plugin call: the marker's time is taken first)
    const end = realNow(),
      frames = (await api.frames()) - frames0,
      extras = (await api.phaseExtras?.()) ?? {};
    console.info(
      marker('phase-end', {
        t: end,
        scenario: p.scenario,
        pass: p.pass,
        warmup: p.warmup,
        phase: p.phase,
        renders: frames,
        ...(api.glCalls ? { gl: api.glCalls() - gl0 } : {}),
        ...extras,
      }),
    );
    if (perfOn()) {
      const js = phaseStatsTake(12),
        at = { scenario: p.scenario, pass: p.pass, phase: p.phase };
      const r = (v: number) => Math.round(v * 10) / 10;
      log('phase-js', {
        ...at,
        jsMs: r(js.jsMs),
        renders: js.renders,
        renderMs: r(js.renderMs),
        maxRenderMs: r(js.maxRenderMs),
        callbacks: js.callbacks,
      });
      js.top.forEach((f, i) => log('phase-js-fn', { ...at, rank: i + 1, ms: r(f.ms), n: f.n, max: r(f.max), fn: f.fn.slice(0, 120) }));
    }
  }
  api.closeToMap();
  log('run-end');
}

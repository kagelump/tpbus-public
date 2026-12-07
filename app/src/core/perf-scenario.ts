// Scripted usage for on-device performance runs (perf scenario builds, `VITE_PERF_SCENARIO`; host side: scripts/perf-ios.mjs). A scenario
// is data: timed phases, each with actions at offsets into it, so the same script can later drive another map implementation. The app logs
// one marker line per phase boundary, with the real wall clock, and the host slices its CPU trace by them. No runtime imports: Node
// imports this file directly.
import type { Direction, Place, StaticIndex } from './types';

export interface CameraTarget {
  /** Metres east and north of the scenario's home camera (so the script does not depend on where home is). */
  east?: number;
  north?: number;
  zoom?: number;
  pitch?: number;
  bearing?: number;
}
export type ScenarioAction =
  | { do: 'camera'; to: CameraTarget; ms: number }
  | { do: 'home' } // jump back to the home camera, no animation
  | { do: 'openStop' }
  | { do: 'openRoute' }
  | { do: 'ride' }
  | { do: 'closeToMap' }
  | ({ do: 'bridge' } & BridgeStep);
/**
 * One step of the Capacitor bridge benchmark (MapLibre Native spike, stage 4 step 0): `hz` messages a second for the rest of the phase,
 * JS → native (`call`: a plugin call; `post`: the direct WKScriptMessageHandler) or native → JS (`notify`: notifyListeners; `eval`:
 * evaluateJavaScript), carrying a camera or a 120-point GeoJSON line.
 */
export interface BridgeStep {
  dir: 'js2n' | 'n2js';
  transport: 'call' | 'post' | 'notify' | 'eval';
  hz: number;
  payload: 'camera' | 'geojson';
}
export interface ScenarioPhase {
  name: string;
  ms: number;
  actions?: { at: number; action: ScenarioAction }[];
}
export interface Scenario {
  name: string;
  /** Full passes of the phases. The first `warmup` passes are logged as warm-up (tiles, shaders, caches) and not measured. */
  warmup: number;
  passes: number;
  phases: ScenarioPhase[];
}

const pan = (at: number, to: CameraTarget, ms = 3000) => ({ at, action: { do: 'camera', to, ms } as ScenarioAction });

/** Everyday use: the map at rest with buses moving, panning and zooming, a stop, a route, following a bus, and back to the map. */
const GENERAL: Scenario = {
  name: 'general',
  warmup: 1,
  passes: 2,
  phases: [
    { name: 'map-idle', ms: 30_000, actions: [{ at: 0, action: { do: 'home' } }] },
    {
      name: 'map-pan',
      ms: 30_000,
      actions: [
        pan(0, { east: 600 }),
        pan(5000, { east: 600, north: 400, zoom: 17 }),
        pan(10_000, { east: 300, north: 400, zoom: 17, pitch: 55, bearing: 40 }),
        pan(15_000, { east: -300, north: 0, zoom: 16, pitch: 55, bearing: -30 }),
        pan(20_000, { zoom: 14.5 }),
        pan(25_000, {}),
      ],
    },
    { name: 'stop', ms: 25_000, actions: [{ at: 0, action: { do: 'openStop' } }] },
    { name: 'route', ms: 25_000, actions: [{ at: 0, action: { do: 'openRoute' } }] },
    { name: 'ride', ms: 30_000, actions: [{ at: 0, action: { do: 'ride' } }] },
    { name: 'back-idle', ms: 20_000, actions: [{ at: 0, action: { do: 'closeToMap' } }] },
  ],
};
/** Longer stays on one bus route, the view a rider keeps open: the route at rest, then following a bus. */
const ROUTE: Scenario = {
  name: 'route',
  warmup: 1,
  passes: 2,
  phases: [
    { name: 'route-idle', ms: 45_000, actions: [{ at: 0, action: { do: 'openRoute' } }] },
    { name: 'ride-long', ms: 60_000, actions: [{ at: 0, action: { do: 'ride' } }] },
    { name: 'map-return', ms: 15_000, actions: [{ at: 0, action: { do: 'closeToMap' } }] },
  ],
};
/** A quick check that the harness works end to end (not a measurement): one short pass, no warm-up. */
const SMOKE: Scenario = {
  name: 'smoke',
  warmup: 0,
  passes: 1,
  phases: [
    { name: 'map-idle', ms: 10_000, actions: [{ at: 0, action: { do: 'home' } }] },
    { name: 'route', ms: 10_000, actions: [{ at: 0, action: { do: 'openRoute' } }] },
    { name: 'ride', ms: 10_000, actions: [{ at: 0, action: { do: 'ride' } }] },
  ],
};
/**
 * For profiled runs (`perf:ios --profile`, Time Profiler): one measured pass of each kind of use, short, since a Time Profiler recording
 * of every process is large. A warm-up pass first, as in the timing scenarios.
 */
const PROFILE: Scenario = {
  name: 'profile',
  warmup: 1,
  passes: 1,
  phases: [
    { name: 'map-idle', ms: 20_000, actions: [{ at: 0, action: { do: 'home' } }] },
    { name: 'map-pan', ms: 20_000, actions: GENERAL.phases[1]!.actions!.filter(a => a.at < 15_000) },
    { name: 'stop', ms: 20_000, actions: [{ at: 0, action: { do: 'openStop' } }] },
    { name: 'route', ms: 20_000, actions: [{ at: 0, action: { do: 'openRoute' } }] },
    { name: 'ride', ms: 20_000, actions: [{ at: 0, action: { do: 'ride' } }] },
  ],
};
/**
 * Only the map, for bounding what a native map could gain (docs/native-map-spike.md, stage 2): `general`'s map-idle and map-pan, the same
 * actions, so a bare MapLibre Native app (research/native-map-bound) can replay the same camera script. A warm-up pass, then two.
 */
const mapOnly = (s: Scenario): Scenario => ({ name: 'mapbound', warmup: 1, passes: 2, phases: s.phases.slice(0, 2) });
const MAPBOUND = /* @__PURE__ */ mapOnly(GENERAL); // pure: builds without the perf runner drop it
/** Each bridge benchmark step runs this long; the phase is a little longer, so the step's stats are in before it ends. */
export const BRIDGE_STEP_MS = 6000;
/**
 * The bridge benchmark (`perf:ios --scenarios bridge`, any map mode: it uses only the NativeMap plugin's bench methods): every direction,
 * transport, rate and payload, one phase each, after an idle phase as the floor. The host gives each phase's CPU like any other.
 */
const bridgePhases = (): ScenarioPhase[] => [
  { name: 'bridge-idle', ms: BRIDGE_STEP_MS },
  ...(['camera', 'geojson'] as const).flatMap(payload =>
    (
      [
        ['js2n', 'call'],
        ['js2n', 'post'],
        ['n2js', 'notify'],
        ['n2js', 'eval'],
      ] as const
    ).flatMap(([dir, transport]) =>
      [5, 30, 60].map(hz => ({
        name: `${transport}-${payload}-${hz}`,
        ms: BRIDGE_STEP_MS + 1500,
        actions: [{ at: 0, action: { do: 'bridge', dir, transport, hz, payload } as ScenarioAction }],
      })),
    ),
  ),
];
const BRIDGE: Scenario = { name: 'bridge', warmup: 0, passes: 2, phases: /* @__PURE__ */ bridgePhases() }; // pure: see MAPBOUND
/**
 * One pass per interaction, short and spaced, for reading the bridge trace (`bridgelog`) and the native probe per interaction rather than
 * CPU: the first pass is cold, the second warm.
 */
const SWEEP: Scenario = {
  name: 'sweep',
  warmup: 0,
  passes: 2,
  phases: [
    { name: 'map-idle', ms: 6000, actions: [{ at: 0, action: { do: 'home' } }] },
    { name: 'map-pan', ms: 8000, actions: [pan(0, { east: 600, zoom: 17 }), pan(4000, { east: 300, north: 400, pitch: 55, bearing: 40 })] },
    { name: 'stop', ms: 10_000, actions: [{ at: 0, action: { do: 'openStop' } }] },
    { name: 'stop-close', ms: 6000, actions: [{ at: 0, action: { do: 'closeToMap' } }] },
    { name: 'route', ms: 12_000, actions: [{ at: 0, action: { do: 'openRoute' } }] },
    { name: 'ride', ms: 15_000, actions: [{ at: 0, action: { do: 'ride' } }] },
    { name: 'ride-close', ms: 8000, actions: [{ at: 0, action: { do: 'closeToMap' } }] },
  ],
};

/** The bare map at city to street zooms, a phase each, for screenshots of how the stops thin out (renderer contract §17, stop LOD). */
const LOD: Scenario = {
  name: 'lod',
  warmup: 0,
  passes: 1,
  phases: [
    { name: 'map-idle', ms: 6000, actions: [{ at: 0, action: { do: 'home' } }] },
    ...[11, 12, 13, 14, 15, 16, 17, 18].map(z => ({ name: `z${z}`, ms: 8000, actions: [pan(0, { zoom: z }, 1500)] })),
    // and back out: buses first drawn close in must still draw (and keep their colour) as dots
    ...[15, 13].map(z => ({ name: `out${z}`, ms: 8000, actions: [pan(0, { zoom: z }, 1500)] })),
  ],
};

/** Not in `all`: harness checks, the map-only bound (whose phases repeat `general`'s), the bridge benchmark and screenshot passes. */
const NOT_IN_ALL = new Set(['smoke', 'profile', 'mapbound', 'bridge', 'sweep', 'lod']);
export const SCENARIOS: Record<string, Scenario> = {
  general: GENERAL,
  route: ROUTE,
  smoke: SMOKE,
  profile: PROFILE,
  mapbound: MAPBOUND,
  bridge: BRIDGE,
  sweep: SWEEP,
  lod: LOD,
};

/** The scenarios a build asked for (`VITE_PERF_SCENARIO`, comma-separated names, `all` for the timing ones). Unknown names throw. */
export function scenariosFor(spec: string): Scenario[] {
  const names = spec.trim() === 'all' ? Object.keys(SCENARIOS).filter(n => !NOT_IN_ALL.has(n)) : spec.split(',').map(s => s.trim());
  return names.filter(Boolean).map(n => {
    const s = SCENARIOS[n];
    if (!s) throw Error(`unknown perf scenario "${n}" (have: ${Object.keys(SCENARIOS).join(', ')})`);
    return s;
  });
}

export interface TimelineEntry {
  scenario: string;
  pass: number;
  warmup: boolean;
  phase: string;
  /** Offsets from the start of the whole run, ms. */
  start: number;
  end: number;
  actions: { at: number; action: ScenarioAction }[];
}
/** Every phase of every pass of the scenarios, in order, with absolute offsets. */
export function timeline(scenarios: Scenario[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  let t = 0;
  for (const s of scenarios)
    for (let pass = 0; pass < s.warmup + s.passes; pass++)
      for (const p of s.phases) {
        out.push({
          scenario: s.name,
          pass,
          warmup: pass < s.warmup,
          phase: p.name,
          start: t,
          end: t + p.ms,
          actions: (p.actions ?? []).map(a => ({ at: t + a.at, action: a.action })),
        });
        t += p.ms;
      }
  return out;
}

/** Metres to degrees at latitude `lat`. */
export function offsetCenter(center: [number, number], east = 0, north = 0): [number, number] {
  const M = 111_320;
  return [center[0] + east / (M * Math.cos((center[1] * Math.PI) / 180)), center[1] + north / M];
}

// ---- marker lines: `[tpbus:perf] <event> key=value ...`, one per line on the device console ----
export const MARKER = '[tpbus:perf]';
export type MarkerFields = Record<string, string | number | boolean>;
export function marker(event: string, fields: MarkerFields = {}): string {
  const kv = Object.entries(fields).map(([k, v]) => `${k}=${String(v).replace(/\s+/g, '_')}`);
  return [MARKER, event, ...kv].join(' ');
}
/** The marker in a console line (anything may come before it), or null. Numeric-looking values become numbers. */
export function parseMarker(line: string): { event: string; fields: Record<string, string | number> } | null {
  const i = line.indexOf(MARKER);
  if (i < 0) return null;
  const [event, ...rest] = line
    .slice(i + MARKER.length)
    .trim()
    .split(/\s+/);
  if (!event) return null;
  const fields: Record<string, string | number> = {};
  for (const kv of rest) {
    const j = kv.indexOf('=');
    if (j <= 0) continue;
    const v = kv.slice(j + 1);
    fields[kv.slice(0, j)] = v !== '' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }
  return { event, fields };
}

/**
 * Perf scenario builds pin the wall clock near `targetMs` (signal plans, dwell factors and service windows follow the time of day) and let
 * it run at real speed. The shift is whole hours, so the main thread and the data worker, which compute it independently a moment apart,
 * agree on it (unless an hour turns over between them), and the pinned clock starts within the hour after `targetMs` (hour-aligned).
 */
export function pinnedOffset(realNowMs: number, targetMs: number): number {
  const H = 3600_000;
  return targetMs - Math.floor(realNowMs / H) * H;
}
/** A Wednesday mid-morning in Taipei (hour-aligned), near the time of day `npm run perf:ride` pins. */
export const PERF_CLOCK = Date.parse('2026-11-25T10:00:00+08:00');

/**
 * What the scenario opens, chosen the same way every run: the stop is the place nearest `center` with at least three of the fleet's routes
 * calling there; the route is the first fleet line (in the fleet's own order) calling at that stop at least `minAhead` stops into the line
 * and not at its last stop, opened at that stop, so its buses have room to approach it. Null when the data has no such stop.
 */
export function pickTargets(
  places: readonly Pick<Place, 'id' | 'lat' | 'lon' | 'locations'>[],
  index: Pick<StaticIndex, 'visitsByLocation' | 'sequences'>,
  lines: { routeId: string; dir: Direction }[],
  center: [number, number],
  minAhead = 3,
): { placeId: string; routeId: string; dir: Direction; locationId: string } | null {
  const lineKey = new Map(lines.map((l, i) => [`${l.routeId}:${l.dir}`, i]));
  const kx = Math.cos((center[1] * Math.PI) / 180);
  const near = [...places].sort(
    (a, b) =>
      Math.hypot((a.lon - center[0]) * kx, a.lat - center[1]) - Math.hypot((b.lon - center[0]) * kx, b.lat - center[1]) ||
      a.id.localeCompare(b.id),
  );
  for (const p of near) {
    let best: { line: number; locationId: string } | null = null;
    const routes = new Set<string>();
    for (const loc of p.locations)
      for (const v of index.visitsByLocation[loc.id] ?? []) {
        const key = `${v.routeId}:${v.direction}`,
          i = lineKey.get(key);
        if (i === undefined) continue;
        routes.add(v.routeId);
        const seq = index.sequences[key] ?? [],
          at = seq.findIndex(s => s.locationId === loc.id);
        if (at < minAhead || at >= seq.length - 1) continue;
        if (!best || i < best.line) best = { line: i, locationId: loc.id };
      }
    if (best && routes.size >= 3) {
      const l = lines[best.line]!;
      return { placeId: p.id, routeId: l.routeId, dir: l.dir, locationId: best.locationId };
    }
  }
  return null;
}

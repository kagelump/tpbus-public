// Synthetic live-bus feed for performance runs: buses driven along fixed paths on a fixed schedule, written as `GetBusData` rows, so every
// run sees the same buses at the same places. Used by the follow-a-bus benchmark (`npm run perf:ride`, through scripts/perf/ride-feed.mjs)
// and by perf scenario builds (VITE_PERF_SCENARIO), which have no live feed. Pure functions with no runtime imports: Node imports this
// file directly.
import type { Direction, StaticIndex } from './types';

const TAIPEI_MS = 8 * 3600_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** `GetBusData` DataTime for an epoch: Taipei wall time, `YYYY-MM-DD HH:MM:SS`. */
export function taipeiTime(ms: number): string {
  const d = new Date(ms + TAIPEI_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export interface Leg {
  t0: number;
  s0: number;
  d: number;
  peak: number;
  tRamp: number;
  tCruise: number;
  tMove: number;
  dwellMs: number;
}
export interface BusPlan {
  startS: number;
  endS: number;
  legs: Leg[];
}

/**
 * The bus's schedule from `startS` to `endS` metres along the path: from rest it speeds up at `accel`, cruises at `cruise`, and slows to a
 * stop at each stop in between, where it dwells `dwellMs` (a trapezoid per leg; a short leg peaks below cruise). Times are ms from the start.
 */
export function busPlan({
  startS,
  endS,
  stops = [],
  cruise = 9,
  accel = 1,
  dwellMs = 15_000,
}: {
  startS: number;
  endS: number;
  stops?: number[];
  cruise?: number;
  accel?: number;
  dwellMs?: number;
}): BusPlan {
  if (!(endS > startS)) return { startS, endS: startS, legs: [] }; // nowhere to go: the bus stays where it starts
  const ends = [...stops.filter(s => s > startS + 1 && s < endS - 1).sort((a, b) => a - b), endS];
  const legs: Leg[] = [];
  let t = 0,
    s = startS;
  for (const to of ends) {
    const d = to - s,
      // a leg too short to reach cruise peaks where speeding up meets slowing down
      peak = Math.min(cruise, Math.sqrt(d * accel)),
      tRamp = peak / accel,
      tCruise = (d - peak * tRamp) / peak;
    legs.push({ t0: t, s0: s, d, peak, tRamp, tCruise, tMove: (2 * tRamp + tCruise) * 1000, dwellMs: to === endS ? Infinity : dwellMs });
    t += (2 * tRamp + tCruise) * 1000 + dwellMs;
    s = to;
  }
  return { startS, endS, legs };
}

/** How long the plan takes from leaving to arriving at its end (the last leg's dwell is open-ended, so not counted). */
export function planMs(plan: BusPlan): number {
  const last = plan.legs.at(-1);
  return last ? last.t0 + last.tMove : 0;
}

/** Where the planned bus is `tMs` after the start: distance along the path, speed, and whether it is standing at a stop. */
export function busAt(plan: BusPlan, tMs: number): { s: number; v: number; dwelling: boolean } {
  if (!plan.legs.length) return { s: plan.startS, v: 0, dwelling: true };
  let leg = plan.legs[0]!;
  for (const l of plan.legs) if (tMs >= l.t0) leg = l;
  const u = Math.max(0, tMs - leg.t0) / 1000;
  if (u * 1000 >= leg.tMove) return { s: leg.s0 + leg.d, v: 0, dwelling: true };
  const { peak, tRamp, tCruise, s0, d } = leg;
  const a = peak / tRamp;
  if (u < tRamp) return { s: s0 + 0.5 * a * u * u, v: a * u, dwelling: false };
  if (u < tRamp + tCruise) return { s: s0 + 0.5 * peak * tRamp + peak * (u - tRamp), v: peak, dwelling: false };
  const r = 2 * tRamp + tCruise - u; // seconds of braking left
  return { s: s0 + d - 0.5 * a * r * r, v: a * r, dwelling: false };
}

/** A polyline as lon/lat vertices with cumulative metres (`cum[i]` is vertex i's distance along it). */
export interface Path {
  lon: number[];
  lat: number[];
  cum: number[];
}

/** A path through `points` in order, measured with a local flat-earth approximation (fine at city scale). */
export function pathThrough(points: { lat: number; lon: number }[]): Path {
  const lon: number[] = [],
    lat: number[] = [],
    cum: number[] = [];
  const M = 111_320;
  for (const p of points) {
    const k = lon.length;
    if (k) {
      const kx = Math.cos((((lat[k - 1]! + p.lat) / 2) * Math.PI) / 180),
        dx = (p.lon - lon[k - 1]!) * kx * M,
        dy = (p.lat - lat[k - 1]!) * M;
      cum.push(cum[k - 1]! + Math.hypot(dx, dy));
    } else cum.push(0);
    lon.push(p.lon);
    lat.push(p.lat);
  }
  return { lon, lat, cum };
}

/** The point `s` metres along the path (clamped to its ends) and the heading of the segment it is on. */
export function pathPoint(path: Path, s: number): { lon: number; lat: number; heading: number } {
  const { lon, lat, cum } = path,
    n = cum.length,
    t = Math.max(0, Math.min(cum[n - 1]!, s));
  let lo = 0,
    hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const lo0 = lon[lo]!,
    la0 = lat[lo]!,
    dLon = lon[hi]! - lo0,
    dLat = lat[hi]! - la0,
    L = cum[hi]! - cum[lo]!,
    u = L > 0 ? (t - cum[lo]!) / L : 0,
    kx = Math.cos((la0 * Math.PI) / 180),
    heading = ((Math.atan2(dLon * kx, dLat) * 180) / Math.PI + 360) % 360 || 0;
  return { lon: lo0 + dLon * u, lat: la0 + dLat * u, heading };
}

/** One `GetBusData` row (every number as a string), as the live feed writes it. */
export interface BusRow {
  BusID: string;
  RouteID: string;
  GoBack: string;
  Longitude: string;
  Latitude: string;
  Speed: string;
  Azimuth: string;
  DataTime: string;
  DutyStatus: string;
  BusStatus: string;
}

/**
 * The bus's row as the feed would report it at `nowMs`: the GPS fix from the last `fixEveryMs` boundary at least `lagMs` old, as a real
 * feed lags its buses. `startMs` is when the plan began. With `loopMs`, the bus starts the plan over every `loopMs`, `offsetMs` into it.
 */
export function busRow({
  path,
  plan,
  startMs,
  nowMs,
  busId,
  branchId,
  goBack,
  fixEveryMs = 10_000,
  lagMs = 3_000,
  loopMs = 0,
  offsetMs = 0,
}: {
  path: Path;
  plan: BusPlan;
  startMs: number;
  nowMs: number;
  busId: string;
  branchId: number;
  goBack: number;
  fixEveryMs?: number;
  lagMs?: number;
  loopMs?: number;
  offsetMs?: number;
}): BusRow {
  const fixMs = Math.floor((nowMs - lagMs) / fixEveryMs) * fixEveryMs,
    t = Math.max(0, fixMs - startMs) + offsetMs,
    at = busAt(plan, loopMs > 0 ? t % loopMs : t),
    p = pathPoint(path, at.s);
  return {
    BusID: busId,
    RouteID: String(branchId),
    GoBack: String(goBack),
    Longitude: p.lon.toFixed(6),
    Latitude: p.lat.toFixed(6),
    Speed: String(Math.round(at.v * 3.6)),
    Azimuth: p.heading.toFixed(0),
    DataTime: taipeiTime(fixMs),
    DutyStatus: '0',
    BusStatus: '0',
  };
}

/** A recorded feed's rows moved to `nowMs`, each keeping its age at recording, so the rest of the fleet is as fresh as it was then. */
export function shiftRows<R extends { DataTime: unknown }>(rows: R[], recordedAt: number, nowMs: number): R[] {
  const dt = nowMs - recordedAt;
  return rows.map(r => {
    const t = Date.parse(String(r.DataTime).replace(' ', 'T') + '+08:00');
    return Number.isFinite(t) ? { ...r, DataTime: taipeiTime(t + dt) } : r;
  });
}

/** One route direction the synthetic fleet drives: its live-feed branch id, and a path through its stops with each stop's distance. */
export interface FleetLine {
  routeId: string;
  dir: Direction;
  branchId: number;
  path: Path;
  stopS: number[];
}

/**
 * Route directions for a synthetic fleet, chosen from the index in a fixed order (route id, then direction) so every run picks the same
 * ones: those with a Taipei live-feed branch id (`tpe:P<n>` in `routeIdByPath`) and at least `minStops` stops. The path runs through the
 * stops' coordinates, not the road; the predictor snaps the fixes to its own shape as it does a real GPS fix.
 */
export function fleetLines(
  index: Pick<StaticIndex, 'routeIdByPath' | 'sequences' | 'locations' | 'routes'>,
  { max = 30, minStops = 4 }: { max?: number; minStops?: number } = {},
): FleetLine[] {
  const branchOf = new Map<string, number>();
  for (const [k, routeId] of Object.entries(index.routeIdByPath ?? {})) {
    const m = /^tpe:P(\d+)$/.exec(k);
    if (!m) continue;
    const n = Number(m[1]),
      had = branchOf.get(routeId);
    if (had === undefined || n < had) branchOf.set(routeId, n); // a route with several branches drives its lowest one
  }
  const out: FleetLine[] = [];
  for (const routeId of Object.keys(index.routes).sort()) {
    const branchId = branchOf.get(routeId);
    if (branchId === undefined) continue;
    for (const dir of [0, 1] as Direction[]) {
      const visits = index.sequences[`${routeId}:${dir}`] ?? [];
      const pts = visits.map(v => index.locations[v.locationId]).filter((l): l is NonNullable<typeof l> => !!l);
      if (pts.length < minStops) continue;
      const path = pathThrough(pts);
      if (path.cum.at(-1)! < 300) continue; // too short to show movement
      out.push({ routeId, dir, branchId, path, stopS: path.cum.slice(1, -1) });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * The whole synthetic fleet's rows at `nowMs`: `perLine` buses on each line, spread evenly along its plan, each starting the line over
 * when it reaches the end. `startMs` is when the fleet started; positions depend only on the time since.
 */
export function fleetRows(
  lines: FleetLine[],
  startMs: number,
  nowMs: number,
  { perLine = 2, cruise = 9, dwellMs = 15_000 }: { perLine?: number; cruise?: number; dwellMs?: number } = {},
): BusRow[] {
  const rows: BusRow[] = [];
  lines.forEach((line, li) => {
    const end = line.path.cum.at(-1)!,
      plan = busPlan({ startS: 0, endS: end, stops: line.stopS, cruise, dwellMs }),
      loopMs = planMs(plan) + dwellMs;
    for (let b = 0; b < perLine; b++)
      rows.push(
        busRow({
          path: line.path,
          plan,
          startMs,
          nowMs,
          busId: `PERF-${li}-${b}`,
          branchId: line.branchId,
          goBack: line.dir,
          loopMs,
          offsetMs: Math.round((b * loopMs) / perLine),
        }),
      );
  });
  return rows;
}

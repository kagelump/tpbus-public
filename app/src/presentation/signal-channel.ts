// The signals channel (step 3.1b, moved out of the native map host (renderer-host/renderer-map-host.ts)): which head features a map draws (a ride's heads ahead, else
// the ones in view from zoom 15.5, at most 60: `signalGate`, the TOKENS.signal gate both maps use since step 3.4f), the wire heads from
// them (binary: an unknown head is left out) and when to reconcile next. Pure; the native host's NativeSignalCoordinator and the GL JS
// map's backends/gl-js/signal-layer.ts keep the state, the timer and the drawing.
import type { GeoBounds, SignalHead } from '../renderer-api';
import type { DirBundle, DirController } from '../core/signals/direction';
import { dirHeadFeatures, exitPlace, usesById, type DirFeature, type RouteUse } from '../core/signals/heads';
import type { LocalFrame, RouteAnchor } from '../core/route-anchor';
import { TOKENS } from './tokens';

/** Below this zoom the free map draws no heads. */
export const SIGNAL_MIN_ZOOM = TOKENS.signal.minZoom;
/** At most this many controllers in view are drawn. */
export const SIGNAL_MAX_IN_VIEW = TOKENS.signal.maxInView;

/**
 * The free map's signal gate (TOKENS.signal): below the min zoom no controller, else those inside the view's bounds (grown by
 * `boundsPad`, 0: exact), at most `maxInView` of them, in the order given. The bounds are read only from the min zoom.
 */
export function signalGate<C extends { lo: number; la: number }>(
  cs: readonly C[],
  zoom: () => number,
  bounds: () => GeoBounds | null,
  gate: { minZoom: number; maxInView: number; boundsPad: number } = TOKENS.signal,
): C[] {
  if (zoom() < gate.minZoom) return [];
  const bb = bounds();
  if (!bb) return [];
  const px = (bb.east - bb.west) * gate.boundsPad,
    py = (bb.north - bb.south) * gate.boundsPad;
  const out: C[] = [];
  for (const c of cs) {
    if (out.length >= gate.maxInView) break;
    if (c.lo >= bb.west - px && c.lo <= bb.east + px && c.la >= bb.south - py && c.la <= bb.north + py) out.push(c);
  }
  return out;
}

/**
 * The head features to draw: riding, those of the route's controllers ahead (`rideAhead`); otherwise those of the controllers
 * `signalGate` lets through (from zoom 15.5, up to 60 in view). The camera's zoom and bounds are read only off a ride, and the bounds only from that zoom.
 */
export function signalFeatures(i: {
  dir: DirBundle;
  ride: boolean;
  rideRoute: { anchor: RouteAnchor; frame: LocalFrame } | null;
  rideAhead: readonly RouteUse[];
  dirById: ReadonlyMap<string, DirController>;
  dirCs: readonly DirController[];
  uses: Map<string, RouteUse[]> | null;
  zoom: () => number;
  bounds: () => GeoBounds | null;
  nowMs: number;
  clockUncertaintyS: number;
}): DirFeature[] {
  if (i.ride && i.rideRoute) {
    const cs = [...new Set(i.rideAhead.map(u => u.id))].map(id => i.dirById.get(id)).filter((c): c is DirController => !!c);
    if (!cs.length) return [];
    return dirHeadFeatures(
      i.dir,
      cs,
      i.nowMs,
      i.clockUncertaintyS,
      usesById(i.rideAhead as RouteUse[]),
      exitPlace(i.rideRoute.anchor, i.rideRoute.frame),
      true,
    ).features;
  }
  const cs = signalGate(i.dirCs as DirController[], i.zoom, i.bounds);
  if (!cs.length) return [];
  return dirHeadFeatures(i.dir, cs, i.nowMs, i.clockUncertaintyS, i.uses, undefined, true).features;
}

/** Reconcile only on the next modelled phase boundary, bounded to 3..30 s: never 1-Hz JS ticks. */
export function signalRefreshDelayMs(nextFlipMs: number, nowMs: number): number {
  return Math.max(3000, Math.min(30_000, nextFlipMs - nowMs));
}

/**
 * The look of a Taipei-style head from its realistic key (`dh-<tier>-<lamps LSR: A lit, o dark, - none>-<ball>[-m<move>]`, see
 * core/signals/heads.ts headKey): ball state, arrow lamps and the route's movement. Null for an unknown ball.
 */
export function parseRealHead(key: string | undefined): {
  ball: { state: 'red' | 'amber' | 'green'; flashing?: true };
  lamps: { move: 'L' | 'S' | 'R'; on: boolean }[];
  emphasis?: 'L' | 'S' | 'R';
} | null {
  const m = key ? /^dh-[vwux]-([Ao-]{3})-([gyrfFu])(?:-m([LSR]))?/.exec(key) : null;
  if (!m) return null;
  const code = m[2]!;
  const ball =
    code === 'g'
      ? { state: 'green' as const }
      : code === 'y'
        ? { state: 'amber' as const }
        : code === 'r'
          ? { state: 'red' as const }
          : code === 'f'
            ? { state: 'amber' as const, flashing: true as const }
            : code === 'F'
              ? { state: 'red' as const, flashing: true as const }
              : null;
  if (!ball) return null;
  const moves = ['L', 'S', 'R'] as const;
  const lamps = moves.flatMap((move, i) => (m[1]![i] === '-' ? [] : [{ move, on: m[1]![i] === 'A' }]));
  return { ball, lamps, ...(m[3] ? { emphasis: m[3] as 'L' | 'S' | 'R' } : {}) };
}

/**
 * Wire signal heads from the direction model's head features (binary: a head whose state is unknown is left out). `nowMs` is the app
 * clock the features were computed on and `deviceNowMs` the device's clock at the same moment: windows are sent on the device clock.
 * `nextFlipMs` (app clock) is when the earliest window ends, for the next reconcile. `sources` maps each head's id to the feature it was drawn from (a
 * tapped head's card reads it).
 */
export function nativeSignalHeads(
  features: readonly DirFeature[],
  opts: { nowMs: number; deviceNowMs: number; ride: boolean },
): { heads: SignalHead[]; sources: Map<string, DirFeature>; nextFlipMs: number } {
  const { nowMs: now, ride } = opts;
  const toDevice = opts.deviceNowMs - now;
  const heads: SignalHead[] = [];
  const sources = new Map<string, DirFeature>();
  let nextFlipMs = now + 15_000;
  for (let idx = 0; idx < features.length; idx++) {
    const f = features[idx]!;
    if (ride && f.ru !== 1) continue; // riding shows only the heads the route's own movements use, as GL JS's ride filter does
    const look = parseRealHead(f.icon2);
    const ball = f.cd ? (f.cd.go ? { state: 'green' as const } : { state: 'red' as const }) : look?.ball;
    if (!ball) continue; // Binary display: omit uncertain/unknown heads rather than showing uncertainty UI
    const until = f.cd ? f.cd.atMs : now + 30_000;
    if (until > now) nextFlipMs = Math.min(nextFlipMs, until + 250);
    const validUntilEpochMs = until + toDevice;
    const id = `${f.id}:${Math.round(f.tr ?? idx)}`;
    heads.push({
      id,
      coordinate: [f.lon, f.lat],
      bearingDeg: f.hd,
      phases: [{ ...ball, validUntilEpochMs }],
      showCountdown: ride && !!f.cd,
      ...(look?.lamps.length ? { arrowLamps: look.lamps.map(l => ({ move: l.move, windows: [{ on: l.on, validUntilEpochMs }] })) } : {}),
      ...(look?.emphasis ? { emphasisMove: look.emphasis } : {}),
      ...(ride && f.s !== undefined ? { placement: 'kerbPost' as const } : {}),
    });
    sources.set(id, f);
  }
  return { heads, sources, nextFlipMs };
}

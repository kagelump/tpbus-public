// The signals channel (step 3.1b, moved out of the native map host (renderer-host/renderer-map-host.ts)): which head features a map draws (a ride's heads ahead, else
// the ones in view from zoom 16, at most 30: `signalGate`, the TOKENS.signal gate both maps use since step 3.4f), the wire heads from
// them (binary: an unknown head is left out; with the web map's look for a `signalDetail` renderer) and when to reconcile next. Pure;
// the host's NativeSignalCoordinator keeps the state and the timer, the renderers the drawing.
import type { GeoBounds, SignalHead, SignalHeadLook, SignalLight, SignalMove } from '../renderer-api';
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
 * `signalGate` lets through (from zoom 16, up to 30 in view; with a route open, only the ones it passes). The camera's zoom and bounds are read only off a ride, and the bounds only from that zoom.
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
  // A route open: only the controllers it passes (the rest were drawn faint; now they are left out, so the route's own read clearly).
  const uses = i.uses,
    cs = signalGate(uses ? i.dirCs.filter(c => uses.has(c.id)) : (i.dirCs as DirController[]), i.zoom, i.bounds);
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

/** A light code of the head keys (core/signals/heads.ts LIGHT_CODE) as a wire light, or null for none ('-'). */
function lightOf(code: string): SignalLight | null {
  switch (code) {
    case 'g':
      return { state: 'green' };
    case 'y':
      return { state: 'amber' };
    case 'r':
      return { state: 'red' };
    case 'f':
      return { state: 'amber', flashing: true };
    case 'F':
      return { state: 'red', flashing: true };
    case 'u':
      return { state: 'unknown' };
    default:
      return null;
  }
}

/**
 * The web map's look of a head (`SignalHead.look`) from its feature: the balls and arrow lamps of its realistic key, every movement's
 * light from its chevron key (`dc-<tier>-<L S R codes>[-m<move>]`), and whether the selected route uses it. Null for a key it cannot read.
 */
export function headLook(f: DirFeature): SignalHeadLook | null {
  const c = /^dc-[vwux]-([gyrfFu-]{3})/.exec(f.icon),
    h = f.icon2 ? /^dh-[vwux]-[Ao-]{3}-([gyrfFu])/.exec(f.icon2) : null;
  if (!c || !h) return null;
  const ball = lightOf(h[1]!)!;
  const movements = (['L', 'S', 'R'] as const).flatMap((move, i) => {
    const l = lightOf(c[1]![i]!);
    return l ? [{ move, ...l }] : [];
  });
  return { ball, movements, ...(f.ru === undefined ? {} : { routeUse: f.ru === 1 }) };
}

/** The arrow lamps of a realistic head key (`dh-<tier>-<lamps LSR: A lit, o dark, - none>-...`), whatever its ball. */
function lampsOf(key: string | undefined): { move: SignalMove; on: boolean }[] {
  const m = key ? /^dh-[vwux]-([Ao-]{3})-/.exec(key) : null;
  if (!m) return [];
  return (['L', 'S', 'R'] as const).flatMap((move, i) => (m[1]![i] === '-' ? [] : [{ move, on: m[1]![i] === 'A' }]));
}

/**
 * Wire signal heads from the direction model's head features (binary: a head whose state is unknown is left out). `nowMs` is the app
 * clock the features were computed on and `deviceNowMs` the device's clock at the same moment: windows are sent on the device clock.
 * `nextFlipMs` (app clock) is when the earliest window ends, for the next reconcile. `sources` maps each head's id to the feature it was drawn from (a
 * tapped head's card reads it). `detail` (a `signalDetail` renderer, the web map): each head also carries its look, a head whose ball is
 * unknown is sent too (with no phases), and a ride's heads all stand on kerb posts, as the web map has always drawn a ride's heads.
 */
export function nativeSignalHeads(
  features: readonly DirFeature[],
  opts: { nowMs: number; deviceNowMs: number; ride: boolean; detail?: boolean },
): { heads: SignalHead[]; sources: Map<string, DirFeature>; nextFlipMs: number } {
  const { nowMs: now, ride, detail } = opts;
  const toDevice = opts.deviceNowMs - now;
  const heads: SignalHead[] = [];
  const sources = new Map<string, DirFeature>();
  let nextFlipMs = now + 15_000;
  for (let idx = 0; idx < features.length; idx++) {
    const f = features[idx]!;
    if (ride && f.ru !== 1) continue; // riding shows only the heads the route's own movements use, as GL JS's ride filter does
    const look = parseRealHead(f.icon2),
      web = detail ? headLook(f) : null;
    const ball = f.cd ? (f.cd.go ? { state: 'green' as const } : { state: 'red' as const }) : look?.ball;
    if (!ball && !web) continue; // Binary display: omit uncertain/unknown heads rather than showing uncertainty UI
    const until = f.cd ? f.cd.atMs : now + 30_000;
    if (until > now) nextFlipMs = Math.min(nextFlipMs, until + 250);
    const validUntilEpochMs = until + toDevice;
    const id = `${f.id}:${Math.round(f.tr ?? idx)}`;
    const lamps = web ? lampsOf(f.icon2) : (look?.lamps ?? []);
    const emphasis = look?.emphasis ?? (web ? (/-m([LSR])$/.exec(f.icon2 ?? '')?.[1] as SignalMove | undefined) : undefined);
    heads.push({
      id,
      coordinate: [f.lon, f.lat],
      bearingDeg: f.hd,
      phases: ball ? [{ ...ball, validUntilEpochMs }] : [],
      showCountdown: ride && !!f.cd,
      ...(lamps.length ? { arrowLamps: lamps.map(l => ({ move: l.move, windows: [{ on: l.on, validUntilEpochMs }] })) } : {}),
      ...(emphasis ? { emphasisMove: emphasis } : {}),
      ...((ride && f.s !== undefined) || (web && ride) ? { placement: 'kerbPost' as const } : {}),
      ...(web ? { look: web } : {}),
    });
    sources.set(id, f);
  }
  return { heads, sources, nextFlipMs };
}

/**
 * What a `signalDetail` renderer draws of the heads: everything but the windows' ends, except a countdown's (whose seconds the renderer
 * ticks). Equal keys draw the same, so the host sends the heads again only when this changes.
 */
export function signalLookKey(heads: readonly SignalHead[]): string {
  return JSON.stringify(
    heads.map(h => [
      h.id,
      h.coordinate,
      h.bearingDeg,
      h.phases.map(p => [p.state, p.flashing ?? false]),
      h.showCountdown ? (h.phases[0]?.validUntilEpochMs ?? 0) : 0,
      (h.arrowLamps ?? []).map(l => [l.move, l.windows[0]?.on ?? false]),
      h.emphasisMove ?? '',
      h.placement ?? '',
      h.look ?? null,
    ]),
  );
}

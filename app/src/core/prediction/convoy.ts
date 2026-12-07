// Buses of one pattern (route + direction) queue: they do not pass the bus in front unless a fresh report proves they did. Pure logic; the View applies it.
// Only ORDER is judged here. A bus's place in the order changes only on evidence (both buses' matched reports, no extrapolation); the cap then keeps every
// guessed position behind the bus ahead, but never behind where the bus itself last reported (an observation beats the assumption).
import type { MatchPt, VehicleKey } from './types';

export const CONVOY = {
  /** Least distance kept between two queued buses, metres: a bus length plus a margin. */
  gapM: 15,
  /** A pair swaps order only when the observed positions differ by more than this, metres. */
  eps: 5,
  /** Buses this close to either end of the pattern are not in a convoy: terminals and layovers pile buses up. */
  terminalM: 150,
  /** An absent bus keeps its place in the queue this long (ms) before it is forgotten. */
  memoryMs: 90_000,
};
export interface ConvoyIn {
  key: VehicleKey;
  /** the predicted position, m along the pattern */ sPred: number;
  /** matched reports, oldest first */ m: readonly MatchPt[];
}

/** Where the bus was at `t` judged from its matched reports only: interpolated between them. Null outside the span they cover: it never extrapolates and never reads the future. */
export function observedS(m: readonly MatchPt[], t: number): number | null {
  if (!m.length) return null;
  const first = m[0]!,
    last = m[m.length - 1]!;
  if (t < first.t || t > last.t) return null;
  if (t === last.t) return last.s;
  let i = 0;
  while (m[i + 1]!.t <= t) i++;
  const a = m[i]!,
    b = m[i + 1]!;
  return a.s + (b.s - a.s) * ((t - a.t) / (b.t - a.t));
}
const lastT = (c: ConvoyIn) => c.m[c.m.length - 1]?.t ?? -Infinity;

/**
 * Back-to-front order of the buses. Starts from the previous order (stable); buses new to the pattern are inserted by predicted position. An adjacent pair then
 * swaps only on evidence the viewer could already have seen: at min(`tPlay`, the two newest report times) both buses' matched reports must cover that instant and
 * put the one behind ahead by more than `eps`. A report that is newer than the playback clock waits (the overtake has not happened on screen yet).
 */
export function reorder(prev: readonly VehicleKey[], ms: readonly ConvoyIn[], tPlay: number, eps = CONVOY.eps): VehicleKey[] {
  const by = new Map(ms.map(c => [c.key, c] as const)),
    out: ConvoyIn[] = [];
  for (const k of prev) {
    const c = by.get(k);
    if (c) {
      out.push(c);
      by.delete(k);
    }
  }
  for (const c of by.values()) {
    let i = out.length;
    while (i > 0 && out[i - 1]!.sPred > c.sPred) i--;
    out.splice(i, 0, c);
  }
  for (let pass = 0, swapped = true; swapped && pass < out.length; pass++) {
    swapped = false;
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i]!,
        b = out[i + 1]!,
        tau = Math.min(tPlay, lastT(a), lastT(b)),
        sa = observedS(a.m, tau),
        sb = observedS(b.m, tau);
      if (sa !== null && sb !== null && sa > sb + eps) {
        out[i] = b;
        out[i + 1] = a;
        swapped = true;
      }
    }
  }
  return out.map(c => c.key);
}

/**
 * Capped position of each bus, in the order given (back to front). The bus in front is never touched; every follower is min(its own prediction, the one ahead's
 * capped position minus `gapM`). Reports only decide the ORDER (reorder); they never push a position forward past the motion model.
 */
export function capAlong(ordered: readonly ConvoyIn[], gapM = CONVOY.gapM): number[] {
  const out = new Array<number>(ordered.length);
  let ahead = Infinity;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const s = Math.min(ordered[i]!.sPred, ahead - gapM);
    out[i] = s;
    ahead = s;
  }
  return out;
}

/** Remembered order of one pattern's queue. Members that drop out of view for a while keep their place; they expire after `CONVOY.memoryMs` unseen. */
export interface ConvoyState {
  order: VehicleKey[];
  seen: Map<VehicleKey, number>;
}
/** Fold this frame's order of the RANKED buses into the remembered order: absent members keep their slot (anchored to the present bus that followed them), expired ones are dropped. */
export function mergeOrder(
  state: ConvoyState | undefined,
  present: readonly VehicleKey[],
  now: number,
  visible: Iterable<VehicleKey> = [],
): ConvoyState {
  const seen = new Map(state?.seen ?? []);
  for (const k of present) seen.set(k, now);
  for (const k of visible) seen.set(k, now); // `visible`: on screen but not ranked now (a terminal, a lone bus): still observed, so its place in the order does not expire
  const here = new Set(present),
    old = (state?.order ?? []).filter(k => here.has(k) || now - (seen.get(k) ?? -Infinity) <= CONVOY.memoryMs);
  const before = new Map<VehicleKey, VehicleKey[]>(),
    tail: VehicleKey[] = [];
  let pending: VehicleKey[] = [];
  for (const k of old) {
    if (here.has(k)) {
      if (pending.length) before.set(k, pending);
      pending = [];
    } else pending.push(k);
  }
  tail.push(...pending);
  const order: VehicleKey[] = [];
  for (const k of present) {
    order.push(...(before.get(k) ?? []), k);
  }
  order.push(...tail);
  for (const k of [...seen.keys()]) if (!order.includes(k)) seen.delete(k);
  return { order, seen };
}

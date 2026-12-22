// Fits the planner's ride-time model (core/planner/ride-times.ts) to observed trips: per route direction, a shape (each hop's observed ÷
// estimated time over the day) times a ratio per time bucket. Pure: build-ride-times.ts loads the network and the passes, writes the pack
// and scores the model on a held-out day; tests/ride-time-fit.test.ts checks it on a synthetic network.
import type { TransitNetwork } from '../src/core/planner/network';
import { rideBucket } from '../src/core/planner/ride-times';
import type { Trip } from './planner-replay';

/**
 * The shape is measured over stretches of at least this many estimated seconds: a hop of a minute or more on its own (most first hops),
 * a shorter one with the hops after it (its own passes are mostly GPS-timing noise).
 */
export const SHAPE_SPAN_S = 60;
/**
 * The ratios are measured over stretches of this length, about a rider's ride. Over shorter ones a quantile above the median adds up
 * each stretch's own bad luck (one red light), which a whole ride averages out: planned rides came out a fifth too long.
 */
export const RIDE_SPAN_S = 600;
/** A hop, or a route direction in a bucket, needs this many rides for a value of its own. */
const MIN_RIDES = 3;

/** An observed ride from position a to b of a pattern. */
export interface Span {
  pattern: number;
  a: number;
  b: number;
  bucket: number;
  est: number;
  obs: number;
}

/**
 * Each trip cut into consecutive rides of at least `minS` estimated seconds, between observed-or-filled positions (fitting on observed
 * ends only scored slightly worse on long rides).
 */
export function spans(net: TransitNetwork, trips: readonly Trip[], minS: number): Span[] {
  const out: Span[] = [];
  for (const trip of trips) {
    const pat = net.patterns[trip.pattern]!;
    let a = trip.firstObserved;
    for (let b = a + 1; b <= trip.last; b++) {
      const est = pat.at[b]! - pat.at[a]!;
      if (est < minS) continue;
      const obs = trip.at[b]! - trip.at[a]!;
      if (obs > 0 && Number.isFinite(obs)) out.push({ pattern: trip.pattern, a, b, bucket: rideBucket(trip.at[a]! * 1000), est, obs });
      a = b;
    }
  }
  return out;
}

/** The q quantile of the values (NaN of none). */
export const quantile = (xs: readonly number[], q: number): number => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
};

export function groupBy<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const l = out.get(k);
    if (l) l.push(x);
    else out.set(k, [x]);
  }
  return out;
}

export interface Ratios {
  all: number;
  /** By bucket, citywide. */
  global: Map<string, number>;
  /** By `pattern|bucket`, and by pattern over the day. */
  route: Map<string, number>;
  routeAny: Map<string, number>;
  /** The route's ratio in a bucket, else over the day, else the citywide one. */
  of: (pattern: number, bucket: number) => number;
}

/** Observed ÷ expected time at quantile q. */
export function ratios(rides: readonly Span[], q: number, expected: (s: Span) => number = s => s.est): Ratios {
  const by = (key: (s: Span) => string, min: number) => {
    const out = new Map<string, number>();
    for (const [k, l] of groupBy(rides, key))
      if (l.length >= min)
        out.set(
          k,
          quantile(
            l.map(s => s.obs / expected(s)),
            q,
          ),
        );
    return out;
  };
  const all = quantile(
    rides.map(s => s.obs / expected(s)),
    q,
  );
  const global = by(s => `${s.bucket}`, 1);
  const route = by(s => `${s.pattern}|${s.bucket}`, MIN_RIDES);
  const routeAny = by(s => `${s.pattern}`, MIN_RIDES);
  const of = (p: number, b: number) => route.get(`${p}|${b}`) ?? routeAny.get(`${p}`) ?? global.get(`${b}`) ?? all;
  return { all, global, route, routeAny, of };
}

export interface RideFit {
  /** Per hop (`pattern|position`), observed ÷ (estimate × its route's median ratio at that time), over the day. */
  shape: Map<string, number>;
  /** Per route direction and bucket: observed ÷ (estimate × shape), at the asked quantile. What the pack multiplies the shape by. */
  ratio: Ratios;
  /** Citywide per bucket, observed ÷ estimate: for routes the pack does not know, which have no shape. */
  unknown: Ratios;
}

/** A span's estimate with each hop scaled by the route's shape. */
export function shapedS(net: TransitNetwork, shape: ReadonlyMap<string, number>, s: Pick<Span, 'pattern' | 'a' | 'b'>): number {
  const { at } = net.patterns[s.pattern]!;
  let t = 0;
  for (let i = s.a; i < s.b; i++) t += (at[i + 1]! - at[i]!) * (shape.get(`${s.pattern}|${i}`) ?? 1);
  return t;
}

export function fitRideTimes(net: TransitNetwork, trips: readonly Trip[], q = 0.5): RideFit {
  const hops = spans(net, trips, SHAPE_SPAN_S);
  const long = spans(net, trips, RIDE_SPAN_S);
  // A route too short for such rides is measured over its shorter ones.
  const longCount = new Map<number, number>();
  for (const s of long) longCount.set(s.pattern, (longCount.get(s.pattern) ?? 0) + 1);
  const enough = (s: Span) => (longCount.get(s.pattern) ?? 0) >= MIN_RIDES;
  const rides = [...long.filter(enough), ...hops.filter(s => !enough(s))];

  const typical = ratios(rides, 0.5);
  const over = new Map<string, number[]>();
  for (const s of hops) {
    const r = s.obs / s.est / typical.of(s.pattern, s.bucket);
    for (let i = s.a; i < s.b; i++) {
      const k = `${s.pattern}|${i}`;
      const l = over.get(k);
      if (l) l.push(r);
      else over.set(k, [r]);
    }
  }
  const shape = new Map<string, number>();
  for (const [k, l] of over) if (l.length >= MIN_RIDES) shape.set(k, quantile(l, 0.5));
  return { shape, ratio: ratios(rides, q, s => shapedS(net, shape, s)), unknown: ratios(rides, q) };
}

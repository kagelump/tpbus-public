// The planner's fixed origin–destination set and how a plan is scored against it. Pure: the CLI (score-planner.ts) loads the
// network and fares; tests/planner-od.test.ts checks the fixture and the scoring on a synthetic network.
//
// The reference answers come from the cities' official stop lists and fare feeds (which route serves which stops, in which direction,
// with which fare boundaries), never from another trip planner, and each case says where its answer came from. Times are not scored
// yet: the router's ride times are distance-based placeholders, so durations are recorded for comparison between runs only.
import { fareLegs } from '../src/core/planner/fares';
import type { TransitNetwork } from '../src/core/planner/network';
import { plan, type Plan, type RideLeg } from '../src/core/planner/router';
import type { WaitProvider } from '../src/core/planner/timing';
import { tripFare, type FareRegistry } from '../src/core/fares/engine';
import { DEFAULT_RIDER, type FareLegInput, type FareStatus } from '../src/core/fares/types';
import type { Direction, Id } from '../src/core/types';

export const OD_CATEGORIES = [
  'direct',
  'busBus',
  'busMetro',
  'crossCity',
  'sameNameStops',
  'dividedRoad',
  'lastBus',
  'night',
  'headway',
  'fareBuffer',
  'fareTransfer',
  'fareUnknown',
  'freeBus',
  'walkOnly',
  'noService',
] as const;
export type OdCategory = (typeof OD_CATEGORIES)[number];

export interface OdPlace {
  name: string;
  lat: number;
  lon: number;
}
export interface OdReference {
  routeId: Id;
  routeName: string;
  direction: Direction;
  boardStopId: Id;
  alightStopId: Id;
}
export interface OdExpect {
  /** Whether a bus (or walk) option should exist. */
  feasible?: boolean;
  empty?: Plan['empty'];
  /** The option with the fewest changes has at most this many. */
  maxTransfers?: number;
  /** A ride that serves the trip (route and direction). Required among the options for same-name-stop cases; elsewhere reported
   *  only, since a faster route may win. Its fare is checked whatever the options are. */
  reference?: OdReference;
  /** No route serves both ends: an option with no change would be wrong. */
  noDirect?: boolean;
  /** Routes that must not be offered (e.g. after their last bus). */
  notRoutes?: Id[];
  walkOnly?: boolean;
  /** Needs data the network may not have (the MRT): reported as skipped when it is missing. */
  requires?: 'metro'[];
  /** Trains: `lines` some option rides (all of them, TDX line ids); `fastest` whether the soonest option rides a train (false: a
   *  bus or a walk beats the MRT). */
  rail?: { lines?: string[]; fastest?: boolean };
  /** No option may ride a train (after the last train). */
  noRail?: boolean;
  /** The soonest option's door-to-door minutes against a typical value (e.g. Taipei Metro's own planner), ± `tolerance`. Soft: the
   *  value is approximate and only reported. */
  approxMinutes?: { minutes: number; tolerance: number; source: string; of?: 'door' | 'rail' };
  /** The reference ride's fare for an adult paying by card. */
  fare?: { status: FareStatus; amount?: number; min?: number; max?: number; sections?: number };
}
export interface OdCase {
  id: string;
  categories: OdCategory[];
  title: string;
  from: OdPlace;
  to: OdPlace;
  /** ISO time with its +08:00 offset. */
  departAt: string;
  expect: OdExpect;
  source: string;
}
export interface OdSet {
  version: number;
  region: string;
  builtFrom: string;
  departDay: string;
  cases: OdCase[];
  manual: { id: string; title: string; steps: string; expect: string }[];
}

export interface CheckResult {
  check: string;
  ok: boolean;
  detail?: string;
  /** Reported, not required to pass: e.g. another route serving the same trip at least as well is not a failure. */
  soft?: boolean;
}
export interface CaseResult {
  id: string;
  skipped?: string;
  checks: CheckResult[];
  ms: number;
  options: number;
  /** Fewest changes, soonest arrival in minutes from departure, for comparison between runs. */
  best?: { transfers: number; minutes: number; routes: string };
}

/** Each option's rides, bus or train. */
const busLegs = (p: Plan) => p.itineraries.map(it => it.legs.filter((l): l is RideLeg => l.kind !== 'walk'));
const rideName = (l: RideLeg, routeName?: (id: Id) => string | undefined) =>
  l.kind === 'rail' ? `${l.line}(${l.toward.zh})` : (routeName?.(l.routeId) ?? l.routeId);

/** Positions of the reference ride on its route direction's stop sequence, or undefined when the network no longer has it. */
function referenceRide(net: TransitNetwork, ref: OdReference, departAt: number): FareLegInput | undefined {
  const p = net.patterns.find(x => x.routeId === ref.routeId && x.direction === ref.direction);
  if (!p) return undefined;
  const b = p.stopIds.indexOf(ref.boardStopId);
  const a = b < 0 ? -1 : p.stopIds.indexOf(ref.alightStopId, b + 1);
  if (b < 0 || a < 0) return undefined;
  const authority = ref.routeId.slice(0, ref.routeId.indexOf(':'));
  return {
    mode: 'bus',
    authority,
    routeId: ref.routeId,
    direction: ref.direction,
    stopIds: p.stopIds,
    boarding: b,
    alighting: a,
    boardAt: departAt,
    alightAt: departAt,
  };
}

export function scoreCase(
  net: TransitNetwork,
  c: OdCase,
  opts: { wait?: WaitProvider; fares?: FareRegistry; now?: () => number; routeName?: (id: Id) => string | undefined } = {},
): CaseResult {
  const now = opts.now ?? (() => performance.now());
  const missing = (c.expect.requires ?? []).filter(r => r === 'metro' && !net.rail);
  if (missing.length) return { id: c.id, skipped: `needs ${missing.join(', ')} data`, checks: [], ms: 0, options: 0 };
  const departAt = Date.parse(c.departAt);
  const t0 = now();
  const p = plan(net, { from: c.from, to: c.to, departAt }, { wait: opts.wait });
  const ms = now() - t0;
  const e = c.expect;
  const checks: CheckResult[] = [];
  const rides = busLegs(p);
  const withBus = p.itineraries.filter((_, i) => rides[i]!.length > 0);

  if (e.feasible !== undefined)
    checks.push({ check: 'feasible', ok: p.itineraries.length > 0 === e.feasible, detail: `${p.itineraries.length} options` });
  if (e.empty) checks.push({ check: 'empty', ok: p.empty === e.empty, detail: String(p.empty) });
  if (e.maxTransfers !== undefined) {
    const fewest = withBus.length ? Math.min(...withBus.map(i => i.transfers)) : undefined;
    checks.push({
      check: 'maxTransfers',
      ok: fewest !== undefined && fewest <= e.maxTransfers,
      detail: `fewest ${fewest ?? '–'} ≤ ${e.maxTransfers}`,
    });
  }
  if (e.reference) {
    const ref = e.reference;
    const hits = rides.flat().filter(l => l.routeId === ref.routeId);
    const right = hits.filter(l => l.direction === ref.direction);
    // Pareto keeps one of several equal direct buses; the others ride along as the leg's alsoRoutes.
    // Not for same-name cases: an alsoRoutes entry does not say which side of the road it boards.
    const also = !c.categories.includes('sameNameStops') && rides.flat().some(l => l.kind === 'bus' && l.alsoRoutes?.includes(ref.routeId));
    const exact = right.some(l => {
      const pat = net.patterns.find(x => x.routeId === l.routeId && x.direction === l.direction);
      return pat?.stopIds[l.boarding] === ref.boardStopId && pat?.stopIds[l.alighting] === ref.alightStopId;
    });
    checks.push({
      check: 'referenceRoute',
      ok: right.length > 0 || also,
      // Required where the case is about this route (which side of the road to board); elsewhere a faster route may win.
      soft: !c.categories.includes('sameNameStops'),
      detail: right.length
        ? exact
          ? 'same stops'
          : 'other stops on the route'
        : also
          ? 'offered as an equal alternative'
          : hits.length
            ? 'wrong direction'
            : 'not offered',
    });
    // A reference ride in the wrong direction (the other side of the road) fails only where the case is about that; elsewhere the route
    // may legitimately be ridden the other way as part of another option.
    if (hits.length)
      checks.push({
        check: 'referenceDirection',
        ok: hits.every(l => l.direction === ref.direction),
        soft: !c.categories.includes('sameNameStops'),
      });
  }
  if (e.noDirect) checks.push({ check: 'noDirect', ok: !withBus.some(i => i.transfers === 0) });
  if (e.notRoutes) {
    const bad = rides.flat().filter(l => e.notRoutes!.includes(l.routeId));
    checks.push({ check: 'notRoutes', ok: bad.length === 0, detail: bad.map(l => l.routeId).join(',') || undefined });
  }
  if (e.rail?.lines) {
    const ridden = new Set(rides.flat().flatMap(l => (l.kind === 'rail' ? [l.line] : [])));
    const lacking = e.rail.lines.filter(x => !ridden.has(x));
    checks.push({
      check: 'railLines',
      ok: lacking.length === 0,
      detail: lacking.length ? `missing ${lacking.join(',')}` : [...ridden].join(','),
    });
  }
  const soonest = [...p.itineraries].sort((a, b) => a.arriveAt - b.arriveAt)[0];
  if (e.rail?.fastest !== undefined) {
    const onTrain = !!soonest?.legs.some(l => l.kind === 'rail');
    checks.push({
      check: 'railFastest',
      ok: onTrain === e.rail.fastest,
      detail: onTrain ? 'soonest rides a train' : 'soonest rides no train',
    });
  }
  if (e.noRail) {
    const bad = rides.flat().filter(l => l.kind === 'rail');
    checks.push({ check: 'noRail', ok: bad.length === 0, detail: bad.map(l => l.routeId).join(',') || undefined });
  }
  if (e.approxMinutes && soonest) {
    const a = e.approxMinutes;
    // 'rail': first boarding to last get-off of the soonest option with a train (what Taipei Metro's planner quotes, station to station).
    const it =
      a.of === 'rail' ? [...p.itineraries].sort((x, y) => x.arriveAt - y.arriveAt).find(i => i.legs.some(l => l.kind === 'rail')) : soonest;
    const trains = it?.legs.filter(l => l.kind === 'rail') ?? [];
    const min =
      a.of === 'rail'
        ? trains.length
          ? Math.round((trains.at(-1)!.arriveAt - trains[0]!.departAt) / 60_000)
          : NaN
        : Math.round((soonest.arriveAt - departAt) / 60_000);
    checks.push({
      check: 'approxMinutes',
      ok: Math.abs(min - a.minutes) <= a.tolerance,
      soft: true,
      detail: `${Number.isNaN(min) ? 'no train' : `${min} min`} ${a.of === 'rail' ? 'on trains' : 'door to door'} vs about ${a.minutes} (${a.source})`,
    });
  }
  if (e.walkOnly) checks.push({ check: 'walkOnly', ok: p.itineraries.some(i => i.legs.length === 1 && i.legs[0]!.kind === 'walk') });
  if (e.fare && e.reference) {
    const leg = referenceRide(net, e.reference, departAt);
    if (!leg) checks.push({ check: 'fare', ok: false, detail: 'reference ride not in the network (data changed?)' });
    else if (!opts.fares) checks.push({ check: 'fare', ok: false, detail: 'no fare data loaded' });
    else {
      const f = tripFare(opts.fares, [leg], DEFAULT_RIDER).legs[0]!.fare;
      const want = e.fare;
      const ok =
        f.status === want.status &&
        (want.amount === undefined || (f.price?.min === want.amount && f.price?.max === want.amount)) &&
        (want.min === undefined || f.price?.min === want.min) &&
        (want.max === undefined || f.price?.max === want.max) &&
        (want.sections === undefined || f.sections?.max === want.sections);
      const price = f.price ? (f.price.min === f.price.max ? `NT$${f.price.min}` : `NT$${f.price.min}–${f.price.max}`) : 'no price';
      checks.push({ check: 'fare', ok, detail: `${f.status} ${price}${f.reasons.length ? ` (${f.reasons.join(', ')})` : ''}` });
    }
  }
  // The planner's own fare for each option must be computable: a throw is recorded, not a crashed run.
  if (opts.fares)
    p.itineraries.forEach((it, i) => {
      try {
        tripFare(opts.fares!, fareLegs(net, it), DEFAULT_RIDER);
      } catch (err) {
        checks.push({ check: 'optionFares', ok: false, detail: `option ${i}: ${String(err)}` });
      }
    });

  let best: CaseResult['best'];
  if (withBus.length) {
    const it = [...withBus].sort((a, b) => a.transfers - b.transfers || a.arriveAt - b.arriveAt)[0]!;
    const names = it.legs.filter((l): l is RideLeg => l.kind !== 'walk').map(l => rideName(l, opts.routeName));
    best = { transfers: it.transfers, minutes: Math.round((it.arriveAt - departAt) / 60_000), routes: names.join(' → ') };
  }
  return { id: c.id, checks, ms, options: p.itineraries.length, best };
}

export const passed = (r: CaseResult): boolean => !r.skipped && r.checks.every(c => c.ok || c.soft);

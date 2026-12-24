// The fare engine: prices a trip's rides with the scheme that covers each, then applies trip-level rules (passes, welfare-card
// points, transfer discounts), each only when the rider is eligible. A discount whose eligibility we cannot confirm is listed as
// possible and never taken off. Fares are shown, not optimised on (the router does not read them). Pure.
import type { FareScheme, TransferRule } from './scheme';
import type {
  AppliedDiscount,
  FareLegInput,
  FareStatus,
  LegFare,
  PossibleDiscount,
  Range,
  RiderProfile,
  TripFare,
  TripFareLeg,
} from './types';
import { one } from './types';

export interface FareRegistry {
  schemeFor(leg: FareLegInput): FareScheme | undefined;
  schemes: readonly FareScheme[];
}
/** `rest`: the scheme for every authority that `schemes` do not name. */
export function fareRegistry(schemes: readonly FareScheme[], rest?: FareScheme): FareRegistry {
  const byAuthority = new Map<string, FareScheme>();
  for (const s of schemes)
    for (const a of s.authorities) {
      if (byAuthority.has(a)) throw new Error(`fareRegistry: authority ${a} is in two schemes`);
      byAuthority.set(a, s);
    }
  return { schemes: rest ? [...schemes, rest] : schemes, schemeFor: leg => byAuthority.get(leg.authority) ?? rest };
}

const NO_SCHEME: LegFare = { status: 'unknown', reasons: ['noScheme'], provenance: null };

const oneLeg = (reg: FareRegistry, leg: FareLegInput, rider: RiderProfile): LegFare => {
  const s = reg.schemeFor(leg);
  return s ? s.legFare(leg, rider) : NO_SCHEME;
};

/** A ride's fare. When the rider may take any of several routes for it (`alternatives`), the fare covers them all: a range when they
 *  differ, unknown when any is. */
export function legFare(reg: FareRegistry, leg: FareLegInput, rider: RiderProfile): LegFare {
  const main = oneLeg(reg, leg, rider);
  if (!leg.alternatives?.length || main.status === 'unknown') return main;
  let price = main.price!,
    sections = main.sections,
    status = main.status;
  const reasons = [...main.reasons];
  for (const alt of leg.alternatives) {
    const f = oneLeg(reg, { ...leg, ...alt, alternatives: undefined }, rider);
    if (f.status === 'unknown' || !f.price)
      return { status: 'unknown', reasons: [...new Set([...reasons, ...f.reasons, 'routesDiffer' as const])], provenance: main.provenance };
    if (f.status === 'estimated') status = 'estimated';
    for (const r of f.reasons) if (!reasons.includes(r)) reasons.push(r);
    if (f.price.min !== price.min || f.price.max !== price.max) {
      price = { min: Math.min(price.min, f.price.min), max: Math.max(price.max, f.price.max) };
      if (sections && f.sections) sections = { min: Math.min(sections.min, f.sections.min), max: Math.max(sections.max, f.sections.max) };
      status = 'estimated';
      if (!reasons.includes('routesDiffer')) reasons.push('routesDiffer');
    }
  }
  return { ...main, status, price, ...(sections ? { sections } : {}), reasons };
}

const matches = (end: TransferRule['from'], leg: FareLegInput): boolean =>
  end.mode === leg.mode &&
  (!end.authorities || end.authorities.includes(leg.authority)) &&
  (!end.lines || !leg.lines || leg.lines.every(l => end.lines!.includes(l)));

export function tripFare(reg: FareRegistry, legs: readonly FareLegInput[], rider: RiderProfile): TripFare {
  const out: TripFareLeg[] = legs.map(l => {
    const fare = legFare(reg, l, rider);
    return { fare, pays: fare.price ? { ...fare.price } : undefined };
  });
  const applied: AppliedDiscount[] = [];
  const possible: PossibleDiscount[] = [];
  /** Takes up to `amount` off ride i (never below NT$0). */
  const take = (i: number, amount: number, d: Pick<AppliedDiscount, 'kind' | 'rule'>) => {
    const p = out[i]!.pays!;
    if (p.max <= 0) return; // nothing left to take off: no NT$0 discount entries
    const next = { min: Math.max(0, p.min - amount), max: Math.max(0, p.max - amount) };
    out[i]!.pays = next;
    applied.push({ ...d, leg: i, amount: p.max - next.max });
  };

  /** Transfer discounts, on the second ride of a change. Run after that ride's pass and welfare points, so a ride they already made free
   *  gets no discount entry. */
  const pending: [number, FareScheme | undefined][] = [];
  const transfers = (i: number, scheme: FareScheme | undefined) => pending.push([i, scheme]);
  const coveredByPass = new Set<number>();
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!,
      scheme = reg.schemeFor(leg),
      fare = out[i]!.fare;
    // A transfer rule may belong to either ride's scheme (bus → MRT is the bus scheme's rule, and the MRT may have no scheme yet).
    if (i > 0) transfers(i, scheme);
    if (!scheme) continue;
    // A pass (a card product) makes the ride free to this rider, whatever it would cost.
    let passed = false;
    for (const p of scheme.passes) {
      if (!rider.passes?.includes(p.id) || rider.payment !== 'card') continue;
      const c = p.covers(leg);
      if (c === true) {
        // The saving is the list price when we know it; the ride is free to this rider either way.
        if (fare.price) applied.push({ kind: 'pass', leg: i, amount: fare.price.max, rule: p.id });
        out[i]!.pays = one(0);
        coveredByPass.add(i);
        passed = true;
        break;
      }
      if (c === 'unknown') possible.push({ kind: 'pass', leg: i, rule: p.id });
    }
    if (passed) continue;
    // Welfare cards pay their own authority's rides with points.
    const w = scheme.welfare;
    if (w && rider.welfareCard && w.classes.includes(rider.fareClass) && w.issuers.includes(rider.welfareCard)) {
      if (rider.welfareCard === leg.authority) {
        if (out[i]!.pays) take(i, out[i]!.pays!.max, { kind: 'welfarePoints', rule: `welfare-${leg.authority}` });
        else possible.push({ kind: 'welfarePoints', leg: i, rule: `welfare-${leg.authority}` });
      } else
        possible.push({ kind: 'welfarePoints', leg: i, rule: `welfare-${rider.welfareCard}-on-${leg.authority}`, upTo: fare.price?.max });
    }
  }

  for (const [i, scheme] of pending) {
    const leg = legs[i]!,
      prev = legs[i - 1]!;
    const rules = new Map<string, TransferRule>();
    for (const s of [reg.schemeFor(prev), scheme]) for (const r of s?.transfers ?? []) rules.set(r.id, r);
    for (const r of rules.values()) {
      if (!matches(r.from, prev) || !matches(r.to, leg)) continue;
      if ((leg.boardAt - prev.alightAt) / 60_000 > r.withinMin) continue;
      if (out[i]!.pays?.max === 0) continue; // already free to this rider
      const amount = r.discount[rider.fareClass];
      if (r.designatedOnly) {
        if (rider.payment === r.payment) possible.push({ kind: 'transfer', leg: i, rule: r.id, upTo: amount });
        continue;
      }
      if (rider.payment !== r.payment || !amount) continue;
      if (out[i]!.pays) take(i, amount, { kind: 'transfer', rule: r.id });
      else possible.push({ kind: 'transfer', leg: i, rule: r.id, upTo: amount });
    }
  }

  let known: Range = one(0),
    unknownLegs = 0,
    worst: FareStatus = 'exact';
  for (const [i, l] of out.entries()) {
    if (!l.pays) {
      unknownLegs++;
      continue;
    }
    known = { min: known.min + l.pays.min, max: known.max + l.pays.max };
    if (l.fare.status === 'estimated' && !coveredByPass.has(i)) worst = 'estimated'; // a pass makes it exactly NT$0
  }
  const status = !out.length ? 'exact' : unknownLegs === out.length ? 'unknown' : unknownLegs ? 'partial' : worst;
  return {
    rider,
    legs: out,
    total: { status, amount: unknownLegs ? undefined : known, known, unknownLegs },
    applied,
    possible,
  };
}

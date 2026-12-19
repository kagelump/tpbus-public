// The fare engine's vocabulary: who rides, how they pay, what a ride costs and how sure we are of it. Pure types.
//
// A fare belongs to a *scheme*: the rules of one fare authority (or a group that shares rules, like Taipei and New Taipei's joint
// section fares), never to a city switch in the engine. A scheme prices one ride (`LegFare`); the engine (engine.ts) adds trip-level
// rules on top: passes, welfare-card points and transfer discounts, each only when the rider is eligible.
//
// Every number carries how sure it is:
// - exact: the authority's fare feed prices this ride and a second source (the route's own fare note) agrees;
// - estimated: priced, but a check is missing or the sources disagree (a range when they do);
// - unknown: no price we would show (no data, distance-based, a special fare the feed does not model).
// A trip with some unknown rides is `partial`: the known sum is shown as a floor, never as the total.
import type { Direction, Id } from '../types';

/** Ticket classes the city feeds price (PTX FareClass 1–5, 7; 9 is priced like a student card and taken to be military/police). */
export type FareClass = 'adult' | 'student' | 'child' | 'senior' | 'disabled' | 'companion' | 'militaryPolice';
export const FARE_CLASSES: readonly FareClass[] = ['adult', 'student', 'child', 'senior', 'disabled', 'companion', 'militaryPolice'];
/** Cash on board, or a stored-value card / ride code (EasyCard, iPASS, icash, QR ride codes): the feeds' TicketType 1 and 3. */
export type Payment = 'cash' | 'card';
/** The 基北北桃 TPASS 30-day pass (NT$1,200 since 2025): unlimited city buses in Keelung, Taipei, New Taipei and Taoyuan. */
export type PassId = 'tpass-kbnt';

export interface RiderProfile {
  fareClass: FareClass;
  payment: Payment;
  /** Passes the rider holds. A pass makes an eligible ride's marginal cost NT$0. */
  passes?: readonly PassId[];
  /** The authority that issued the rider's senior/disability welfare card (敬老卡/愛心卡), e.g. 'tpe'. Its points pay that authority's rides. */
  welfareCard?: string;
}
/** What the planner shows by default: an adult paying by card, the most common rider. The UI says so beside the price. */
export const DEFAULT_RIDER: RiderProfile = { fareClass: 'adult', payment: 'card' };

/** NT$, or a count. `min === max` for one value. */
export interface Range {
  min: number;
  max: number;
}
export const one = (n: number): Range => ({ min: n, max: n });

export type FareStatus = 'exact' | 'estimated' | 'unknown';
export type TotalStatus = FareStatus | 'partial';

/** Why a fare is not exact (or why it is free). Stable codes: the UI maps them to copy, tests and the audit count them. */
export type FareReason =
  | 'noScheme' // no fare scheme covers this authority or mode
  | 'noFareData' // the scheme has no record for this route
  | 'noPriceForClass' // the route's record has no price for this ticket class and payment
  | 'freeBus'
  | 'distanceBased' // priced by kilometre (依里程計費): the feed's section price does not apply
  | 'specialFare' // a multiplier (night buses, 一段票乘以一點五倍) or a separate price table (詳票價表)
  | 'sourcesDisagree' // the fare feed and the route's fare note disagree (free vs paid, number of sections)
  | 'noCrossCheck' // no fare note to check the feed against (an older cached index)
  | 'zoneNotOnPattern' // a fare boundary's stops are not on the stop sequence we ride: whether it is crossed is unknown
  | 'branchesDisagree' // the route's branches have different boundaries and the ride does not say which branch
  | 'routesDiffer' // the ride can be taken on several routes (the planner's 也可搭) whose fares differ
  | 'throughFare'; // a train ride that changes between two operators' lines inside the fare gates: one through fare no table holds

export interface FareSource {
  name: string;
  url?: string;
  /** The source's own update time, as it states it. */
  updatedAt?: string;
}
/** Where a fare came from, versioned so a stored or logged fare can be traced to the rules and data that made it. */
export interface FareProvenance {
  scheme: string;
  /** The scheme's rules version: bumps when its rules (not its data) change. */
  schemeVersion: string;
  sources: FareSource[];
}

/** One ride, as the fare engine needs it. Built from a planner leg by core/planner/fares.ts, or by hand. */
export interface FareLegInput {
  mode: 'bus' | 'metro';
  /** The source namespace of the route ('tpe', 'ntpc', …): the scheme is looked up by it. */
  authority: string;
  routeId: Id;
  direction: Direction;
  /** Source stop ids of the route direction's stop sequence, position by position. */
  stopIds: readonly Id[];
  /** Positions in `stopIds` where the rider boards and gets off. */
  boarding: number;
  alighting: number;
  /** A train ride's lines (TDX LineID), in the order ridden: transfer rules that cover only some lines read them. */
  lines?: readonly string[];
  /** Epoch ms: when the rider taps on and off. */
  boardAt: number;
  alightAt: number;
  /** Other routes the rider may take for the same ride (same boarding and get-off stops), each on its own stop sequence. */
  alternatives?: Pick<FareLegInput, 'authority' | 'routeId' | 'direction' | 'stopIds' | 'boarding' | 'alighting'>[];
}

export interface LegFare {
  status: FareStatus;
  /** List price of this ride for the rider's class and payment, before trip-level discounts. Absent when unknown. */
  price?: Range;
  /** Sections charged, for section-priced routes. */
  sections?: Range;
  reasons: FareReason[];
  provenance: FareProvenance | null;
}

export type DiscountKind = 'pass' | 'welfarePoints' | 'transfer';
export interface AppliedDiscount {
  kind: DiscountKind;
  /** Index into the trip's fare legs. */
  leg: number;
  /** NT$ taken off that leg (for welfare points: the points spent instead of money). */
  amount: number;
  /** The rule's id, e.g. 'tpe-mrt-bus-transfer'. */
  rule: string;
}
/** A discount the rider might get but we cannot confirm: eligibility unknown, or the qualifying list is not published. Never applied. */
export interface PossibleDiscount {
  kind: DiscountKind;
  leg: number;
  rule: string;
  /** Up to this much off, when known. */
  upTo?: number;
}

export interface TripFareLeg {
  fare: LegFare;
  /** What the rider pays for this ride after the discounts applied to it. Absent when unknown. */
  pays?: Range;
}
export interface TripFare {
  rider: RiderProfile;
  legs: TripFareLeg[];
  total: {
    status: TotalStatus;
    /** The whole trip, when every ride is priced. */
    amount?: Range;
    /** The sum of the rides we can price: a floor when the total is partial. */
    known: Range;
    /** Rides with no price. */
    unknownLegs: number;
  };
  applied: AppliedDiscount[];
  possible: PossibleDiscount[];
}

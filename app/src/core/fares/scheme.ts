// What a fare scheme supplies to the engine (engine.ts). A scheme is one set of fare rules: the authorities whose rides it prices, how
// it prices one ride, and the trip-level rules (transfer discounts, passes, welfare cards) that it defines. Registering another region
// (Taoyuan, a metro) is a new scheme, not a change to the engine or its callers. Pure.
import type { FareClass, FareLegInput, FareProvenance, LegFare, PassId, Payment, RiderProfile } from './types';

export interface TransferRule {
  id: string;
  /** The ride before and after the change. An absent `authorities` means any; `lines` limits a train ride to those lines (every line
   *  it rode must be one), and a ride that names no lines is taken to qualify. */
  from: TransferEnd;
  to: TransferEnd;
  /** From tapping off the first ride to tapping on the second. */
  withinMin: number;
  /** Payment the rider must use on both rides (the same card). */
  payment: Payment;
  /** NT$ off the second ride, by ticket class. A class with no entry gets no discount. */
  discount: Partial<Record<FareClass, number>>;
  /** Only some routes qualify and the list is not in any feed: the discount is shown as possible, never applied. */
  designatedOnly?: boolean;
}

export interface TransferEnd {
  mode: FareLegInput['mode'];
  authorities?: readonly string[];
  lines?: readonly string[];
}

export interface PassRule {
  id: PassId;
  /** Whether a ride is covered: true, false, or 'unknown' (shown as a possible saving, not applied). */
  covers(leg: FareLegInput): boolean | 'unknown';
}

export interface WelfareRule {
  /** Card issuers whose points pay this scheme's rides of the issuer's own authority. */
  issuers: readonly string[];
  /** Classes the card is for. */
  classes: readonly FareClass[];
}

export interface FareScheme {
  id: string;
  version: string;
  /** Authorities whose rides this scheme prices. */
  authorities: readonly string[];
  legFare(leg: FareLegInput, rider: RiderProfile): LegFare;
  transfers: readonly TransferRule[];
  passes: readonly PassRule[];
  welfare?: WelfareRule;
}

export const provenanceOf = (s: Pick<FareScheme, 'id' | 'version'>, sources: FareProvenance['sources']): FareProvenance => ({
  scheme: s.id,
  schemeVersion: s.version,
  sources,
});

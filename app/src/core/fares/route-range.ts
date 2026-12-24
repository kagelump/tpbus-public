// Fares of the coaches and the other cities' buses: the lowest and highest adult fare in the route's published table (`Route.fare`, which
// the route page shows). Which stops cost what is not in the app's data, so a ride costs anything from the one to the other, whatever its
// length, and the UI says that it depends on the distance. Only adult fares, the planner's default rider: other classes are unknown. No
// transfer discount or pass is known for these rides. Pure.
import type { Id } from '../types';
import type { FareScheme } from './scheme';
import { provenanceOf } from './scheme';
import type { FareReason, LegFare, Range } from './types';

/** Bump when the rule above changes. */
export const ROUTE_RANGE_VERSION = 'route-range-2026-12-24';

/** `fare`: a route's published adult fare range, `{min: 0, max: 0}` for a free bus. For the authorities no other scheme names (engine.ts). */
export function routeRangeScheme(fare: (routeId: Id) => Range | undefined): FareScheme {
  const scheme = { id: 'route-range', version: ROUTE_RANGE_VERSION };
  const provenance = provenanceOf(scheme, []);
  const unknown = (reason: FareReason): LegFare => ({ status: 'unknown', reasons: [reason], provenance });
  return {
    ...scheme,
    authorities: [],
    transfers: [],
    passes: [],
    legFare(leg, rider) {
      if (leg.mode !== 'bus') return unknown('noScheme');
      const price = fare(leg.routeId);
      if (!price) return unknown('noFareData');
      if (price.max <= 0) return { status: 'estimated', price: { min: 0, max: 0 }, reasons: ['freeBus', 'noCrossCheck'], provenance };
      if (rider.fareClass !== 'adult') return unknown('noPriceForClass');
      const reasons: FareReason[] = price.min < price.max ? ['distanceBased', 'noCrossCheck'] : ['noCrossCheck'];
      return { status: 'estimated', price: { min: price.min, max: price.max }, reasons, provenance };
    },
  };
}

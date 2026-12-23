// The device location port, as agreed with the location service (docs/architecture/active-journey.md#location-the-boundary-agreed-for-384-with-375).
// One logical owner of the device location in the page (services/location), multiplexed by what each consumer needs. Measured fixes
// only: inferred rider positions and camera targets never enter this state. Phase 1 step 1.4.

import type { ReadStore } from '../core/store';

export interface DeviceFix {
  lon: number;
  lat: number;
  accuracyM: number | null;
  speedMps?: number;
  courseDeg?: number;
  /** Clock time the device measured it (a cached fix is older than its delivery). */
  takenAt: number;
  source: 'watch' | 'request' | 'saved';
  /** The person allows this app only an approximate location: the fix is an area of a kilometre or more, not a place. */
  approximate?: boolean;
}

export type LocationPurpose = 'you-dot' | 'nearby' | 'locate' | 'heading-follow' | 'arrival-camera' | 'search-context' | 'journey';

export interface LocationNeed {
  purpose: LocationPurpose;
  accuracy: 'coarse' | 'fine';
  /** The oldest fix this consumer accepts. */
  maxAgeMs: number;
  /** The desired update frequency: at most one fix per interval reaches this consumer. */
  intervalMs: number;
  /** Whether the lease must keep delivering while the app is in the background (only the journey's get-off reminder may ask). */
  runs: 'foreground' | 'background';
  heading?: boolean;
}

export interface LocationState {
  /** The newest measured fix; never an inferred position. */
  fix: DeviceFix | null;
  heading: number | null;
  /** `prompt` beside the problem `denied`: refused, but a prompting request would be asked again (Android after one refusal). */
  permission: 'granted' | 'prompt' | 'denied' | 'unknown';
  watching: boolean;
  problem?: 'denied' | 'unavailable' | 'timeout' | 'invalid';
}

/**
 * A one-shot request. The agreed `LocationNeed & { timeoutMs }`, plus two optional fields the page's ◎ needs today (an additive
 * deviation, recorded in migration-plan.md step 1.4): after `timeoutMs`, the newest fix up to `fallbackMaxAgeMs` old answers; `prompt`
 * lets the request show the OS permission prompt (◎ may; a silent refresh may not).
 */
export interface LocationRequestNeed extends LocationNeed {
  timeoutMs: number;
  fallbackMaxAgeMs?: number;
  prompt?: boolean;
}

export interface LocationLease {
  release(): void;
}

export interface LocationService {
  readonly state: ReadStore<LocationState>;
  /** Reference-counted: the service runs one watch that satisfies every live lease, and stops it when the last one is released.
   *  (Step 1.4's page service only records the need so far: migration-plan.md step 1.4.) */
  lease(need: LocationNeed): LocationLease;
  /** One-shot. Reuses a fix within `maxAgeMs`; otherwise waits up to `timeoutMs`. Rejects with the problem (for now, the tracker's
   *  `LocateError`: code 1 denied, 2 unavailable, 3 timeout). */
  request(need: LocationRequestNeed): Promise<DeviceFix>;
}

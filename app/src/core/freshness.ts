// How old a piece of evidence may be, by what it is used for: one table (D2, app/docs/architecture/active-journey.md). A limit is chosen
// for its purpose, never shared because two numbers happen to match, so tuning one never moves another. Changing a value is a reviewed
// change to this file, with replay evidence; tests/freshness.test.ts pins every value.
//
// The native get-off runtime, the C matcher (and its TypeScript reference, core/ride-reminder-matcher.ts) and the iOS Live Activity keep
// their own copies of the 15 s progress rule and do not read this table; they change only with device validation (ride-reminder-design.md).

/** What the rider estimate is for (`estimateRider`): the journey bar and the map, the page's own "get ready" copy, or the camera. */
export type EstimatePurpose = 'display' | 'alert' | 'camera';

/** The age limits of the evidence `estimateRider` weighs, for one purpose. */
export interface EstimateFreshness {
  /** The native matcher's position (with high confidence) counts while its last fix is at most this old. */
  readonly reminderMs: number;
  /** A bus prediction counts on its own, for a rider known or assumed to be aboard, while its GPS is at most this old. */
  readonly busMs: number;
  /** An older bus prediction, up to this age, counts only when an independent source agrees with it (equal to `busMs`: no extension yet). */
  readonly busCorroboratedMs: number;
  /** The rider's own fix can corroborate a bus prediction while it is at most this old. */
  readonly deviceMs: number;
}

export interface FreshnessPolicy {
  /** Follow-a-bus banner: past this without a bus fix it says the GPS is quiet (and GL JS Smart Follow holds). `core/ride-banner.ts`. */
  readonly rideBannerQuietMs: number;
  /** "You" dot: a fix older than this (by when it was measured) is drawn grey and without its cone. `features/location/model.ts`;
   *  the iPhone's native dot keeps the same limit in LocationPolicy.swift. */
  readonly youDotStaleMs: number;
  /** Renderer location: the device dot is hidden once its fix is older than this. `core/journey-position.ts`. */
  readonly deviceDotMs: number;
  /** Renderer location: an estimated journey position is shown at most this old. `core/journey-position.ts`. */
  readonly estimatedJourneyMs: number;
  /** A device fix used as a geographic origin (ranking, walk times, search context). `core/user-fix.ts`. */
  readonly originFixMs: number;
  /** The last fix saved on the device is shown at launch only while it is at most this old. `core/fix-policy.ts`. */
  readonly savedFixMs: number;
  /** No fix older than this is believed, from any source. `core/fix-policy.ts`. */
  readonly anyFixMs: number;
  /** Stop card: an overdue held estimate reads 公車在附近 only while a GPS report this fresh puts a bus of it just before the stop. `core/bus-nearby.ts`. */
  readonly busNearbyMs: number;
  /** Journey planner: a live ETA plans a wait only while its source clock is at most this old; older, the headway is used. `core/planner/live.ts`. */
  readonly planEtaMs: number;
  /** The rider estimate, by purpose (`core/rider-estimate.ts`). */
  readonly estimate: Readonly<Record<EstimatePurpose, EstimateFreshness>>;
}

/** Today's values: the starting table of active-journey.md, unchanged by moving them here. */
export const FRESHNESS: FreshnessPolicy = {
  rideBannerQuietMs: 60_000,
  youDotStaleMs: 30_000,
  deviceDotMs: 10 * 60_000,
  estimatedJourneyMs: 90_000,
  originFixMs: 10 * 60_000,
  savedFixMs: 2 * 3600_000,
  anyFixMs: 6 * 3600_000,
  busNearbyMs: 45_000,
  planEtaMs: 3 * 60_000,
  estimate: {
    // The journey bar and the map: the reminder's 15 s rule (the Live Activity's), and a bus as fresh as the banner allows.
    display: { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 },
    // The page's own "get ready" copy leans on fresher evidence: every source at the Live Activity's 15 s. The native alert never reads it.
    alert: { reminderMs: 15_000, busMs: 15_000, busCorroboratedMs: 15_000, deviceMs: 15_000 },
    camera: { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 },
  },
};

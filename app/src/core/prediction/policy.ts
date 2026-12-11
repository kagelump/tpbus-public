/**
 * Live-bus product policy shared by every predictor: how far the map may guess ahead, when a correction re-places a bus, and how
 * the next bus to a stop is picked. Public; the tuning of the production predictor stays in `core/predictor`.
 */

/** Live map estimates and correction limits. See docs/bus-predictor.md for the GPS replay. */
export const LIVE_VIEW = {
  /** Maximum time to extrapolate past a bus's newest GPS report. */
  guessAheadMs: 45_000,
  /** Ask for the estimated position at the current source time. */
  delayMs: 0,
  /** Corrections bigger than this fade and re-place the bus instead of gliding. */
  snapM: 300,
  /** buses of one route direction are kept this far apart: a follower is not guessed past the bus ahead (see convoy.ts) */ convoyGapM: 15,
} as const;

/**
 * Picking the next bus to a stop. A bus up to `atStopM` past the stop counts as at it (GPS and shape error) unless the estimate is more than
 * `atStopS` away. A bus further out than `slackM + (estimate + slackS) * maxMps` cannot be the one the estimate means.
 */
export const NEXT_BUS = {
  atStopM: 30,
  atStopS: 60,
  matchLateralM: 150,
  turnaroundGapM: 800,
  /** Slack on the turnaround link: a bus off both legs counts as in the turnaround up to this much farther from this leg's first stop. */
  turnaroundEndM: 150,
  headingDeg: 100,
  maxMps: 14,
  slackM: 400,
  slackS: 60,
  etaMaxAgeS: 180,
  /** An estimate stamped further ahead of the source's own clock than this is no evidence: its stamp is wrong, and the app shows it
   *  as 時間未知 (core/eta-clock SKEW_TOLERANCE_MS, #264). */
  etaMaxAheadS: 30,
};

// Pure rider/journey position separation and contextual LocationPresentation policy (Renderer Contract §5).
// Strictly separates raw observed device GPS, predicted vehicle position, and estimated journey position.
// Completely independent of TPBusRenderer lifecycle.
import type { LocationPresentation, LonLat } from '../renderer-api';
import { FRESHNESS } from './freshness';

export interface DeviceGpsFix {
  coordinate: LonLat;
  accuracyMetres: number | null;
  headingDeg?: number | null;
  takenAtMs: number;
}

export interface EstimatedJourneyPosition {
  coordinate: LonLat;
  accuracyMetres: number;
  takenAtMs: number;
  source: 'matchedRoute' | 'busFallback';
}

export type RiderJourneyMode =
  | 'browsing' // walking, waiting, exploring map/stop/route
  | 'remoteFollow' // following a bus remotely (NOT proof of boarding)
  | 'ridingConfident' // confidently riding the tracked bus
  | 'disembarked';

export interface LocationPresentationInput {
  mode: RiderJourneyMode;
  deviceFix: DeviceGpsFix | null;
  /** True when the tracked bus in an active journey has fresh, visible live data. */
  trackedBusAvailable: boolean;
  /** Optional estimated journey position when tracked bus is unavailable during active riding. */
  estimatedJourney?: EstimatedJourneyPosition | null;
  /** Current epoch ms for freshness check (max 10 min for device / 90 s for estimatedJourney). */
  nowMs: number;
}

export const DEVICE_FIX_MAX_AGE_MS = FRESHNESS.deviceDotMs;
export const ESTIMATED_JOURNEY_MAX_AGE_MS = FRESHNESS.estimatedJourneyMs;

function isFresh(takenAtMs: number, nowMs: number, maxAgeMs: number): boolean {
  return Number.isFinite(takenAtMs) && nowMs - takenAtMs <= maxAgeMs && takenAtMs <= nowMs + 5_000;
}

/**
 * Pure policy implementing Contract §5 contextual rider visualization table:
 * - Browsing / walking / waiting: standard device GPS dot (+ heading cone)
 * - Remotely following a bus: standard device GPS dot (+ selected bus)
 * - Confidently riding tracked bus (when bus available): hide redundant device GPS dot
 * - Tracked bus unavailable during Active Journey: show valid estimatedJourney or device GPS (never fabricate)
 * - Disembarked: restore standard device GPS dot
 */
export function computeLocationPresentation(input: LocationPresentationInput): LocationPresentation {
  const { mode, deviceFix, trackedBusAvailable, estimatedJourney, nowMs } = input;

  if (mode === 'ridingConfident') {
    if (trackedBusAvailable) {
      return { source: 'device', visibility: 'hidden' };
    }
    if (estimatedJourney && isFresh(estimatedJourney.takenAtMs, nowMs, ESTIMATED_JOURNEY_MAX_AGE_MS)) {
      return {
        source: 'estimatedJourney',
        visibility: 'visible',
        coordinate: estimatedJourney.coordinate,
        accuracyMetres: estimatedJourney.accuracyMetres,
        showHeading: false,
      };
    }
  }

  if (!deviceFix || !isFresh(deviceFix.takenAtMs, nowMs, DEVICE_FIX_MAX_AGE_MS)) {
    return { source: 'device', visibility: 'hidden' };
  }

  return {
    source: 'device',
    visibility: 'visible',
    coordinate: deviceFix.coordinate,
    ...(deviceFix.accuracyMetres !== null ? { accuracyMetres: deviceFix.accuracyMetres } : {}),
    ...(typeof deviceFix.headingDeg === 'number' && Number.isFinite(deviceFix.headingDeg) ? { headingConeDeg: deviceFix.headingDeg } : {}),
    showHeading: true,
  };
}

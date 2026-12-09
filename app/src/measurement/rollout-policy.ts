import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION, type CollectionSignal } from './choices';
import type { MeasurementContext } from './context';

interface Eligibility {
  environment: MeasurementContext['environment'];
  platform: MeasurementContext['platform'];
  /** Whether this build is set up for the signal: its vendor is configured (a PostHog token, a crash-reporting DSN). */
  ready: Partial<Record<CollectionSignal, boolean>>;
  /** Undefined means the host could not read preferences, null means it confirmed no choice was saved. */
  savedChoices: string | null | undefined;
}

/**
 * A production build sends a signal when it was built with that vendor set up, unless the person turned "Share usage and
 * diagnostics" off. No saved choice means on. An unreadable, invalid or out-of-date record means off: it may be an off the
 * app can no longer read. This gate controls transmission, including feedback linkage; it never gates feedback itself or
 * local UUID creation.
 */
export function allowsProductionTelemetry(signal: CollectionSignal, eligibility: Eligibility): boolean {
  const { environment, platform, ready, savedChoices } = eligibility;
  if (environment !== 'production' || platform === 'headless' || ready[signal] !== true) return false;
  if (savedChoices === null) return true;
  return typeof savedChoices === 'string' && readTelemetryChoice(savedChoices, TELEMETRY_DISCLOSURE_REVISION) === 'granted';
}

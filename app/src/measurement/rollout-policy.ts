import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION, type CollectionSignal } from './choices';
import type { MeasurementContext } from './context';

type Platform = Exclude<MeasurementContext['platform'], 'headless'>;
type ChoiceModel = 'opt_in' | 'opt_out';

interface ApprovedRollout {
  revision: number;
  /**
   * Each platform must have an approved choice model as well as approval for the individual sink. The app is distributed in
   * Taiwan only, so every installation is treated as being in Taiwan (owner decision, 2026-12-07); the app detects no location
   * or region for this. Distribution elsewhere needs its own entry here first.
   */
  taiwan: Partial<Record<Platform, { choice: ChoiceModel; signals: readonly CollectionSignal[] }>>;
}

const shippedTelemetryRollout: ApprovedRollout = { revision: TELEMETRY_DISCLOSURE_REVISION, taiwan: {} };

interface Eligibility {
  environment: MeasurementContext['environment'];
  platform: MeasurementContext['platform'];
  ready: Partial<Record<CollectionSignal, boolean>>;
  /** Undefined means the host could not read preferences, null means it confirmed no choice was saved. */
  savedChoices: string | null | undefined;
}

/** This gate controls transmission, including feedback linkage. It never gates feedback itself or local UUID creation. */
export function allowsProductionTelemetry(signal: CollectionSignal, eligibility: Eligibility, rollout = shippedTelemetryRollout): boolean {
  const { environment, platform, ready, savedChoices } = eligibility;
  if (environment !== 'production' || platform === 'headless') return false;
  const approval = rollout.taiwan[platform];
  if (!approval || ready[signal] !== true || !approval.signals.includes(signal)) return false;
  if (!Number.isSafeInteger(rollout.revision) || rollout.revision < 1) return false;
  if (savedChoices === null) return approval.choice === 'opt_out';
  return typeof savedChoices === 'string' && readTelemetryChoice(savedChoices, rollout.revision) === 'granted';
}

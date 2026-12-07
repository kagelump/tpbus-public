export type TelemetrySignal = 'analytics' | 'diagnostics';
export type CollectionSignal = TelemetrySignal | 'feedback_link';
export type TelemetryChoice = 'granted' | 'denied';
export type TelemetryChoices = Readonly<{ revision: number; collection?: TelemetryChoice }>;

export const TELEMETRY_DISCLOSURE_REVISION = 2;

/** Undefined covers absent, invalid or out-of-date records; it never represents a grant. */
export function readTelemetryChoice(raw: string | null, revision: number): TelemetryChoice | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (value && !Array.isArray(value) && value.revision === revision) {
      if (value.collection === 'granted' || value.collection === 'denied') return value.collection;
    }
  } catch {
    // Unreadable choices never authorize collection.
  }
  return undefined;
}

import { readTelemetryChoice, TELEMETRY_DISCLOSURE_REVISION as revision, type CollectionSignal, type TelemetryChoice } from './choices';

/** The person's "Share usage and diagnostics" choice (#432, #502): one record for PostHog, Sentry and report linkage. */
export const sharingChoiceKey = 'tpbus.telemetry-choices';

export const collectionSignals: readonly CollectionSignal[] = ['analytics', 'diagnostics', 'feedback_link'];

type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface SharingChoiceDeps {
  storage: ChoiceStorage | null;
  /**
   * Whether this build may send one signal, given the saved choices (undefined: unreadable, null: none saved). Production asks the
   * rollout gate, which also decides whether a missing choice counts as on; a QA build sends only after an explicit grant.
   */
  allows(signal: CollectionSignal, savedChoices: string | null | undefined): boolean;
}

/**
 * The one user-facing switch. Each signal keeps its own internal gate (`allows`), so a vendor can be disabled without touching
 * the others. Listeners run synchronously on every change, so turning sharing off stops collection before `set` returns.
 */
export function createSharingChoice({ storage, allows }: SharingChoiceDeps) {
  let saved: string | null | undefined;
  try {
    saved = storage ? storage.getItem(sharingChoiceKey) : undefined;
  } catch {
    saved = undefined;
  }
  const listeners = new Set<() => void>();
  const granted = JSON.stringify({ revision, collection: 'granted' });
  return {
    /** The explicit choice, if one was saved for the current disclosure. */
    get choice(): TelemetryChoice | undefined {
      return saved ? readTelemetryChoice(saved, revision) : undefined;
    },
    allows(signal: CollectionSignal): boolean {
      return allows(signal, saved);
    },
    /** Signals that turning the switch on would enable in this build. The switch is shown only when there is one. */
    get offered(): CollectionSignal[] {
      return collectionSignals.filter(signal => allows(signal, granted));
    },
    /** What the switch shows: on when any signal is currently allowed, including an approved default. */
    get on(): boolean {
      return collectionSignals.some(signal => allows(signal, saved));
    },
    set(on: boolean) {
      saved = JSON.stringify({ revision, collection: on ? 'granted' : 'denied' });
      try {
        storage?.setItem(sharingChoiceKey, saved);
      } catch {
        // Kept for this run only. Without storage the next launch has no saved choice and falls back to the default.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export type SharingChoice = ReturnType<typeof createSharingChoice>;

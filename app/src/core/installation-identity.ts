declare const uuidBrand: unique symbol;
export type InstallationId = string & { readonly [uuidBrand]: true };

export function parseInstallationId(value: unknown): InstallationId | undefined {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
    ? (value as InstallationId)
    : undefined;
}

export interface InstallationIdentity {
  /** Load once even when telemetry is off. No fallback when the persistent store is unavailable. */
  initialize(): Promise<InstallationId | undefined>;
  current(): InstallationId | undefined;
  reset(): Promise<InstallationId | undefined>;
  onReset(listener: () => void): () => void;
}

interface IdentityStore {
  loadOrCreate(): Promise<unknown>;
  rotate(): Promise<unknown>;
}

export function createInstallationIdentity(store: IdentityStore): InstallationIdentity {
  let current: InstallationId | undefined;
  let operation: Promise<InstallationId | undefined> | undefined;
  let resetting = false;
  let generation = 0;
  const listeners = new Set<() => void>();

  function run(write: () => Promise<unknown>, owner: number) {
    return Promise.resolve()
      .then(write)
      .then(parseInstallationId, () => undefined)
      .then(id => {
        if (owner !== generation) return undefined;
        current = id;
        return id;
      });
  }

  return {
    initialize() {
      return (operation ??= run(() => store.loadOrCreate(), generation));
    },
    current: () => current,
    reset() {
      if (resetting) return operation!;
      resetting = true;
      current = undefined;
      const owner = ++generation;
      // Serialize a write with any first-load already at the bridge. Clear eligibility before notifying sinks.
      operation = Promise.resolve(operation)
        .then(() => run(() => store.rotate(), owner))
        .finally(() => (resetting = false));
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // A failed sink cleanup must not cancel the persistent rotation or other listeners.
        }
      }
      return operation;
    },
    onReset(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

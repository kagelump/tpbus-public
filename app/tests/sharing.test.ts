import { describe, expect, it, vi } from 'vitest';
import { allowsProductionTelemetry } from '../src/measurement/rollout-policy';
import { createSharingChoice, sharingChoiceKey } from '../src/measurement/sharing';

const optOut = {
  revision: 2,
  taiwan: { android: { choice: 'opt_out', signals: ['analytics', 'diagnostics'] }, ios: { choice: 'opt_in', signals: ['analytics'] } },
} as const;

function harness(platform: 'ios' | 'android', initial?: string, storage = new Map<string, string>()) {
  if (initial) storage.set(sharingChoiceKey, initial);
  const sharing = createSharingChoice({
    storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) },
    allows: (signal, savedChoices) =>
      allowsProductionTelemetry(signal, { environment: 'production', platform, ready: { [signal]: true }, savedChoices }, optOut),
  });
  return { sharing, storage };
}

describe('the shared sharing switch', () => {
  it('shows on by default only where the rollout approves an opt-out default, and an explicit off sticks', () => {
    const android = harness('android');
    expect(android.sharing.choice).toBeUndefined();
    expect(android.sharing.on).toBe(true);
    expect(android.sharing.allows('analytics')).toBe(true);
    expect(android.sharing.allows('feedback_link')).toBe(false);
    android.sharing.set(false);
    expect(android.sharing.allows('analytics')).toBe(false);
    expect(harness('android', undefined, android.storage).sharing.on).toBe(false);

    const ios = harness('ios');
    expect(ios.sharing.on).toBe(false);
    expect(ios.sharing.offered).toEqual(['analytics']);
    ios.sharing.set(true);
    expect(ios.sharing.allows('analytics')).toBe(true);
    expect(ios.sharing.allows('diagnostics')).toBe(false);
  });

  it('tells every listener synchronously, before set returns', () => {
    const { sharing } = harness('android');
    const seen: boolean[] = [];
    const listener = vi.fn(() => seen.push(sharing.allows('diagnostics')));
    const unsubscribe = sharing.subscribe(listener);
    sharing.set(false);
    expect(seen).toEqual([false]);
    unsubscribe();
    sharing.set(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('treats unreadable storage as unknown, which never grants', () => {
    const sharing = createSharingChoice({
      storage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
      allows: (signal, savedChoices) =>
        allowsProductionTelemetry(
          signal,
          { environment: 'production', platform: 'android', ready: { [signal]: true }, savedChoices },
          optOut,
        ),
    });
    expect(sharing.on).toBe(false);
    sharing.set(true);
    expect(sharing.allows('analytics')).toBe(true);
  });
});

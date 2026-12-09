import { describe, expect, it, vi } from 'vitest';
import { allowsProductionTelemetry } from '../src/measurement/rollout-policy';
import { createSharingChoice, sharingChoiceKey } from '../src/measurement/sharing';

// A build set up for PostHog and crash reporting, without report linkage.
const ready = { analytics: true, diagnostics: true };

function harness(platform: 'ios' | 'android', initial?: string, storage = new Map<string, string>()) {
  if (initial) storage.set(sharingChoiceKey, initial);
  const sharing = createSharingChoice({
    storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) },
    allows: (signal, savedChoices) => allowsProductionTelemetry(signal, { environment: 'production', platform, ready, savedChoices }),
  });
  return { sharing, storage };
}

describe('the shared sharing switch', () => {
  it('shows on by default for what the build is set up for, and an explicit off sticks', () => {
    for (const platform of ['android', 'ios'] as const) {
      const { sharing, storage } = harness(platform);
      expect(sharing.choice).toBeUndefined();
      expect(sharing.on).toBe(true);
      expect(sharing.offered).toEqual(['analytics', 'diagnostics']);
      expect(sharing.allows('analytics')).toBe(true);
      expect(sharing.allows('feedback_link')).toBe(false);
      sharing.set(false);
      expect(sharing.allows('analytics')).toBe(false);
      const relaunched = harness(platform, undefined, storage).sharing;
      expect(relaunched.on).toBe(false);
      relaunched.set(true);
      expect(relaunched.allows('diagnostics')).toBe(true);
    }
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
        allowsProductionTelemetry(signal, { environment: 'production', platform: 'android', ready, savedChoices }),
    });
    expect(sharing.on).toBe(false);
    sharing.set(true);
    expect(sharing.allows('analytics')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { FRESHNESS } from '../src/core/freshness';
import { FIX_MAX_AGE_MS, LAST_FIX_MAX_AGE_MS } from '../src/core/fix-policy';
import { DEVICE_FIX_MAX_AGE_MS, ESTIMATED_JOURNEY_MAX_AGE_MS } from '../src/core/journey-position';
import { RIDE_STALE_S } from '../src/core/ride-banner';
import { USER_FIX_MAX_AGE_MS } from '../src/core/user-fix';
import { FIX_STALE_MS } from '../src/features/location/model';

// Every purpose's limit, as literal numbers: a change here is a reviewed change to core/freshness.ts, with replay evidence (D2).
describe('FRESHNESS', () => {
  it('pins each purpose to its value', () => {
    expect(FRESHNESS).toEqual({
      rideBannerQuietMs: 60_000,
      youDotStaleMs: 60_000,
      deviceDotMs: 600_000,
      estimatedJourneyMs: 90_000,
      originFixMs: 600_000,
      savedFixMs: 7_200_000,
      anyFixMs: 21_600_000,
      busNearbyMs: 45_000,
      planEtaMs: 180_000,
      estimate: {
        display: { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 },
        alert: { reminderMs: 15_000, busMs: 15_000, busCorroboratedMs: 15_000, deviceMs: 15_000 },
        camera: { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 },
      },
    });
  });

  it('is what the modules that use each limit read', () => {
    expect(RIDE_STALE_S).toBe(60);
    expect(FIX_STALE_MS).toBe(60_000);
    expect(DEVICE_FIX_MAX_AGE_MS).toBe(600_000);
    expect(ESTIMATED_JOURNEY_MAX_AGE_MS).toBe(90_000);
    expect(USER_FIX_MAX_AGE_MS).toBe(600_000);
    expect(LAST_FIX_MAX_AGE_MS).toBe(7_200_000);
    expect(FIX_MAX_AGE_MS).toBe(21_600_000);
  });
});

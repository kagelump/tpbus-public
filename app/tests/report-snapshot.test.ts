import { expect, it } from 'vitest';
import { reportScreen, reportSnapshot } from '../src/core/report-snapshot';
const now = 1_800_000_000_000;
const release = { platform: 'ios', bundle_version: '3.2.1' } as const;
it('records source ETA separately and never represents an unconfirmed or stale number as displayed', () => {
  const eta = { status: 'eta', etaSeconds: 500, sourceUpdatedAt: now - 30_000 } as const;
  expect(reportSnapshot({ ...release, lat: 25 } as typeof release, eta, null, now)).toEqual({
    ...release,
    freshness: 'fresh',
    displayed_eta_seconds: 470,
    upstream_eta_seconds: 500,
  });
  expect(reportSnapshot(release, { ...eta, sourceUpdatedAt: now - 400_000 }, now, now)).toEqual({
    ...release,
    freshness: 'stale',
    upstream_eta_seconds: 500,
  });
  expect(reportSnapshot(release, { ...eta, predictionExpiresAt: now - 1 }, null, now)).toEqual({
    ...release,
    freshness: 'fresh',
    upstream_eta_seconds: 500,
  });
});

it('a report from the ⋯ menu describes the screen it was opened over; a link in a sheet describes that sheet', () => {
  expect(reportScreen('settings', 'route')).toBe('route');
  expect(reportScreen('settings', 'stop')).toBe('stop');
  expect(reportScreen('settings', 'map')).toBeNull();
  expect(reportScreen('settings', 'search')).toBeNull();
  for (const mounted of ['map', 'search', 'stop', 'route'] as const) {
    expect(reportScreen('route', mounted)).toBe('route');
    expect(reportScreen('stop', mounted)).toBe('stop');
  }
});

import { describe, expect, it } from 'vitest';
import { computeLocationPresentation, DEVICE_FIX_MAX_AGE_MS, ESTIMATED_JOURNEY_MAX_AGE_MS } from '../src/core/journey-position';

const NOW = 1_800_000_000_000;
const DEVICE_FIX = {
  coordinate: [121.5171, 25.0478] as const,
  accuracyMetres: 18,
  headingDeg: 45,
  takenAtMs: NOW - 3_000,
};
const ESTIMATED = {
  coordinate: [121.5202, 25.0485] as const,
  accuracyMetres: 35,
  takenAtMs: NOW - 5_000,
  source: 'matchedRoute' as const,
};

describe('JourneyPosition / LocationPresentation policy (§5)', () => {
  it('shows device GPS dot and heading cone while browsing, walking, or waiting', () => {
    const p = computeLocationPresentation({ mode: 'browsing', deviceFix: DEVICE_FIX, trackedBusAvailable: false, nowMs: NOW });
    expect(p).toEqual({
      source: 'device',
      visibility: 'visible',
      coordinate: DEVICE_FIX.coordinate,
      accuracyMetres: 18,
      headingConeDeg: 45,
      showHeading: true,
    });
  });

  it('keeps device GPS dot visible while remotely following a bus (following != boarding)', () => {
    const p = computeLocationPresentation({ mode: 'remoteFollow', deviceFix: DEVICE_FIX, trackedBusAvailable: true, nowMs: NOW });
    expect(p.source).toBe('device');
    expect(p.visibility).toBe('visible');
    expect(p.showHeading).toBe(true);
  });

  it('hides redundant device GPS dot when confidently riding an available tracked bus', () => {
    const p = computeLocationPresentation({
      mode: 'ridingConfident',
      deviceFix: DEVICE_FIX,
      trackedBusAvailable: true,
      estimatedJourney: ESTIMATED,
      nowMs: NOW,
    });
    expect(p).toEqual({ source: 'device', visibility: 'hidden' });
  });

  it('shows valid estimatedJourney position when tracked bus is unavailable during Active Journey', () => {
    const p = computeLocationPresentation({
      mode: 'ridingConfident',
      deviceFix: DEVICE_FIX,
      trackedBusAvailable: false,
      estimatedJourney: ESTIMATED,
      nowMs: NOW,
    });
    expect(p).toEqual({
      source: 'estimatedJourney',
      visibility: 'visible',
      coordinate: ESTIMATED.coordinate,
      accuracyMetres: 35,
      showHeading: false,
    });
  });

  it('falls back to raw device GPS when tracked bus and estimatedJourney are both unavailable/stale', () => {
    const staleEstimated = { ...ESTIMATED, takenAtMs: NOW - ESTIMATED_JOURNEY_MAX_AGE_MS - 1_000 };
    const p = computeLocationPresentation({
      mode: 'ridingConfident',
      deviceFix: DEVICE_FIX,
      trackedBusAvailable: false,
      estimatedJourney: staleEstimated,
      nowMs: NOW,
    });
    expect(p.source).toBe('device');
    expect(p.visibility).toBe('visible');
    expect(p.coordinate).toEqual(DEVICE_FIX.coordinate);
  });

  it('never fabricates a fix when device fix is absent or stale', () => {
    const staleDevice = { ...DEVICE_FIX, takenAtMs: NOW - DEVICE_FIX_MAX_AGE_MS - 1_000 };
    const p = computeLocationPresentation({ mode: 'browsing', deviceFix: staleDevice, trackedBusAvailable: false, nowMs: NOW });
    expect(p).toEqual({ source: 'device', visibility: 'hidden' });
  });

  it('restores standard device GPS dot upon disembarking', () => {
    const p = computeLocationPresentation({ mode: 'disembarked', deviceFix: DEVICE_FIX, trackedBusAvailable: true, nowMs: NOW });
    expect(p.source).toBe('device');
    expect(p.visibility).toBe('visible');
  });
});

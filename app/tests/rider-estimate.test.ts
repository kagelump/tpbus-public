import { describe, expect, it } from 'vitest';
import { FRESHNESS } from '../src/core/freshness';
import { computeLocationPresentation } from '../src/core/journey-position';
import type { RideStatus } from '../src/core/ride-reminder';
import { estimateRider, reminderEvidence, riderLocation, type Evidence } from '../src/core/rider-estimate';

const NOW = 1_800_000_000_000;
const HERE: [number, number] = [121.5171, 25.0478];
const NEAR: [number, number] = [121.5173, 25.0479]; // about 23 m from HERE
const FAR: [number, number] = [121.5201, 25.0478]; // about 300 m from HERE

const match = (o: Partial<Evidence> = {}): Evidence => ({
  id: 'reminder',
  kind: 'reminderMatch',
  confidence: 'high',
  nextOccurrence: 7,
  observedAt: NOW - 5_000,
  ...o,
});
const bus = (o: Partial<Evidence> = {}): Evidence => ({
  id: 'bus',
  kind: 'busPrediction',
  progressM: 1200,
  coordinate: HERE,
  accuracyM: 25,
  nextOccurrence: 4,
  observedAt: NOW - 10_000,
  ...o,
});
const device = (o: Partial<Evidence> = {}): Evidence => ({
  id: 'fix',
  kind: 'deviceFix',
  coordinate: NEAR,
  accuracyM: 10,
  observedAt: NOW - 2_000,
  ...o,
});

describe('estimateRider', () => {
  it("takes the matcher's fresh, high-confidence position (the reminder's 15 s rule)", () => {
    const e = estimateRider({ evidence: [match()], boarding: 'unknown', purpose: 'display', now: NOW });
    expect(e).toEqual({ progressM: null, nextOccurrence: 7, confidence: 'high', provenance: ['reminderMatch'], at: NOW - 5_000 });
    const at = (observedAt: number) =>
      estimateRider({ evidence: [match({ observedAt })], boarding: 'unknown', purpose: 'display', now: NOW });
    expect(at(NOW - 15_000).confidence).toBe('high');
    expect(at(NOW - 15_001).confidence).toBe('none');
    expect(at(NOW + 1_000).confidence).toBe('high');
    expect(at(NOW + 1_001).confidence).toBe('none');
    expect(
      estimateRider({ evidence: [match({ confidence: 'medium' })], boarding: 'unknown', purpose: 'display', now: NOW }).confidence,
    ).toBe('none');
  });

  it('never puts a rider with no reason to be aboard on a passing bus (D1)', () => {
    const e = estimateRider({ evidence: [bus(), device()], boarding: 'unknown', purpose: 'display', now: NOW });
    expect(e).toEqual({ progressM: null, nextOccurrence: null, confidence: 'none', provenance: [], at: NOW });
  });

  it('counts a fresh bus alone for a rider on board: medium when assumed, high when confirmed', () => {
    expect(estimateRider({ evidence: [bus()], boarding: 'assumed', purpose: 'display', now: NOW })).toEqual({
      progressM: 1200,
      nextOccurrence: 4,
      confidence: 'medium',
      provenance: ['busPrediction'],
      at: NOW - 10_000,
      coordinate: HERE,
      accuracyM: 25,
    });
    expect(estimateRider({ evidence: [bus()], boarding: 'confirmed', purpose: 'display', now: NOW }).confidence).toBe('high');
  });

  it('raises a bus to high when an independent source agrees, never one derived from it', () => {
    const agreed = estimateRider({ evidence: [bus(), device()], boarding: 'assumed', purpose: 'display', now: NOW });
    expect(agreed.confidence).toBe('high');
    expect(agreed.provenance).toEqual(['busPrediction', 'deviceFix']);
    const elsewhere = estimateRider({ evidence: [bus(), device({ coordinate: FAR })], boarding: 'assumed', purpose: 'display', now: NOW });
    expect(elsewhere.confidence).toBe('medium');
    const derived = estimateRider({
      evidence: [bus({ derivedFrom: ['fix'] }), device()],
      boarding: 'assumed',
      purpose: 'display',
      now: NOW,
    });
    expect(derived.confidence).toBe('medium');
    const coarse = estimateRider({ evidence: [bus(), device({ accuracyM: 36 })], boarding: 'assumed', purpose: 'display', now: NOW });
    expect(coarse.confidence).toBe('medium');
    const oldFix = estimateRider({
      evidence: [bus(), device({ observedAt: NOW - 15_001 })],
      boarding: 'assumed',
      purpose: 'display',
      now: NOW,
    });
    expect(oldFix.confidence).toBe('medium');
    // The matcher, below high confidence (but not low), agrees by route progress.
    expect(
      estimateRider({ evidence: [bus(), match({ confidence: 'low', progressM: 1230 })], boarding: 'assumed', purpose: 'display', now: NOW })
        .confidence,
    ).toBe('medium');
    const matcher = match({ confidence: 'medium', progressM: 1230 });
    expect(estimateRider({ evidence: [bus(), matcher], boarding: 'assumed', purpose: 'display', now: NOW }).provenance).toEqual([
      'busPrediction',
      'reminderMatch',
    ]);
  });

  it('keeps an older bus only when corroborated, up to the corroborated limit, and never invents one', () => {
    const old = bus({ observedAt: NOW - 70_000 });
    // Today's table gives no extension: past the display limit a bus counts for nothing, corroborated or not.
    expect(estimateRider({ evidence: [old, device()], boarding: 'assumed', purpose: 'display', now: NOW }).confidence).toBe('none');
    const longer = {
      ...FRESHNESS,
      estimate: { ...FRESHNESS.estimate, display: { ...FRESHNESS.estimate.display, busCorroboratedMs: 90_000 } },
    };
    const with_ = estimateRider({ evidence: [old, device()], boarding: 'assumed', purpose: 'display', now: NOW, freshness: longer });
    expect(with_.confidence).toBe('medium');
    expect(with_.progressM).toBe(1200);
    expect(estimateRider({ evidence: [old], boarding: 'assumed', purpose: 'display', now: NOW, freshness: longer }).confidence).toBe(
      'none',
    );
    expect(estimateRider({ evidence: [device()], boarding: 'confirmed', purpose: 'display', now: NOW }).confidence).toBe('none');
  });

  it('asks the alert purpose for high confidence on fresher evidence', () => {
    expect(estimateRider({ evidence: [bus()], boarding: 'assumed', purpose: 'alert', now: NOW }).confidence).toBe('none');
    expect(estimateRider({ evidence: [bus()], boarding: 'confirmed', purpose: 'alert', now: NOW }).confidence).toBe('high');
    const twenty = bus({ observedAt: NOW - 20_000 });
    expect(estimateRider({ evidence: [twenty], boarding: 'confirmed', purpose: 'display', now: NOW }).confidence).toBe('high');
    expect(estimateRider({ evidence: [twenty], boarding: 'confirmed', purpose: 'alert', now: NOW }).confidence).toBe('none');
  });
});

describe('reminderEvidence', () => {
  const status = (o: Partial<RideStatus>): RideStatus =>
    ({ sessionId: 's1', state: 'tracking', confidence: 'high', lastFixAtMs: NOW - 1_000, nextOccurrence: 3, ...o }) as RideStatus;

  it('is the matched position while the reminder tracks, and nothing otherwise', () => {
    expect(reminderEvidence(status({}))).toEqual({
      id: 'reminder:s1',
      kind: 'reminderMatch',
      confidence: 'high',
      observedAt: NOW - 1_000,
      nextOccurrence: 3,
    });
    expect(reminderEvidence(status({ state: 'approaching' }))?.kind).toBe('reminderMatch');
    expect(reminderEvidence(status({ state: 'acquiring' }))).toBeNull();
    expect(reminderEvidence(status({ lastFixAtMs: undefined }))).toBeNull();
  });
});

describe('riderLocation', () => {
  it('gives the renderer ridingConfident and the estimated position only at high confidence', () => {
    const high = estimateRider({ evidence: [bus(), device()], boarding: 'assumed', purpose: 'display', now: NOW });
    const loc = riderLocation(high, 'remoteFollow');
    expect(loc).toEqual({
      mode: 'ridingConfident',
      estimatedJourney: { coordinate: HERE, accuracyMetres: 25, takenAtMs: NOW - 10_000, source: 'busFallback' },
    });
    expect(computeLocationPresentation({ ...loc, deviceFix: null, trackedBusAvailable: false, nowMs: NOW })).toMatchObject({
      source: 'estimatedJourney',
      visibility: 'visible',
      coordinate: HERE,
    });
    const matched = estimateRider({
      evidence: [match({ coordinate: NEAR, accuracyM: 15 })],
      boarding: 'unknown',
      purpose: 'display',
      now: NOW,
    });
    expect(riderLocation(matched, 'browsing').estimatedJourney?.source).toBe('matchedRoute');
    // The matcher's status carries no coordinate: riding, but no position to draw.
    expect(riderLocation(estimateRider({ evidence: [match()], boarding: 'unknown', purpose: 'display', now: NOW }), 'browsing')).toEqual({
      mode: 'ridingConfident',
      estimatedJourney: null,
    });
    const medium = estimateRider({ evidence: [bus()], boarding: 'assumed', purpose: 'display', now: NOW });
    expect(riderLocation(medium, 'remoteFollow')).toEqual({ mode: 'remoteFollow', estimatedJourney: null });
    expect(riderLocation(estimateRider({ evidence: [], boarding: 'unknown', purpose: 'display', now: NOW }), 'browsing')).toEqual({
      mode: 'browsing',
      estimatedJourney: null,
    });
  });
});

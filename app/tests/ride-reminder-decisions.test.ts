// The shared decisions fixture (tests/fixtures/ride-reminder/decisions.json) against the simulator's policy. The same file is read by
// tests/native/RideReminderPolicyTests.swift and android RideReminderDecisionsTest.kt, so the three cannot drift apart.
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/ride-reminder/decisions.json';
import { journeyView } from '../src/core/journey';
import * as policy from '../src/sim/ride-reminder-policy';
import type { PackedMatch } from '../src/sim/ride-reminder-policy';

const r = (a: number[]) => a as unknown as PackedMatch;

describe('ride reminder decisions (shared with iOS and Android)', () => {
  it.each(fixture.outcome)('outcome: $name', c => expect(policy.outcome(r(c.result))).toEqual(c.expect));
  it.each(fixture.alert)('alert: $name', c => {
    const o = policy.outcome(r(c.result));
    expect('alert' in o ? o.alert : null).toBe(c.expect);
  });
  it.each(fixture.setAside)('set aside: $name', c => expect(policy.setAside(r(c.result))).toBe(c.expect));
  it.each(fixture.decisive)('decisive: $name', c => expect(policy.decisive(c.results.map(r))).toBe(c.expect));
  it.each(fixture.keepsAlert)('keeps an alert: $name', c => expect(policy.keepsAlert(r(c.result))).toBe(c.expect));
  it.each(fixture.served)('served stops, as the journey bar shows them: $name', c => {
    const names = Array.from({ length: c.destination + 1 }, (_, i) => (c.passBy[i] ? '國道3號42Km(虛擬站不停靠)' : `S${i}`));
    const view = journeyView(
      {
        sessionId: 's',
        destinationRevision: 0,
        routeId: 'r',
        direction: 0,
        routeName: 'r',
        destinationOccurrence: c.destination,
        destinationName: `S${c.destination}`,
        expiresAtMs: 1e9,
        state: 'tracking',
        confidence: 'high',
        lastFixAtMs: 1000,
        lastPassedOccurrence: c.lastPassed ?? undefined,
        nextOccurrence: c.next,
        remainingStops: c.remaining,
        notificationSubmission: 'none',
      },
      {
        version: 1,
        routeId: 'r',
        direction: 0,
        routeName: 'r',
        directionName: 'd',
        coordinates: [],
        stops: names.map((name, occurrence) => ({ occurrence, stopId: `${occurrence}`, name })),
      },
      1000,
      'en',
    )!;
    expect(view.line.ahead + view.line.hidden).toBe(c.expect.remaining);
    expect(view.nextStop).toBe(c.expect.next === c.destination ? undefined : `S${c.expect.next}`);
  });
  it.each(fixture.stopConflicts)('stop: $name', c => expect(policy.stopConflicts(c.current, c.sessionId)).toBe(c.expect));
  it.each(fixture.startConflicts)('start: $name', c =>
    expect(policy.startConflicts(c.current, c.replaceSessionId, c.sessionId)).toBe(c.expect),
  );
  it.each(fixture.expired)('expired: $name', c => expect(policy.expired(c.state, c.expiresAtMs, c.now)).toBe(c.expect));

  it("packs the TypeScript matcher's answers as the C matcher returns them", () => {
    expect(policy.packMatch({ state: 'acquiring' })).toEqual([0, 0, 0, -1, -1, -1, 0, -1, -1]);
    expect(policy.packMatch({ state: 'uncertain', reason: 'off-route' })).toEqual([1, 3, 0, -1, -1, -1, 0, -1, -1]);
    expect(
      policy.packMatch({
        state: 'approaching',
        confidence: 'high',
        progressM: 900,
        lastPassedOccurrence: 6,
        nextOccurrence: 7,
        remainingStops: 1,
        remainingDistanceM: 150,
        alert: 'next-stop',
      }),
    ).toEqual([3, 0, 1, 6, 7, 1, 1, 150, -1]);
    expect(
      policy.packMatch({ state: 'tracking', confidence: 'medium', progressM: 10, remainingStops: 5, remainingDistanceM: 1200 }),
    ).toEqual([2, 0, 0, -1, -1, 5, 0, 1200, -1]);
  });
});

// core/journey-controller: the Active Journey's reducer (refactor step 5.3). The reminder's lifecycle as journey stages, the bell's start
// flow (preflight, start, the problem under a stop), the candidates and the commitment (D9), and the estimate's staleness.
import { describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';
import { encodePattern } from '../src/core/geometry/roadshapes';
import {
  CARRIED_CARD_MS,
  FINAL_CARD_MS,
  idleJourney,
  journeyDeadline,
  LEFT_CARD_MS,
  reduceJourney,
  stopKey,
  type CandidateWatch,
  type JourneyEvent,
  type JourneyState,
  type StopPlan,
} from '../src/core/journey-controller';
import { planReminder } from '../src/core/plan-reminder';
import type { RideRouteSnapshot, RideStatus } from '../src/core/ride-reminder';
import { buildRouteDetail } from '../src/core/route-detail';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

// A small route with a validated road: A → B → C → D, 150 m apart, one service (as tests/plan-reminder.test.ts).
const frame = new Frame(25, 121);
const routeId = 'tpe:R';
const stops = ['tpe:A', 'tpe:B', 'tpe:C', 'tpe:D'];
const coordinates: [number, number][] = stops.map((_, i) => [frame.lon(150 * i), 25]);
function index(): StaticIndex {
  const sequence: RouteVisit[] = stops.map((locationId, i) => ({
    routeId,
    direction: 0,
    stopId: locationId,
    locationId,
    name: 'ABCD'[i]!,
    seq: 10 * (i + 1),
  }));
  const location = (id: string, [lon, lat]: [number, number]): StopLocation => ({ id, name: id, lat, lon, bearing: '', address: '' });
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(stops.map((id, i) => [id, location(id, coordinates[i]!)])),
    routes: { [routeId]: { id: routeId, name: 'Red', departure: 'A', destination: 'D', operator: '' } },
    sequences: { [`${routeId}:0`]: sequence },
    visitsByLocation: {},
    stats: { visits: 4, droppedVisits: 0, syntheticLocations: 0 },
  };
}
const patterns = { [`${routeId}:0`]: encodePattern(coordinates, [0, 1, 2, 3], stops, [3, 3]) };
const detail = buildRouteDetail(index(), routeId, 'en')!;
const caps = { stopSequence: true, proximity: true };
const view = { routeId, direction: 0 as const, lang: 'en' };
const T = Date.UTC(2026, 0, 5, 1, 0, 0);

function stopPlan(occurrence: number, evidence: Parameters<typeof planReminder>[3] = { patterns }, c = caps): StopPlan {
  const plan = planReminder(detail, 0, occurrence, evidence, c, 'en');
  return { key: stopKey(view, occurrence), occurrence, detail, direction: 0, context: null, result: plan.result, verdict: plan.verdict };
}
const snapshot = (() => {
  const result = stopPlan(2).result;
  if (!('snapshot' in result)) throw new Error('expected a snapshot');
  return result.snapshot;
})();

function status(extra: Partial<RideStatus> = {}): RideStatus {
  return {
    sessionId: 's1',
    destinationRevision: 0,
    routeId,
    direction: 0,
    routeName: 'Red',
    destinationOccurrence: 2,
    destinationName: 'C',
    expiresAtMs: T + 3 * 3600_000,
    state: 'acquiring',
    confidence: 'low',
    notificationSubmission: 'none',
    ...extra,
  };
}

/** Run events in order at `now`, collecting the effects. */
function run(s: JourneyState, events: JourneyEvent[], now = T) {
  const effects = [];
  for (const e of events) {
    const r = reduceJourney(s, e, now);
    s = r.state;
    effects.push(...r.effects);
  }
  return { state: s, effects };
}

const reminder = (st: Partial<RideStatus> = {}, snap: RideRouteSnapshot | undefined = snapshot): JourneyEvent => ({
  type: 'reminder',
  status: status(st),
  snapshot: snap,
});

describe('the reminder as the journey', () => {
  it('follows the native states through the stages, one committed candidate, and the end', () => {
    let s = idleJourney(T);
    expect(s.stage).toBe('idle');
    const started = run(s, [reminder()]);
    s = started.state;
    expect(s.stage).toBe('planned');
    expect(s.boarding).toBe('assumed');
    expect(s.trip).toMatchObject({ routeId, direction: 0, destination: 2 });
    expect(s.candidates).toEqual([
      {
        key: { routeId, direction: 0, boarding: null, alighting: 2 },
        rank: 0,
        catchability: 'unknown',
        nextVehicles: [],
        retired: 'committed',
      },
    ]);
    expect(started.effects).toEqual([{ type: 'demand', candidates: [{ routeId, direction: 0, boarding: null, alighting: 2 }] }]);

    s = run(s, [reminder({ state: 'tracking', confidence: 'high', lastFixAtMs: T, nextOccurrence: 1 })]).state;
    expect(s.stage).toBe('onboard');
    expect(s.boarding).toBe('confirmed');
    expect(s.position).toMatchObject({ confidence: 'high', nextOccurrence: 1, provenance: ['reminderMatch'], at: T });
    s = run(s, [reminder({ state: 'approaching', confidence: 'high', lastFixAtMs: T })]).state;
    expect(s.stage).toBe('approaching');
    s = run(s, [reminder({ state: 'alerted', confidence: 'high' })]).state;
    expect(s).toMatchObject({ stage: 'arrived', ended: 'reminderTerminal' });
  });

  it('reads a cancelled session as the rider ending it, and other final states as the reminder ending', () => {
    expect(run(idleJourney(T), [reminder({ state: 'cancelled' })]).state).toMatchObject({ stage: 'ended', ended: 'user' });
    for (const state of ['missed', 'failed', 'expired'] as const)
      expect(run(idleJourney(T), [reminder({ state })]).state).toMatchObject({ stage: 'ended', ended: 'reminderTerminal' });
  });

  it('has no journey without a session', () => {
    const s = run(idleJourney(T), [reminder(), { type: 'reminder', status: null }]).state;
    expect(s).toMatchObject({ stage: 'idle', trip: null, reminder: null, candidates: [] });
  });

  it('drops the estimate once the matcher’s fix is older than the display limit (the tick)', () => {
    const s = run(idleJourney(T), [reminder({ state: 'tracking', confidence: 'high', lastFixAtMs: T })]).state;
    const f = { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 };
    const deadline = journeyDeadline(s, T, f)!;
    expect(deadline).toBe(T + 15_001);
    expect(reduceJourney(s, { type: 'tick' }, deadline - 2).state.position.confidence).toBe('high');
    const stale = reduceJourney(s, { type: 'tick' }, deadline).state;
    expect(stale.position.confidence).toBe('none');
    expect(journeyDeadline(stale, deadline, f)).toBeNull();
  });

  it('closes a final state the rider dismissed, and a re-read of it does not bring the journey back', () => {
    let s = run(idleJourney(T), [reminder({ state: 'missed' }), { type: 'dismiss' }]).state;
    expect(s).toMatchObject({ stage: 'idle', trip: null, dismissed: 's1' });
    expect(s.reminder?.sessionId).toBe('s1');
    s = run(s, [reminder({ state: 'missed' })]).state;
    expect(s.stage).toBe('idle');
    // A new session is a new journey.
    s = run(s, [reminder({ sessionId: 's2' })]).state;
    expect(s.stage).toBe('planned');
  });

  it('closes the final state of a ride that ended over FINAL_CARD_MS ago, but not a recent or active one', () => {
    const fixAt = T - 10 * 60_000;
    const old = run(idleJourney(T), [reminder({ state: 'missed', lastFixAtMs: fixAt })], fixAt + FINAL_CARD_MS + 1).state;
    expect(old).toMatchObject({ stage: 'idle', dismissed: 's1' });
    const recent = run(idleJourney(T), [reminder({ state: 'missed', lastFixAtMs: fixAt })], fixAt + FINAL_CARD_MS - 1).state;
    expect(recent.stage).toBe('ended');
    expect(recent.dismissed).toBeUndefined();
    // No fix: the session's expiry bounds its end.
    const noFix = run(idleJourney(T), [reminder({ state: 'failed' })], T + 3 * 3600_000 + FINAL_CARD_MS + 1).state;
    expect(noFix.dismissed).toBe('s1');
    // An active session is never closed for the rider, however old its last fix.
    const active = run(idleJourney(T), [reminder({ lastFixAtMs: T - 5 * FINAL_CARD_MS })]).state;
    expect(active.dismissed).toBeUndefined();
    // Seen running in this run, then ended: its final card shows, however old its last fix.
    const ended = run(active, [reminder({ state: 'missed', lastFixAtMs: T - 5 * FINAL_CARD_MS })]).state;
    expect(ended.stage).toBe('ended');
    expect(ended.dismissed).toBeUndefined();
    // A refused start does not bring back a stale card the rider had closed.
    const refused = run(
      old,
      [{ type: 'started', key: 'k', occurrence: 0, plan: {} as StopPlan, reason: 'start-failed' }],
      fixAt + FINAL_CARD_MS + 1,
    ).state;
    expect(refused.dismissed).toBe('s1');
  });

  it('repaints a ride with no stop count once its fix is too old to say the alert is on', () => {
    const f = { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 };
    const s = run(idleJourney(T), [reminder({ state: 'uncertain', reason: 'off-route', mode: 'stop-sequence', lastFixAtMs: T })]).state;
    expect(journeyDeadline(s, T, f)).toBe(T + 15_001);
    expect(journeyDeadline(s, T + 15_001, f)).toBeNull();
    const gps = run(idleJourney(T), [reminder({ state: 'tracking', mode: 'proximity', confidence: 'low', lastFixAtMs: T })]).state;
    expect(journeyDeadline(gps, T, f)).toBe(T + 15_001);
  });

  it('closes "Get off next" and "Destination passed" FINAL_CARD_MS after the ride ended, but not "Tracking stopped"', () => {
    const f = { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 };
    const tick = (s: JourneyState, now: number) => reduceJourney(s, { type: 'tick' }, now).state;
    const riding = run(idleJourney(T), [reminder({ state: 'tracking' })]).state;
    for (const state of ['alerted', 'missed'] as const) {
      // The end time from native, else when this run first saw it ended; a later re-read does not move it.
      const told = run(riding, [reminder({ state, endedAtMs: T - 60_000 })]).state;
      expect(journeyDeadline(told, T, f)).toBe(T - 60_000 + FINAL_CARD_MS);
      // The second alert's words stay as long from when it came.
      const past = { ...told, reminder: { ...told.reminder!, status: { ...told.reminder!.status, carriedPastAtMs: T } } };
      expect(journeyDeadline(past, T, f)).toBe(T + FINAL_CARD_MS);
      const seen = run(run(riding, [reminder({ state })]).state, [reminder({ state })], T + 60_000).state;
      expect(journeyDeadline(seen, T + 60_000, f)).toBe(T + FINAL_CARD_MS);
      expect(tick(seen, T + FINAL_CARD_MS - 1).dismissed).toBeUndefined();
      const closed = tick(seen, T + FINAL_CARD_MS);
      expect(closed).toMatchObject({ stage: 'idle', dismissed: 's1' });
      expect(journeyDeadline(closed, T + FINAL_CARD_MS, f)).toBeNull();
    }
    const failed = run(riding, [reminder({ state: 'failed' })]).state;
    expect(journeyDeadline(failed, T, f)).toBeNull();
    expect(tick(failed, T + 9 * FINAL_CARD_MS).dismissed).toBeUndefined();
  });

  it('keeps "Get off next" longer when the alert came far before the stop, and the line of a rider carried past', () => {
    const f = { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 };
    const riding = run(idleJourney(T), [reminder({ state: 'tracking' })]).state;
    const until = (over: Partial<RideStatus>, more: JourneyEvent[] = []) =>
      journeyDeadline(run(riding, [reminder({ state: 'alerted', endedAtMs: T, ...over }), ...more]).state, T, f);
    expect(until({ alertDistanceM: 1500, alertSeconds: 170 })).toBe(T + FINAL_CARD_MS);
    expect(until({ alertDistanceM: 6000 })).toBe(T + 36 * 60_000);
    expect(until({ alertSeconds: 1100, alertDistanceM: 5000 })).toBe(T + 2_200_000);
    expect(until({ alertDistanceM: 15_000 })).toBe(T + 60 * 60_000);
    expect(until({}, [{ type: 'left', riding: true }])).toBe(T + CARRIED_CARD_MS);
  });

  it('does not take a ride that native ended only at this launch for a recent one', () => {
    const day = 24 * 3600_000;
    for (const state of ['failed', 'expired', 'alerted'] as const)
      expect(run(idleJourney(T), [reminder({ state, lastFixAtMs: T - day, endedAtMs: T })]).state.dismissed).toBe('s1');
    // Seen running here and just ended after a long time without a fix: the end time counts.
    const riding = run(idleJourney(T), [reminder({ state: 'tracking', lastFixAtMs: T - day })]).state;
    const alerted = run(riding, [reminder({ state: 'alerted', lastFixAtMs: T - day, endedAtMs: T })]).state;
    expect(reduceJourney(alerted, { type: 'tick' }, T + 1).state.dismissed).toBeUndefined();
  });

  it('says once that the rider left the stop, then closes', () => {
    const riding = run(idleJourney(T), [reminder({ state: 'tracking' })]).state;
    expect(run(riding, [{ type: 'left' }]).state.leftUntil).toBeUndefined(); // never while the alert is still to come
    const left = run(riding, [reminder({ state: 'alerted' }), { type: 'left' }]).state;
    expect(left).toMatchObject({ leftUntil: T + LEFT_CARD_MS, stage: 'arrived' });
    expect(run(left, [{ type: 'left' }], T + 5).state.leftUntil).toBe(T + LEFT_CARD_MS);
    const closed = reduceJourney(left, { type: 'tick' }, T + LEFT_CARD_MS).state;
    expect(closed).toMatchObject({ stage: 'idle', dismissed: 's1' });
    // A refused start does not bring it back; a new ride starts clean.
    const refused = run(closed, [{ type: 'started', key: 'k', occurrence: 0, plan: {} as StopPlan, reason: 'start-failed' }]).state;
    expect(refused.dismissed).toBe('s1');
    expect(run(closed, [reminder({ sessionId: 's2' })]).state.leftUntil).toBeUndefined();
  });

  it('keeps an active journey when its bar is dismissed', () => {
    const s = run(idleJourney(T), [reminder(), { type: 'dismiss' }]).state;
    expect(s).toMatchObject({ stage: 'planned', dismissed: 's1' });
  });
});

describe('the bell', () => {
  const viewed = run(idleJourney(T), [{ type: 'view', view }]).state;

  it('plans a stop, then starts the native session when the plan can start at once', () => {
    const tapped = run(viewed, [{ type: 'bell', occurrence: 2 }]);
    const key = stopKey(view, 2);
    expect(tapped.state.starting).toBe(key);
    expect(tapped.effects).toEqual([{ type: 'plan', key, occurrence: 2, fresh: false }]);
    // A second tap while it starts does nothing.
    expect(run(tapped.state, [{ type: 'bell', occurrence: 3 }]).effects).toEqual([]);
    const plan = stopPlan(2);
    const planned = run(tapped.state, [{ type: 'planned', key, occurrence: 2, plan }]);
    expect(planned.effects).toEqual([{ type: 'reminder.start', key, plan, route: snapshot }]);
    expect(planned.state).toMatchObject({ starting: key, busy: true, problem: null });
    const started = run(planned.state, [{ type: 'started', key, occurrence: 2, plan }]).state;
    expect(started).toMatchObject({ starting: undefined, busy: false, problem: null });
  });

  it('shows a refused start under the stop', () => {
    const key = stopKey(view, 2);
    const plan = stopPlan(2);
    const s = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planned', key, occurrence: 2, plan },
      { type: 'started', key, occurrence: 2, plan, reason: 'permission-location' },
    ]).state;
    expect(s.problem).toEqual({ key, occurrence: 2, plan, reason: 'permission-location' });
  });

  it('drops a plan for a route the rider left, and shows a failed preflight', () => {
    const key = stopKey(view, 2);
    const moved = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'view', view: { ...view, direction: 1 } },
      { type: 'planned', key, occurrence: 2, plan: stopPlan(2) },
    ]);
    expect(moved.effects.map(e => e.type)).toEqual(['plan']);
    expect(moved.state).toMatchObject({ starting: undefined, problem: null });
    const failed = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planFailed', key, occurrence: 2 },
    ]).state;
    expect(failed).toMatchObject({ starting: undefined, problem: { key, occurrence: 2, reason: 'start-failed' } });
  });

  it('asks the rider to confirm a location alert, and starts it on Confirm; Retry checks again', () => {
    const key = stopKey(view, 2);
    const plan = stopPlan(2, {}, { stopSequence: false, proximity: true });
    let s = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planned', key, occurrence: 2, plan },
    ]).state;
    expect(s.problem?.draft?.mode).toBe('proximity');
    expect(s.starting).toBeUndefined();
    const retry = run(s, [{ type: 'bell', occurrence: 2, retry: true }]);
    expect(retry.state.problem?.checking).toBe(true);
    expect(retry.effects).toEqual([{ type: 'plan', key, occurrence: 2, fresh: true }]);
    const confirmed = run(s, [{ type: 'confirm' }]);
    expect(confirmed.effects).toEqual([{ type: 'reminder.start', key, plan, route: s.problem!.draft }]);
    expect(confirmed.state).toMatchObject({ problem: null, starting: key, busy: true });
    s = confirmed.state;
    expect(run(s, [{ type: 'confirm' }]).effects).toEqual([]);
  });

  it('turns an active alert off with its own bell, and moves it with another stop’s', () => {
    const active = run(viewed, [reminder({ state: 'tracking', confidence: 'high' })]).state;
    const off = run(active, [{ type: 'bell', occurrence: 2, related: 2 }]);
    expect(off.effects).toEqual([{ type: 'reminder.stop', sessionId: 's1' }]);
    expect(off.state.busy).toBe(true);
    expect(run(off.state, [{ type: 'operated' }]).state.busy).toBe(false);
    expect(run(active, [{ type: 'bell', occurrence: 3, related: 2 }]).effects).toEqual([{ type: 'reminder.update', index: 3 }]);
    expect(run(active, [{ type: 'end' }]).effects).toEqual([{ type: 'reminder.stop', sessionId: 's1' }]);
    // Nothing to end once it is over.
    const over = run(active, [reminder({ state: 'cancelled' })]).state;
    expect(run(over, [{ type: 'end' }]).effects).toEqual([]);
  });

  it('drops a plan that would start while another operation runs (End, or Confirm under another stop)', () => {
    const key = stopKey(view, 2);
    const active = run(viewed, [reminder({ state: 'tracking', confidence: 'high' })]).state;
    const ending = run(active, [{ type: 'bell', occurrence: 3 }, { type: 'end' }]);
    // occurrence 3 with no `related`: a new start, planned while End runs.
    const s = run(ending.state, [{ type: 'planned', key: stopKey(view, 3), occurrence: 3, plan: stopPlan(3) }]);
    expect(s.effects).toEqual([]);
    expect(s.state).toMatchObject({ starting: undefined, busy: true });
    const plan = stopPlan(2, {}, { stopSequence: false, proximity: true });
    const drafted = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planned', key, occurrence: 2, plan },
      { type: 'bell', occurrence: 3 },
    ]).state;
    // Confirm under stop 2 starts it while stop 3's preflight runs; stop 3's plan then starts nothing.
    const confirmed = run(drafted, [{ type: 'confirm' }]);
    expect(confirmed.effects.map(e => e.type)).toEqual(['reminder.start']);
    expect(run(confirmed.state, [{ type: 'planned', key: stopKey(view, 3), occurrence: 3, plan: stopPlan(3) }]).effects).toEqual([]);
  });

  it('brings back a closed final state on the next start, as one journey state', () => {
    const key = stopKey(view, 2);
    const plan = stopPlan(2);
    const closed = run(viewed, [reminder({ state: 'missed' }), { type: 'dismiss' }]).state;
    expect(closed.stage).toBe('idle');
    const s = run(closed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planned', key, occurrence: 2, plan },
      { type: 'started', key, occurrence: 2, plan, reason: 'permission-notification' },
    ]).state;
    expect(s).toMatchObject({ dismissed: undefined, stage: 'ended', ended: 'reminderTerminal' });
  });

  it('clears the problem when the rider opens another route or changes the language', () => {
    const key = stopKey(view, 2);
    const plan = stopPlan(2, {}, { stopSequence: false, proximity: true });
    const s = run(viewed, [
      { type: 'bell', occurrence: 2 },
      { type: 'planned', key, occurrence: 2, plan },
    ]).state;
    expect(run(s, [{ type: 'view', view }]).state.problem).not.toBeNull();
    expect(run(s, [{ type: 'view', view: { ...view, routeId: 'tpe:Q' } }]).state.problem).toBeNull();
    const zh = run(s, [{ type: 'language', lang: 'zh' }]).state;
    expect(zh.problem).toBeNull();
    expect(zh.view?.lang).toBe('zh');
  });
});

describe('candidates (D9)', () => {
  const watch = (routeId: string, rank: number): CandidateWatch => ({
    key: { routeId, direction: 0, boarding: 0, alighting: 2 },
    rank,
    catchability: 'likely',
    nextVehicles: [],
  });

  it('watches every candidate, commits one and retires the others, demanding only what is live', () => {
    const listed = run(idleJourney(T), [{ type: 'candidates', list: [watch('tpe:B', 1), watch('tpe:A', 0)] }]);
    expect(listed.state.candidates.map(c => c.key.routeId)).toEqual(['tpe:A', 'tpe:B']);
    expect(listed.effects).toEqual([{ type: 'demand', candidates: [watch('tpe:A', 0).key, watch('tpe:B', 1).key] }]);
    const committed = run(listed.state, [{ type: 'commit', candidate: watch('tpe:B', 1).key, evidence: 'user' }]);
    expect(committed.state.candidates.map(c => [c.key.routeId, c.retired])).toEqual([
      ['tpe:A', 'outranked'],
      ['tpe:B', 'committed'],
    ]);
    expect(committed.state.trip).toEqual({ routeId: 'tpe:B', direction: 0, boarding: 0, destination: 2 });
    expect(committed.state.boarding).toBe('assumed');
    expect(committed.effects).toEqual([{ type: 'demand', candidates: [watch('tpe:B', 1).key] }]);
    // The matcher confirming the route confirms boarding; an unknown candidate is not committed.
    expect(run(listed.state, [{ type: 'commit', candidate: watch('tpe:B', 1).key, evidence: 'reminderMatch' }]).state.boarding).toBe(
      'confirmed',
    );
    expect(run(listed.state, [{ type: 'commit', candidate: watch('tpe:C', 1).key, evidence: 'user' }]).state).toBe(listed.state);
  });

  it('moves the commitment to another candidate, and keeps retired ones whether or not the next list names them', () => {
    let s = run(idleJourney(T), [
      { type: 'candidates', list: [watch('tpe:A', 0), watch('tpe:B', 1)] },
      { type: 'commit', candidate: watch('tpe:A', 0).key, evidence: 'user' },
      { type: 'commit', candidate: watch('tpe:B', 1).key, evidence: 'user' },
    ]).state;
    expect(s.candidates.map(c => [c.key.routeId, c.retired])).toEqual([
      ['tpe:A', 'outranked'],
      ['tpe:B', 'committed'],
    ]);
    const next = run(s, [{ type: 'candidates', list: [watch('tpe:C', 2), { ...watch('tpe:A', 0) }] }]);
    s = next.state;
    expect(s.candidates.map(c => [c.key.routeId, c.retired])).toEqual([
      ['tpe:A', 'outranked'],
      ['tpe:B', 'committed'],
      ['tpe:C', undefined],
    ]);
    expect(next.effects).toEqual([{ type: 'demand', candidates: [watch('tpe:B', 1).key, watch('tpe:C', 2).key] }]);
  });

  it('carries a plan on when the reminder starts on its committed route: the key and the others stay, and nothing new is demanded', () => {
    const planned = run(idleJourney(T), [
      { type: 'candidates', list: [watch(routeId, 0), watch('tpe:B', 1)] },
      { type: 'commit', candidate: watch(routeId, 0).key, evidence: 'user' },
    ]).state;
    // A reconcile that finds no session keeps the plan.
    expect(run(planned, [{ type: 'reminder', status: null }]).state).toEqual(planned);
    // The session's status comes before its route snapshot is read, then with it.
    const started = run(planned, [{ type: 'reminder', status: status() }, reminder()]);
    expect(started.effects).toEqual([]);
    expect(started.state).toMatchObject({
      stage: 'planned',
      trip: { routeId, boarding: 0, destination: 2 },
      candidates: [
        { key: watch(routeId, 0).key, retired: 'committed' },
        { key: watch('tpe:B', 1).key, retired: 'outranked' },
      ],
    });
    // The destination moving on: the committed candidate follows it, the retired one stays.
    const moved = run(started.state, [reminder({ destinationOccurrence: 3, destinationRevision: 1 })]).state;
    expect(moved.candidates.map(c => [c.key.routeId, c.key.boarding, c.key.alighting, c.retired])).toEqual([
      [routeId, 0, 3, 'committed'],
      ['tpe:B', 0, 2, 'outranked'],
    ]);
    expect(moved.trip).toMatchObject({ boarding: 0, destination: 3 });
    // A candidate listed while the reminder runs stays live through its updates.
    const listed = run(moved, [{ type: 'candidates', list: [watch('tpe:C', 2)] }]).state;
    const updated = run(listed, [reminder({ state: 'tracking', destinationOccurrence: 3, destinationRevision: 1 })]);
    expect(updated.state.candidates.find(c => c.key.routeId === 'tpe:C')?.retired).toBeUndefined();
    expect(updated.effects).toEqual([]);
  });

  it('takes no live candidate before the snapshot when two on the session’s route could be it', () => {
    const two = [watch(routeId, 0), { ...watch(routeId, 1), key: { ...watch(routeId, 1).key, alighting: 3 } }];
    const s = run(idleJourney(T), [{ type: 'candidates', list: two }]).state;
    expect(run(s, [{ type: 'reminder', status: status() }]).state.candidates).toEqual([]);
    // With the snapshot, the one whose get-off stop is the session's.
    expect(run(s, [reminder()]).state.candidates.map(c => [c.key.alighting, c.retired])).toEqual([
      [2, 'committed'],
      [3, 'outranked'],
    ]);
  });

  it('commits the live candidate a reminder starts on, retiring the others; a session on another route starts afresh', () => {
    const listed = run(idleJourney(T), [{ type: 'candidates', list: [watch('tpe:B', 0), watch(routeId, 1)] }]).state;
    const belled = run(listed, [reminder()]);
    expect(belled.state.candidates.map(c => [c.key.routeId, c.retired])).toEqual([
      [routeId, 'committed'],
      ['tpe:B', 'outranked'],
    ]);
    expect(belled.effects).toEqual([{ type: 'demand', candidates: [watch(routeId, 1).key] }]);
    const elsewhere = run(run(idleJourney(T), [{ type: 'candidates', list: [watch('tpe:B', 0)] }]).state, [reminder()]).state;
    expect(elsewhere.candidates).toEqual([
      {
        key: { routeId, direction: 0, boarding: null, alighting: 2 },
        rank: 0,
        catchability: 'unknown',
        nextVehicles: [],
        retired: 'committed',
      },
    ]);
  });

  it('demands nothing once the journey has ended', () => {
    const ended = run(idleJourney(T), [reminder(), reminder({ state: 'missed' })]);
    expect(ended.effects.at(-1)).toEqual({ type: 'demand', candidates: [] });
  });

  it('recomputes when a bus prediction ages out, not only the matcher', () => {
    const bus = { id: 'bus', kind: 'busPrediction' as const, progressM: 100, observedAt: T };
    const s = run(idleJourney(T), [reminder(), { type: 'evidence', evidence: bus }]).state;
    expect(s.position.confidence).toBe('medium');
    const f = { reminderMs: 15_000, busMs: 60_000, busCorroboratedMs: 60_000, deviceMs: 15_000 };
    expect(journeyDeadline(s, T, f)).toBe(T + 60_001);
    expect(reduceJourney(s, { type: 'tick' }, T + 60_001).state.position.confidence).toBe('none');
  });
});

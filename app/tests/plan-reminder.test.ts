// core/plan-reminder: what the bell would start, from the evidence, without the DOM or the network (refactor step 5.1).
import { describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';
import { encodePattern } from '../src/core/geometry/roadshapes';
import { planReminder, reminderNeeds, reminderOutcome, reminderSessionConfig, REMINDER_SESSION_MS } from '../src/core/plan-reminder';
import { buildRideRoadSnapshot, buildRideWindowSnapshot } from '../src/core/ride-reminder';
import { buildRouteDetail } from '../src/core/route-detail';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

// A small route with a validated road: A → B → C → D, 150 m apart, one service.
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

describe('reminderNeeds', () => {
  it('asks for the road only when the route view has none, and nothing for a simulated bridge', () => {
    expect(reminderNeeds(detail, 0, undefined, false)).toEqual({ orders: false, road: 'tpe' });
    expect(reminderNeeds(detail, 0, patterns, false)).toEqual({ orders: false });
    expect(reminderNeeds(detail, 0, undefined, true)).toEqual({ orders: false });
  });

  it('asks for the road of any source: another city’s bus or a coach follows its road too', () => {
    for (const source of ['txg', 'thb'])
      expect(reminderNeeds({ ...detail, routeId: `${source}:R1` }, 0, undefined, false)).toEqual({ orders: false, road: source });
  });
});

describe('planReminder and reminderOutcome', () => {
  it('starts at once with a route-tracked snapshot on a validated road', () => {
    const plan = planReminder(detail, 0, 2, { patterns }, caps, 'en');
    expect(plan.tracking).toBe('available');
    const outcome = reminderOutcome(plan, 2);
    if (!('start' in outcome)) throw new Error(JSON.stringify(outcome));
    expect(outcome.start.routeId).toBe(routeId);
    expect(outcome.start.mode).toBeUndefined();
    expect(outcome.start.stops.map(stop => stop.stopId)).toEqual(stops);
  });

  it('follows a road with a gap as such where the app can, and by stop order in an older app', () => {
    const gapped = { [`${routeId}:0`]: encodePattern(coordinates, [0, 1, 2, 3], stops, [2, 3]) };
    const start = (patterns: typeof gapped, roadGaps?: boolean) => {
      const outcome = reminderOutcome(planReminder(detail, 0, 2, { patterns }, { ...caps, roadGaps }, 'en'), 2);
      return 'start' in outcome ? outcome.start : undefined;
    };
    expect(start(gapped, true)).toMatchObject({ mode: 'road-gaps', stops: [{}, { vertex: 1 }, {}, {}] });
    expect(start(gapped)!.mode).toBe('stop-sequence');
    expect(start(patterns, true)!.mode).toBeUndefined();
    // Mostly straight lines: no road to speak of.
    expect(start({ [`${routeId}:0`]: encodePattern(coordinates, [0, 1, 2, 3], stops, [1, 3]) }, true)!.mode).toBe('stop-sequence');
  });

  it('cuts a window out of a road with a gap, measured afresh', () => {
    const gapped = { [`${routeId}:0`]: encodePattern(coordinates, [0, 1, 2, 3], stops, [2, 3]) };
    const road = buildRideRoadSnapshot(detail, 0, gapped, 'en', true);
    if (!('snapshot' in road)) throw new Error(road.reason);
    const cut = buildRideWindowSnapshot(detail, 0, { first: 1, last: 3 } as never, road.snapshot, { stopSequence: true, pathIds: ['p'] });
    if (!('snapshot' in cut)) throw new Error(cut.reason);
    expect(cut.snapshot).toMatchObject({ mode: 'road-gaps', journey: { firstOccurrence: 1 } });
    expect(cut.snapshot.stops.map(stop => [stop.vertex, Math.round(stop.distanceM! / 10)])).toEqual([[0, 0], [1, 15], [2, 30]]); // prettier-ignore
  });

  it('judges how far out a GPS alert’s "Get ready" may come by a road with a gap too, where the stop order is not sure', () => {
    const at = [0, 700, 1400, 2100].map((x): [number, number] => [frame.lon(x), 25]);
    const apart = index();
    stops.forEach((id, i) => Object.assign(apart.locations[id]!, { lon: at[i]![0], lat: at[i]![1] }));
    const branched = { ...buildRouteDetail(apart, routeId, 'en')!, servicePathCount: 2 };
    const gapped = { [`${routeId}:0`]: encodePattern(at, [0, 1, 2, 3], stops, [2, 3]) };
    const ready = (roadGaps: boolean) => {
      const { result } = planReminder(branched, 0, 3, { patterns: gapped }, { ...caps, roadGaps }, 'en');
      return 'snapshot' in result ? [result.snapshot.mode, result.snapshot.getReadyWithinM] : result;
    };
    expect(ready(true)).toEqual(['proximity', 600]);
    expect(ready(false)).toEqual(['proximity', undefined]);
  });

  it('without a road or stop-sequence tracking, offers the location alert as a draft to confirm', () => {
    const plan = planReminder(detail, 0, 2, {}, { stopSequence: false, proximity: true }, 'en');
    expect(plan.tracking).not.toBe('available');
    const outcome = reminderOutcome(plan, 2);
    if (!('problem' in outcome)) throw new Error('expected a problem');
    expect(outcome.problem.draft?.mode).toBe('proximity');
    expect(outcome.problem.reason).toBeUndefined();
  });

  it('gives a reason when nothing can start, and never an empty problem', () => {
    const plan = planReminder(detail, 0, 2, {}, { stopSequence: false, proximity: false }, 'en');
    const outcome = reminderOutcome(plan, 2);
    if (!('problem' in outcome)) throw new Error('expected a problem');
    expect(outcome.problem.reason).toBeTruthy();
    expect(outcome.problem.draft).toBeUndefined();
    // A snapshot that cannot alert at the stop asked for, with no reason of its own, reads as an invalid destination.
    const tracked = planReminder(detail, 0, 2, { patterns }, caps, 'en');
    expect(reminderOutcome(tracked, 0)).toEqual({
      problem: { reason: 'invalid-destination', draft: undefined, selection: undefined },
    });
  });
});

describe('reminderSessionConfig', () => {
  const now = Date.UTC(2026, 0, 5, 1);
  const route = (() => {
    const outcome = reminderOutcome(planReminder(detail, 0, 3, { patterns }, caps, 'en'), 3);
    if (!('start' in outcome)) throw new Error('no snapshot');
    return outcome.start;
  })();
  const base = { route, occurrence: 3, detail, direction: 0 as const, now, sessionId: 's1', language: 'en' as const };

  it('names the stop the route was opened from as the boarding stop when the rider stands there', () => {
    const at = { lat: 25, lon: frame.lon(150), at: now - 1_000, accuracy: 10 };
    expect(reminderSessionConfig({ ...base, context: 1, riderFix: at })).toEqual({
      sessionId: 's1',
      route,
      destinationOccurrence: 3,
      expiresAtMs: now + REMINDER_SESSION_MS,
      language: 'en',
      boardingOccurrence: 1,
    });
    const far = { ...at, lon: frame.lon(450) };
    expect(reminderSessionConfig({ ...base, context: 1, riderFix: far }).boardingOccurrence).toBeUndefined();
    expect(reminderSessionConfig({ ...base, context: 1, riderFix: null }).boardingOccurrence).toBeUndefined();
  });

  it('names the session it replaces, the alert override, and a chosen service window’s index', () => {
    const config = reminderSessionConfig({ ...base, riderFix: null, index: 2, replaceSessionId: 's0', alertVia: 'notification' });
    expect(config).toMatchObject({ destinationOccurrence: 2, replaceSessionId: 's0', alertVia: 'notification' });
  });

  it('asks native for a ride trace only when the rider turned traces on', () => {
    expect(reminderSessionConfig({ ...base, riderFix: null, trace: true }).trace).toBe(true);
    expect('trace' in reminderSessionConfig({ ...base, riderFix: null, trace: false })).toBe(false);
    expect('trace' in reminderSessionConfig({ ...base, riderFix: null })).toBe(false);
  });
});

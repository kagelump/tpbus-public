import { describe, expect, it } from 'vitest';
import { busAt, busPlan, busRow, fleetLines, fleetRows, pathPoint, pathThrough, planMs } from '../src/core/synthetic-fleet';
import type { StaticIndex } from '../src/core/types';

const loc = (id: string, lat: number, lon: number) => ({ id, name: id, address: '', lat, lon, bearing: '' });
const visit = (routeId: string, direction: 0 | 1, seq: number, locationId: string) => ({
  routeId,
  stopId: `${routeId}-${seq}`,
  direction,
  seq,
  locationId,
  name: locationId,
});
/** Two routes: R1 with five stops heading north (both directions), R2 with only two stops (too few to drive). */
function index(): Pick<StaticIndex, 'routeIdByPath' | 'sequences' | 'locations' | 'routes'> {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const locations = Object.fromEntries(ids.map((id, i) => [id, loc(id, 25 + i * 0.002, 121.5)]));
  const r1 = ids.map((id, i) => visit('tpe:R1', 0, i, id));
  return {
    locations,
    routes: { 'tpe:R1': {} as never, 'tpe:R2': {} as never, 'ntpc:R3': {} as never },
    routeIdByPath: { 'tpe:P900': 'tpe:R1', 'tpe:P901': 'tpe:R1', 'tpe:P5': 'tpe:R2', 'ntpc:P7': 'ntpc:R3' },
    sequences: {
      'tpe:R1:0': r1,
      'tpe:R1:1': [...r1].reverse().map((v, i) => ({ ...v, direction: 1 as const, seq: i })),
      'tpe:R2:0': [visit('tpe:R2', 0, 0, 'a'), visit('tpe:R2', 0, 1, 'b')],
      'ntpc:R3:0': r1.map(v => ({ ...v, routeId: 'ntpc:R3' })),
    },
  };
}

describe('synthetic fleet', () => {
  it('measures a path through points in metres', () => {
    const p = pathThrough([
      { lat: 25, lon: 121.5 },
      { lat: 25.001, lon: 121.5 },
    ]);
    expect(p.cum[1]).toBeCloseTo(111.3, 0);
    expect(pathPoint(p, 55.66).lat).toBeCloseTo(25.0005, 5);
    expect(pathPoint(p, 10).heading).toBe(0); // due north
  });

  it('plans a bus that ends at the last stop and reports its length', () => {
    const plan = busPlan({ startS: 0, endS: 500, stops: [250], cruise: 10, dwellMs: 5000 });
    expect(planMs(plan)).toBe(plan.legs[1]!.t0 + plan.legs[1]!.tMove);
    expect(busAt(plan, planMs(plan) + 1).s).toBeCloseTo(500);
  });

  it('drives Taipei routes with enough stops, in id order, on their lowest branch id', () => {
    const lines = fleetLines(index());
    expect(lines.map(l => `${l.routeId}:${l.dir}:${l.branchId}`)).toEqual(['tpe:R1:0:900', 'tpe:R1:1:900']);
    expect(lines[0]!.stopS).toHaveLength(3); // the stops between the ends
    expect(fleetLines(index(), { max: 1 })).toHaveLength(1);
  });

  it('spreads buses along each line and repeats the same rows for the same time', () => {
    const lines = fleetLines(index());
    const t0 = Date.parse('2026-11-25T02:00:00Z');
    const rows = fleetRows(lines, t0, t0 + 60_000, { perLine: 2 });
    expect(rows).toHaveLength(4);
    expect(rows.map(r => r.BusID)).toEqual(['PERF-0-0', 'PERF-0-1', 'PERF-1-0', 'PERF-1-1']);
    expect(rows[0]!.RouteID).toBe('900');
    expect(rows[2]!.GoBack).toBe('1');
    expect(rows[0]!.Latitude).not.toBe(rows[1]!.Latitude); // half a loop apart
    expect(fleetRows(lines, t0, t0 + 60_000, { perLine: 2 })).toEqual(rows);
    // fixes land on 10 s boundaries, 3 s behind
    expect(rows[0]!.DataTime).toBe('2026-11-25 10:00:50');
  });

  it('starts the plan over every loop, offset into it', () => {
    const lines = fleetLines(index()).slice(0, 1);
    const path = lines[0]!.path,
      plan = busPlan({ startS: 0, endS: path.cum.at(-1)!, stops: lines[0]!.stopS }),
      loopMs = planMs(plan) + 15_000;
    const row = (nowMs: number, offsetMs = 0) =>
      busRow({ path, plan, startMs: 0, nowMs, busId: 'x', branchId: 1, goBack: 0, fixEveryMs: 1, lagMs: 0, loopMs, offsetMs });
    expect(row(loopMs + 12_345).Latitude).toBe(row(12_345).Latitude);
    expect(row(12_345, 5000).Latitude).toBe(row(17_345).Latitude);
  });
});

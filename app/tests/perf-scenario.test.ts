import { describe, expect, it } from 'vitest';
import {
  marker,
  offsetCenter,
  parseMarker,
  pickTargets,
  pinnedOffset,
  PERF_CLOCK,
  SCENARIOS,
  scenariosFor,
  timeline,
} from '../src/core/perf-scenario';

describe('perf scenarios', () => {
  it('resolves scenario names and rejects unknown ones', () => {
    expect(scenariosFor('general, route').map(s => s.name)).toEqual(['general', 'route']);
    expect(scenariosFor('all').map(s => s.name)).toEqual(['general', 'route']);
    expect(() => scenariosFor('general,nope')).toThrow(/unknown perf scenario "nope"/);
  });

  it("has a map-only scenario with general's map phases, for the native map bound", () => {
    const [m] = scenariosFor('mapbound'),
      g = SCENARIOS.general!;
    expect(m!.phases.map(p => p.name)).toEqual(['map-idle', 'map-pan']);
    expect(m!.phases).toEqual(g.phases.slice(0, 2));
    expect([m!.warmup, m!.passes]).toEqual([1, 2]);
    // only actions a bare map can play: the home jump and camera moves
    expect(new Set(m!.phases.flatMap(p => (p.actions ?? []).map(a => a.action.do)))).toEqual(new Set(['home', 'camera']));
    expect(timeline([m!]).map(e => e.phase)).toEqual(['map-idle', 'map-pan', 'map-idle', 'map-pan', 'map-idle', 'map-pan']);
  });

  it('lays phases end to end, warm-up passes first, with actions at absolute offsets', () => {
    const t = timeline([
      {
        name: 's',
        warmup: 1,
        passes: 1,
        phases: [
          { name: 'a', ms: 100, actions: [{ at: 10, action: { do: 'home' } }] },
          { name: 'b', ms: 50 },
        ],
      },
    ]);
    expect(t.map(e => [e.pass, e.warmup, e.phase, e.start, e.end])).toEqual([
      [0, true, 'a', 0, 100],
      [0, true, 'b', 100, 150],
      [1, false, 'a', 150, 250],
      [1, false, 'b', 250, 300],
    ]);
    expect(t[2]!.actions[0]!.at).toBe(160);
  });

  it('keeps every built-in action inside its phase', () => {
    for (const s of Object.values(SCENARIOS))
      for (const p of s.phases)
        for (const a of p.actions ?? []) expect(a.at + (a.action.do === 'camera' ? a.action.ms : 0)).toBeLessThanOrEqual(p.ms);
  });

  it('writes markers the host can read back', () => {
    const line = marker('phase-end', { t: 1795831277667, phase: 'map idle', warmup: false, renders: 4 });
    expect(line).toBe('[tpbus:perf] phase-end t=1795831277667 phase=map_idle warmup=false renders=4');
    expect(parseMarker(`2026-11-28 10:00:00 App[123] ${line}`)).toEqual({
      event: 'phase-end',
      fields: { t: 1795831277667, phase: 'map_idle', warmup: 'false', renders: 4 },
    });
    expect(parseMarker('[tpbus:t] something else')).toBeNull();
  });

  it('pins the clock by whole hours into the hour after the target', () => {
    const real = Date.parse('2026-11-28T15:42:10+08:00');
    const off = pinnedOffset(real, PERF_CLOCK);
    expect(Math.abs(off % 3600_000)).toBe(0);
    expect(new Date(real + off).toISOString()).toBe('2026-11-25T02:42:10.000Z'); // 10:42:10 in Taipei
    expect(pinnedOffset(real + 5000, PERF_CLOCK)).toBe(off); // the worker, a moment later, agrees
  });

  it('offsets a centre by metres', () => {
    const [lon, lat] = offsetCenter([121.5, 25], 1000, 1000);
    expect((lat - 25) * 111_320).toBeCloseTo(1000, 3);
    expect((lon - 121.5) * 111_320 * Math.cos((25 * Math.PI) / 180)).toBeCloseTo(1000, 3);
  });

  it('picks the nearest stop served by three fleet routes, and a route calling there mid-line', () => {
    const L = (id: string) => ({ id, name: id, address: '', lat: 0, lon: 0, bearing: '' });
    const seq = (route: string, stops: string[]) =>
      stops.map((l, i) => ({ routeId: route, stopId: `${route}${i}`, direction: 0 as const, seq: i, locationId: l, name: l }));
    const sequences = {
      'R1:0': seq('R1', ['x', 'y', 'z', 'w', 'near', 'v']), // calls at "near" 4 stops in
      'R2:0': seq('R2', ['near', 'q', 'r', 's']), // first stop: no room to approach
      'R3:0': seq('R3', ['q', 'r', 's', 'near']), // last stop
      'R4:0': seq('R4', ['a', 'b', 'c', 'far']),
    };
    const visitsByLocation: Record<string, (typeof sequences)['R1:0']> = {};
    for (const s of Object.values(sequences)) for (const v of s) (visitsByLocation[v.locationId] ??= []).push(v);
    const places = [
      { id: 'P-far', lat: 25.01, lon: 121.5, locations: [L('far')] },
      { id: 'P-near', lat: 25.0001, lon: 121.5, locations: [L('near')] },
    ];
    const lines = [
      { routeId: 'R2', dir: 0 as const },
      { routeId: 'R3', dir: 0 as const },
      { routeId: 'R1', dir: 0 as const },
      { routeId: 'R4', dir: 0 as const },
    ];
    expect(pickTargets(places, { visitsByLocation, sequences }, lines, [121.5, 25])).toEqual({
      placeId: 'P-near',
      routeId: 'R1',
      dir: 0,
      locationId: 'near',
    });
    expect(pickTargets(places, { visitsByLocation, sequences }, lines.slice(0, 2), [121.5, 25])).toBeNull();
  });
});

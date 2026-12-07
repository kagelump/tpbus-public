import { describe, expect, it } from 'vitest';
import type { StopLocation } from '../src/core/types';
import { routeChannels, visibleRouteStops } from '../src/presentation/context-channels';
import { routeStopKey, routeStopTap } from '../src/presentation/tap-policy';

const at = (id: string, northM: number): StopLocation => ({
  id,
  name: id,
  address: '',
  bearing: '',
  synthetic: false,
  lat: 25.0335 + northM / 111195,
  lon: 121.5487,
});
const visit = (locationId: string, seq: number, direction: 0 | 1) => ({ stopId: `S${direction}${seq}`, name: locationId, locationId });

/** A route A → B → C in direction 0 whose loop after C (direction 1's first two stops, L1 → L2) rejoins at C2. */
function input(o: { selected?: number } = {}) {
  const locs = [at('A', 0), at('B', 300), at('C', 600), at('L1', 800), at('L2', 900), at('C2', 610)];
  return {
    sequence: ['A', 'B', 'C'].map((id, i) => visit(id, i, 0)),
    locations: Object.fromEntries(locs.map(l => [l.id, l])),
    direction: 0 as const,
    contextOccurrence: 0,
    selectedOccurrence: o.selected ?? null,
    loop: { direction: 1 as const, sequence: ['L1', 'L2', 'C2', 'X'].map((id, i) => visit(id, i, 1)), count: 2 },
  };
}

describe('route stop taps (native)', () => {
  it('opens a loop marker in its own direction, and any other stop on the shown route', () => {
    const { loops, stops } = routeChannels(input());
    expect([...loops].sort()).toEqual([routeStopKey(1, 0, 'L1'), routeStopKey(1, 1, 'L2')]);
    const l2 = stops.find(s => s.locationId === 'L2')!.routeOccurrence!;
    expect(routeStopTap(loops, { direction: l2.direction, occurrence: l2.occurrence, locationId: 'L2' })).toEqual({
      kind: 'loop',
      direction: 1,
      occurrence: 1,
    });
    expect(routeStopTap(loops, { direction: 0, occurrence: 1, locationId: 'B' })).toEqual({ kind: 'stop', occurrence: 1, locationId: 'B' });
  });
});

describe('route focus visibility', () => {
  it('drops the context and selected stops while the focus is hidden, and keeps every stop otherwise', () => {
    const { stops } = routeChannels(input({ selected: 2 }));
    expect(visibleRouteStops(stops, true)).toEqual(stops);
    const hidden = visibleRouteStops(stops, false).map(s => s.locationId);
    expect(hidden).not.toContain('A'); // the context stop
    expect(hidden).not.toContain('C'); // the selected stop
    expect(hidden).toEqual(expect.arrayContaining(['B', 'L1', 'L2']));
  });
});

// A small route with a loop after its last stop, for routeChannels and the tap policy.
import type { StopLocation } from '../../src/core/types';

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
export function routeLoopInput(o: { selected?: number } = {}) {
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


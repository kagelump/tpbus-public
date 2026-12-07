// The transit context's builders (presentation/context-channels.ts) on the production-scale city (#271, step 3.1c): every place of a city
// of at least 12,000 boarding sides, where tests/renderer-scale.test.ts drives a few opens through the whole bridge. Cardinalities and the
// host's scan counters only, never timings (Node timing is not device performance).
//
// - With a renderer stop catalog (contract §17), a stop open sends that place's sides and nothing else, for every place in the city, and
//   never walks the place list: only `indexPlaces` does, once per place list.
// - The builders are deterministic: the same input builds an equal channel. Step 3.2 marks a channel dirty only when its builder's output
//   changes, so a builder that varied with no change of input would resend it every time.
import { describe, expect, it } from 'vitest';
import {
  callouts,
  crossingHighlights,
  indexPlaces,
  islandHighlights,
  laneHighlights,
  placeStops,
  routeChannels,
  type PlaceScanCounters,
  type PlaceStopsInput,
} from '../src/presentation/context-channels';
import { productionScaleCity } from './fixtures/scale/production-city';
import type { Place } from '../src/core/types';

const city = productionScaleCity();
const counters = (): PlaceScanCounters => ({ placeStopBuilds: 0, placeIndexBuilds: 0, placesScanned: 0 });

describe('context builders at production scale (#271)', () => {
  const built = counters();
  const index = indexPlaces(city.places, built);
  const input = (p: Place | null, o: Partial<PlaceStopsInput> = {}): PlaceStopsInput => ({
    places: city.places,
    placeIndexByLoc: index,
    weightOf: city.weight,
    lang: 'zh-Hant',
    rendererStopCatalog: true,
    selectedLocs: p?.locations ?? [],
    selectedLocId: p?.locations[0]?.id ?? null,
    routeMode: false,
    marks: new Map(),
    activeMark: null,
    ...o,
  });

  it('indexes every side of the city to its place, walking the place list once', () => {
    expect(city.sides).toBeGreaterThanOrEqual(12_000);
    expect(built).toEqual({ placeStopBuilds: 0, placeIndexBuilds: 1, placesScanned: city.places.length });
    expect(index.size).toBe(city.sides);
    const wrong = city.places.flatMap((p, i) => p.locations.filter(l => index.get(l.id)?.join() !== String(i)).map(l => l.id));
    expect(wrong).toEqual([]);
  });

  it("with a stop catalog, every place's open sends its own sides only, one focused, without walking the city", () => {
    const c = counters();
    const off: string[] = [];
    let sent = 0;
    for (const p of city.places) {
      const stops = placeStops(input(p), c);
      sent += stops.length;
      const own = stops.every(s => s.placeId === p.id) && stops.map(s => s.locationId).join() === p.locations.map(l => l.id).join();
      if (!own || stops.filter(s => s.role === 'focused').length !== 1) off.push(p.id);
    }
    expect(off).toEqual([]);
    expect(sent).toBe(city.sides);
    expect(c).toEqual(counters());
  });

  it('with a stop catalog, the zero state sends the highlighted sides only, and nothing with none', () => {
    const picks = [0, 101, 2002, 3003, city.places.length - 1].map(n => city.places[n]!.locations.at(-1)!.id);
    const c = counters();
    const marks = new Map(picks.map((id, n) => [id, n] as const));
    const stops = placeStops(input(null, { marks, activeMark: picks[2]! }), c);
    expect(stops.map(s => s.locationId)).toEqual(picks);
    expect(stops.map(s => s.colorIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(stops.filter(s => s.glow).map(s => s.locationId)).toEqual([picks[2]]);
    expect(placeStops(input(null), c)).toEqual([]);
    expect(c).toEqual(counters());
  });

  it('without a stop catalog (the inline fallback), a selection sends every side and counts its walk of the city', () => {
    const c = counters();
    expect(placeStops(input(city.places[0]!, { rendererStopCatalog: false }), c)).toHaveLength(city.sides);
    expect(c).toEqual({ placeStopBuilds: 1, placeIndexBuilds: 0, placesScanned: city.places.length });
  });

  it('builds an equal selection channel from an equal input, at every 40th place', () => {
    const differ: string[] = [];
    for (let n = 0; n < city.places.length; n += 40) {
      const p = city.places[n]!;
      const sel = p.locations.at(-1)!.id;
      const lanes = city.lanes(p);
      const build = () =>
        JSON.stringify([
          placeStops(input(p, { selectedLocId: sel }), counters()),
          laneHighlights({ selectedLocs: p.locations, selectedLocId: sel, laneFocus: null, laneData: lanes }),
          callouts({
            routeMode: false,
            placeId: p.id,
            selectedLocs: p.locations,
            selectedLocId: sel,
            locLabels: city.sideLabels(p),
            routeStops: [],
          }),
          islandHighlights(city.islands(p), p.locations, sel),
          crossingHighlights(city.crossings(p)),
        ]);
      if (build() !== build()) differ.push(p.id);
    }
    expect(differ).toEqual([]);
  });

  it("builds an equal route channel from an equal input, its stops the route's own, at every 25th route", () => {
    const off: string[] = [];
    for (let n = 0; n < city.routes.length; n += 25) {
      const r = city.routes[n]!;
      const a = routeChannels(city.routeInput(r, 1));
      const b = routeChannels(city.routeInput(r, 1));
      const ownStops = a.stops.length === r.stops.length && a.stops.every((s, k) => s.locationId === r.stops[k]!.id);
      if (JSON.stringify(a) !== JSON.stringify(b) || !ownStops || a.routes.length === 0) off.push(r.key);
    }
    expect(off).toEqual([]);
  });
});

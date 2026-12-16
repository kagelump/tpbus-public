import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { fitStopCamera } from '../src/core/fit';
import { encodePattern } from '../src/core/geometry/roadshapes';
import {
  ROUTE_APPROX_GAP_M,
  ROUTE_FIT_DURATION_MS,
  ROUTE_FIT_MAX_ZOOM,
  ROUTE_FIT_MIN_ZOOM,
  ROUTE_FOCUS_MARKER_SPACE_PX,
  ROUTE_FOCUS_PILL_SPACE_PX,
  ROUTE_PASSED_OPACITY,
  ROUTE_SELECTED_ZOOM_FLOOR,
  contextFrameStops,
  fitArrivalRouteCamera,
  fitRouteCamera,
  fitRouteFrame,
  focusRouteCamera,
  limitedBandFocusStop,
  projectRoutePoint,
  routeCameraPadding,
  routeFocusPointVisible,
  routeMapFeatures,
  routeMapPairs,
  routeMapStops,
  routeStopHitTestable,
  routeUsableBandHeight,
  routeViewport,
  selectedRouteCamera,
  wholeRouteFrameStops,
} from '../src/core/route-map';

const C: [number, number] = [121.5487, 25.0335];
const mLat = 111195;
const latOffset = (northM: number) => C[1] + northM / mLat;

const location = (id: string, northM = 0, eastM = 0, synthetic = false): StopLocation => ({
  id,
  name: id,
  address: '',
  bearing: '',
  synthetic,
  lat: C[1] + northM / mLat,
  lon: C[0] + eastM / (mLat * Math.cos((C[1] * Math.PI) / 180)),
});
const visit = (locationId: string, seq: number, direction = 0 as 0 | 1): RouteVisit => ({
  routeId: 'tpe:R1',
  stopId: `STOP${seq}`,
  direction,
  seq,
  locationId,
  name: locationId,
});
function route(locations: StopLocation[]): { locations: Record<string, StopLocation>; sequence: RouteVisit[] } {
  return {
    locations: Object.fromEntries(locations.map(l => [l.id, l])),
    sequence: locations.map((l, i) => visit(l.id, i)),
  };
}
const viewport = routeViewport(390, 780, 0, 390); // half sheet: top 60, bottom 414, 24 sides

describe('route map features', () => {
  it('draws matched road vertices through each occurrence and falls back for a different stop order', () => {
    const { locations, sequence } = route(['A', 'B', 'C'].map((id, i) => location(id, i * 100)));
    const vertices: [number, number][] = [
      [121.55, 25.03],
      [121.56, 25.031],
      [121.55, 25.032],
      [121.55, 25.033],
    ];
    const roadPattern = encodePattern(vertices, [0, 2, 3], ['A', 'B', 'C'], [2, 2]);
    const input = { sequence, locations, direction: 0 as const, contextOccurrence: 1 };
    const matched = routeMapFeatures({ ...input, roadPattern });
    expect(matched.line.features.map(feature => feature.geometry.coordinates)).toEqual([vertices.slice(0, 3), vertices.slice(2)]);
    expect(matched.line.features.map(feature => feature.properties?.op)).toEqual([ROUTE_PASSED_OPACITY, 1]);
    expect(matched.hasApproximateGeometry).toBe(false);
    const stale = routeMapFeatures({ ...input, sequence: [...sequence].reverse(), roadPattern });
    expect(stale.line.features[0]?.geometry.coordinates).toHaveLength(2);
    expect(stale.hasApproximateGeometry).toBe(true);
  });
  it('splits the line at a verified context occurrence and leaves everything below it at 45% opacity', () => {
    const { locations, sequence } = route([0, 100, 200, 300, 400].map((n, i) => location(`L${i}`, n)));
    const f = routeMapFeatures({ sequence, locations, direction: 0, contextOccurrence: 2 });
    expect(f.pairs.map(p => p.opacity)).toEqual([ROUTE_PASSED_OPACITY, ROUTE_PASSED_OPACITY, 1, 1]);
    expect(f.pairs.map(p => p.beforeContext)).toEqual([true, true, false, false]);
    expect(f.line.features.map(x => x.properties?.op)).toEqual([ROUTE_PASSED_OPACITY, ROUTE_PASSED_OPACITY, 1, 1]);
    expect(f.casing.features).toHaveLength(4);

    const stale = routeMapFeatures({ sequence, locations, direction: 0, contextOccurrence: 2, contextStopId: 'STOP4' });
    expect(stale.pairs.every(p => p.opacity === 1 && !p.beforeContext)).toBe(true);
  });

  it('marks only >1.2 km or synthetic-endpoint pairs as dashed approximations', () => {
    const a = location('A', 0),
      b = location('B', 700),
      c = location('C', 2300),
      d = location('D', 2500, 0, true);
    const { locations, sequence } = route([a, b, c, d]);
    const f = routeMapFeatures({ sequence, locations, direction: 0 });
    expect(f.pairs.map(p => p.approximate)).toEqual([false, true, true]);
    expect(f.pairs[1]!.distanceM).toBeGreaterThan(ROUTE_APPROX_GAP_M);
    expect(f.line.features).toHaveLength(1);
    expect(f.approx.features).toHaveLength(2);
    expect(f.approx.features.every(x => x.properties?.approx === 1)).toBe(true);
    expect(f.casing.features).toHaveLength(3);
  });

  it('dashes every link of a sequence that may mix branches, even short adjacent ones', () => {
    const { locations, sequence } = route(['A', 'B', 'C', 'D'].map((id, i) => location(id, i * 100)));
    const plain = routeMapFeatures({ sequence, locations, direction: 0 });
    expect(plain.approx.features).toHaveLength(0);
    const merged = routeMapFeatures({ sequence, locations, direction: 0, sequenceMayMixBranches: true });
    expect(merged.line.features).toHaveLength(0);
    expect(merged.approx.features.map(f => f.properties?.branch)).toEqual([1, 1, 1]);
    expect(merged.pairs.every(p => p.branchUncertain && p.approximate)).toBe(true);
  });

  it('marks a reminder destination by occurrence without changing map tap identity', () => {
    const a = location('A', 0);
    const input = {
      locations: { A: a, B: location('B', 100) },
      sequence: [visit('A', 0), visit('B', 1), visit('A', 2)],
      direction: 0 as const,
    };
    const normal = routeMapFeatures(input);
    const reminder = routeMapFeatures({ ...input, rideDestinationOccurrence: 2 });
    expect(reminder.stops.features.filter(f => f.properties?.rideDestination === 1)).toHaveLength(1);
    expect(reminder.stops.features[0]?.properties).toEqual({ ...normal.stops.features[0]?.properties, rideDestination: 1 });
  });

  it('merges loop terminals into a single marker but retains both visits and exact pill identity', () => {
    const l1 = location('L1', 0),
      l2 = location('L2', 150);
    const locations = { L1: l1, L2: l2 };
    const sequence = [visit('L1', 0), visit('L2', 1), visit('L1', 2)];
    const f = routeMapFeatures({ sequence, locations, direction: 1, contextOccurrence: 2, selectedOccurrence: 2 });
    expect(f.stops.features.map(x => x.properties?.occ)).toEqual([0, 1]);
    expect(f.pairs.map(p => [p.from.occurrence, p.to.occurrence])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    const loop = f.stops.features[0]!;
    // No visit follows the context at occurrence 2: tapping the square picks the first visit.
    expect(loop.properties).toMatchObject({ loc: 'L1', occ: 0, terminal: 1, loop: 1, ctx: 1, sel: 1, dir: 1 });
    expect(f.labels).toEqual([{ occurrence: 2, locationId: 'L1', name: 'L1', role: 'selected' }]);

    const distinct = routeMapFeatures({ sequence, locations, direction: 0, contextOccurrence: 2, selectedOccurrence: 1 });
    expect(distinct.labels.map(l => [l.occurrence, l.role])).toEqual([
      [2, 'context'],
      [1, 'selected'],
    ]);
    expect(distinct.stops.features.filter(x => x.properties?.sel === 1)).toHaveLength(1);

    const differentVisits = routeMapFeatures({ sequence, locations, direction: 0, contextOccurrence: 0, selectedOccurrence: 2 });
    expect(differentVisits.stops.features[0]?.properties).toMatchObject({ occ: 2, ctx: 1, sel: 1, loop: 1 });
    expect(differentVisits.labels.map(l => [l.occurrence, l.role])).toEqual([[2, 'selected']]);
  });

  it('groups interior revisits without making them terminals or basing tap identity on the selected row', () => {
    const { locations, sequence } = route(['A', 'B', 'C', 'B', 'D', 'B', 'E'].map((id, i) => location(id, i * 100)));
    const f = routeMapFeatures({ sequence, locations, direction: 0, contextOccurrence: 2, selectedOccurrence: 5 });
    expect(f.stops.features).toHaveLength(5);
    expect(f.stops.features.find(x => x.properties?.loc === 'B')?.properties).toMatchObject({ occ: 3, terminal: 0, loop: 0, sel: 1 });
    expect(f.labels.find(l => l.role === 'selected')?.occurrence).toBe(5);
  });

  it('excludes missing coordinates from markers and dashes any pair that skips an unavailable occurrence', () => {
    const goodA = location('A', 0),
      bad = { ...location('BAD', 100), lat: Number.NaN },
      goodB = location('B', 300);
    const locations = { A: goodA, BAD: bad, B: goodB };
    const sequence = [visit('A', 0), visit('BAD', 1), visit('B', 2)];
    const stops = routeMapStops(sequence, locations);
    expect(stops.map(s => s.occurrence)).toEqual([0, 2]);
    const f = routeMapFeatures({ sequence, locations, direction: 0 });
    expect(f.stops.features).toHaveLength(2);
    expect(f.pairs).toHaveLength(1);
    expect(f.pairs[0]).toMatchObject({ skippedOccurrences: 1, approximate: true });
    expect(f.pairs[0]!.from.occurrence).toBe(0);
    expect(f.pairs[0]!.to.occurrence).toBe(2);
    expect(f.line.features).toHaveLength(0);
    expect(f.approx.features).toHaveLength(1);

    const adjacent = route([location('A', 0), location('B', 300)]);
    const normal = routeMapFeatures({ sequence: adjacent.sequence, locations: adjacent.locations, direction: 0 });
    expect(normal.pairs[0]).toMatchObject({ skippedOccurrences: 0, approximate: false });
    expect(normal.line.features).toHaveLength(1);
    expect(normal.approx.features).toHaveLength(0);
  });
});

describe('route camera framing', () => {
  it('fits the stop, bus and optional user tightly above the sheet', () => {
    const stop = location('stop', 0),
      bus = location('bus', 400, 100),
      user = location('user', -300, 250);
    const band = { top: 70, bottom: 355, left: 24, right: 366, above: 46, below: 20, pillHalfWidth: 52 };
    const camera = fitArrivalRouteCamera(stop, [bus], user, viewport, band)!;
    const withoutUser = fitArrivalRouteCamera(stop, [bus], null, viewport, band)!;
    expect(camera.zoom).toBeLessThan(withoutUser.zoom);
    expect(fitArrivalRouteCamera(stop, [bus], location('distant-user', 1000), viewport, band)).toEqual(withoutUser);
    for (const point of [stop, bus, user]) {
      const { x, y } = projectRoutePoint(point, camera, viewport);
      expect(x).toBeGreaterThan(50);
      expect(x).toBeLessThan(340);
      expect(y).toBeGreaterThan(75);
      expect(y).toBeLessThan(350);
    }
  });
  it('computes padding from the safe area and the live sheet height, not a constant', () => {
    expect(routeCameraPadding(0, 148)).toEqual({ top: 60, bottom: 172, left: 24, right: 24 });
    expect(routeCameraPadding(0, 390)).toEqual({ top: 60, bottom: 414, left: 24, right: 24 });
    expect(routeCameraPadding(47, 307)).toEqual({ top: 107, bottom: 331, left: 24, right: 24 });
    expect(routeViewport(390, 780, 0, 390).padding.bottom).toBe(414);
    expect(ROUTE_FIT_DURATION_MS).toBe(400); // CAMERA_MS.standard
    // A shorter visible band (half sheet) cannot zoom in as far as peek for the same stops.
    const { locations, sequence } = route([0, 500, 1000, 1500].map((n, i) => location(`L${i}`, n)));
    const stops = routeMapStops(sequence, locations);
    const peek = fitRouteCamera(stops, routeViewport(390, 780, 0, 148));
    const half = fitRouteCamera(stops, routeViewport(390, 780, 0, 390));
    expect(peek && half).toBeTruthy();
    expect(half!.zoom).toBeLessThan(peek!.zoom);
  });

  it('uses context ±3/+5 (compact ±2/+4), clamped to the located sequence', () => {
    const { locations, sequence } = route(Array.from({ length: 15 }, (_, i) => location(`L${i}`, i * 100)));
    const stops = routeMapStops(sequence, locations);
    expect(contextFrameStops(stops, 7).stops.map(s => s.occurrence)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(contextFrameStops(stops, 7, true).stops.map(s => s.occurrence)).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect(contextFrameStops(stops, 0).stops.map(s => s.occurrence)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(contextFrameStops(stops, 14).stops.map(s => s.occurrence)).toEqual([11, 12, 13, 14]);
  });

  it('does not report truncation unless the >25 km prefix actually omits located stops', () => {
    const short = route(Array.from({ length: 20 }, (_, i) => location(`S${i}`, i * 400)));
    const shortStops = routeMapStops(short.sequence, short.locations);
    expect(wholeRouteFrameStops(shortStops)).toMatchObject({ truncated: false });
    expect(wholeRouteFrameStops(shortStops).stops).toHaveLength(20);

    const boundary = route([location('A', 0), location('B', 25_000)]);
    const atBoundary = routeMapStops(boundary.sequence, boundary.locations);
    expect(wholeRouteFrameStops(atBoundary)).toMatchObject({ truncated: false });

    for (const count of [2, 8, 12]) {
      const wide = route(Array.from({ length: count }, (_, i) => location(`W${i}`, i * Math.ceil(25_100 / Math.max(1, count - 1)))));
      const stops = routeMapStops(wide.sequence, wide.locations);
      expect(wholeRouteFrameStops(stops), `${count} wide stops`).toMatchObject({ truncated: false });
      expect(wholeRouteFrameStops(stops).stops).toHaveLength(count);
    }

    const long = route(Array.from({ length: 13 }, (_, i) => location(`L${i}`, i * 2200)));
    const longStops = routeMapStops(long.sequence, long.locations);
    const frame = wholeRouteFrameStops(longStops);
    expect(frame.truncated).toBe(true);
    expect(frame.stops.map(s => s.occurrence)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(fitRouteFrame(longStops, 'whole', viewport).selection.truncated).toBe(true);
    const all = wholeRouteFrameStops(longStops, true);
    expect(all.truncated).toBe(false);
    expect(all.stops).toHaveLength(longStops.length);
    expect(fitRouteFrame(longStops, 'whole', viewport, { forceWhole: true }).selection).toMatchObject({ truncated: false });
  });

  it('keeps the scoped long-route fixture internally consistent', () => {
    type FixtureIndex = StaticIndex & { unavailableLocationIds?: string[] };
    const fixture = JSON.parse(readFileSync(new URL('../fixtures/long-route-index.json', import.meta.url), 'utf8')) as FixtureIndex;
    const sequenceEntries = Object.entries(fixture.sequences).flatMap(([sequenceKey, visits]) => visits.map(v => ({ sequenceKey, v })));
    const bucketed = Object.entries(fixture.visitsByLocation).flatMap(([locationId, visits]) => visits.map(v => ({ locationId, v })));
    const unavailable = new Set(fixture.unavailableLocationIds ?? []);
    // Every sequence visit is accounted for exactly once, including the explicitly unavailable coordinate.
    expect(fixture.stats.visits).toBe(sequenceEntries.length);
    expect(fixture.stats.droppedVisits).toBe(0);
    expect(fixture.stats.syntheticLocations).toBe(0);
    expect(bucketed).toHaveLength(sequenceEntries.length);
    const key = (v: RouteVisit) => `${v.routeId}:${v.direction}:${v.stopId}:${v.seq}:${v.locationId}`;
    expect(bucketed.map(x => key(x.v)).sort()).toEqual(sequenceEntries.map(x => key(x.v)).sort());
    for (const { locationId, v } of bucketed) {
      expect(v.locationId).toBe(locationId);
      const known = !!fixture.locations[locationId];
      const explicitlyUnavailable = unavailable.has(locationId);
      // An orphan bucket is only allowed when the fixture names it as an unavailable coordinate.
      expect(known || explicitlyUnavailable, `unexplained orphan visitsByLocation ${locationId}`).toBe(true);
      expect(known && explicitlyUnavailable, `${locationId} is both located and unavailable`).toBe(false);
    }
    for (const locationId of unavailable) {
      expect(fixture.locations[locationId], `${locationId} must not pretend to have coordinates`).toBeUndefined();
      expect(fixture.visitsByLocation[locationId], `${locationId} must stay counted in its bucket`).toHaveLength(1);
    }
    // Both directions of a two-way scoped route are represented, not just the first sequence.
    for (const sequenceKey of ['tpe:R45DENSE:0', 'tpe:R45DENSE:1']) {
      for (const visit of fixture.sequences[sequenceKey] ?? []) {
        expect(fixture.visitsByLocation[visit.locationId], `${sequenceKey} visit missing from bucket`).toContainEqual(visit);
      }
    }
    // The unavailable coordinate remains a real occurrence gap, so the dashed approximation stays under test.
    const gapStops = routeMapStops(fixture.sequences['tpe:R45GAP:0'], fixture.locations);
    expect(gapStops.map(s => s.occurrence)).toEqual([0, 1, 3]);
    const skipped = routeMapPairs(gapStops).find(p => p.from.occurrence === 1 && p.to.occurrence === 3);
    expect(skipped).toMatchObject({ skippedOccurrences: 1, approximate: true });
  });

  it('reports fits=false when min zoom cannot show the whole long fixture or a wider route', () => {
    const fixture = JSON.parse(readFileSync(new URL('../fixtures/long-route-index.json', import.meta.url), 'utf8')) as StaticIndex;
    const fixtureStops = routeMapStops(fixture.sequences['tpe:R45LONG:0'], fixture.locations);
    const fixtureFit = fitRouteCamera(fixtureStops, viewport, { forceWhole: true });
    expect(fixtureFit).not.toBeNull();
    expect(fixtureFit!.fits).toBe(false);

    const wider = route([location('A', 0), location('B', 3_000_000)]);
    const widerStops = routeMapStops(wider.sequence, wider.locations);
    const widerFit = fitRouteCamera(widerStops, viewport);
    expect(widerFit).not.toBeNull();
    expect(widerFit!.fits).toBe(false);

    const direct = fitStopCamera(
      [
        [C[0], C[1]],
        [C[0], C[1] + 300_000 / mLat],
      ],
      { w: 390, h: 780, top: 120, bottom: 414 },
    );
    expect(direct.fits).toBe(false);
  });

  it('never fits or draws a line with fewer than two located stops', () => {
    const none = routeMapFeatures({ sequence: [], locations: {}, direction: 0 });
    expect(none.line.features).toHaveLength(0);
    expect(none.approx.features).toHaveLength(0);
    expect(fitRouteCamera([], viewport)).toBeNull();

    const one = route([location('ONLY', 0)]);
    const features = routeMapFeatures({ sequence: one.sequence, locations: one.locations, direction: 0 });
    expect(features.stops.features).toHaveLength(1);
    expect(features.line.features).toHaveLength(0);
    expect(fitRouteCamera(routeMapStops(one.sequence, one.locations), viewport)).toBeNull();
  });

  it('clamps zoom to 16.5 max and the base-map floor min while keeping pitch/bearing at 0', () => {
    const tight = route([location('A', 0), location('B', 20)]);
    const wide = route([location('A', 0), location('B', 3_000_000)]);
    const a = fitRouteCamera(routeMapStops(tight.sequence, tight.locations), viewport)!;
    const b = fitRouteCamera(routeMapStops(wide.sequence, wide.locations), viewport)!;
    expect(a.zoom).toBeLessThanOrEqual(ROUTE_FIT_MAX_ZOOM);
    expect(a.zoom).toBeGreaterThan(ROUTE_FIT_MAX_ZOOM - 0.01);
    expect(b.zoom).toBeGreaterThanOrEqual(ROUTE_FIT_MIN_ZOOM);
    expect(b.zoom).toBeLessThan(ROUTE_FIT_MIN_ZOOM + 0.01);
    expect(b.fits).toBe(false);
    expect([a.pitch, a.bearing, b.pitch, b.bearing]).toEqual([0, 0, 0, 0]);
  });

  it('frames a route from its own extent, whatever its kind: a 60 km city route fits as an intercity one does', () => {
    const wide = route([location('A', 0), location('B', 60_000)]);
    const city = routeMapStops(wide.sequence, wide.locations);
    const kl = city.map(s => ({ ...s, stopId: `kl:T${s.stopId}` }));
    const c = fitRouteCamera(city, viewport)!;
    expect(c.fits).toBe(true);
    expect(c.zoom).toBeLessThan(11); // the old city floor, which left both ends of such a route off screen
    expect(c.zoom).toBeGreaterThan(ROUTE_FIT_MIN_ZOOM);
    expect(fitRouteCamera(kl, viewport)!.zoom).toBeCloseTo(c.zoom, 6);
    // Taipei to Kenting (about 380 km north–south) still fits above the floor at half on a phone.
    const island = route([location('A', 0), location('B', 380_000)]);
    expect(fitRouteCamera(routeMapStops(island.sequence, island.locations), viewport)!.fits).toBe(true);
  });

  it('leaves room inside the band for the terminus markers and their names', () => {
    const r = route([location('A', 0), location('B', 8_000, 3_000)]);
    const stops = routeMapStops(r.sequence, r.locations);
    const cam = fitRouteCamera(stops, viewport)!;
    const p = viewport.padding;
    for (const s of stops) {
      const { x, y } = projectRoutePoint(s.location, cam, viewport);
      expect(y).toBeGreaterThanOrEqual(p.top + 28 - 1);
      expect(y).toBeLessThanOrEqual(viewport.height - p.bottom - 16 + 1);
      expect(x).toBeGreaterThanOrEqual(p.left + 16 - 1);
      expect(x).toBeLessThanOrEqual(viewport.width - p.right - 16 + 1);
    }
  });

  it('keeps no terminus room for a stretch inside the route (a context frame)', () => {
    const r = route(Array.from({ length: 9 }, (_, i) => location(`C${i}`, i * 1_000, i * 300)));
    const all = routeMapStops(r.sequence, r.locations);
    const inner = all.slice(2, 7);
    expect(inner.some(s => s.terminal)).toBe(false);
    const cam = fitRouteCamera(inner, viewport)!;
    // The same points framed as a route's ends zoom out for the end names; the inner stretch fills the band instead.
    const ends = inner.map((s, i) => ({ ...s, terminal: i === 0 || i === inner.length - 1 }));
    expect(cam.zoom).toBeGreaterThan(fitRouteCamera(ends, viewport)!.zoom + 0.05);
    const p = viewport.padding;
    const ys = inner.map(s => projectRoutePoint(s.location, cam, viewport).y);
    const xs = inner.map(s => projectRoutePoint(s.location, cam, viewport).x);
    // One axis reaches the band's own edge (within the 28/16 px that a framed terminus would keep).
    expect(Math.min(...ys) < p.top + 27 || Math.max(...ys) > viewport.height - p.bottom - 15 || Math.min(...xs) < p.left + 15).toBe(true);
  });

  it('logs a bounded warning when the inner fit throws and keeps the caller able to continue', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tiny = route([location('A', 0), location('B', 500)]);
    const stops = routeMapStops(tiny.sequence, tiny.locations);
    const throwing = (() => {
      throw new Error('forced inner fit');
    }) as unknown as typeof import('../src/core/fit').fitStopCamera;
    expect(fitRouteCamera(stops, viewport, { fitImpl: throwing })).toBeNull();
    expect(fitRouteCamera(stops, viewport, { fitImpl: throwing })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/route camera fit failed/i);
    warn.mockRestore();
  });

  it('preserves a useful selected/context stop when the live full-sheet band is too small', () => {
    const { locations, sequence } = route(Array.from({ length: 9 }, (_, i) => location(`F${i}`, i * 250)));
    const stops = routeMapStops(sequence, locations);
    const full = routeViewport(390, 780, 0, 660);
    expect(routeUsableBandHeight(full)).toBe(36);
    expect(limitedBandFocusStop(stops, 6, 2)?.occurrence).toBe(6);
    expect(limitedBandFocusStop(stops, null, 2)?.occurrence).toBe(2);
    const focus = limitedBandFocusStop(stops, null, 2)!;
    expect(fitRouteCamera([focus], full, { allowSingle: true })).not.toBeNull();
  });

  it('leaves an already visible selected stop alone, but centres an off-band one at max(current, 15.5)', () => {
    const current = { center: [C[0], C[1]] as [number, number], zoom: 16.2, pitch: 0, bearing: 0 };
    const centrePoint = { lon: C[0], lat: C[1] };
    expect(selectedRouteCamera({ point: centrePoint, current, viewport })).toEqual(current);

    const offBand = { lon: C[0], lat: latOffset(500) };
    const q = projectRoutePoint(offBand, current, viewport);
    expect(q.y).toBeLessThan(viewport.padding.top + 48);
    const moved = selectedRouteCamera({ point: offBand, current, viewport });
    expect(moved.center).toEqual([offBand.lon, offBand.lat]);
    expect(moved.zoom).toBe(Math.max(current.zoom, ROUTE_SELECTED_ZOOM_FLOOR));
    expect([moved.pitch, moved.bearing]).toEqual([0, 0]);

    const zoomedOut = selectedRouteCamera({ point: offBand, current: { ...current, zoom: 14.4 }, viewport });
    expect(zoomedOut.zoom).toBe(ROUTE_SELECTED_ZOOM_FLOOR);
  });

  it('treats the live padded band (not the whole viewport) as visible, with a 48 px margin', () => {
    const current = { center: [C[0], C[1]] as [number, number], zoom: 15.5, pitch: 0, bearing: 0 };
    const nearSheet = { lon: C[0], lat: latOffset(-200) };
    const q = projectRoutePoint(nearSheet, current, viewport);
    // Still above the sheet edge, but less than 48 px of margin above the live bottom padding.
    expect(q.y).toBeGreaterThan(viewport.padding.top + 48);
    expect(q.y).toBeGreaterThan(viewport.height - viewport.padding.bottom - 48);
    expect(q.y).toBeLessThan(viewport.height - viewport.padding.bottom);
    const moved = selectedRouteCamera({ point: nearSheet, current, viewport });
    expect(moved.center).toEqual([nearSheet.lon, nearSheet.lat]);
  });

  it('reserves the pill/halo band for selected/context focus and suppresses an impossible band', () => {
    const current = { center: [C[0], C[1]] as [number, number], zoom: 16.2, pitch: 0, bearing: 0 };
    const band = {
      top: viewport.padding.top,
      bottom: 700,
      left: viewport.padding.left,
      right: viewport.width - viewport.padding.right,
      above: ROUTE_FOCUS_PILL_SPACE_PX,
      below: ROUTE_FOCUS_MARKER_SPACE_PX,
    };
    const centrePoint = { lon: C[0], lat: C[1] };
    // Already fully visible: no camera move, and the point satisfies both the pill and halo reservations.
    expect(routeFocusPointVisible(centrePoint, current, viewport, band)).toBe(true);
    const kept = focusRouteCamera({ point: centrePoint, current, viewport, band });
    expect(kept.visible).toBe(true);
    expect(kept.camera).toEqual(current);

    // Off-band point is placed so the pill and halo both stay inside the live band.
    const offBand = { lon: C[0], lat: latOffset(500) };
    const moved = focusRouteCamera({ point: offBand, current, viewport, band });
    expect(moved.visible).toBe(true);
    expect(moved.camera.zoom).toBe(Math.max(current.zoom, ROUTE_SELECTED_ZOOM_FLOOR));
    const q = projectRoutePoint(offBand, moved.camera, viewport);
    expect(q.y - band.above).toBeGreaterThanOrEqual(band.top - 1e-6);
    expect(q.y + band.below).toBeLessThanOrEqual(band.bottom + 1e-6);
    expect(q.x).toBeGreaterThanOrEqual(band.left);
    expect(q.x).toBeLessThanOrEqual(band.right);

    // A full-detent portrait strip cannot hold the marker+pill: keep the camera and report not visible.
    const impossible = { ...band, bottom: band.top + ROUTE_FOCUS_PILL_SPACE_PX + ROUTE_FOCUS_MARKER_SPACE_PX - 1 };
    const suppressed = focusRouteCamera({ point: offBand, current, viewport, band: impossible });
    expect(suppressed.visible).toBe(false);
    expect(suppressed.camera).toEqual(current);
    expect(routeFocusPointVisible(offBand, current, viewport, impossible)).toBe(false);

    // A too-narrow horizontal strip is equally untruthful.
    expect(focusRouteCamera({ point: centrePoint, current, viewport, band: { ...band, right: band.left + 80 } }).visible).toBe(false);
  });

  it('round-trips the north/south cosine projection and reserves the complete pill width', () => {
    const current = { center: [C[0], C[1]] as [number, number], zoom: 16.2, pitch: 0, bearing: 0 };
    // 67 px vertical band: only 1 px more than the pill+halo reservation, so the inverse must be accurate.
    const band = { top: 300, bottom: 367, left: 100, right: 250, above: 44, below: 22, pillHalfWidth: 42 };
    const point = { lon: C[0] + 0.004, lat: latOffset(220) };
    const placed = focusRouteCamera({ point, current, viewport, band });
    expect(placed.visible).toBe(true);
    const q = projectRoutePoint(point, placed.camera, viewport);
    expect(q.x - 42).toBeGreaterThanOrEqual(band.left - 1e-6);
    expect(q.x + 42).toBeLessThanOrEqual(band.right + 1e-6);
    expect(q.y - band.above).toBeGreaterThanOrEqual(band.top - 1e-6);
    expect(q.y + band.below).toBeLessThanOrEqual(band.bottom + 1e-6);
    expect(routeFocusPointVisible(point, placed.camera, viewport, band)).toBe(true);

    // A side column that cannot hold the complete rendered pill is suppressed rather than clipped.
    expect(focusRouteCamera({ point, current, viewport, band: { ...band, right: band.left + 120, pillHalfWidth: 70 } }).visible).toBe(
      false,
    );
    expect(routeFocusPointVisible(point, current, viewport, { ...band, right: band.left + 120, pillHalfWidth: 70 })).toBe(false);
  });
});

describe('route marker hit-testing', () => {
  it('un-taps hidden context/selected markers when the tiny band suppresses focus, but never an ordinary stop at z>=13', () => {
    // A full-detent portrait strip too small for the marker+pill produces no truthful focus band, so the UI
    // hides the context/selected markers (setRouteFocusVisible(false)); the 44 px hit layer must follow.
    const current = { center: [C[0], C[1]] as [number, number], zoom: 16.2, pitch: 0, bearing: 0 };
    const band = {
      top: viewport.padding.top,
      bottom: 700,
      left: viewport.padding.left,
      right: viewport.width - viewport.padding.right,
      above: ROUTE_FOCUS_PILL_SPACE_PX,
      below: ROUTE_FOCUS_MARKER_SPACE_PX,
    };
    const tiny = { ...band, bottom: band.top + ROUTE_FOCUS_PILL_SPACE_PX + ROUTE_FOCUS_MARKER_SPACE_PX - 1 };
    const focus = { lon: C[0], lat: latOffset(500) };
    const focusVisible = focusRouteCamera({ point: focus, current, viewport, band: tiny }).visible;
    expect(focusVisible).toBe(false);

    const hiddenContext = { occ: 2, loc: 'L1', terminal: 1, ctx: 1, sel: 0 };
    const hiddenSelected = { occ: 3, loc: 'L2', terminal: 0, ctx: 0, sel: 1 };
    const ordinary = { occ: 4, loc: 'L3', terminal: 0, ctx: 0, sel: 0 };
    const terminal = { occ: 0, loc: 'L0', terminal: 1, ctx: 0, sel: 0 };

    // Invisible focus: a tap on a hidden context/selected marker must not select it at any zoom,
    // even when the same feature would qualify below z13 as a terminal/context/selected stop.
    for (const zoom of [12, 13, 16]) {
      expect(routeStopHitTestable(hiddenContext, zoom, focusVisible), `hidden context @ z${zoom}`).toBe(false);
      expect(routeStopHitTestable(hiddenSelected, zoom, focusVisible), `hidden selected @ z${zoom}`).toBe(false);
    }
    // A genuinely visible ordinary stop still responds at z>=13 and stays gated below it, focus or no focus.
    expect(routeStopHitTestable(ordinary, 13, focusVisible)).toBe(true);
    expect(routeStopHitTestable(ordinary, 16, focusVisible)).toBe(true);
    expect(routeStopHitTestable(ordinary, 12, focusVisible)).toBe(false);
    // A painted terminal keeps its tap target below z13 while focus is suppressed.
    expect(routeStopHitTestable(terminal, 12, focusVisible)).toBe(true);

    // With focus visible the same markers are tappable exactly as before.
    for (const zoom of [12, 13, 16]) {
      expect(routeStopHitTestable(hiddenContext, zoom, true), `context @ z${zoom}`).toBe(true);
      expect(routeStopHitTestable(hiddenSelected, zoom, true), `selected @ z${zoom}`).toBe(true);
      expect(routeStopHitTestable(ordinary, zoom, true), `ordinary @ z${zoom}`).toBe(zoom >= 13);
    }
    // Features without occurrence/location identity are never tap targets.
    expect(routeStopHitTestable({ ...hiddenContext, loc: '' }, 16, true)).toBe(false);
    expect(routeStopHitTestable({ ...hiddenContext, occ: Number.NaN }, 16, true)).toBe(false);
    expect(routeStopHitTestable(null, 16, true)).toBe(false);
    expect(routeStopHitTestable(undefined, 16, false)).toBe(false);
  });
});

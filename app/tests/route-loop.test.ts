import { describe, it, expect } from 'vitest';
import { loopAfterLastStop, LOOP_MAX_STOPS } from '../src/core/route-loop';
import { buildRouteDetail } from '../src/core/route-detail';
import { routeLoopArrivalRequest, matchRouteArrivals, withRouteLoopArrivals, type RouteArrivals } from '../src/core/route-arrivals';
import { routeMapFeatures } from '../src/core/route-map';
import { renderRouteSheetHtml } from '../src/ui/route-detail';
import type { ArrivalsResult, Direction, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

// Metres to degrees near Taipei, so the fixtures read as distances.
const N = 1 / 111_195,
  E = 1 / (111_195 * Math.cos((25 * Math.PI) / 180));
const at = (id: string, name: string, eastM: number, northM: number): StopLocation => ({
  id,
  name,
  address: '',
  lat: 25 + northM * N,
  lon: 121.5 + eastM * E,
  bearing: '',
});
const visits = (direction: Direction, ids: string[], locations: Record<string, StopLocation>): RouteVisit[] =>
  ids.map((id, seq) => ({
    routeId: 'tpe:R1',
    stopId: `tpe:S${direction}-${seq}`,
    direction,
    seq,
    locationId: id,
    name: locations[id]!.name,
  }));

/** Shaped like R29: westbound along a road to 終點 (west side), a loop 甲 → 乙 around the block, then back east from 終點's east side. */
function r29(o: { loop?: string[]; startM?: number } = {}): StaticIndex {
  const locations: Record<string, StopLocation> = {
    A: at('A', '起點', 1000, 0),
    B: at('B', '中途', 500, 0),
    T: at('T', '終點', 0, 0),
    L1: at('L1', '甲', -50, -(o.startM ?? 200)),
    L2: at('L2', '乙', -300, -400),
    T2: at('T2', '終點', 100, 10),
    B2: at('B2', '中途', 500, 10),
    A2: at('A2', '起點', 1000, 10),
  };
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '紅29', departure: '起點', destination: '終點', operator: '' } },
    visitsByLocation: {},
    sequences: {
      'tpe:R1:0': visits(0, ['A', 'B', 'T'], locations),
      'tpe:R1:1': visits(1, [...(o.loop ?? ['L1', 'L2']), 'T2', 'B2', 'A2'], locations),
    },
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

describe('loop after the last stop', () => {
  it('finds the loop the source lists at the start of the other direction (R29)', () => {
    expect(loopAfterLastStop(r29(), 'tpe:R1', 0)).toBe(2);
    // The other direction ends at 起點 and the outbound starts there too, with no loop between: nothing to add.
    expect(loopAfterLastStop(r29(), 'tpe:R1', 1)).toBe(0);
  });
  it('is not a loop when the other direction starts at the last stop (a plain turnaround)', () => {
    expect(loopAfterLastStop(r29({ loop: [] }), 'tpe:R1', 0)).toBe(0);
  });
  it('is not a loop when the other direction starts far away or never comes back to the last stop', () => {
    expect(loopAfterLastStop(r29({ startM: 900 }), 'tpe:R1', 0)).toBe(0);
    const idx = r29();
    idx.sequences['tpe:R1:1'] = visits(1, ['L1', 'L2', 'B2', 'A2'], idx.locations);
    expect(loopAfterLastStop(idx, 'tpe:R1', 0)).toBe(0);
  });
  it('is not a loop when a loop stop is already on this direction', () => {
    expect(loopAfterLastStop(r29({ loop: ['L1', 'B'] }), 'tpe:R1', 0)).toBe(0);
  });
  it('caps the loop length', () => {
    const idx = r29();
    const extra = Array.from({ length: LOOP_MAX_STOPS + 1 }, (_, i) => at(`X${i}`, `繞${i}`, -100 - i * 20, -200));
    for (const l of extra) idx.locations[l.id] = l;
    idx.sequences['tpe:R1:1'] = visits(1, [...extra.map(l => l.id), 'T2', 'B2'], idx.locations);
    expect(loopAfterLastStop(idx, 'tpe:R1', 0)).toBe(0);
  });

  it('route detail carries the loop separately, with the other direction occurrences', () => {
    const d = buildRouteDetail(r29(), 'tpe:R1')!;
    expect(d.directions[0].stops.map(s => s.locationId)).toEqual(['A', 'B', 'T']);
    expect(d.directions[0].loop?.direction).toBe(1);
    expect(d.directions[0].loop?.stops.map(s => [s.locationId, s.occurrence])).toEqual([
      ['L1', 0],
      ['L2', 1],
    ]);
    expect(d.directions[0].loop?.rejoin.locationId).toBe('T2');
    expect(d.directions[1].loop).toBeNull();
  });

  it('lists the loop after the last stop, without a 末站 tag on the source last stop', () => {
    const d = buildRouteDetail(r29(), 'tpe:R1')!;
    const html = renderRouteSheetHtml(d, { direction: 0 }, null, 'zh-Hant');
    const names = [...html.matchAll(/class="rd-name">([^<]+)</g)].map(m => m[1]);
    expect(names).toEqual(['起點', '中途', '終點', '甲', '乙']);
    expect(html).toContain('data-loop-dir="1" data-loop-occ="0"');
    expect(html).not.toContain('class="rd-stop rd-loop-stop" data-stop-id'); // loop rows never carry this direction's occurrence
    expect(html.match(/末站/g)).toBeNull();
    expect(html).toContain('站序（3 站）'); // the count is the source's own sequence
  });

  it('matches loop arrivals from the other direction', () => {
    const d = buildRouteDetail(r29(), 'tpe:R1')!;
    const req = routeLoopArrivalRequest(d, 0)!;
    expect(req.scope).toEqual({ routeId: 'tpe:R1', direction: 1 });
    expect(req.locationIds).toEqual(['L1', 'L2']);
    expect(routeLoopArrivalRequest(d, 1)).toBeNull();
    const result = {
      sourceUpdatedAt: 1000,
      simulated: false,
      arrivals: [
        { routeId: 'tpe:R1', direction: 1, stopId: 'tpe:S1-1', locationId: 'L2', status: 'eta', etaSeconds: 300, sourceUpdatedAt: 1000 },
        { routeId: 'tpe:R1', direction: 1, stopId: 'tpe:S1-2', locationId: 'T2', status: 'eta', etaSeconds: 400, sourceUpdatedAt: 1000 },
      ],
    } as unknown as ArrivalsResult;
    expect(Object.keys(matchRouteArrivals(req, result).byOccurrence)).toEqual(['1']);
  });

  it('draws the loop on the map in the loop direction, with tappable markers but none at the rejoining platform', () => {
    const idx = r29();
    const d = buildRouteDetail(idx, 'tpe:R1')!;
    const f = routeMapFeatures({
      sequence: d.directions[0].stops,
      locations: idx.locations,
      direction: 0,
      loop: { direction: 1, sequence: d.directions[1].stops, count: 2 },
    });
    const loopLines = [...f.line.features, ...f.approx.features].filter(x => x.properties!.dir === 1);
    expect(loopLines).toHaveLength(3); // last stop → 甲 (dashed join), 甲 → 乙, 乙 → 終點 (east side)
    const loopStops = f.stops.features.filter(x => x.properties!.ldir === 1);
    expect(loopStops.map(x => [x.properties!.loc, x.properties!.occ])).toEqual([
      ['L1', 0],
      ['L2', 1],
    ]);
  });
});

describe('loop rows when only the loop request fails (#265)', () => {
  const t0 = Date.UTC(2026, 11, 3, 4);
  const d = buildRouteDetail(r29(), 'tpe:R1')!;
  const req = routeLoopArrivalRequest(d, 0)!;
  const main = (at: number): RouteArrivals => ({
    sourceUpdatedAt: at,
    simulated: false,
    fetchedAt: at,
    byOccurrence: { 0: { status: 'eta', etaSeconds: 600 } },
  });
  const loopReply = (at: number, rowClock?: number | null) =>
    ({
      provider: 'p',
      simulated: false,
      sourceUpdatedAt: at,
      fetchedAt: at,
      arrivals: [
        {
          routeId: 'tpe:R1',
          direction: 1,
          stopId: 'tpe:S1-1',
          locationId: 'L2',
          status: 'eta',
          etaSeconds: 300,
          ...(rowClock !== undefined ? { sourceUpdatedAt: rowClock } : {}),
        },
      ],
    }) as unknown as ArrivalsResult;
  const sheet = (arrivals: RouteArrivals, now: number, lang: 'zh-Hant' | 'en' = 'zh-Hant') =>
    renderRouteSheetHtml(d, { direction: 0 }, { ...arrivals, now }, lang);
  const loopRow = (html: string) => html.match(/<li class="rd-li loop[^"]*" data-loop-dir="1" data-loop-occ="1">[\s\S]*?<\/li>/)?.[0] ?? '';

  it('a successful loop reply gives each loop row its own clock', () => {
    const merged = withRouteLoopArrivals(main(t0), req, loopReply(t0 - 5000), null);
    expect(merged.loopByOccurrence).toEqual({ 1: { status: 'eta', etaSeconds: 300, sourceUpdatedAt: t0 - 5000 } });
    expect(merged.loopFetchedAt).toBe(t0 - 5000);
    expect(merged.loopFailed).toBeUndefined();
    expect(withRouteLoopArrivals(main(t0), req, loopReply(t0, t0 - 9000), null).loopByOccurrence?.[1]?.sourceUpdatedAt).toBe(t0 - 9000);
    expect(withRouteLoopArrivals(main(t0), null, null, null)).toEqual(main(t0));
  });

  it('keeps the previous loop rows with their own clock and says how old they are', () => {
    const first = withRouteLoopArrivals(main(t0), req, loopReply(t0), null);
    const second = withRouteLoopArrivals(main(t0 + 30_000), req, 'failed', first);
    expect(second.loopFailed).toBe(true);
    expect(second.loopByOccurrence).toEqual(first.loopByOccurrence);
    expect(second.loopFetchedAt).toBe(t0);
    expect(second.fetchedAt).toBe(t0 + 30_000);
    const third = withRouteLoopArrivals(main(t0 + 60_000), req, 'failed', second); // failing again keeps the same rows and fetch time
    expect(third.loopByOccurrence).toEqual(first.loopByOccurrence);
    expect(third.loopFetchedAt).toBe(t0);

    const zh = sheet(second, t0 + 31_000);
    expect(zh).toContain('繞行段到站時間更新失敗，顯示 31 秒前取得的資料');
    expect(loopRow(zh)).toContain('4 分'); // the kept row ages from its own clock (300 s - 31 s)
    expect(sheet(second, t0 + 31_000, 'en')).toContain('Loop arrival update failed; showing data fetched 31 seconds ago');
    const recovered = withRouteLoopArrivals(main(t0 + 90_000), req, loopReply(t0 + 90_000), third);
    expect(sheet(recovered, t0 + 90_000)).not.toContain('繞行段到站時間');
  });

  it('kept loop rows go stale on their own clock even while the main rows are fresh', () => {
    const kept = withRouteLoopArrivals(main(t0 + 600_000), req, 'failed', withRouteLoopArrivals(main(t0), req, loopReply(t0), null));
    const html = sheet(kept, t0 + 600_000);
    expect(loopRow(html)).not.toContain('分');
    expect(html).toContain('繞行段到站時間更新失敗，顯示 600 秒前取得的資料');
  });

  it('with no earlier loop rows the loop is marked unavailable, never silently blank', () => {
    const merged = withRouteLoopArrivals(main(t0), req, 'failed', null);
    expect(merged.loopByOccurrence).toBeUndefined();
    expect(sheet(merged, t0)).toContain('繞行段到站時間暫時無法取得');
    expect(sheet(merged, t0, 'en')).toContain('Loop arrival times are unavailable right now');
  });
});

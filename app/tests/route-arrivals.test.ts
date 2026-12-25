import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildRouteDetail } from '../src/core/route-detail';
import { matchRouteArrivals, routeArrivalRequest } from '../src/core/route-arrivals';
import { FRESH_MS, STALE_MS, SKEW_TOLERANCE_MS, etaLabel } from '../src/core/status';
import type { Arrival, ArrivalsResult, Direction, RouteVisit, StaticIndex } from '../src/core/types';
import { parseArrivals, type Feed, type RawEta } from '../src/data/taipei-parse';
import { renderRouteSheetHtml, type RouteArrivalPhase, type RouteSheetArrivals } from '../src/ui/route-detail';

const t0 = Date.UTC(2026, 10, 20, 12);
const routeId = 'tpe:R1',
  ntpcId = 'ntpc:R1';
const visit = (seq: number, stopId: number, location = seq, direction: Direction = 0, route = routeId): RouteVisit => ({
  routeId: route,
  direction,
  seq,
  stopId: `${route.split(':')[0]}:S${stopId}`,
  locationId: `tpe:L${location}`,
  name: `Stop ${seq}`,
});
function indexOf(visits: RouteVisit[]): StaticIndex {
  const index: StaticIndex = {
    version: 1,
    builtAt: t0,
    sourceUpdatedAt: '',
    locations: {},
    routes: {},
    sequences: {},
    visitsByLocation: {},
    stats: { visits: visits.length, droppedVisits: 0, syntheticLocations: 0 },
  };
  for (const v of visits) {
    index.routes[v.routeId] = { id: v.routeId, name: '1', departure: 'A', destination: 'B', operator: '' };
    index.locations[v.locationId] = { id: v.locationId, name: v.name, lat: 25, lon: 121, bearing: '', address: '' };
    (index.sequences[`${v.routeId}:${v.direction}`] ??= []).push(v);
    (index.visitsByLocation[v.locationId] ??= []).push(v);
  }
  return index;
}
const arrival = (v: RouteVisit, etaSeconds = 150, more: Partial<Arrival> = {}): Arrival => ({
  ...v,
  key: v.stopId,
  routeName: '1',
  destination: 'B',
  nextStop: null,
  status: 'eta',
  etaSeconds,
  ...more,
});
const result = (arrivals: Arrival[]): ArrivalsResult => ({ provider: 'p', simulated: false, sourceUpdatedAt: t0, fetchedAt: t0, arrivals });

describe('route arrival identity', () => {
  it('says when the direction asked for has neither a live feed nor a timetable', () => {
    const here = visit(0, 10),
      back = visit(0, 20, 5, 1);
    const request = routeArrivalRequest(buildRouteDetail(indexOf([here, back]), routeId)!, 0);
    const none = { status: 'no_data', etaSeconds: null, tier: 'scheduled' } as const;
    expect(matchRouteArrivals(request, result([arrival(here, 0, { ...none, fallback: 'nothing' })]))).toMatchObject({
      byOccurrence: {},
      noTimes: true,
    });
    expect(matchRouteArrivals(request, result([arrival(here, 0, { ...none, fallback: 'failed' })]))).not.toHaveProperty('noTimes');
    expect(matchRouteArrivals(request, result([arrival(here), arrival(back, 0, { ...none, fallback: 'nothing' })]))).not.toHaveProperty(
      'noTimes',
    );
  });

  it('deduplicates boarding sides and accepts only exact routes, directions and unambiguous stop keys', () => {
    const first = visit(0, 10),
      repeatedSide = visit(1, 11, 0);
    const sameStopId = visit(2, 12),
      sameStopIdAgain = visit(3, 12);
    const branchA = visit(4, 13, 4),
      branchB = visit(4, 14, 5);
    const ambiguousDirection = visit(5, 15, 6),
      otherDirection = visit(0, 15, 6, 1);
    const blank = visit(6, 16, 7);
    const ix = indexOf([
      first,
      repeatedSide,
      sameStopId,
      sameStopIdAgain,
      branchA,
      branchB,
      ambiguousDirection,
      otherDirection,
      blank,
      visit(1, 21, 8, 1),
    ]);
    const request = routeArrivalRequest(buildRouteDetail(ix, routeId)!, 0);
    expect(request.locationIds).toEqual(['tpe:L0', 'tpe:L2', 'tpe:L3', 'tpe:L4', 'tpe:L5', 'tpe:L6', 'tpe:L7']);
    const matched = matchRouteArrivals(
      request,
      result([
        arrival(first, 50),
        arrival(repeatedSide, 360),
        ...[sameStopId, sameStopIdAgain, branchA, branchB, ambiguousDirection, otherDirection].map(v => arrival(v)),
        arrival(first, 900, { routeId: 'tpe:R2' }), // same public route label
        arrival(first, 900, { direction: 1 }),
        arrival(first, 900, { locationId: blank.locationId }),
        arrival(blank, 0, { status: 'no_data' }),
      ]),
    );
    expect(matched.byOccurrence).toEqual({ 0: { status: 'eta', etaSeconds: 50 }, 1: { status: 'eta', etaSeconds: 360 } });
  });
});

describe('route ETA presentation', () => {
  const detail = buildRouteDetail(indexOf(Array.from({ length: 8 }, (_, i) => visit(i, i))), routeId)!;
  const view = (arrivals: RouteSheetArrivals | null, lang: 'en' | 'zh-Hant' = 'en') =>
    renderRouteSheetHtml(detail, { direction: 0, contextOccurrence: 0, selectedOccurrence: 1, selectedExpanded: true }, arrivals, lang);

  it('says how long ago a last bus was due, on the opened row and in the names', () => {
    const late = { status: 'last_bus_gone', etaSeconds: null, inferred: true, scheduledAt: t0 - 15 * 60_000 } as const;
    const byOccurrence = { 1: late, 2: { ...late, tier: 'scheduled' } as const, 3: { ...late, scheduledAt: undefined } };
    const html = view({ now: t0, sourceUpdatedAt: t0, byOccurrence });
    expect(html.match(/<p class="rd-expand-meta rd-overdue">[^<]*/g)).toEqual([
      '<p class="rd-expand-meta rd-overdue">Due 15 min ago by the timetable',
    ]);
    expect(html.match(/Last bus late\/gone, due 15 min ago by the timetable/g)).toHaveLength(2);
    expect(view({ now: t0, sourceUpdatedAt: t0, byOccurrence }, 'zh-Hant')).toContain('末班誤點或已過，表定 15 分前到站');
  });
  it('renders every status in both languages and uses prominence only for context or selected ETAs', () => {
    const arrivals: RouteSheetArrivals = {
      now: t0,
      sourceUpdatedAt: t0,
      byOccurrence: {
        0: { status: 'eta', etaSeconds: 60 },
        1: { status: 'eta', etaSeconds: 61 },
        2: { status: 'eta', etaSeconds: 420 },
        3: { status: 'not_departed', etaSeconds: null },
        4: { status: 'skipped', etaSeconds: null },
        5: { status: 'last_bus_gone', etaSeconds: null },
        6: { status: 'not_in_service', etaSeconds: null },
        7: { status: 'no_data', etaSeconds: null },
      },
    };
    const en = view(arrivals),
      zh = view({ ...arrivals, simulated: true }, 'zh-Hant');
    expect(en).toContain('rd-eta arriving major">Arriving<');
    expect(en).toContain('rd-eta minutes major">1 min<');
    expect(en).toContain('rd-eta minutes">7 min<');
    expect(en).toContain('rd-eta skipped">Skipped<');
    for (const [html, labels] of [
      [en, ['Not departed', 'Last bus gone', 'Not operating today', 'No data']],
      [zh, ['即將進站', '7 分', '未發車', '不停靠', '末班已過', '今日未營運', '無資料']],
    ] as const) {
      for (const text of labels) expect(html).toContain(`>${text}<`);
      expect(html).not.toMatch(/<s>|rd-rail.*arriving|🚌/);
    }
    expect(en).toContain('Next arrivals by stop');
    expect(zh).toContain('模擬到站時間');
  });

  it('says why a row has no time: no data, or the grey placeholder while times are on their way', () => {
    const now = t0 + 10 * 60_000;
    const old: RouteSheetArrivals = { now, sourceUpdatedAt: t0, fetchedAt: t0, byOccurrence: { 0: { status: 'eta', etaSeconds: 420 } } };
    const html = (arrivalPhase?: RouteArrivalPhase, arrivals = old) =>
      renderRouteSheetHtml(detail, { direction: 0, contextOccurrence: 0, selectedOccurrence: 1, arrivalPhase }, arrivals, 'zh-Hant');
    // After the phone was locked: what is held is old, and new times are coming.
    expect(html('refreshing').match(/rd-eta-skeleton/g)).toHaveLength(8);
    expect(html('refreshing')).not.toContain('無資料');
    const fresh: RouteSheetArrivals = { ...old, sourceUpdatedAt: now };
    expect(html(undefined, fresh).match(/rd-eta status">無資料</g)).toHaveLength(7);
    expect(html(undefined, fresh)).toContain('第 3 站，Stop 2，無資料');
    // A notice above says why for the whole list.
    for (const h of [html(), html('error'), html('offline'), html(undefined, { ...fresh, noTimes: true })])
      expect(h).not.toContain('無資料');
  });

  it('tags the last bus on the next-bus line, the pinned card and the rider’s own stop, and says it on every row', () => {
    const last = { status: 'eta' as const, etaSeconds: 420, last: true as const };
    const html = view({ now: t0, sourceUpdatedAt: t0, byOccurrence: { 0: last, 1: last, 2: last } });
    expect(html.match(/class="last-bus"/g)).toHaveLength(3);
    expect(html).toContain('Stop 3, Stop 2, 7 min, last bus');
  });

  it('ages ETAs from each source clock and hides them for stale, absent or implausible timestamps', () => {
    const ready: RouteSheetArrivals = { now: t0, sourceUpdatedAt: t0, byOccurrence: { 0: { status: 'eta', etaSeconds: 420 } } };
    expect(view(ready)).toContain('7 min');
    expect(view({ ...ready, now: t0 + FRESH_MS + 1 })).toContain('rd-eta minutes major aging">5 min<');
    const stale = view({ ...ready, now: t0 + STALE_MS + 1 });
    expect(stale).not.toContain('rd-eta');
    expect(stale).toContain('Arrival times haven’t updated in 5 min');
    // No clock says so; a clock ahead of the device gets the device-clock advice, as the stop sheet's notice does (#264).
    for (const [sourceUpdatedAt, text] of [
      [null, 'source update time unknown'],
      [t0 + SKEW_TOLERANCE_MS + 1, 'Arrival times unavailable (check the device clock)'],
    ] as const) {
      const unknown = view({ ...ready, byOccurrence: { 0: { status: 'eta', etaSeconds: 420, sourceUpdatedAt } } });
      expect(unknown).not.toContain('rd-eta');
      expect(unknown).toContain(text);
    }
    // A side mixing a missing clock and an ahead one reads the same whichever row comes first.
    for (const order of [
      [null, t0 + SKEW_TOLERANCE_MS + 1],
      [t0 + SKEW_TOLERANCE_MS + 1, null],
    ]) {
      const byOccurrence = Object.fromEntries(
        order.map((sourceUpdatedAt, i) => [i, { status: 'eta' as const, etaSeconds: 420, sourceUpdatedAt }]),
      );
      expect(view({ ...ready, byOccurrence })).toContain('source update time unknown');
    }
    expect(view(null)).not.toContain('rd-arrivals-stale'); // no response yet
  });
});

const nStops = 60;
const largeRoute = Array.from({ length: nStops }, (_, i) => visit(i, i + 1));
const feedOf = (rows: RawEta[]): Feed<RawEta> => ({ EssentialInfo: { UpdateTime: '2026/11/20 20:00:00' }, BusInfo: rows });
const row = (Visit: RouteVisit): RawEta => ({ RouteID: 1, StopID: Number(Visit.stopId.split(':S')[1]), EstimateTime: 120, GoBack: '1' });

describe('one batched worker poll', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('scans the city ETA rows once and returns at most the route sequence, using direction from the static index', () => {
    const otherDirection = visit(0, 70, 0, 1);
    const index = indexOf([...largeRoute, otherDirection, visit(0, 1, 0, 0, 'tpe:R2')]);
    const sample = [...largeRoute, otherDirection].map(row);
    for (let i = 0; i < 3000; i++) sample.push({ RouteID: 2, StopID: i, EstimateTime: 0, GoBack: '0' });
    let visits = 0;
    const feed = feedOf(
      sample.map(e => ({
        ...e,
        get RouteID() {
          visits++;
          return e.RouteID;
        },
      })),
    );
    const res = parseArrivals(
      index,
      largeRoute.map(v => v.locationId),
      feed,
      'p',
      false,
      t0,
      undefined,
      { routeId, direction: 0 },
    );
    expect(visits).toBe(sample.length);
    expect(res.arrivals).toHaveLength(nStops);
    expect(res.arrivals.every(a => a.routeId === routeId && a.direction === 0 && a.etaSeconds === 120)).toBe(true);
  });

  it('uses one shared Taipei download or one New Taipei download for 60 stops at mixed-source locations', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    const ntpcRoute = largeRoute.map((v, i) => visit(i, 101 + i, i, 0, ntpcId));
    const index = indexOf([...largeRoute, ...ntpcRoute, visit(0, 999, 0, 0, 'ntpc:R2')]);
    const requests: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const u = new URL(url);
        requests.push(u);
        if (u.pathname.endsWith('long-route-index.json')) return new Response(JSON.stringify(index));
        if (u.pathname === '/blobbus/GetEstimateTime.gz') return new Response(JSON.stringify(feedOf(largeRoute.map(row))));
        if (u.pathname === '/ntpcbus/GetEstimateTime.gz')
          return new Response(
            JSON.stringify(
              feedOf(
                ntpcRoute.map(v => ({
                  ...row(v),
                  EstimateTime: 500,
                  GoBack: '2',
                })),
              ),
            ),
          );
        throw new Error(`unexpected worker request: ${u.href}`);
      }),
    );
    const replies = new Map<number, { ok?: ArrivalsResult; error?: string }>();
    const worker = {
      onmessage: (_ev: { data: object }) => Promise.resolve(),
      postMessage: (m: { id: number; n?: number; ok?: ArrivalsResult & { head?: unknown }; error?: string; event?: string }) => {
        replies.set(m.id, m);
        // the page acks each index message (data/worker-protocol.ts), or the next waits for the ack timeout
        if (m.event === 'index-part' || m.ok?.head) queueMicrotask(() => void worker.onmessage({ data: { op: 'index-ack', n: m.n } }));
      },
    };
    vi.stubGlobal('self', worker);
    await import('../src/data/worker');
    await worker.onmessage({ data: { id: 0, op: 'init', fixture: 'long', seedUrl: 'https://fixture.invalid/' } });
    expect(replies.get(0)?.error).toBeUndefined();
    requests.length = 0;
    const ask = async (id: number, rid: string) => {
      await worker.onmessage({
        data: { id, op: 'arrivals', locationIds: largeRoute.map(v => v.locationId), scope: { routeId: rid, direction: 0 } },
      });
      expect(replies.get(id)?.error).toBeUndefined();
      return replies.get(id)?.ok;
    };
    const [taipei, concurrent] = await Promise.all([ask(1, routeId), ask(2, routeId)]);
    expect(taipei?.arrivals).toHaveLength(nStops);
    expect(taipei?.sourceUpdatedAt).toBe(t0);
    expect(concurrent?.arrivals).toHaveLength(nStops);
    expect((await ask(3, routeId))?.fromReuse).toBe(true);
    expect(requests.map(u => u.pathname)).toEqual(['/blobbus/GetEstimateTime.gz']);

    const ntpc = await ask(4, ntpcId);
    expect(ntpc?.arrivals).toHaveLength(nStops);
    expect(ntpc?.arrivals.every(a => a.etaSeconds === 500)).toBe(true);
    expect(ntpc?.sourceUpdatedAt).toBe(t0);
    expect(ntpc?.arrivals[0]?.sourceUpdatedAt).toBe(ntpc?.sourceUpdatedAt);
    await worker.onmessage({ data: { id: 5, op: 'arrivals', locationIds: [largeRoute[0]!.locationId] } });
    expect(replies.get(5)?.ok?.arrivals).toEqual(
      expect.arrayContaining([expect.objectContaining({ routeId: ntpcId, etaSeconds: 500, sourceUpdatedAt: t0 })]),
    );
    expect(requests.map(u => u.pathname + u.search)).toEqual(['/blobbus/GetEstimateTime.gz', '/ntpcbus/GetEstimateTime.gz']);
  });
});

describe('-4 at a stop the route does not serve today (#285)', () => {
  const stops = Array.from({ length: 4 }, (_, i) => visit(i, i + 1));
  const back = visit(0, 9, 9, 1);
  const index = indexOf([...stops, back]);
  const locations = stops.map(v => v.locationId);
  const tpe = (codes: (number | null)[], backCode?: number) =>
    parseArrivals(
      index,
      [...locations, back.locationId],
      feedOf([
        ...stops.flatMap((v, i) => (codes[i] === null ? [] : [{ ...row(v), EstimateTime: codes[i]! }])),
        ...(backCode === undefined ? [] : [{ ...row(back), EstimateTime: backCode }]),
      ]),
      'p',
      false,
      t0,
    );
  const labels = (res: ArrivalsResult, lang: 'en' | 'zh-Hant' = 'zh-Hant') =>
    res.arrivals.filter(a => a.direction === 0).map(a => etaLabel(a, res.sourceUpdatedAt, t0, lang).text);

  it('says the stop has no service when the same route direction runs today, in both languages', () => {
    const res = tpe([300, -4, -1, -3]);
    expect(res.arrivals.find(a => a.stopId === stops[1]!.stopId)).toMatchObject({ status: 'not_in_service', routeServedToday: true });
    const at = (r: ArrivalsResult) =>
      etaLabel(
        r.arrivals.find(a => a.stopId === stops[1]!.stopId)!,
        r.sourceUpdatedAt,
        r.fetchedAt,
        'en',
      );
    expect(labels(res).slice(1)).toEqual(['本站今日無班次', '未發車', '末班已過']);
    expect(at(res).text).toBe('No service at this stop today');
  });

  it('keeps the verbatim 今日未營運 when no stop of the route direction shows it running', () => {
    for (const codes of [
      [-4, -4, -4, -4],
      [-4, -4, null, -4], // a missing row is not evidence of service
      [-4, -4, -2, -4], // nor is a stop that buses always pass by
    ]) {
      const res = tpe(codes, 300); // the other direction runs: not this direction's evidence
      const ours = res.arrivals.filter(a => a.direction === 0 && a.status === 'not_in_service');
      expect(ours.length).toBeGreaterThan(0);
      expect(ours.every(a => a.routeServedToday === undefined)).toBe(true);
      expect(labels(res, 'en').filter(t => t === 'Not operating today')).toEqual(ours.map(() => 'Not operating today'));
    }
  });

  it('does not change -1 or any other code', () => {
    const res = tpe([-1, -2, -3, 30]);
    expect(res.arrivals.every(a => a.routeServedToday === undefined)).toBe(true);
    expect(labels(res)).toEqual(['未發車', '交管不停靠', '末班已過', '進站中']);
  });

  it('decides from the whole sequence when the request is scoped to the route', () => {
    const res = parseArrivals(
      index,
      [stops[2]!.locationId],
      feedOf(stops.map((v, i) => ({ ...row(v), EstimateTime: [120, -1, -4, -4][i]! }))),
      'p',
      false,
      t0,
      undefined,
      { routeId, direction: 0 },
    );
    expect(res.arrivals).toHaveLength(1);
    expect(res.arrivals[0]).toMatchObject({ status: 'not_in_service', routeServedToday: true });
  });

  it('reads New Taipei rows the same way, counting only confirmed estimates', () => {
    const ntpcStops = Array.from({ length: 3 }, (_, i) => visit(i, i + 1, 20 + i, 0, ntpcId));
    const ntpcIndex = indexOf(ntpcStops);
    const snapshot = (seconds: number[], expiresAt?: number) => ({
      sourceUpdatedAt: t0,
      estimates: new Map(
        ntpcStops.map((v, i) => [
          `${v.routeId}|${v.stopId}`,
          { seconds: seconds[i]!, sourceUpdatedAt: t0, ...(i === 0 && expiresAt ? { expiresAt } : {}) },
        ]),
      ),
    });
    const at = (snap: ReturnType<typeof snapshot>) =>
      parseArrivals(ntpcIndex, [ntpcStops[1]!.locationId], null, 'p', false, t0, snap).arrivals[0]!;
    expect(at(snapshot([600, -4, -4]))).toMatchObject({ status: 'not_in_service', routeServedToday: true });
    expect(at(snapshot([600, -4, -4], t0 - 1)).routeServedToday).toBeUndefined(); // the only running row has expired: unconfirmed
  });

  it('carries the flag to the route sheet, which shows the softer copy', () => {
    const detail = buildRouteDetail(indexOf(Array.from({ length: 3 }, (_, i) => visit(i, i))), routeId)!;
    const html = (lang: 'en' | 'zh-Hant', routeServedToday?: true) =>
      renderRouteSheetHtml(
        detail,
        { direction: 0, contextOccurrence: 0, selectedOccurrence: 1, selectedExpanded: true },
        {
          now: t0,
          sourceUpdatedAt: t0,
          byOccurrence: {
            0: { status: 'eta', etaSeconds: 420 },
            1: { status: 'not_in_service', etaSeconds: null, ...(routeServedToday ? { routeServedToday } : {}) },
          },
        },
        lang,
      );
    expect(html('zh-Hant', true)).toContain('>本站今日無班次<');
    expect(html('en', true)).toContain('>No service at this stop today<');
    expect(html('en')).toContain('>Not operating today<');
    const request = routeArrivalRequest(detail, 0)!;
    const matched = matchRouteArrivals(
      request,
      result([arrival(visit(1, 1), 0, { status: 'not_in_service', etaSeconds: null, routeServedToday: true })]),
    );
    expect(matched.byOccurrence[1]).toMatchObject({ status: 'not_in_service', routeServedToday: true });
  });
});

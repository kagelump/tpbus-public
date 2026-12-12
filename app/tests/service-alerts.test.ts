// core/service-alerts.ts: which service alerts apply to a boarding place or a route's direction right now.
import { describe, expect, it } from 'vitest';
import {
  alertBook,
  alertsAtLocation,
  alertsOnRoute,
  isActive,
  mergeAlerts,
  NO_LOCATION_ALERTS,
  type ServiceAlert,
} from '../src/core/service-alerts';
import type { RouteVisit } from '../src/core/types';

const T0 = Date.parse('2026-12-12T04:00:00Z'); // noon in Taipei
const H = 3600_000;
const alert = (o: Partial<ServiceAlert> & Pick<ServiceAlert, 'sourceId'>): ServiceAlert => ({
  key: `${o.sourceId}|${o.title ?? `notice ${o.sourceId}`}`,
  title: `notice ${o.sourceId}`,
  start: T0 - H,
  end: T0 + H,
  stopIds: [],
  routes: [],
  ...o,
});
const visit = (routeId: string, stopId: string, direction: 0 | 1 = 0): RouteVisit => ({
  routeId,
  stopId,
  direction,
  seq: 1,
  locationId: 'tpe:L1',
  name: '站',
});

describe('isActive', () => {
  it('holds from start through the end minute, and open ends stay open', () => {
    const a = { start: T0, end: T0 + H };
    expect(isActive(a, T0 - 1)).toBe(false);
    expect(isActive(a, T0)).toBe(true);
    expect(isActive(a, T0 + H + 59_000)).toBe(true); // "23:59" holds through 23:59:59
    expect(isActive(a, T0 + H + 60_000)).toBe(false);
    expect(isActive({ start: null, end: null }, T0)).toBe(true);
  });
});

describe('mergeAlerts', () => {
  it('joins one alert from both cities into one, with the union of their stops', () => {
    const tpe = alert({ sourceId: '20863', title: '五叉陸橋拆除工程', stopIds: ['tpe:S1', 'tpe:S2'] });
    const ntpc = alert({ sourceId: '20863', title: '五叉陸橋拆除工程', stopIds: ['ntpc:S1'], end: T0 + 2 * H });
    const other = alert({ sourceId: '20863', title: '另一則', stopIds: ['ntpc:S9'] });
    const merged = mergeAlerts([[tpe], [ntpc, other]]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.stopIds).toEqual(['tpe:S1', 'tpe:S2', 'ntpc:S1']);
    expect(merged[0]!.end).toBe(T0 + 2 * H);
    expect(tpe.stopIds).toEqual(['tpe:S1', 'tpe:S2']); // inputs untouched
  });
});

describe('alertsAtLocation', () => {
  const book = alertBook([
    alert({ sourceId: '1', title: '取消停靠', stopIds: ['tpe:S10'] }),
    alert({ sourceId: '2', title: '停駛', routes: [{ routeId: 'tpe:R7', direction: null }] }),
    alert({ sourceId: '3', title: '已過期', stopIds: ['tpe:S10'], end: T0 - 2 * H }),
    alert({ sourceId: '4', title: '尚未開始', stopIds: ['tpe:S10'], start: T0 + 2 * H, end: T0 + 4 * H }),
    alert({ sourceId: '5', title: '只限返程', routes: [{ routeId: 'tpe:R8', direction: 1 }] }),
    alert({ sourceId: '6', title: '新北站', stopIds: ['ntpc:S11'] }),
  ]);
  it('shows the active alerts naming a stop or route served here, and which visits they cover', () => {
    const at = alertsAtLocation(book, [visit('tpe:R5', 'tpe:S10'), visit('tpe:R7', 'tpe:S12'), visit('tpe:R8', 'tpe:S13', 0)], T0);
    expect(at.alerts.map(x => [x.alert.sourceId, x.routeIds])).toEqual([
      ['1', ['tpe:R5']],
      ['2', ['tpe:R7']],
    ]);
    expect([...at.visits].sort()).toEqual(['tpe:R5|tpe:S10', 'tpe:R7|tpe:S12']);
  });
  it('skips expired and future alerts, unrelated stops and the other direction', () => {
    expect(alertsAtLocation(book, [visit('tpe:R9', 'tpe:S99'), visit('tpe:R8', 'tpe:S13', 0)], T0)).toBe(NO_LOCATION_ALERTS);
    expect(alertsAtLocation(book, [visit('tpe:R5', 'tpe:S10')], T0 + 3 * H).alerts.map(x => x.alert.sourceId)).toEqual(['4']);
  });
  it('never matches a New Taipei stop to a Taipei one by number', () => {
    expect(alertsAtLocation(book, [visit('tpe:R1', 'tpe:S11')], T0)).toBe(NO_LOCATION_ALERTS);
    expect(alertsAtLocation(book, [visit('ntpc:R1', 'ntpc:S11')], T0).alerts).toHaveLength(1);
  });
  it('shows one notice when two alerts carry the same text, with the routes of both', () => {
    const twin = alertBook([
      alert({ sourceId: '1', title: '同文', stopIds: ['tpe:S1'] }),
      alert({ sourceId: '2', title: '同文', stopIds: ['tpe:S2'] }),
    ]);
    const at = alertsAtLocation(twin, [visit('tpe:R1', 'tpe:S1'), visit('tpe:R2', 'tpe:S2')], T0);
    expect(at.alerts.map(x => x.routeIds)).toEqual([['tpe:R1', 'tpe:R2']]);
    const on = alertsOnRoute(twin, 'tpe:R1', 0, ['tpe:S1', 'tpe:S2', 'tpe:S3'], T0);
    expect(on.alerts.map(x => x.stopCount)).toEqual([2]);
  });
  it('is empty without visits or alerts', () => {
    expect(alertsAtLocation(book, undefined, T0)).toBe(NO_LOCATION_ALERTS);
    expect(alertsAtLocation(alertBook([]), [visit('tpe:R5', 'tpe:S10')], T0)).toBe(NO_LOCATION_ALERTS);
  });
});

describe('alertsOnRoute', () => {
  const book = alertBook([
    alert({ sourceId: '1', title: '取消停靠', stopIds: ['tpe:S10', 'tpe:S77'], start: T0 - 3 * H }),
    alert({ sourceId: '2', title: '停駛', routes: [{ routeId: 'tpe:R7', direction: 0 }] }),
    alert({ sourceId: '3', title: '已過期', stopIds: ['tpe:S11'], end: T0 - 2 * H }),
  ]);
  it('puts whole-route notices first and marks the stops a stop notice names', () => {
    const on = alertsOnRoute(book, 'tpe:R7', 0, ['tpe:S10', 'tpe:S11', 'tpe:S12'], T0);
    expect(on.alerts.map(x => [x.alert.sourceId, x.wholeRoute, x.stopCount])).toEqual([
      ['2', true, 0],
      ['1', false, 1],
    ]);
    expect([...on.stops]).toEqual(['tpe:S10']);
  });
  it('leaves out a route notice for the other direction', () => {
    expect(alertsOnRoute(book, 'tpe:R7', 1, ['tpe:S12'], T0).alerts).toEqual([]);
  });
});

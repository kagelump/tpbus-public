import { describe, expect, it } from 'vitest';
import { CROWDING, crowdingNeed, crowdingOf, crowdingText, type CrowdSnapshot } from '../src/core/crowding';
import { toCrowdSnapshot, type RawSeat } from '../src/data/crowding';
import { CrowdingWatch } from '../src/services/crowding';
import type { StaticIndex } from '../src/core/types';
import type { VehicleKey } from '../src/core/prediction/types';

// Branch 108440 belongs to route tpe:R1, branch 108441 to tpe:R2.
const index = {
  routeIdByPath: { 'tpe:P108440': 'tpe:R1', 'tpe:P108441': 'tpe:R2' },
  routes: { 'tpe:R1': {}, 'tpe:R2': {} },
} as unknown as Pick<StaticIndex, 'routeIdByPath' | 'routes'>;
const UPD = '2026/12/12 22:24:05';
const row = (over: Partial<RawSeat> = {}): RawSeat => ({
  BusID: '842-U3',
  RouteID: '108440',
  GoBack: '0',
  Level: 2,
  DataTime: '2026-12-12 22:24:00',
  DutyStatus: '1',
  BusStatus: '0',
  ...over,
});
const feed = (...rows: RawSeat[]) => ({ EssentialInfo: { UpdateTime: UPD }, BusInfo: rows });
const BUS: VehicleKey = 'tpe:842-U3';

describe('toCrowdSnapshot', () => {
  it('keys reports by vehicle with the route the branch maps to', () => {
    const s = toCrowdSnapshot('tpe', feed(row(), row({ BusID: '848-U3', GoBack: '1', Level: 0 })), 1000, index);
    expect(s.reports.get(BUS)).toMatchObject({ routeId: 'tpe:R1', direction: 0, level: 2 });
    expect(s.reports.get('tpe:848-U3')).toMatchObject({ direction: 1, level: 0 });
    expect(s.publishedAt - s.reports.get(BUS)!.t).toBe(5000);
  });
  it('drops rows with no or an unknown level, bad direction, unmapped branch, duplicate plate or a future time', () => {
    const s = toCrowdSnapshot(
      'tpe',
      feed(
        row({ BusID: 'A', Level: undefined }),
        row({ BusID: 'B', Level: 3 }),
        row({ BusID: 'C', GoBack: '2' }),
        row({ BusID: 'D', RouteID: '999' }),
        row({ BusID: 'E' }),
        row({ BusID: 'E', Level: 1 }),
        row({ BusID: 'F', DataTime: '2026-12-12 22:25:00' }),
        row({ BusID: 'G', BusStatus: '99' }),
      ),
      0,
      index,
    );
    expect(s.reports.size).toBe(0);
    expect(s.dropped).toEqual({ level: 2, direction: 1, unmappedRoute: 1, duplicateVehicle: 2, future: 1, status: 1 });
  });
  it('keeps a bus whose second row is invalid', () => {
    const s = toCrowdSnapshot('tpe', feed(row(), row({ Level: undefined })), 0, index);
    expect(s.reports.get(BUS)).toMatchObject({ level: 2 });
    expect(s.dropped).toEqual({ level: 1 });
  });
  it('throws without the feed clock', () => {
    expect(() => toCrowdSnapshot('tpe', { BusInfo: [] }, 0, index)).toThrow(/unexpected payload/);
  });
});

describe('crowdingOf', () => {
  const snap = (): CrowdSnapshot => toCrowdSnapshot('tpe', feed(row()), 10_000, index);
  const q = { vehicle: BUS, routeId: 'tpe:R1', direction: 0 };
  it('shows a fresh report for the same bus, branch and direction, aged on the feed clock plus time since download', () => {
    expect(crowdingOf(snap(), q, 20_000)).toEqual({ level: 2, ageMs: 15_000 });
  });
  it('hides a stale report', () => {
    expect(crowdingOf(snap(), q, 10_000 + CROWDING.freshMs - 5_000)).not.toBeNull();
    expect(crowdingOf(snap(), q, 10_000 + CROWDING.freshMs)).toBeNull();
  });
  it('hides a report the city source clock says is stale, even when the feed was just downloaded', () => {
    const t = snap().reports.get(BUS)!.t;
    expect(crowdingOf(snap(), q, 10_000, t + 30_000)).toEqual({ level: 2, ageMs: 30_000 });
    expect(crowdingOf(snap(), q, 10_000, t + CROWDING.freshMs + 1)).toBeNull();
  });
  it('hides a missing or mismatched report, so a label never carries to another bus', () => {
    expect(crowdingOf(null, q, 0)).toBeNull();
    expect(crowdingOf(snap(), { ...q, vehicle: 'tpe:848-U3' }, 10_000)).toBeNull();
    expect(crowdingOf(snap(), { ...q, routeId: 'tpe:R2' }, 10_000)).toBeNull();
    expect(crowdingOf(snap(), { ...q, direction: 1 }, 10_000)).toBeNull();
  });
});

describe('crowdingText', () => {
  it('names the level and a coarse age in both languages', () => {
    expect(crowdingText({ level: 0, ageMs: 5_000 }, 'en')).toBe('Comfortable (reported <1 min ago)');
    expect(crowdingText({ level: 1, ageMs: 70_000 }, 'en')).toBe('Moderate (reported ~1 min ago)');
    expect(crowdingText({ level: 2, ageMs: 5_000 }, 'zh-Hant')).toBe('擁擠（1 分鐘內回報）');
  });
});

describe('crowdingNeed', () => {
  it('polls Taipei only, only with the route view open on a selected stop, the fleet ready and no ride', () => {
    const route = { routeId: 'tpe:R1', selectedOccurrence: 3 };
    expect(crowdingNeed({ route, riding: false, fleetReady: true })).toBe('tpe');
    expect(crowdingNeed({ route: null, riding: false, fleetReady: true })).toBeNull();
    expect(crowdingNeed({ route, riding: true, fleetReady: true })).toBeNull();
    expect(crowdingNeed({ route, riding: false, fleetReady: false })).toBeNull();
    expect(crowdingNeed({ route: { routeId: 'ntpc:R1', selectedOccurrence: 3 }, riding: false, fleetReady: true })).toBeNull();
    expect(crowdingNeed({ route: { ...route, selectedOccurrence: null }, riding: false, fleetReady: true })).toBeNull();
  });
});

describe('CrowdingWatch', () => {
  function setup() {
    const idx = {} as StaticIndex;
    const pollers: { running: boolean; deliver(b: unknown): void }[] = [];
    let changes = 0;
    const w = new CrowdingWatch({
      index: () => idx,
      fetch: () => Promise.reject(new Error('unused')),
      poller: (_fetch, onBatch) => {
        const p = {
          running: false,
          deliver: (b: unknown) => onBatch(b as never),
          start: () => (p.running = true),
          stop: () => (p.running = false),
        };
        pollers.push(p);
        return p;
      },
      onChange: () => changes++,
      onError: () => {},
    });
    return { w, idx, pollers, changes: () => changes };
  }
  it('starts one poller per wanted city, stops it and forgets the snapshot on want(null)', () => {
    const { w, idx, pollers, changes } = setup();
    w.want('tpe');
    w.want('tpe');
    expect(pollers).toHaveLength(1);
    expect(pollers[0]!.running).toBe(true);
    const snap = { reports: new Map() } as unknown as CrowdSnapshot;
    pollers[0]!.deliver({ snap, index: idx });
    expect(w.snapshot).toBe(snap);
    expect(changes()).toBe(1);
    w.want(null);
    expect(pollers[0]!.running).toBe(false);
    expect(w.snapshot).toBeNull();
    expect(w.polling).toBeNull();
  });
  it('keeps the first arrival of an unchanged UpdateTime, so a frozen feed ages', () => {
    const { w, idx, pollers } = setup();
    w.want('tpe');
    pollers[0]!.deliver({ snap: { publishedAt: 5, receivedAt: 100 } as CrowdSnapshot, index: idx });
    pollers[0]!.deliver({ snap: { publishedAt: 5, receivedAt: 30_100 } as CrowdSnapshot, index: idx });
    expect(w.snapshot?.receivedAt).toBe(100);
    pollers[0]!.deliver({ snap: { publishedAt: 9, receivedAt: 60_100 } as CrowdSnapshot, index: idx });
    expect(w.snapshot?.receivedAt).toBe(60_100);
  });
  it('ignores a snapshot parsed against an older index', () => {
    const { w, pollers } = setup();
    w.want('tpe');
    pollers[0]!.deliver({ snap: {} as CrowdSnapshot, index: {} as StaticIndex });
    expect(w.snapshot).toBeNull();
  });
});

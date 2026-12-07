import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EVENT_HOSTS, fetchEventBatch, toEventBatch, type RawBusEvent } from '../src/data/busfeeds/events';
import { StopEventFeed } from '../src/core/stop-events';
import type { StaticIndex } from '../src/core/types';

const visit = (routeId: string, direction: 0 | 1, stopId: string) => ({ routeId, stopId, direction, seq: 0, locationId: 'L', name: '' });
/** Taipei route 307 (branch ids 157462/157463) and New Taipei route 9 (branch 900); stop ids are per occurrence. */
const index = {
  routes: { 'tpe:R16111': {}, 'tpe:R11152': {}, 'ntpc:R9': {} },
  routeIdByPath: { 'tpe:P157462': 'tpe:R16111', 'tpe:P157463': 'tpe:R16111', 'tpe:P111520': 'tpe:R11152', 'ntpc:P900': 'ntpc:R9' },
  sequences: {
    'tpe:R16111:0': [visit('tpe:R16111', 0, 'tpe:S10'), visit('tpe:R16111', 0, 'tpe:S11'), visit('tpe:R16111', 0, 'tpe:S12')],
    'tpe:R16111:1': [visit('tpe:R16111', 1, 'tpe:S20'), visit('tpe:R16111', 1, 'tpe:S21')],
    'tpe:R11152:0': [visit('tpe:R11152', 0, 'tpe:S30'), visit('tpe:R11152', 0, 'tpe:S30')], // listed twice: ambiguous
    'ntpc:R9:0': [visit('ntpc:R9', 0, 'ntpc:S10'), visit('ntpc:R9', 0, 'ntpc:S11')],
  },
} as unknown as StaticIndex;
const row = (o: Partial<Record<keyof RawBusEvent, string>> = {}): RawBusEvent => ({
  BusID: '409-FY',
  RouteID: '157463',
  GoBack: '0',
  StopID: '11',
  CarOnStop: '0',
  DataTime: '2026-11-25 08:30:10',
  DutyStatus: '1',
  BusStatus: '0',
  ...o,
});
const feed = (rows: RawBusEvent[], update = '2026/11/25 08:30:20') => ({
  EssentialInfo: { Location: { name: '台北市' }, UpdateTime: update } as any,
  BusInfo: rows,
});
const T = (hms: string) => Date.parse(`2026-11-25T${hms}+08:00`);

describe('stop event feed rows', () => {
  it('maps a row to its stop occurrence through the branch id', () => {
    const b = toEventBatch('tpe', feed([row(), row({ BusID: '410-FY', StopID: '12', CarOnStop: '1' })]), 5, index);
    expect(b).toMatchObject({ source: 'tpe', publishedAt: T('08:30:20'), receivedAt: 5, dropped: {} });
    expect(b.events).toEqual([
      { vehicle: 'tpe:409-FY', source: 'tpe', pattern: 'tpe:R16111:0', occurrence: 1, stopId: 'tpe:S11', onStop: false, t: T('08:30:10') },
      { vehicle: 'tpe:410-FY', source: 'tpe', pattern: 'tpe:R16111:0', occurrence: 2, stopId: 'tpe:S12', onStop: true, t: T('08:30:10') },
    ]);
  });
  it('takes the city from the blob, never the header, and namespaces New Taipei ids', () => {
    const b = toEventBatch('ntpc', feed([row({ RouteID: '900', StopID: '10' })]), 0, index);
    expect(b.events[0]).toMatchObject({ vehicle: 'ntpc:409-FY', source: 'ntpc', pattern: 'ntpc:R9:0', stopId: 'ntpc:S10', occurrence: 0 });
    // The same numbers in the Taipei blob are a different stop.
    expect(toEventBatch('tpe', feed([row({ RouteID: '900', StopID: '10' })]), 0, index).events).toEqual([]);
  });
  it('keeps a bus ending its duty (its leave is still true)', () => {
    expect(toEventBatch('tpe', feed([row({ DutyStatus: '2' })]), 0, index).events).toHaveLength(1);
  });
  it('drops bad, out-of-service, unknown, ambiguous, mismatched, duplicate and future rows, counting each reason', () => {
    const rows = [
      row({ BusID: '' }),
      row({ DataTime: 'soon' }),
      row({ CarOnStop: '2' }),
      row({ BusStatus: '99' }),
      row({ BusStatus: '92' }),
      row({ GoBack: '2' }),
      row({ StopID: '999' }),
      row({ RouteID: '111520', StopID: '30' }),
      row({ RouteID: '0' }),
      row({ RouteID: '424242' }),
      row({ RouteID: '111520' }),
      row({ GoBack: '1' }),
      row({ BusID: 'twice' }),
      row({ BusID: 'twice', StopID: '12' }),
      row({ BusID: 'ahead', DataTime: '2026-11-25 08:30:51' }),
      row({ BusID: 'just-ok', DataTime: '2026-11-25 08:30:50' }),
    ];
    const b = toEventBatch('tpe', feed(rows), 0, index);
    expect(b.dropped).toEqual({
      badRow: 3,
      status: 2,
      direction: 1,
      unknownStop: 1,
      ambiguousStop: 1,
      unmappedRoute: 2,
      routeMismatch: 1,
      directionMismatch: 1,
      duplicateVehicle: 2,
      future: 1,
    });
    expect(b.events.map(e => e.vehicle)).toEqual(['tpe:just-ok']);
  });
  it('has no clock without UpdateTime', () => {
    expect(toEventBatch('tpe', { BusInfo: [row()] }, 0, index).publishedAt).toBeNull();
  });
});

describe('stop event poll gate', () => {
  function rig() {
    const log: string[] = [];
    const f = new StopEventFeed(src => ({ start: () => log.push(`start ${src}`), stop: () => log.push(`stop ${src}`) }), 60_000);
    return { f, log };
  }
  it('starts at once when wanted and keeps polling through short gaps', () => {
    const { f, log } = rig();
    expect(f.want('tpe', false, 0)).toBe(false);
    expect(f.polling).toBeNull();
    expect(f.want('tpe', true, 1000)).toBe(true);
    expect(f.want('tpe', false, 30_000)).toBe(true);
    expect(f.want('tpe', true, 45_000)).toBe(true);
    expect(log).toEqual(['start tpe']);
  });
  it('stops 60 s after it was last wanted', () => {
    const { f, log } = rig();
    f.want('tpe', true, 0);
    expect(f.want('tpe', false, 60_000)).toBe(true);
    expect(f.want('tpe', false, 60_001)).toBe(false);
    expect(f.polling).toBeNull();
    expect(log).toEqual(['start tpe', 'stop tpe']);
    expect(f.want('tpe', true, 70_000)).toBe(true); // wanted again
    expect(log).toEqual(['start tpe', 'stop tpe', 'start tpe']);
  });
  it('stops at once on leaving the route view or switching city', () => {
    const { f, log } = rig();
    f.want('tpe', true, 0);
    f.want('ntpc', true, 1000);
    expect(f.polling).toBe('ntpc');
    f.want(null, false, 2000);
    expect(f.polling).toBeNull();
    f.want('tpe', true, 3000);
    f.stop();
    expect(log).toEqual(['start tpe', 'stop tpe', 'start ntpc', 'stop ntpc', 'start tpe', 'stop tpe']);
    expect(f.want('tpe', false, 3500)).toBe(false); // stop() forgets the last want
  });
});

describe('fetchEventBatch: the container read (`?fixture` passes the bundled empty feeds)', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reads the live blob by default and the given hosts when asked', async () => {
    const empty = readFileSync(new URL('../fixtures/blobbus/GetBusEvent.gz', import.meta.url));
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string) => (urls.push(u), new Response(empty))),
    );
    const idx = { routes: {}, routeIdByPath: {}, sequences: {}, stops: {} } as never;
    await fetchEventBatch('tpe', idx);
    await fetchEventBatch('ntpc', idx);
    const b = await fetchEventBatch('ntpc', idx, undefined, { tpe: '/fixtures/blobbus', ntpc: '/fixtures/ntpcbus' });
    expect(urls).toEqual([`${EVENT_HOSTS.tpe}/GetBusEvent.gz`, `${EVENT_HOSTS.ntpc}/GetBusEvent.gz`, '/fixtures/ntpcbus/GetBusEvent.gz']);
    expect(b.events).toEqual([]);
  });
});

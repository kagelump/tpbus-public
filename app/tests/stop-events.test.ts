import type { City } from '../src/core/types';
import { describe, it, expect } from 'vitest';
import {
  A2,
  emptyStopEventLog,
  ingestStopEvents,
  reportedPast,
  stopEventOf,
  stopOccurrences,
  wantsStopEvents,
  type StopEvent,
  type StopEventBatch,
  type StopEventLog,
} from '../src/core/stop-events';
import type { PatternKey, VehicleKey } from '../src/core/prediction/types';
import type { StaticIndex } from '../src/core/types';
import type { BusCandidate } from '../src/core/prediction/contract';

const P: PatternKey = 'tpe:R1:0',
  BACK: PatternKey = 'tpe:R1:1',
  BUS: VehicleKey = 'tpe:100-AB';
const s = (sec: number) => sec * 1000;
const ev = (occurrence: number, onStop: boolean, tSec: number, over: Partial<StopEvent> = {}): StopEvent => ({
  vehicle: BUS,
  source: 'tpe',
  pattern: P,
  occurrence,
  stopId: `tpe:S${occurrence}`,
  onStop,
  t: s(tSec),
  ...over,
});
const batch = (pubSec: number | null, events: StopEvent[], source: City = 'tpe'): StopEventBatch => ({
  source,
  publishedAt: pubSec === null ? null : s(pubSec),
  receivedAt: 0,
  events,
  dropped: {},
});
const feed = (...bs: StopEventBatch[]) => bs.reduce<StopEventLog>(ingestStopEvents, emptyStopEventLog());
/** Stop k sits at 300 k metres. */
const stopS = (k: number) => k * 300;
const verdict = (
  log: StopEventLog,
  k: number,
  nowSec: number,
  gps?: { t: number; s: number | null },
  pattern: PatternKey = P,
  bus: VehicleKey = BUS,
) => reportedPast(log, bus, pattern, k, { now: s(nowSec), stopS: stopS(k), gps });

describe('stop occurrence map', () => {
  it('maps each stop id to its one pattern and occurrence, loops included, and flags ids listed twice', () => {
    const v = (stopId: string, locationId: string) => ({ routeId: 'tpe:R1', stopId, direction: 0, seq: 0, locationId, name: '' });
    const index = {
      sequences: {
        'tpe:R1:0': [v('tpe:S1', 'L1'), v('tpe:S2', 'L2'), v('tpe:S3', 'L1')], // a loop: L1 visited twice, each visit its own stop id
        'tpe:R2:0': [v('tpe:S9', 'L9'), v('tpe:S9', 'L8')],
      },
    } as unknown as StaticIndex;
    const m = stopOccurrences(index);
    expect(m.get('tpe:S1')).toEqual({ pattern: 'tpe:R1:0', occurrence: 0 });
    expect(m.get('tpe:S3')).toEqual({ pattern: 'tpe:R1:0', occurrence: 2 });
    expect(m.get('tpe:S9')).toBe('ambiguous');
    expect(stopOccurrences(index)).toBe(m); // cached per index
  });
});

describe('stop event log', () => {
  it('ignores a batch with no clock, or one not newer than the last accepted', () => {
    expect(feed(batch(null, [ev(3, false, 100)]))).toEqual(emptyStopEventLog());
    const log = feed(batch(110, [ev(3, false, 100)]));
    expect(ingestStopEvents(log, batch(110, [ev(4, false, 105)]))).toBe(log); // unchanged clock
    expect(ingestStopEvents(log, batch(100, [ev(4, false, 105)]))).toBe(log); // an older (stale CDN) copy
    expect(stopEventOf(log, BUS)?.occurrence).toBe(3);
  });
  it('keeps only strictly newer events per bus; an older one is out of order', () => {
    const log = feed(batch(110, [ev(3, false, 100)]), batch(125, [ev(2, false, 90)]));
    expect(stopEventOf(log, BUS)).toMatchObject({ occurrence: 3, onStop: false });
    expect(stopEventOf(ingestStopEvents(log, batch(140, [ev(4, true, 130)])), BUS)).toMatchObject({ occurrence: 4, onStop: true });
  });
  it('drops a bus whose two events at the same time disagree, until a newer one arrives', () => {
    let log = feed(batch(110, [ev(3, true, 100)]), batch(125, [ev(3, true, 100)])); // the same event again: kept
    expect(stopEventOf(log, BUS)).toMatchObject({ occurrence: 3, onStop: true });
    log = ingestStopEvents(log, batch(140, [ev(3, false, 100)]));
    expect(stopEventOf(log, BUS)).toBeNull();
    expect(verdict(log, 3, 141)).toBeNull();
    log = ingestStopEvents(log, batch(155, [ev(3, true, 100)])); // still not newer
    expect(stopEventOf(log, BUS)).toBeNull();
    log = ingestStopEvents(log, batch(170, [ev(4, false, 160)]));
    expect(stopEventOf(log, BUS)).toMatchObject({ occurrence: 4 });
  });
  it('keeps a bus missing from a snapshot until its event ages out', () => {
    let log = feed(batch(110, [ev(3, false, 100)]), batch(200, []));
    expect(verdict(log, 3, 201)).toEqual({ kind: 'left', at: s(100) });
    log = ingestStopEvents(log, batch(100 + A2.maxEventAgeS + 1, []));
    expect(stopEventOf(log, BUS)).toBeNull();
  });
  it('keeps each city apart', () => {
    const log = feed(batch(110, [ev(3, false, 100)]), batch(50, [], 'ntpc'));
    expect(log.cities.tpe?.publishedAt).toBe(s(110));
    expect(log.cities.ntpc?.publishedAt).toBe(s(50));
    expect(stopEventOf(log, BUS)).not.toBeNull();
  });
});

describe('reported past the stop', () => {
  const log1 = (e: StopEvent, pub = e.t / 1000 + 5) => feed(batch(pub, [e]));
  it('says left on a leave at the selected occurrence, and beyond for an event up to three stops on', () => {
    expect(verdict(log1(ev(3, false, 100)), 3, 110)).toEqual({ kind: 'left', at: s(100) });
    for (const k of [4, 5, 6]) expect(verdict(log1(ev(k, true, 100)), 3, 110)).toEqual({ kind: 'beyond', at: s(100) });
    expect(verdict(log1(ev(7, false, 100)), 3, 110)).toBeNull();
  });
  it('has no opinion while the bus is at the stop or before it', () => {
    expect(verdict(log1(ev(3, true, 100)), 3, 110)).toBeNull();
    expect(verdict(log1(ev(2, false, 100)), 3, 110)).toBeNull();
  });
  it('has no opinion about another pattern or direction', () => {
    expect(verdict(log1(ev(3, false, 100, { pattern: BACK })), 3, 110)).toBeNull();
    expect(verdict(log1(ev(3, false, 100)), 3, 110, undefined, BACK)).toBeNull();
    expect(verdict(log1(ev(3, false, 100)), 3, 110, undefined, P, 'tpe:other')).toBeNull();
  });
  it('has no opinion on a stale or future event, or a stale feed', () => {
    const log = log1(ev(3, false, 100));
    const later = feed(batch(105, [ev(3, false, 100)]), batch(390, []));
    expect(verdict(later, 3, 100 + A2.maxEventAgeS)).not.toBeNull();
    expect(verdict(later, 3, 100 + A2.maxEventAgeS + 1)).toBeNull(); // 301 s old
    expect(verdict(log, 3, 100 - A2.futureS - 1)).toBeNull(); // stamped > 30 s ahead of the source clock
    expect(verdict(log, 3, 105 + A2.feedMaxAgeS)).not.toBeNull();
    expect(verdict(log, 3, 105 + A2.feedMaxAgeS + 1)).toBeNull(); // the feed clock has not moved for > 90 s
    expect(reportedPast(log, BUS, P, 3, { now: NaN, stopS: 900 })).toBeNull(); // no source clock
  });
  it('lets a clearly newer GPS report before the stop win', () => {
    const log = log1(ev(3, false, 100));
    expect(verdict(log, 3, 130, { t: s(121), s: 900 - 31 })).toBeNull(); // 21 s newer, 31 m before
    expect(verdict(log, 3, 130, { t: s(119), s: 900 - 31 })).toMatchObject({ kind: 'left' }); // only 19 s newer
    expect(verdict(log, 3, 130, { t: s(121), s: 900 - 29 })).toMatchObject({ kind: 'left' }); // at the stop: the queue case
    expect(verdict(log, 3, 130, { t: s(121), s: null })).toMatchObject({ kind: 'left' });
    expect(verdict(log, 3, 130, { t: s(90), s: 500 })).toMatchObject({ kind: 'left' }); // delayed GPS: older than the leave
  });
  it('on a loop, tells the two visits of one place apart by occurrence', () => {
    // The place is visited at occurrences 2 and 4 (each visit its own stop id).
    expect(verdict(log1(ev(2, false, 100)), 4, 110)).toBeNull(); // left the first visit: says nothing about the second
    expect(verdict(log1(ev(4, true, 100)), 2, 110)).toEqual({ kind: 'beyond', at: s(100) }); // reached the second: passed the first
  });
  it('on a later loop visit or the next trip, newer GPS before the stop overrides the end-of-trip event', () => {
    // A 12-stop loop: the bus's last event is at the final stop (11); the selected stop 9 is within three before it.
    const log = log1(ev(11, true, 100));
    expect(verdict(log, 9, 110)).toMatchObject({ kind: 'beyond' });
    expect(verdict(log, 9, 180, { t: s(170), s: stopS(1) })).toBeNull(); // the new trip is back at the start
    expect(verdict(log, 5, 110)).toBeNull(); // further back than three stops: never cleared
  });
});

describe('near gate', () => {
  const c = (o: Partial<BusCandidate>): BusCandidate => ({
    vehicle: BUS,
    lat: 0,
    lon: 0,
    reason: 'approaching',
    distanceM: 5000,
    stopsAway: 10,
    ...o,
  });
  it('wants events while a bus is within three stops or 1.5 km, or a departure shapes the pick', () => {
    expect(wantsStopEvents(null)).toBe(false);
    expect(wantsStopEvents({ candidates: [c({})] })).toBe(false);
    expect(wantsStopEvents({ candidates: [c({ stopsAway: 3 })] })).toBe(true);
    expect(wantsStopEvents({ candidates: [c({ distanceM: 1500 })] })).toBe(true);
    expect(wantsStopEvents({ candidates: [c({ reason: 'previous-leg', stopsAway: 1, distanceM: 100 })] })).toBe(false);
    expect(wantsStopEvents({ candidates: [c({ reason: 'reported-past', distanceM: null, stopsAway: null })] })).toBe(true);
    expect(wantsStopEvents({ candidates: [], held: 'eta-before-departure' })).toBe(true);
  });
});

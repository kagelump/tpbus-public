// F1: a Taipei near-term estimate repeated by later snapshots keeps its first clock and expires like a New Taipei one.
// core/eta-history (step 4.5) holds both cities' history over parsed rows; data/taipei-eta and data/ntpc-eta read the feeds into it.
import { describe, expect, it } from 'vitest';
import { etaLabel } from '../src/core/status';
import { presentLocation } from '../src/core/present';
import { NtpcEstimateHistory, TaipeiNearTermHistory, nearTermClock, nearTermExpiry, type EtaRow } from '../src/core/eta-history';
import { TaipeiEtaSnapshots } from '../src/data/taipei-eta';
import { TaipeiProvider } from '../src/data/providers';
import { parseArrivals, parseStatic, parseTaipeiTime, type Feed, type RawEta } from '../src/data/taipei-parse';

const info = (UpdateTime = '2026/11/25 07:00:00') => ({ UpdateTime });
const index = parseStatic(
  {
    EssentialInfo: info(),
    BusInfo: [
      { id: 1, name: 'A', address: '', lon: '121.50', lat: '25.0', bearing: 'E' },
      { id: 2, name: 'B', address: '', lon: '121.51', lat: '25.0', bearing: 'E' },
    ],
  },
  {
    EssentialInfo: info(),
    BusInfo: [
      { Id: 11, routeId: 1, nameZh: 'A', seqNo: 1, goBack: '0', stopLocationId: 1 },
      { Id: 12, routeId: 1, nameZh: 'B', seqNo: 2, goBack: '0', stopLocationId: 2 },
      { Id: 21, routeId: 2, nameZh: 'A', seqNo: 1, goBack: '0', stopLocationId: 1 },
      { Id: 31, routeId: 3, nameZh: 'A', seqNo: 1, goBack: '0', stopLocationId: 1 },
      { Id: 41, routeId: 4, nameZh: 'A', seqNo: 1, goBack: '0', stopLocationId: 1 },
    ],
  },
  {
    EssentialInfo: info(),
    BusInfo: [1, 2, 3, 4].map(Id => ({ Id, providerName: 'p', nameZh: String(Id), departureZh: 'x', destinationZh: 'y' })),
  },
);
const row = (RouteID: number, StopID: number, EstimateTime: string): RawEta => ({ RouteID, StopID, EstimateTime, GoBack: '0' });
const feed = (time: string, ...rows: RawEta[]): Feed<RawEta> => ({ EssentialInfo: { UpdateTime: `2026/11/25 ${time}` }, BusInfo: rows });
const at = (time: string) => parseTaipeiTime(`2026/11/25 ${time}`);
// Route 1 repeats 30 s, route 2 repeats a far value, route 3 changes, route 4 drops out.
const f0 = feed('08:00:00', row(1, 11, '30'), row(2, 21, '600'), row(3, 31, '40'), row(4, 41, '20'));
const f1 = feed('08:00:30', row(1, 11, '30'), row(2, 21, '600'), row(3, 31, '50'));
const f2 = feed('08:01:20', row(1, 11, '30'), row(2, 21, '600'), row(3, 31, '50'), row(4, 41, '20'));
const byRoute = (r: ReturnType<typeof parseArrivals>) => Object.fromEntries(r.arrivals.map(a => [a.routeId, a]));

describe('Taipei near-term history', () => {
  it('holds a repeated near-term value at its first clock and leaves everything else as the feed says', () => {
    const h = new TaipeiEtaSnapshots();
    const first = h.ingest(f0)!;
    expect(first.repeated.size).toBe(0);
    const second = h.ingest(f1)!;
    expect([...second.repeated.keys()]).toEqual(['tpe:R1|tpe:S11']);
    expect(second.repeated.get('tpe:R1|tpe:S11')).toEqual({ seconds: 30, sourceUpdatedAt: at('08:00:00'), expiresAt: at('08:01:15') });
    expect(h.ingest(f1)).toBe(second); // idempotent per clock: the same reused download
    const r = byRoute(parseArrivals(index, ['tpe:L1'], f1, 'p', false, at('08:00:30'), undefined, undefined, second));
    expect(r['tpe:R1']).toMatchObject({
      status: 'eta',
      etaSeconds: 30,
      sourceUpdatedAt: at('08:00:00'),
      predictionExpiresAt: at('08:01:15'),
    });
    expect(r['tpe:R2']).toMatchObject({ status: 'eta', etaSeconds: 600 });
    expect(r['tpe:R2']).not.toHaveProperty('predictionExpiresAt');
    expect(r['tpe:R2']).not.toHaveProperty('sourceUpdatedAt'); // the feed clock still dates Taipei rows
    expect(r['tpe:R3']).not.toHaveProperty('predictionExpiresAt');
    expect(r['tpe:R4']).toMatchObject({ status: 'no_data', etaSeconds: null }); // missing row stays "no data", never "unconfirmed"
  });

  it('turns the stuck estimate into "unconfirmed" once it is overdue, and restarts the clock after a gap', () => {
    const h = new TaipeiEtaSnapshots();
    h.ingest(f0);
    h.ingest(f1);
    const third = h.ingest(f2)!;
    const res = parseArrivals(index, ['tpe:L1'], f2, 'p', false, at('08:01:20'), undefined, undefined, third);
    const r = byRoute(res);
    expect(r['tpe:R1']).toMatchObject({ status: 'unconfirmed', etaSeconds: null });
    expect(r['tpe:R4']).toMatchObject({ status: 'eta', etaSeconds: 20 }); // absent from f1: a fresh sighting, not a repeat
    expect(r['tpe:R4']).not.toHaveProperty('predictionExpiresAt');
    expect(etaLabel(r['tpe:R1']!, res.sourceUpdatedAt, at('08:01:20'), 'zh-Hant').text).toBe('到站時間未確認');
    expect(etaLabel(r['tpe:R1']!, res.sourceUpdatedAt, at('08:01:20'), 'en').text).toBe('Arrival time unconfirmed');
    // The feed clock still moves, so freshness is unaffected.
    expect(presentLocation({ result: res, locationId: 'tpe:L1', now: at('08:01:25') }).sourceUpdatedAt).toBe(at('08:01:20'));
  });

  it('reads 進站中 before the deadline and "unconfirmed" after it, between polls', () => {
    const h = new TaipeiEtaSnapshots();
    h.ingest(f0);
    const res = parseArrivals(index, ['tpe:L1'], f1, 'p', false, at('08:00:30'), undefined, undefined, h.ingest(f1));
    const a = byRoute(res)['tpe:R1']!;
    expect(etaLabel(a, res.sourceUpdatedAt, at('08:01:10')).kind).toBe('now');
    expect(etaLabel(a, res.sourceUpdatedAt, at('08:01:15')).text).toBe('到站時間未確認');
  });

  it('ignores a feed whose clock is older or unreadable and keeps its history', () => {
    const h = new TaipeiEtaSnapshots();
    h.ingest(f0);
    expect(h.ingest(feed('07:59:30', row(1, 11, '30')))).toBeNull();
    expect(h.ingest({ EssentialInfo: { UpdateTime: 'garbage' }, BusInfo: [] })).toBeNull();
    expect(h.ingest(null)).toBeNull();
    expect(h.ingest(f1)!.repeated.has('tpe:R1|tpe:S11')).toBe(true);
  });

  it('uses the same rule as New Taipei', () => {
    expect(nearTermClock(30, 2000, { seconds: 30, sourceUpdatedAt: 1000 })).toBe(1000);
    expect(nearTermClock(61, 2000, { seconds: 61, sourceUpdatedAt: 1000 })).toBe(2000);
    expect(nearTermClock(30, 2000, { seconds: 31, sourceUpdatedAt: 1000 })).toBe(2000);
    expect(nearTermExpiry(30, 0)).toBe(75_000);
  });

  // #284: a far-term value repeated for minutes is a bus that is not moving (held at a stop or terminal), not a frozen prediction. On the
  // real 敦化幹線 capture (2026-11-25 08:00-09:00: 31 far-term runs held 4 min or more, from about 4 dwell episodes of 3 buses), holding the
  // repeated value was closer to the bus's actual arrival (A2) than counting it down from its first sighting in 31 of 31, median error 251 s
  // vs 566 s. Each poll re-dates it.
  it('re-dates a repeated far-term value by each feed clock instead of counting it down from its first sighting', () => {
    const h = new TaipeiEtaSnapshots();
    const polls = ['08:00:00', '08:02:00', '08:04:00', '08:06:00'].map(t => feed(t, row(2, 21, '300')));
    for (const f of polls) {
      const res = parseArrivals(index, ['tpe:L1'], f, 'p', false, Date.now(), undefined, undefined, h.ingest(f));
      const a = byRoute(res)['tpe:R2']!;
      expect(a).not.toHaveProperty('predictionExpiresAt');
      expect(etaLabel(a, res.sourceUpdatedAt, res.sourceUpdatedAt! + 30_000).text).toBe('4 分');
    }
    const n = new NtpcEstimateHistory();
    n.ingest(1000, () => [
      { key: 'b', seconds: 300 },
      { key: 'c', seconds: 100 },
    ]);
    const later = n.ingest(301_000, () => [
      { key: 'b', seconds: 300 },
      { key: 'c', seconds: 90 },
    ])!;
    expect(later.estimates.get('b')).toEqual({ seconds: 300, sourceUpdatedAt: 301_000 });
  });

  it('is applied by the provider across polls that reuse one download', () => {
    const p = new TaipeiProvider();
    const combined = (tpe: Feed<RawEta>) => ({ tpe, ntpc: null });
    p.arrivalsFrom(index, ['tpe:L1'], combined(f0));
    const r1 = byRoute(p.arrivalsFrom(index, ['tpe:L1'], combined(f1)));
    const r1again = byRoute(p.arrivalsFrom(index, ['tpe:L2', 'tpe:L1'], combined(f1)));
    expect(r1['tpe:R1']?.predictionExpiresAt).toBe(at('08:01:15'));
    expect(r1again['tpe:R1']?.predictionExpiresAt).toBe(at('08:01:15'));
  });
});

describe('core/eta-history over parsed rows', () => {
  const rows =
    (...r: [string, number][]) =>
    (): EtaRow[] =>
      r.map(([key, seconds]) => ({ key, seconds }));

  it('Taipei: holds only repeated near-term rows, last duplicate wins, one snapshot per clock', () => {
    const h = new TaipeiNearTermHistory();
    h.ingest(1000, rows(['a', 30], ['b', 600], ['c', 30]));
    const s = h.ingest(2000, rows(['a', 30], ['b', 600], ['c', 30], ['c', 40]))!;
    expect([...s.repeated.keys()]).toEqual(['a']); // b is not near-term; c's later row changed the value
    expect(s.repeated.get('a')).toEqual({ seconds: 30, sourceUpdatedAt: 1000, expiresAt: nearTermExpiry(30, 1000) });
    expect(h.ingest(2000, rows())).toBe(s);
    expect(h.ingest(1500, rows(['a', 30]))).toBeNull();
  });

  it('New Taipei: every row is an estimate, conflicting keys are dropped, a stationary payload keeps the old clock', () => {
    const h = new NtpcEstimateHistory();
    const first = h.ingest(1000, rows(['a', 30], ['b', 600], ['x', 10], ['x', 20]))!;
    expect([...first.estimates.keys()]).toEqual(['a', 'b']);
    expect(first.estimates.get('a')).toEqual({ seconds: 30, sourceUpdatedAt: 1000, expiresAt: nearTermExpiry(30, 1000) });
    expect(first.estimates.get('b')).toEqual({ seconds: 600, sourceUpdatedAt: 1000 });
    const stats: unknown[] = [];
    expect(h.ingest(2000, rows(['a', 30], ['b', 600]), s => stats.push(s))).toBe(first); // stationary: not renewed
    expect(stats).toEqual([{ rows: 2, conflicts: 0, changed: false }]);
    const moved = h.ingest(3000, rows(['a', 30], ['b', 540]))!;
    expect(moved.sourceUpdatedAt).toBe(3000);
    expect(moved.estimates.get('a')!.sourceUpdatedAt).toBe(1000); // the repeated near-term value keeps its first sighting
  });

  it('New Taipei: an older clock is refused before its rows are read, and an empty snapshot changes nothing', () => {
    const h = new NtpcEstimateHistory();
    const first = h.ingest(2000, rows(['a', 30]))!;
    let read = false;
    expect(
      h.ingest(1000, () => {
        read = true;
        return [];
      }),
    ).toBeNull();
    expect(read).toBe(false);
    expect(h.ingest(3000, rows())).toBeNull();
    expect(h.ingest(2000, rows(['a', 30]))).toBe(first);
  });
});

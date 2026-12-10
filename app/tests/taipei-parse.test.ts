// parseArrivals' diagnostic count of ETA rows that name no visit (kagelump/tpbus#288): both cities' feeds, and such a row is never shown.
import { describe, expect, it } from 'vitest';
import { NtpcEtaSnapshots } from '../src/data/ntpc-eta';
import { parseNtpcStatic } from '../src/data/ntpc';
import { parseArrivals, parseTaipeiTime, type Feed, type RawEta, type RawRoute, type RawStop } from '../src/data/taipei-parse';

const CLOCK = '2026/11/25 08:00:20';
const RECEIVED = parseTaipeiTime(CLOCK) + 10_000;
const feed = (...rows: [number, number, string][]): Feed<RawEta> => ({
  EssentialInfo: { UpdateTime: CLOCK },
  BusInfo: rows.map(([RouteID, StopID, EstimateTime]) => ({ RouteID, StopID, EstimateTime, GoBack: '0' })),
});

// One New Taipei route with one stop: ntpc:R18119|ntpc:S203866 is its only visit.
const index = parseNtpcStatic(
  [{ Id: 18119, providerName: 'p', nameZh: '967', nameEn: '967', departureZh: 'a', destinationZh: 'b' } as RawRoute],
  [
    {
      Id: 203866,
      routeId: 18119,
      nameZh: 'S',
      nameEn: 'S',
      seqNo: 1,
      goBack: '0',
      longitude: '121.5',
      latitude: '25.05',
      address: '',
      stopLocationId: 9001,
    } as RawStop,
  ],
);
const locations = Object.keys(index.locations);

describe('parseArrivals unmatchedEtaRows', () => {
  it('counts New Taipei rows that match no visit, alongside Taipei ones', () => {
    // Matched, a stop the route's list lacks (live), the same stop on no-service (-3), and a route the index lacks.
    const ntpc = new NtpcEtaSnapshots().ingest(
      feed([18119, 203866, '90'], [18119, 226068, '120'], [18119, 226069, '-3'], [16603, 1, '30']),
      RECEIVED,
    );
    const tpe = feed([11411, 198223, '300']); // a Taipei row: this index has no Taipei visits
    const r = parseArrivals(index, locations, tpe, 'p', false, RECEIVED, ntpc);
    expect(r.unmatchedEtaRows).toBe(4);
    expect(parseArrivals(index, locations, null, 'p', false, RECEIVED, ntpc).unmatchedEtaRows).toBe(3);
  });

  it('shows only the matched visit: an unmatched row gets no card, at no guessed stop', () => {
    const ntpc = new NtpcEtaSnapshots().ingest(feed([18119, 203866, '90'], [18119, 203867, '60']), RECEIVED);
    const r = parseArrivals(index, locations, null, 'p', false, RECEIVED, ntpc);
    expect(r.arrivals.map(a => [a.stopId, a.etaSeconds])).toEqual([['ntpc:S203866', 90]]);
    expect(r.unmatchedEtaRows).toBe(1);
  });

  it('is zero when every New Taipei row matches, and when there is no New Taipei snapshot', () => {
    const ntpc = new NtpcEtaSnapshots().ingest(feed([18119, 203866, '90']), RECEIVED);
    expect(parseArrivals(index, locations, null, 'p', false, RECEIVED, ntpc).unmatchedEtaRows).toBe(0);
    expect(parseArrivals(index, locations, null, 'p', false, RECEIVED, null).unmatchedEtaRows).toBe(0);
  });
});

// New Taipei's ETA feed clock (core/eta-clock FEED_CLOCK_POLICY, docs/data-failure-scenarios.md U4): a missing or future clock is shown as
// 時間未知, as Taipei's is, not rejected as a failed download; and such a feed never enters the prediction history.
import { describe, expect, it } from 'vitest';
import { SKEW_TOLERANCE_MS } from '../src/core/eta-clock';
import { etaLabel } from '../src/core/status';
import { presentLocation } from '../src/core/present';
import { NtpcEtaSnapshots } from '../src/data/ntpc-eta';
import { parseNtpcStatic } from '../src/data/ntpc';
import { parseArrivals, parseTaipeiTime, type Feed, type RawEta, type RawRoute, type RawStop } from '../src/data/taipei-parse';

const RECEIVED = parseTaipeiTime('2026/11/25 08:00:30');
const eta = (UpdateTime: string | undefined, ...rows: [number, number, string][]): Feed<RawEta> =>
  // A feed with no `EssentialInfo` at all is the malformed case under test, so it is not a well-typed `Feed`.
  ({
    ...(UpdateTime === undefined ? {} : { EssentialInfo: { UpdateTime } }),
    BusInfo: rows.map(([RouteID, StopID, EstimateTime]) => ({ RouteID, StopID, EstimateTime, GoBack: '0' })),
  }) as Feed<RawEta>;
const GOOD = eta('2026/11/25 08:00:20', [18119, 203866, '90']);
const FUTURE = eta('2026/11/25 08:05:00', [18119, 203866, '90']); // 4.5 min ahead of RECEIVED
const NO_CLOCK = eta(undefined, [18119, 203866, '90']);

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
const locationId = Object.keys(index.locations)[0]!;
const label = (snapshot: ReturnType<NtpcEtaSnapshots['ingest']>, now: number) => {
  const r = parseArrivals(index, [locationId], null, 'p', false, RECEIVED, snapshot);
  expect(r.arrivals).toHaveLength(1);
  return { arrival: r.arrivals[0]!, label: etaLabel(r.arrivals[0]!, r.sourceUpdatedAt, now, 'zh-Hant'), result: r };
};

describe('NtpcEtaSnapshots with a clock the device cannot vouch for', () => {
  it('reads a future clock as a display-only snapshot that keeps the clock (時間未知), not a failed download', () => {
    const s = new NtpcEtaSnapshots().ingest(FUTURE, RECEIVED);
    expect(s).not.toBeNull();
    const future = parseTaipeiTime('2026/11/25 08:05:00');
    expect(s!.sourceUpdatedAt).toBe(future); // kept, so it reads as ahead of the device (not as a missing clock), as Taipei's does
    const { arrival, label: l, result } = label(s, RECEIVED);
    expect(arrival.etaSeconds).toBe(90); // the row is kept...
    expect(l.text).toBe('時間未知'); // ...but never read as a time
    expect(result.ntpcSourceUpdatedAt).toBe(future);
    expect(arrival.predictionExpiresAt).toBeUndefined(); // no history: no held estimate, no expiry
  });

  it('gives the same notice as a Taipei feed with the same clock (#264): device-clock advice when ahead, none when missing', () => {
    const notices = (s: ReturnType<NtpcEtaSnapshots['ingest']>) =>
      presentLocation({ result: label(s, RECEIVED).result, locationId, now: RECEIVED, lastError: null }).notices;
    expect(notices(new NtpcEtaSnapshots().ingest(FUTURE, RECEIVED))).toEqual([
      { kind: 'unknown', text: '無法確認資料時間，暫不顯示到站時間（請檢查裝置時間）' },
    ]);
    expect(notices(new NtpcEtaSnapshots().ingest(NO_CLOCK, RECEIVED))).toEqual([
      { kind: 'unknown', text: '來源未提供更新時間，暫不顯示到站時間' },
    ]);
  });

  it('reads a missing clock the same way', () => {
    const s = new NtpcEtaSnapshots().ingest(NO_CLOCK, RECEIVED);
    expect(s).not.toBeNull();
    expect(label(s, RECEIVED).label.text).toBe('時間未知');
  });

  it('still tolerates a clock just inside the skew allowance as a normal, dated snapshot', () => {
    const near = eta('2026/11/25 08:00:30', [18119, 203866, '90']);
    const s = new NtpcEtaSnapshots().ingest(near, RECEIVED - SKEW_TOLERANCE_MS)!;
    expect(s.sourceUpdatedAt).toBe(RECEIVED);
  });

  it('builds no history on it: a future stamp does not hide the real feeds after it', () => {
    const snaps = new NtpcEtaSnapshots();
    expect(snaps.ingest(FUTURE, RECEIVED)).not.toBeNull();
    const good = snaps.ingest(GOOD, RECEIVED);
    expect(good!.sourceUpdatedAt).toBe(parseTaipeiTime('2026/11/25 08:00:20'));
    expect(label(good, RECEIVED).label.text).toBe('1 分');
  });

  it('does not let a display-only feed move the out-of-order check either way', () => {
    const snaps = new NtpcEtaSnapshots();
    const first = snaps.ingest(GOOD, RECEIVED)!;
    expect(snaps.ingest(NO_CLOCK, RECEIVED)!.sourceUpdatedAt).toBeNull();
    expect(snaps.ingest(GOOD, RECEIVED)).toBe(first); // same clock as before: the remembered snapshot, unharmed
  });

  it('still fails a download that has no usable row', () => {
    expect(new NtpcEtaSnapshots().ingest(eta(undefined), RECEIVED)).toBeNull();
    expect(new NtpcEtaSnapshots().ingest(eta('2026/11/25 08:05:00'), RECEIVED)).toBeNull();
  });
});

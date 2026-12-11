import { describe, it, expect } from 'vitest';
import {
  CLOCK_AHEAD_MS,
  CLOCK_SAMPLE_MAX_AGE_MS,
  CLOCK_SAMPLE_MAX_RTT_MS,
  deviceClockAhead,
  deviceClockBehind,
  estimateDeviceClock,
  sampleFromResponse,
  type DeviceClockEstimate,
  type TimeSample,
} from '../src/core/device-clock';
import { freshness, etaLabel, STALE_MS } from '../src/core/status';
import { ageLabel, deviceClockAheadText, sourceTimeText } from '../src/core/source';
import type { Arrival } from '../src/core/types';

const T = Date.UTC(2026, 11, 10, 2, 0, 0); // trusted time 2026/12/10 10:00:00 Taipei
const MIN = 60_000;
/** A round trip of `rtt` ms whose server read its (exact) clock halfway, seen by a device whose clock is `offset` ahead. */
const sample = (offset: number, rtt = 200, at = T, resolutionMs = 0): TimeSample => ({
  sentAt: at + offset - rtt / 2,
  receivedAt: at + offset + rtt / 2,
  serverTime: resolutionMs ? Math.floor(at / resolutionMs) * resolutionMs : at,
  resolutionMs,
});

describe('estimateDeviceClock (#263)', () => {
  it('a millisecond server time: offset to within half the round trip', () => {
    for (const offset of [0, 10 * MIN, -10 * MIN, 3 * 3600_000]) {
      const e = estimateDeviceClock([sample(offset)], T + offset + 100)!;
      expect(Math.abs(e.offsetMs - offset)).toBeLessThanOrEqual(e.errorMs);
      expect(e.errorMs).toBe(100);
    }
  });
  it('a Date header (whole seconds, truncated): the true offset is always inside the bounds', () => {
    for (const frac of [0, 1, 499, 999]) {
      const at = T + frac,
        s = sample(10 * MIN, 300, at, 1000);
      const e = estimateDeviceClock([s], s.receivedAt)!;
      expect(Math.abs(e.offsetMs - 10 * MIN)).toBeLessThanOrEqual(e.errorMs);
      expect(e.errorMs).toBe(150 + 500);
    }
  });
  it('several agreeing samples narrow the estimate', () => {
    const s = [sample(5 * MIN, 2000, T), sample(5 * MIN, 400, T + MIN), sample(5 * MIN, 1000, T + 2 * MIN)];
    const e = estimateDeviceClock(s, T + 5 * MIN + 3 * MIN)!;
    expect(e.errorMs).toBe(200);
    expect(Math.abs(e.offsetMs - 5 * MIN)).toBeLessThanOrEqual(e.errorMs);
    expect(e.at).toBe(s[2]!.receivedAt);
  });
  it('a clock changed between samples: the newest sample wins, older ones that disagree are dropped', () => {
    const before = sample(10 * MIN, 200, T),
      after = sample(0, 200, T + MIN);
    const e = estimateDeviceClock([before, after], T + 2 * MIN)!;
    expect(e.offsetMs).toBe(0);
    expect(deviceClockAhead(e)).toBe(false);
  });
  it('drops old, slow, backwards and non-finite samples; null with nothing usable', () => {
    expect(estimateDeviceClock([], T)).toBeNull();
    expect(estimateDeviceClock([sample(0, 200, T)], T + CLOCK_SAMPLE_MAX_AGE_MS + 1000)).toBeNull();
    expect(estimateDeviceClock([sample(0, CLOCK_SAMPLE_MAX_RTT_MS + 2)], T + MIN)).toBeNull();
    expect(estimateDeviceClock([{ sentAt: T + 100, receivedAt: T, serverTime: T, resolutionMs: 0 }], T + MIN)).toBeNull();
    expect(estimateDeviceClock([{ sentAt: T, receivedAt: T + 100, serverTime: NaN, resolutionMs: 0 }], T + MIN)).toBeNull();
  });
});

describe('sampleFromResponse', () => {
  it('prefers the body millisecond time, then the Date header, else null', () => {
    expect(sampleFromResponse(1, 3, { now: T }, 'Thu, 10 Dec 2026 02:00:09 GMT')).toEqual({
      sentAt: 1,
      receivedAt: 3,
      serverTime: T,
      resolutionMs: 0,
    });
    expect(sampleFromResponse(1, 3, null, 'Thu, 10 Dec 2026 02:00:09 GMT')).toEqual({
      sentAt: 1,
      receivedAt: 3,
      serverTime: T + 9000,
      resolutionMs: 1000,
    });
    expect(sampleFromResponse(1, 3, { now: 'soon' }, null)).toBeNull(); // a Date header hidden by CORS reads as null
    expect(sampleFromResponse(1, 3, undefined, 'garbage')).toBeNull();
  });
});

describe('device clock ahead: unverifiable, not too old (#263)', () => {
  const est = (offsetMs: number, errorMs = 500): DeviceClockEstimate => ({ offsetMs, errorMs, at: T });
  const fresh = T - 20_000; // the feed published 20 s ago by trusted time
  const ahead10 = T + 10 * MIN; // the device clock reads 10 min fast
  const eta: Arrival = {
    key: 'k',
    routeId: 'r',
    stopId: 's',
    routeName: '1',
    destination: '東園',
    nextStop: null,
    locationId: 'L1',
    direction: 0,
    status: 'eta',
    etaSeconds: 300,
  };

  it('without an estimate, a fast device clock still reads stale (the app cannot tell)', () => {
    expect(freshness(fresh, ahead10)).toBe('stale');
    expect(etaLabel(eta, fresh, ahead10).text).toBe('資料過舊');
  });
  it('with an estimate showing the device clearly ahead, fresh data reads unknown, never fresh, and ETAs stay hidden', () => {
    const c = est(10 * MIN);
    expect(freshness(fresh, ahead10, c)).toBe('unknown');
    const label = etaLabel(eta, fresh, ahead10, 'zh-Hant', c);
    expect(label).toMatchObject({ kind: 'stale', text: '請檢查裝置時間' });
    expect(etaLabel(eta, fresh, ahead10, 'en', c).text).toBe('Check device clock');
    expect(ageLabel(fresh, ahead10, 'zh-Hant', c)).toEqual({ text: '', stale: false });
    expect(sourceTimeText(fresh, ahead10, 'zh-Hant', c)).toBe('資料時間 09:59:40（無法確認：裝置時間快了約 10 分鐘，請檢查裝置時間）');
    expect(sourceTimeText(fresh, ahead10, 'en', c)).toBe(
      'Source time 09:59:40 (unverified: the device clock is about 10 min fast; check the device clock)',
    );
  });
  it('a feed clock ahead of the device still reads 時間未知, not a fast-clock hint', () => {
    expect(etaLabel(eta, T + 5 * MIN, T, 'zh-Hant', est(10 * MIN)).text).toBe('時間未知');
  });
  it('a feed clock ahead of the device: the source text names the cause when trusted time can tell (#264)', () => {
    const slow5 = T - 5 * MIN; // the device clock reads 5 min slow
    expect(deviceClockBehind(est(-5 * MIN))).toBe(true);
    expect(deviceClockBehind(est(-CLOCK_AHEAD_MS + 100))).toBe(false);
    expect(deviceClockBehind(est(5 * MIN))).toBe(false);
    expect(sourceTimeText(fresh, slow5, 'zh-Hant', est(-5 * MIN))).toBe(
      '資料時間 09:59:40（無法確認：裝置時間慢了約 5 分鐘，請檢查裝置時間）',
    );
    expect(sourceTimeText(fresh, slow5, 'en', est(-5 * MIN))).toBe(
      'Source time 09:59:40 (unverified: the device clock is about 5 min slow; check the device clock)',
    );
    // The device is right and the feed is 5 min in the future: the source is to blame.
    expect(sourceTimeText(T + 5 * MIN, T, 'zh-Hant', est(0))).toBe('資料時間 10:05:00（無法確認：來源資料時間超前實際時間，非裝置問題）');
    expect(sourceTimeText(T + 5 * MIN, T, 'zh-Hant', null)).toBe('資料時間 10:05:00（無法確認：請檢查裝置時間）');
  });
  it('data stale even by trusted time stays stale: a stuck feed is not blamed on the clock', () => {
    const c = est(10 * MIN);
    const stuck = T - STALE_MS - 60_000;
    expect(freshness(stuck, ahead10, c)).toBe('stale');
    expect(etaLabel(eta, stuck, ahead10, 'zh-Hant', c).text).toBe('資料過舊');
  });
  it('a correct device clock, or a skew within the noise, changes nothing', () => {
    const stuck = T - STALE_MS - 60_000;
    for (const c of [est(0), est(CLOCK_AHEAD_MS + 100, 200), est(-10 * MIN)]) {
      expect(freshness(stuck, T, c)).toBe('stale');
      expect(deviceClockAheadText(c)).toBeNull();
    }
  });
  it('the estimate never makes data fresher', () => {
    const c = est(10 * MIN);
    for (const age of [0, 30_000, 119_000, 200_000, 290_000]) {
      const before = freshness(T - age, T),
        after = freshness(T - age, T, c);
      expect(after).toBe(before);
    }
  });
  it('states the amount at its low end, in minutes, hours or days', () => {
    expect(deviceClockAheadText(est(10 * MIN + 20_000, 1000))).toBe('裝置時間快了約 10 分鐘，請檢查裝置時間');
    expect(deviceClockAheadText(est(3 * 3600_000), 'en')).toBe('the device clock is about 3 h fast; check the device clock');
    expect(deviceClockAheadText(est(3 * 86_400_000))).toBe('裝置時間快了約 3 天，請檢查裝置時間');
  });
});

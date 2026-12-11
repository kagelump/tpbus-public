import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { etaPollInterval, feedsFrom, gpsPollInterval, loadModel, perClientHour, sizesFrom } from '../scripts/load-lib.mjs';
import assumptions from '../scripts/load-assumptions.json';
import {
  MAX_SOURCE_PERIOD_MS,
  MIN_DELAY_MS,
  POLL_PERIOD_MS,
  PUBLISH_MARGIN_MS,
  STALLED_RETRY_MS,
  UNCHANGED_RETRY_MS,
} from '../src/data/poller';
import { REUSE_MS } from '../src/data/eta-gate';
import { TTL_MS } from '../src/data/cache';
import { CHECK_EVERY_MS } from '../src/ota';
import { DEFAULT_PERIOD_MS } from '../src/data/busfeeds/poller';
import { A2_POLL_MS } from '../src/core/stop-events';
import { GPS_POLL_MS } from '../src/core/live-demand';
import { GPS_MAX_POLL_MS, GPS_MIN_POLL_MS } from '../src/core/feed-cadence';

const c = assumptions.client;

describe('client constants parity', () => {
  it('mirrors the app’s polling constants, so the model cannot drift from the code', () => {
    expect(c.MIN_DELAY_MS).toBe(MIN_DELAY_MS);
    expect(c.POLL_PERIOD_MS).toBe(POLL_PERIOD_MS);
    expect(c.PUBLISH_MARGIN_MS).toBe(PUBLISH_MARGIN_MS);
    expect(c.MAX_SOURCE_PERIOD_MS).toBe(MAX_SOURCE_PERIOD_MS);
    expect(c.UNCHANGED_RETRY_MS).toBe(UNCHANGED_RETRY_MS);
    expect(c.STALLED_RETRY_MS).toBe(STALLED_RETRY_MS);
    expect(c.REUSE_MS).toBe(REUSE_MS);
    expect(c.TTL_MS).toBe(TTL_MS);
    expect(c.CHECK_EVERY_MS).toBe(CHECK_EVERY_MS);
    expect(c.BUS_POLL_MS).toBe(DEFAULT_PERIOD_MS);
    expect(c.GPS_MIN_POLL_MS).toBe(GPS_MIN_POLL_MS);
    expect(c.GPS_MAX_POLL_MS).toBe(GPS_MAX_POLL_MS);
    // services/fleet polls GPS at the period core/live-demand gives each purpose until a snapshot shows the buses' report period: the
    // load model assumes the same 20 s for all.
    for (const ms of Object.values(GPS_POLL_MS)) expect(ms).toBe(c.BUS_POLL_MS);
    const fleet = readFileSync(new URL('../src/services/fleet.ts', import.meta.url), 'utf8');
    const periods = [...fleet.matchAll(/{ periodMs(?:: ([\w.]+))?, onError/g)].map(m => m[1] ?? 'periodMs');
    // The map's pollers take the demand's period (or the route purpose's, priming a route), the journey bar's its need's.
    expect(periods.sort()).toEqual(['A2_POLL_MS', 'periodMs', 'want.periodMs']);
    expect(fleet.match(/GPS_POLL_MS\.\w+/g)).toEqual(['GPS_POLL_MS.route']);
    // The stop-event poller passes A2_POLL_MS.
    expect(c.A2_POLL_MS).toBe(A2_POLL_MS);
  });
});

describe('gpsPollInterval', () => {
  it('polls at the buses’ report period, within 15-30 s, and at BUS_POLL_MS when it is unknown', () => {
    expect(gpsPollInterval(20, c)).toBe(20);
    expect(gpsPollInterval(5, c)).toBe(15); // the old fixed period: never more requests than before
    expect(gpsPollInterval(90, c)).toBe(30);
    expect(gpsPollInterval(undefined, c)).toBe(c.BUS_POLL_MS / 1000);
  });
});

describe('etaPollInterval', () => {
  it('polls a feed faster than its target every POLL_PERIOD_MS plus mean jitter, and never finds it unchanged', () => {
    const r = etaPollInterval({ sourcePeriodS: 5, lagS: 3, c });
    expect(r.intervalS).toBeCloseTo(30 + 2.5, 0);
    expect(r.unchangedShare).toBe(0);
  });
  it('learns a 60 s source clock and asks about once per update instead of on the 30 s target', () => {
    const learned = etaPollInterval({ sourcePeriodS: 60, lagS: 0, c }),
      fast = etaPollInterval({ sourcePeriodS: 5, lagS: 0, c });
    expect(learned.pollsPerHour).toBeLessThan(90); // 60 updates/h, plus re-learning when the period expires
    expect(learned.unchangedShare).toBeLessThan(0.3);
    expect(learned.pollsPerHour).toBeLessThan(0.8 * fast.pollsPerHour);
  });
  it('asks a feed that barely moves less often than the target: 15 s retries while it is late, then once a minute', () => {
    const r = etaPollInterval({ sourcePeriodS: 600, lagS: 0, c });
    expect(r.unchangedShare).toBeGreaterThan(0.85);
    expect(r.intervalS).toBeGreaterThan(40);
    expect(r.intervalS).toBeLessThan(60);
  });
});

const tiny = {
  ...assumptions,
  feeds: { etaSourcePeriodS: 60, gpsSourcePeriodS: 5, serverLagS: 0 },
  http: { overheadBytes: 0, notModifiedBytes: 0 },
  usage: {
    sessionsPerDay: 1,
    foregroundMinutesPerSession: 6,
    twoCityShare: 0,
    busesOnShare: 0,
    warmTileShare: 1,
    staticRefreshesPerDay: 1,
    otaShare: 1,
    otherWorkerRequestsPerDau: 0,
    peakHourShare: 0.1,
    a2Share: 0.5,
  },
  cloudflare: { freeRequestsPerDay: 100_000 },
  dauScenarios: [1000, 50_000],
};
const sizes = {
  tpeEta: 1000,
  ntpcEta: 2000,
  tpeGps: 100,
  ntpcGps: 200,
  tpeA2: 50,
  ntpcA2: 40,
  tpeStatic: 3000,
  ntpcBlobStatic: 500,
  proxyStatic: 700,
  tilesColdBytes: 9000,
  tilesWarmBytes: 0,
  tileRequestsCold: 9,
  tileRequestsWarm: 0,
};

describe('loadModel', () => {
  it('hand-computed case: one 6-minute Taipei-only session a day', () => {
    // A 57.5 s target plus the 2.5 s mean jitter on a 5 s source clock -> one poll a minute: the opening poll + 6 more.
    const m = loadModel(sizes, { ...tiny, feeds: { ...tiny.feeds, etaSourcePeriodS: 5 } }, { ...c, POLL_PERIOD_MS: 57_500 });
    expect(m.perDau.etaPolls).toBeCloseTo(7, 1);
    expect(m.perDau.tpeBlob.requests).toBeCloseTo(7 + 3, 1); // + GetStop, GetStopLocation, GetRoute
    expect(m.perDau.tpeBlob.bytes).toBeCloseTo(7 * 1000 + 3000, -1);
    expect(m.perDau.ntpcBlob.requests).toBe(1); // ntpcbus/GetRoute with the static refresh
    expect(m.perDau.worker.requests).toBe(3); // /ntpc/routes, /ntpc/stops, one OTA manifest
    expect(m.perDau.tiles.bytes).toBe(0);
    expect(m.quotaDau).toBe(33_333);
    expect(m.scenarios[0]!.workerRequestsPerDay).toBe(3000);
    expect(m.scenarios[1]!.workerQuotaShare).toBeCloseTo(1.5, 6);
  });
  it('OTA checks are capped at one per CHECK_EVERY_MS and static refreshes at one per TTL', () => {
    const m = loadModel(sizes, { ...tiny, usage: { ...tiny.usage, sessionsPerDay: 10, staticRefreshesPerDay: 5 } }, c);
    expect(m.perDau.worker.requests).toBe(2 * 1 + 4);
  });
  it('per-client hour: a two-city stop doubles requests but not radio wakes; buses at 20 s are 180 polls/h per city', () => {
    const h = perClientHour(sizes, tiny, c);
    expect(h.views.stopBoth.requests).toBeCloseTo(2 * h.views.stopTpe.requests, 6);
    expect(h.views.stopBoth.wakes).toBe(h.views.stopTpe.wakes);
    expect(h.views.busesTpe.requests).toBe(180);
    expect(h.views.busesBoth.requests).toBe(360);
    expect(h.views.routeA2).toMatchObject({ requests: 240, bytes: 240 * 50, wakes: 240 });
  });
  it('stop events: polled for a2Share of the bus-on time, from the route’s city (New Taipei for twoCityShare of it)', () => {
    const off = loadModel(sizes, { ...tiny, usage: { ...tiny.usage, busesOnShare: 1, a2Share: 0 } }, c);
    const on = loadModel(sizes, { ...tiny, usage: { ...tiny.usage, busesOnShare: 1, twoCityShare: 0.25 } }, c);
    const base = loadModel(sizes, { ...tiny, usage: { ...tiny.usage, busesOnShare: 1, twoCityShare: 0.25, a2Share: 0 } }, c);
    expect(off.perDau.a2Polls).toBe(0);
    // A 6-minute session at 15 s is 24 polls; half of them with stop events.
    expect(on.perDau.a2Polls).toBeCloseTo(12, 6);
    expect(on.perDau.tpeBlob.requests - base.perDau.tpeBlob.requests).toBeCloseTo(0.75 * 12, 6);
    expect(on.perDau.tpeBlob.bytes - base.perDau.tpeBlob.bytes).toBeCloseTo(0.75 * 12 * 50, 6);
    expect(on.perDau.ntpcBlob.requests - base.perDau.ntpcBlob.requests).toBeCloseTo(0.25 * 12, 6);
    expect(on.perDau.ntpcBlob.bytes - base.perDau.ntpcBlob.bytes).toBeCloseTo(0.25 * 12 * 40, 6);
  });
});

describe('inputs from script outputs', () => {
  it('takes sizes from feed_health, probe and session JSON, else the fallback', () => {
    const health = {
      feeds: [
        { provider: 'tp', feed: 'eta', gz_bytes: { p50: 111 } },
        { provider: 'tp', feed: 'stop', gz_bytes: { p50: 10 } },
        { provider: 'tp', feed: 'stoploc', gz_bytes: { p50: 20 } },
        { provider: 'tp', feed: 'route', gz_bytes: { p50: 30 } },
        { provider: 'ntpc', feed: 'a2', gz_bytes: { p50: 44 } },
      ],
    };
    const probe = { dynamic: [{ key: 'tpe/gps', gzBytes: { p50: 222 }, clockStepS: { p50: 5 }, serverLagS: { p50: 2 } }] };
    const session = {
      runs: [
        { label: 'cold', byPhase: { total: { 'ofm-tiles': { requests: 50, bytes: 5000 }, proxy: { requests: 2, bytes: 90 } } } },
        { label: 'warm', byPhase: { total: {} } },
      ],
    };
    const s = sizesFrom({ health, probe, session }, sizes);
    expect(s.tpeEta).toBe(111);
    expect(s.tpeStatic).toBe(60);
    expect(s.tpeGps).toBe(222);
    expect(s.ntpcA2).toBe(44);
    expect(s.tpeA2).toBe(50);
    expect(s.ntpcEta).toBe(2000);
    expect(s.tilesColdBytes).toBe(5000);
    expect(s.tileRequestsWarm).toBe(0);
    expect(s.proxyStatic).toBe(90);
    expect(feedsFrom(probe, tiny.feeds)).toEqual({ etaSourcePeriodS: 60, gpsSourcePeriodS: 5, serverLagS: 0 });
  });
});

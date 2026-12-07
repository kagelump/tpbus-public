import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import * as lib from '../scripts/load-lib.mjs';

const {
  aggregateRequests,
  changeIntervals,
  clockSteps,
  hostClass,
  notModifiedShare,
  percentile,
  rowRatio,
  stats,
  taipeiClock,
  tileBlock,
  tileUrl,
  tileXY,
} = lib;

describe('percentile', () => {
  it('is nearest-rank and handles edges', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([4, 1, 3, 2], 100)).toBe(4);
    expect(percentile([4, 1, 3, 2], 0)).toBe(1);
    expect(stats([2, 9, 4])).toEqual({ n: 3, min: 2, p50: 4, p95: 9, max: 9 });
  });
});

describe('cadence helpers', () => {
  it('measures intervals between changes, not counting the first', () => {
    const s = [
      { t: 0, etag: 'a' },
      { t: 2000, etag: 'a' },
      { t: 4000, etag: 'b' },
      { t: 6000, etag: null },
      { t: 8000, etag: 'b' },
      { t: 10000, etag: 'c' },
      { t: 14000, etag: 'd' },
    ];
    expect(changeIntervals(s, 'etag')).toEqual([6, 4]);
    expect(changeIntervals([], 'etag')).toEqual([]);
  });
  it('steps a source clock over distinct values', () => {
    expect(clockSteps([1000, 1000, 6000, null, 11000, 11000, 21000])).toEqual([5, 5, 10]);
  });
  it('reads the feed UpdateTime as Taipei time', () => {
    expect(taipeiClock('2026/11/30 09:13:55')).toBe(Date.UTC(2026, 10, 30, 1, 13, 55));
    expect(taipeiClock('2026-11-30T09:13:55')).toBe(Date.UTC(2026, 10, 30, 1, 13, 55));
    expect(taipeiClock('')).toBeNull();
    expect(taipeiClock(undefined)).toBeNull();
  });
  it('counts a revalidation as 304 only when the source is slower than the poll', () => {
    expect(notModifiedShare(15, 5)).toBe(0);
    expect(notModifiedShare(15, 60)).toBe(0.75);
  });
});

describe('rowRatio', () => {
  it('flags a truncated proxy dataset', () => {
    expect(rowRatio(2173, 33317).flag).toBe(true);
    expect(rowRatio(33000, 33317).flag).toBe(false);
    expect(rowRatio(null, 33317)).toEqual({ ratio: null, flag: true });
  });
});

describe('tiles', () => {
  it('finds the z14 tile at Taipei Main Station and a 3x3 block around it', () => {
    expect(tileXY(25.0478, 121.517, 14)).toEqual({ x: 13722, y: 7013 });
    const b = tileBlock(25.0478, 121.517, 14);
    expect(b).toHaveLength(9);
    expect(b[0]).toEqual({ z: 14, x: 13721, y: 7012 });
    expect(b[8]).toEqual({ z: 14, x: 13723, y: 7014 });
    expect(tileUrl('https://t/planet/r/{z}/{x}/{y}.pbf', b[4]!)).toBe('https://t/planet/r/14/13722/7013.pbf');
  });
});

describe('hostClass and aggregateRequests', () => {
  it('classifies the app’s hosts', () => {
    expect(hostClass('https://tcgbusfs.blob.core.windows.net/blobbus/GetEstimateTime.gz')).toBe('tpe-blob-eta');
    expect(hostClass('https://tcgbusfs.blob.core.windows.net/ntpcbus/GetBusData.gz')).toBe('ntpc-blob-gps');
    expect(hostClass('https://tcgbusfs.blob.core.windows.net/blobbus/GetBusEvent.gz')).toBe('tpe-blob-a2');
    expect(hostClass('https://tcgbusfs.blob.core.windows.net/blobbus/GetStop.gz')).toBe('tpe-blob-static');
    expect(hostClass('https://tpbus.hinoka.org/ntpc/stops')).toBe('proxy');
    expect(hostClass('https://tpbus.hinoka.org/ota/production/manifest.json')).toBe('ota');
    expect(hostClass('https://tiles.openfreemap.org/planet')).toBe('ofm-index');
    expect(hostClass('https://tiles.openfreemap.org/planet/20261122_124456_pt/14/1/2.pbf')).toBe('ofm-tiles');
    expect(hostClass('https://tiles.openfreemap.org/sprites/ofm_f384/ofm@2x.png')).toBe('ofm-sprites');
    expect(hostClass('https://tiles.openfreemap.org/fonts/Noto%20Sans/0-255.pbf')).toBe('ofm-glyphs');
    expect(hostClass('http://127.0.0.1:5180/src/main.ts')).toBe('app');
    expect(hostClass('not a url')).toBe('other');
  });
  it('sums per phase and in total', () => {
    const agg = aggregateRequests([
      { phase: 'stop', url: 'https://tcgbusfs.blob.core.windows.net/blobbus/GetEstimateTime.gz', status: 200, bytes: 100 },
      { phase: 'stop', url: 'https://tcgbusfs.blob.core.windows.net/blobbus/GetEstimateTime.gz', status: 304, bytes: 5 },
      { phase: 'route', url: 'https://tpbus.hinoka.org/ntpc/stops', status: 502, bytes: 10 },
      { phase: 'route', url: 'https://tpbus.hinoka.org/ntpc/routes', status: 0, bytes: 0, failed: true },
    ]);
    expect(agg.stop!['tpe-blob-eta']).toEqual({ requests: 2, bytes: 105, notModified: 1, failed: 0 });
    expect(agg.route!.proxy).toEqual({ requests: 2, bytes: 10, notModified: 0, failed: 2 });
    expect(agg.total!['tpe-blob-eta']!.requests).toBe(2);
  });
});

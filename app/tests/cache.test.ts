import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  cacheGet,
  cachePut,
  rejectedRefreshDelay,
  nextRefreshIn,
  refreshOutcome,
  REFRESH_REJECTED_MS,
  REFRESH_RETRY_MAX_MS,
  REFRESH_RETRY_MS,
  TTL_MS,
} from '../src/data/cache';
import type { StaticIndex } from '../src/core/types';

describe('when the stop index is refreshed next', () => {
  const now = 1_800_000_000_000;
  it('comes back when a good index turns a day old, never sooner than a minute', () => {
    expect(nextRefreshIn(now, 0, now)).toBe(TTL_MS);
    expect(nextRefreshIn(now - TTL_MS + 5 * 60_000, 0, now)).toBe(5 * 60_000);
    expect(nextRefreshIn(now - 3 * TTL_MS, 0, now)).toBe(REFRESH_RETRY_MS); // already overdue (a bundled seed, an old cache)
    expect(nextRefreshIn(NaN, 0, now)).toBe(REFRESH_RETRY_MS);
  });
  it('retries a failed refresh with a doubling wait, at most hourly, whatever the age of the index', () => {
    expect(nextRefreshIn(now, 1, now)).toBe(60_000);
    expect(nextRefreshIn(now, 2, now)).toBe(120_000);
    expect(nextRefreshIn(now - 3 * TTL_MS, 3, now)).toBe(240_000);
    expect(nextRefreshIn(now, 7, now)).toBe(REFRESH_RETRY_MAX_MS);
    expect(nextRefreshIn(now, 500, now)).toBe(REFRESH_RETRY_MAX_MS);
  });
  it('waits six hours after a refresh that was downloaded and rejected: the same data would be rejected again', () => {
    expect(nextRefreshIn(now - 3 * TTL_MS, 0, now, true)).toBe(REFRESH_REJECTED_MS);
    expect(nextRefreshIn(now, 3, now, true)).toBe(REFRESH_REJECTED_MS);
  });
});

describe('what a downloaded refresh leads to (#35 D7)', () => {
  const big = (sources?: string[], n = 2000, v = 9000, dropped = 0): StaticIndex => ({
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    ...(sources ? { sources } : {}),
    locations: Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, {} as never])),
    routes: {},
    visitsByLocation: {},
    sequences: {},
    stats: { visits: v, droppedVisits: dropped, syntheticLocations: 0 },
  });
  const now = 1_800_000_000_000;
  it('a refresh missing New Taipei because the proxy failed is retried on the failure backoff, not rejected for six hours', () => {
    const o = refreshOutcome(big(['tpe']), big(['tpe', 'ntpc']));
    expect(o).toEqual({ kind: 'retry', reason: 'lost source ntpc' });
    // the worker counts it as a failed attempt: 1 min, then doubling
    expect(nextRefreshIn(now, 1, now, false)).toBe(REFRESH_RETRY_MS);
  });
  it('a bad dataset is still rejected', () => {
    expect(refreshOutcome(big(['tpe'], 10, 10), big(['tpe']))).toMatchObject({ kind: 'reject' });
    expect(refreshOutcome(big(['tpe', 'ntpc'], 9000, 40000), big(['tpe', 'ntpc']))).toMatchObject({ kind: 'reject' });
    expect(refreshOutcome(big(['tpe'], 2000, 9000, 5000), big(['tpe']))).toMatchObject({
      kind: 'reject',
      reason: 'too many dropped visits',
    });
  });
  it('a good refresh is accepted', () => {
    expect(refreshOutcome(big(['tpe', 'ntpc']), big(['tpe', 'ntpc']))).toEqual({ kind: 'accept' });
    expect(refreshOutcome(big(['tpe', 'ntpc']), undefined)).toEqual({ kind: 'accept' });
  });
});

describe('rejectedRefreshDelay (persisted refresh rejection)', () => {
  const now = 1_000_000_000_000,
    rej = (over = {}) => ({ at: now - 3600_000, indexBuiltAt: 42, reason: 'counts shifted', ...over });
  it('returns the remaining back-off for the same index generation within six hours', () => {
    expect(rejectedRefreshDelay(42, rej(), now)).toBe(REFRESH_REJECTED_MS - 3600_000);
    expect(rejectedRefreshDelay(42, rej({ at: now }), now)).toBe(REFRESH_REJECTED_MS);
  });
  it('refreshes (null) for another generation, an expired record, a clock that went backwards, or no record', () => {
    expect(rejectedRefreshDelay(43, rej(), now)).toBeNull();
    expect(rejectedRefreshDelay(42, rej({ at: now - REFRESH_REJECTED_MS }), now)).toBeNull();
    expect(rejectedRefreshDelay(42, rej({ at: now + 1000 }), now)).toBeNull();
    expect(rejectedRefreshDelay(42, undefined, now)).toBeNull();
  });
});

// The data worker's IndexedDB store (#388): one 'tpbus' database, version 1, one 'kv' object store keyed by string. The registry (#374)
// changes cache keys and versions, so the store's own behaviour is pinned here against fake-indexeddb.
describe('cacheGet / cachePut (IndexedDB)', () => {
  beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
  afterEach(() => vi.unstubAllGlobals());
  const rawGet = (key: string) =>
    new Promise<unknown>((res, rej) => {
      const r = indexedDB.open('tpbus', 1);
      r.onerror = () => rej(r.error);
      r.onsuccess = () => {
        const g = r.result.transaction('kv').objectStore('kv').get(key);
        g.onsuccess = () => res(g.result);
        g.onerror = () => rej(g.error);
      };
    });
  it('reads undefined from an empty (new) database, creating the kv store', async () => {
    expect(await cacheGet('static-v1')).toBeUndefined();
    expect(await rawGet('static-v1')).toBeUndefined(); // the store now exists in database "tpbus" v1
  });
  it('round-trips structured values by key, and a later put replaces the value', async () => {
    const value = { version: 1, builtAt: 5, nested: { list: [1, 2, 3] }, at: new Date(0) };
    await cachePut('static-v1', value);
    await cachePut('static-refresh-rejected', { at: 1, indexBuiltAt: 5, reason: 'x' });
    expect(await cacheGet('static-v1')).toEqual(value);
    expect(await cacheGet('static-refresh-rejected')).toEqual({ at: 1, indexBuiltAt: 5, reason: 'x' });
    expect(await rawGet('static-v1')).toEqual(value); // written to "tpbus"/"kv" under the plain key
    await cachePut('static-v1', { version: 1, builtAt: 6 });
    expect(await cacheGet('static-v1')).toEqual({ version: 1, builtAt: 6 });
    expect(await cacheGet('other')).toBeUndefined();
  });
  it('reads what an earlier session wrote straight into the store (the old-cache upgrade path)', async () => {
    await new Promise<void>((res, rej) => {
      const r = indexedDB.open('tpbus', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => {
        const tx = r.result.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({ version: 1, legacy: true }, 'static-v1');
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      };
    });
    expect(await cacheGet('static-v1')).toEqual({ version: 1, legacy: true });
  });
  it('without IndexedDB (private mode etc.) reads undefined and writes nothing, without throwing', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(cachePut('static-v1', { a: 1 })).resolves.toBeUndefined();
    await expect(cacheGet('static-v1')).resolves.toBeUndefined();
  });
  it('a database that fails to open reads undefined and swallows the write', async () => {
    const failing = {
      open: () => {
        const r: { error: Error; onerror?: () => void } = { error: new Error('blocked') };
        setTimeout(() => r.onerror?.());
        return r;
      },
    };
    vi.stubGlobal('indexedDB', failing);
    await expect(cacheGet('static-v1')).resolves.toBeUndefined();
    await expect(cachePut('static-v1', 1)).resolves.toBeUndefined();
  });
  it('a value the store cannot clone is not written and does not throw', async () => {
    await expect(cachePut('static-v1', { f: () => 1 })).resolves.toBeUndefined();
    expect(await cacheGet('static-v1')).toBeUndefined();
  });
});

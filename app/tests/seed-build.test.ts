import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { assembleSeed, decodeSeed, encodeSeed, isTaipeiOnly, stopCatalogFromSeed } from '../scripts/seed-build.mjs';
import type { StaticIndex } from '../src/core/types';

/** A synthetic one-source index big enough to pass the seed guard (>= 1000 locations, >= 5000 visits). */
function source(ns: 'tpe' | 'ntpc', locations: number, lon0: number): StaticIndex {
  const locs: StaticIndex['locations'] = {};
  const visits: StaticIndex['visitsByLocation'] = {};
  for (let i = 0; i < locations; i++) {
    const id = `${ns}:${i}`;
    locs[id] = { id, name: `${ns}站${i}`, address: '', lat: 25 + (i % 100) * 0.001, lon: lon0 + Math.floor(i / 100) * 0.001, bearing: 'E' };
    visits[id] = Array.from({ length: 6 }, () => ({}) as never);
  }
  return {
    version: 1,
    builtAt: 1_700_000_000_000,
    sourceUpdatedAt: '',
    sources: [ns],
    locations: locs,
    routes: { [`${ns}:r1`]: { id: `${ns}:r1`, name: '1' } as never },
    visitsByLocation: visits,
    stats: { visits: locations * 6, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
  };
}

const taipei = () => source('tpe', 1200, 121.4);
const ntpc = () => source('ntpc', 1100, 121.7);
const both = () => assembleSeed({ taipei: taipei(), loadNtpc: async () => ntpc(), prev: undefined });

describe('assembleSeed', () => {
  it('carries both cities, keeping each id namespace and the source list', async () => {
    const { index, guard } = await both();
    expect(index.sources).toEqual(['tpe', 'ntpc']);
    const ids = Object.keys(index.locations);
    expect(ids).toHaveLength(2300);
    expect(ids.filter(i => i.startsWith('tpe:'))).toHaveLength(1200);
    expect(ids.filter(i => i.startsWith('ntpc:'))).toHaveLength(1100);
    expect(Object.keys(index.routes).sort()).toEqual(['ntpc:r1', 'tpe:r1']);
    expect(index.stats.visits).toBe(2300 * 6);
    expect(index.version).toBe(1);
    expect(guard).toMatchObject({ ok: true, reason: null, forced: false });
    expect(guard.next).toEqual({ tpe: { locations: 1200, visits: 7200 }, ntpc: { locations: 1100, visits: 6600 } });
  });

  it('keeps a Taipei-only seed Taipei-only and never touches the New Taipei feed, unless --with-ntpc', async () => {
    const prev = taipei();
    const loadNtpc = vi.fn(async () => ntpc());
    const only = await assembleSeed({ taipei: taipei(), loadNtpc, prev });
    expect(only.index.sources).toEqual(['tpe']);
    expect(loadNtpc).not.toHaveBeenCalled();
    expect(only.guard.ok).toBe(true);
    const grown = await assembleSeed({ taipei: taipei(), loadNtpc, prev, withNtpc: true });
    expect(loadNtpc).toHaveBeenCalledOnce();
    expect(grown.index.sources).toEqual(['tpe', 'ntpc']);
    expect(grown.guard.ok).toBe(true); // adding a source is not a ±20% shift
  });

  it('isTaipeiOnly is true only for a committed seed whose sole source is tpe', () => {
    expect(isTaipeiOnly(taipei())).toBe(true);
    expect(isTaipeiOnly(taipei(), true)).toBe(false);
    expect(isTaipeiOnly(undefined)).toBe(false);
    expect(isTaipeiOnly({ ...taipei(), sources: ['tpe', 'ntpc'] })).toBe(false);
  });

  it('lets the first two-city seed through with no previous seed', async () => {
    expect((await both()).guard.ok).toBe(true);
  });

  it('refuses a truncated feed and a lost source, and --force overrides', async () => {
    const prev = (await both()).index;
    const truncated = await assembleSeed({ taipei: source('tpe', 500, 121.4), loadNtpc: async () => ntpc(), prev });
    expect(truncated.guard.ok).toBe(false);
    expect(truncated.guard.reason).toMatch(/too small|shifted/);
    const forced = await assembleSeed({ taipei: source('tpe', 500, 121.4), loadNtpc: async () => ntpc(), prev, force: true });
    expect(forced.guard).toMatchObject({ ok: true, forced: true });
    // Taipei-only against a two-city committed seed is not possible through assembleSeed (it merges); a lost source needs an explicit index.
    const lost = await assembleSeed({ taipei: taipei(), loadNtpc: async () => ntpc(), prev: { ...prev, sources: ['tpe', 'ntpc', 'x'] } });
    expect(lost.guard.reason).toBe('lost source x');
  });

  it('a failing New Taipei fetch fails the build loudly instead of dropping the source', async () => {
    const prev = (await both()).index;
    await expect(
      assembleSeed({
        taipei: taipei(),
        loadNtpc: async () => {
          throw new Error('ntpc down');
        },
        prev,
      }),
    ).rejects.toThrow('ntpc down');
  });

  it('is deterministic: the same inputs give the same bytes', async () => {
    const a = encodeSeed((await both()).index);
    const b = encodeSeed((await both()).index);
    expect(a.equals(b)).toBe(true);
  });
});

describe('encodeSeed / decodeSeed', () => {
  it('round-trips through gzip and stays within a size bound', async () => {
    const { index } = await both();
    const bytes = encodeSeed(index);
    expect(bytes[0]).toBe(0x1f); // gzip magic
    expect(decodeSeed(bytes)).toEqual(index);
    expect(gunzipSync(bytes).length).toBeGreaterThan(bytes.length);
    expect(bytes.length).toBeLessThan(2_000_000);
  });
});

describe('stopCatalogFromSeed', () => {
  it('lists every location of both cities once, with namespaced ids kept and a stable order', async () => {
    const bytes = encodeSeed((await both()).index);
    const a = stopCatalogFromSeed(bytes);
    const ids = a.catalog.sides.map((s: string[]) => s[1]);
    expect(ids).toHaveLength(2300);
    expect(new Set(ids).size).toBe(2300);
    expect(ids.some((i: string) => i.startsWith('tpe:'))).toBe(true);
    expect(ids.some((i: string) => i.startsWith('ntpc:'))).toBe(true);
    expect(a.places).toBeGreaterThan(0);
    expect(a.places).toBeLessThanOrEqual(2300);
    expect(a.catalog.builtAt).toBe(1_700_000_000_000);
    expect(a.catalog.version).toMatch(/^[0-9a-f]{8}$/);
    const b = stopCatalogFromSeed(bytes);
    expect(b.json).toBe(a.json);
    expect(JSON.parse(a.json)).toEqual(a.catalog);
  });

  it('changes the catalog version when a side moves', async () => {
    const { index } = await both();
    const moved = structuredClone(index);
    moved.locations['tpe:0'].lon += 0.01;
    expect(stopCatalogFromSeed(encodeSeed(moved)).catalog.version).not.toBe(stopCatalogFromSeed(encodeSeed(index)).catalog.version);
  });
});

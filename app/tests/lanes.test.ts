import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { laneShard } from '../src/core/lane-shards';

type LanesModule = typeof import('../src/data/lanes');
let lanes: LanesModule;
const urls: string[] = [];
let fail = new Set<number>();
const shardOfUrl = (u: string) => +/\/geo\/lanes\/(\d+)\.json$/.exec(u)![1]!;
/** Ids that land in distinct shards: id(i) is the first `tpe:L<n>` whose shard is i. */
const idIn = (shard: number) => {
  for (let n = 0; ; n++) if (laneShard(`tpe:L${n}`) === shard) return `tpe:L${n}`;
};
const feature = (lid: string, k: 'in' | 'out', w?: number) => ({ lid, k, ...(w ? { w } : {}), coords: [[121.5, 25] as [number, number]] });

beforeEach(async () => {
  vi.resetModules();
  lanes = await import('../src/data/lanes');
  urls.length = 0;
  fail = new Set();
  // Every shard holds a two-branch lane for the first id of that shard, plus a 'w' lane on tpe:L6017's shard.
  vi.stubGlobal('fetch', async (u: string) => {
    urls.push(u);
    const i = shardOfUrl(u);
    if (fail.has(i)) throw new Error('offline');
    const id = idIn(i),
      features = [feature(id, 'out'), feature(id, 'in')];
    if (i === laneShard('tpe:L6017')) features.push(feature('tpe:L6017', 'out', 4.5));
    return { ok: true, status: 200, text: async () => JSON.stringify({ license: 'ODbL', features }) } as Response;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lanesFor', () => {
  it('fetches only the shards the ids fall in, once each, and groups branches by location id', async () => {
    const a = idIn(3),
      b = idIn(40),
      m = await lanes.lanesFor([a, b, 'tpe:L6017', 'tpe:nolanes']);
    const want = [...new Set([3, 40, laneShard('tpe:L6017'), laneShard('tpe:nolanes')])].sort((x, y) => x - y);
    expect(urls.map(shardOfUrl).sort((x, y) => x - y)).toEqual(want);
    expect(m.get(a)).toEqual([
      { k: 'out', coords: [[121.5, 25]] },
      { k: 'in', coords: [[121.5, 25]] },
    ]);
    expect(m.get('tpe:L6017')).toEqual([{ k: 'out', coords: [[121.5, 25]], w: 4.5 }]);
    expect(m.has('tpe:nolanes')).toBe(false);
    expect([...m.keys()].sort()).toEqual([a, b, 'tpe:L6017'].sort());
  });
  it('shares one fetch between concurrent callers and serves later calls from the cache', async () => {
    const a = idIn(5);
    await Promise.all([lanes.lanesFor([a]), lanes.lanesFor([a]), lanes.lanesFor([a])]);
    await lanes.lanesFor([a]);
    expect(urls).toEqual(['/geo/lanes/5.json']);
  });
  it('keeps at most MAX_LANE_SHARDS shards, evicting the least recently used', async () => {
    const N = lanes.MAX_LANE_SHARDS;
    for (let i = 0; i < N; i++) await lanes.lanesFor([idIn(i)]);
    await lanes.lanesFor([idIn(0)]); // touch 0: now 1 is the oldest
    expect(urls).toHaveLength(N);
    await lanes.lanesFor([idIn(N)]); // evicts 1
    await lanes.lanesFor([idIn(0)]);
    expect(urls).toHaveLength(N + 1);
    expect((await lanes.lanesFor([idIn(1)])).get(idIn(1))).toHaveLength(2);
    expect(urls.at(-1)).toBe('/geo/lanes/1.json');
  });
  it('a failed shard means no lanes for its ids (others still come back), and is retried on the next call', async () => {
    const a = idIn(2),
      b = idIn(9);
    fail.add(2);
    const m = await lanes.lanesFor([a, b]);
    expect(m.has(a)).toBe(false);
    expect(m.get(b)).toHaveLength(2);
    fail.clear();
    expect((await lanes.lanesFor([a])).get(a)).toHaveLength(2);
    expect(urls.filter(u => u === '/geo/lanes/2.json')).toHaveLength(2);
  });
  it('an HTTP error or a bad body is "no lanes", not a throw', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, text: async () => '' }) as Response);
    expect((await lanes.lanesFor([idIn(1)])).size).toBe(0);
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, text: async () => '{not json' }) as Response);
    expect((await lanes.lanesFor([idIn(1)])).size).toBe(0);
    expect((await lanes.lanesFor([])).size).toBe(0);
  });
});

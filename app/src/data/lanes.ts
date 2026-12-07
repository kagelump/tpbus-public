import { nowMs, tlog } from '../perf';
import { laneShard, type LaneFeature } from '../core/lane-shards';
import { asset } from './asset';
/** `w`: highlight width in metres; set for second-pass lanes on narrow service roads / links (else the fixed wash width applies). */
export interface LaneBranch {
  k: 'in' | 'out';
  coords: [number, number][];
  w?: number;
}
type Shard = Map<string, LaneBranch[]>;
/** Shards kept in memory (about 100–140 KB of JSON each); least recently used first. A stop needs one or two. */
export const MAX_LANE_SHARDS = 8;
const shards = new Map<number, Promise<Shard | null>>();

function fetchShard(i: number): Promise<Shard | null> {
  const t0 = nowMs();
  return fetch(asset(`/geo/lanes/${i}.json`), { signal: AbortSignal.timeout(15_000) })
    .then(async r => {
      const th = nowMs();
      if (!r.ok) return null;
      const tx = await r.text(),
        tb = nowMs(),
        j = JSON.parse(tx) as { features: LaneFeature[] },
        m: Shard = new Map();
      for (const f of j.features)
        (m.get(f.lid) ?? m.set(f.lid, []).get(f.lid)!).push({ k: f.k, coords: f.coords, ...(f.w ? { w: f.w } : {}) });
      tlog(`fetch geo/lanes/${i}`, t0, {
        ttfb: Math.round(th - t0),
        body: Math.round(tb - th),
        parse: Math.round(nowMs() - tb),
        kb: Math.round(tx.length / 1024),
      });
      return m;
    })
    .catch(() => null);
}

/** One shard, shared by concurrent callers and kept in a small LRU. A failure is not remembered, so the next stop opened retries it. */
function loadShard(i: number): Promise<Shard | null> {
  let p = shards.get(i);
  if (p) shards.delete(i);
  else {
    const q = (p = fetchShard(i));
    void q.then(s => {
      if (!s && shards.get(i) === q) shards.delete(i);
    });
  }
  shards.set(i, p);
  for (const k of shards.keys()) {
    if (shards.size <= MAX_LANE_SHARDS) break;
    shards.delete(k);
  }
  return p;
}

/** Lane branches of these location ids, fetching only the shards they fall in (core/lane-shards.ts). Each stop has 'out' branches (the roads
 *  buses take after it) and 'in' branches (the roads they arrive on). Ids with no lanes, or whose shard failed to load, are absent:
 *  failure means "draw no lane highlight". */
export async function lanesFor(ids: string[]): Promise<Map<string, LaneBranch[]>> {
  const need = [...new Set(ids.map(id => laneShard(id)))],
    got = new Map(await Promise.all(need.map(async i => [i, await loadShard(i)] as const))),
    out = new Map<string, LaneBranch[]>();
  for (const id of ids) {
    const c = got.get(laneShard(id))?.get(id);
    if (c) out.set(id, c);
  }
  return out;
}

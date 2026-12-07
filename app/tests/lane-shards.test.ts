import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { laneShard, splitLaneShards, LANE_SHARDS, type LaneDoc } from '../src/core/lane-shards';

describe('laneShard', () => {
  it('is stable: the app and the build must agree on which file holds a stop (pinned values; rebuild the shards if these change)', () => {
    expect(laneShard('tpe:L6017')).toBe(8);
    expect(laneShard('tpe:L6015')).toBe(46);
    expect(laneShard('ntpc:L1')).toBe(15);
    expect(laneShard('tpe:L6017', 7)).toBe(2);
    expect(laneShard('')).toBe(0x811c9dc5 % LANE_SHARDS);
  });
  it('is in range and spreads sequential ids of both cities evenly', () => {
    const counts = new Array<number>(LANE_SHARDS).fill(0),
      n = 12_000;
    for (let i = 0; i < n; i++) {
      const s = laneShard(i % 2 ? `tpe:L${1000 + i}` : `ntpc:L${70000 + i}`);
      expect(Number.isInteger(s) && s >= 0 && s < LANE_SHARDS).toBe(true);
      counts[s]!++;
    }
    const mean = n / LANE_SHARDS;
    expect(Math.min(...counts)).toBeGreaterThan(mean * 0.6);
    expect(Math.max(...counts)).toBeLessThan(mean * 1.4);
  });
});

describe('splitLaneShards', () => {
  const doc: LaneDoc = {
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: '2026-11-14T21:20:41Z',
    assumption: 'stylised',
    features: [
      { lid: 'tpe:L6017', k: 'out', coords: [[1, 2]] },
      { lid: 'tpe:L6015', k: 'in', w: 4, coords: [[3, 4]] },
      { lid: 'tpe:L6017', k: 'in', coords: [[5, 6]] },
    ],
  };
  it('writes every shard with the licence header and puts each feature in its key’s shard, in order', () => {
    const out = splitLaneShards(doc);
    expect(out).toHaveLength(LANE_SHARDS);
    for (const [i, s] of out.entries()) {
      expect(s).toMatchObject({ license: doc.license, snapshot: doc.snapshot, assumption: doc.assumption, shard: i, shards: LANE_SHARDS });
      for (const f of s.features) expect(laneShard(f.lid)).toBe(i);
    }
    expect(out[8]!.features).toEqual([doc.features[0], doc.features[2]]);
    expect(out[46]!.features).toEqual([doc.features[1]]);
    expect(out.reduce((a, s) => a + s.features.length, 0)).toBe(3);
  });
});

describe('shipped shards (public/geo/lanes/)', () => {
  it('match the key and the count, keep the ODbL header, and are not missing or extra files', () => {
    const dir = new URL('../public/geo/lanes/', import.meta.url),
      files = readdirSync(dir).sort((a, b) => parseInt(a) - parseInt(b));
    expect(files).toEqual(Array.from({ length: LANE_SHARDS }, (_, i) => `${i}.json`));
    for (const [i, f] of files.entries()) {
      const s = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as LaneDoc;
      expect(s.license).toMatch(/ODbL.*OpenStreetMap/);
      expect(s.snapshot).toBeTruthy();
      expect(s.shards).toBe(LANE_SHARDS);
      expect(s.features.every(x => laneShard(x.lid) === i)).toBe(true);
    }
  });
  it('are exactly the split of data/lanes.json (rebuild with scripts/build-lane-shards.mjs after changing it)', () => {
    const whole = JSON.parse(readFileSync(new URL('../data/lanes.json', import.meta.url), 'utf8')) as LaneDoc,
      dir = new URL('../public/geo/lanes/', import.meta.url);
    for (const [i, s] of splitLaneShards(whole).entries())
      expect(JSON.parse(readFileSync(new URL(`${i}.json`, dir), 'utf8'))).toEqual(JSON.parse(JSON.stringify(s)));
  });
});

import { describe, expect, it } from 'vitest';
// @ts-expect-error The standalone Node e2e runner is plain JavaScript.
import { parseShard, shardOf } from '../e2e/shard.mjs';

const flows: [string, string][] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(n => [n, `e2e/${n}.mjs`]);

describe('e2e shardOf', () => {
  it('runs every flow exactly once across the shards', () => {
    for (const n of [1, 2, 3, 6, 10]) {
      const all = Array.from({ length: n }, (_, i) => shardOf(flows, `${i + 1}/${n}`)).flat();
      expect(all.map((f: [string, string]) => f[0]).sort()).toEqual(flows.map((f: [string, string]) => f[0]));
    }
  });

  it('balances by cost, longest first, and keeps list order within a shard', () => {
    const cost = { a: 100, b: 10, c: 60, d: 50, e: 10 };
    const five = flows.slice(0, 5);
    // a (100) → 1; c (60) → 2; d (50) → 2, now 110; b (10) → 1, now 110; e (10) → the first of the tied shards, 1.
    expect(shardOf(five, '1/2', cost).map((f: [string, string]) => f[0])).toEqual(['a', 'b', 'e']);
    expect(shardOf(five, '2/2', cost).map((f: [string, string]) => f[0])).toEqual(['c', 'd']);
  });

  it('is the whole list for 1/1 and may be empty when shards outnumber flows', () => {
    expect(shardOf(flows, '1/1')).toEqual(flows);
    expect(shardOf(flows.slice(0, 2), '3/3')).toEqual([]);
  });

  it('rejects malformed specs', () => {
    for (const bad of ['0/2', '3/2', '1', 'a/b', '1/0', '']) expect(() => parseShard(bad)).toThrow(/--shard/);
    expect(parseShard('2/6')).toEqual({ index: 2, count: 6 });
  });
});

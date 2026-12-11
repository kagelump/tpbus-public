import { describe, expect, it } from 'vitest';
import { buildKeyColumn, exactRows, keyAt, Match, scanKeys } from '../src/core/places/key-column';
import { fold } from '../src/core/places/place-search';
import { joinColumn } from '../src/core/places/text-column';

describe('KeyColumn', () => {
  const raw = joinColumn(['台北車站', '臺北車站', 'Taipei Main Station', '北車;台北車站', '中山路', '']);
  const plain = buildKeyColumn(raw, fold);
  const lists = buildKeyColumn(raw, fold, ';');

  it('keeps only the rows that are not their own key', () => {
    expect([...plain.rows]).toEqual([1, 2, 3]);
    expect(keyAt(plain, 0)).toBe('台北車站');
    expect(keyAt(plain, 1)).toBe('台北車站');
    expect(keyAt(plain, 2)).toBe('taipeimainstation');
    // a list whose elements are each their own key needs no copy
    expect([...lists.rows]).toEqual([1, 2]);
  });

  it('finds a row through its raw text or its folded key, once each', () => {
    const hits = scanKeys(plain, '台北車站', 100);
    expect([...hits.keys()].sort()).toEqual([0, 1, 3]);
    expect(hits.get(0)).toEqual({ match: Match.Exact, key: 0 });
    expect(hits.get(3)!.match).toBe(Match.Substring);
    expect(scanKeys(plain, 'taipeimain', 100).get(2)).toEqual({ match: Match.Prefix, key: 0 });
  });

  it('scores each element of a list on its own', () => {
    expect(scanKeys(lists, '台北車站', 100, ';').get(3)).toEqual({ match: Match.Exact, key: 1 });
    expect(scanKeys(lists, '北車', 100, ';').get(3)).toEqual({ match: Match.Exact, key: 0 });
  });

  it('lists the rows whose whole key is a string', () => {
    expect(exactRows(plain, '台北車站', 10)).toEqual([0, 1]);
    expect(exactRows(plain, '中山', 10)).toEqual([]);
    expect(exactRows(plain, '中山路', 10)).toEqual([4]);
  });

  it('stops at the row budget', () => {
    expect(scanKeys(plain, '台北車站', 1).size).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import { sameData } from '../src/core/same-data';

describe('sameData', () => {
  it('compares JSON values deeply', () => {
    expect(sameData({ a: [1, { b: 'x' }], c: null }, { c: null, a: [1, { b: 'x' }] })).toBe(true);
    expect(sameData({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameData({ a: 1 }, { b: 1 })).toBe(false);
    expect(sameData([1], { 0: 1 })).toBe(false);
    expect(sameData({ a: true }, { a: 1 })).toBe(false);
    expect(sameData(null, {})).toBe(false);
    expect(sameData([1, 2], [2, 1])).toBe(false);
    expect(sameData({ a: undefined }, { b: undefined })).toBe(false);
  });
});

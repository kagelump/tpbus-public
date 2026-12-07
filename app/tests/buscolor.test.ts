import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { busColorOf, type BusColors } from '../src/core/buscolor';

const c: BusColors = { v: 1, operators: { 甲: ['#111111', '#999999'] }, routes: { '甲|X1': ['#222222'] } };
describe('bus colour by operator livery', () => {
  it('route exception, then operator, then null', () => {
    expect(busColorOf(c, '甲', 'X1')).toEqual(['#222222']);
    expect(busColorOf(c, '甲', '307')).toEqual(['#111111', '#999999']);
    expect(busColorOf(c, '乙', '307')).toBeNull();
    expect(busColorOf(c, undefined, '307')).toBeNull();
    expect(busColorOf(null, '甲', '307')).toBeNull();
  });
  it('the shipped artifact is well formed', () => {
    const j = JSON.parse(readFileSync(new URL('../public/geo/bus-colors.json', import.meta.url), 'utf8')) as BusColors;
    expect(Object.keys(j.operators).length).toBeGreaterThanOrEqual(10);
    for (const l of [...Object.values(j.operators), ...Object.values(j.routes)]) {
      expect(l.length).toBeGreaterThanOrEqual(1);
      for (const v of l) expect(v).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(j.operators['欣欣客運']![0]).toBe('#ec7fa9'); // pink, not the CSV's first-listed blue
  });
});

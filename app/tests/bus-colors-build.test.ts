import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { busColors, HEX, livery, parseCsv } from '../scripts/bus-colors-build.mjs';

const HEAD = 'Route number,Operator,Color keywords,Description';
const csv = (...rows: string[]) => '﻿' + [HEAD, ...rows].join('\r\n') + '\r\n';

describe('parseCsv', () => {
  it('reads quoted fields with commas, strips the BOM and skips blank lines', () => {
    expect(parseCsv(csv('307,大都會客運,"red, white","red body, white band"', '', '1,"甲,乙",blue'))).toEqual([
      { 'Route number': '307', Operator: '大都會客運', 'Color keywords': 'red, white', Description: 'red body, white band' },
      { 'Route number': '1', Operator: '甲,乙', 'Color keywords': 'blue', Description: '' },
    ]);
  });
});

describe('livery', () => {
  it('takes the first non-white keyword as the body and the next as the stripe', () => {
    expect(livery('white, red, blue', '甲')).toEqual([HEX.red, HEX.blue]);
    expect(livery('green', '甲')).toEqual([HEX.green]);
  });
  it('keeps an all-white bus white, drops unknown keywords and leaves multicolor out', () => {
    expect(livery('white', '甲')).toEqual([HEX.white]);
    expect(livery('teal, orange', '甲')).toEqual([HEX.orange]);
    expect(livery('multicolor', '甲')).toBeNull();
  });
  it('applies the per-operator body override', () => {
    expect(livery('blue, white', '欣欣客運')).toEqual([HEX.pink, HEX.blue]);
  });
});

describe('busColors', () => {
  const doc = busColors(
    csv(
      '1,乙客運,"blue, white",',
      '2,乙客運,"blue, white",',
      '3,乙客運,"red",',
      '10,甲客運,green,',
      '11,甲客運,multicolor,',
      '20,丙客運,"white, orange, black",',
    ),
  );
  it('has the schema version and one most-common livery per operator, in zh-Hant order', () => {
    expect(doc.v).toBe(2);
    expect(doc.operators).toEqual({ 乙客運: [HEX.blue], 丙客運: [HEX.orange, HEX.black], 甲客運: [HEX.green] });
    expect(Object.keys(doc.operators)).toEqual(['乙客運', '丙客運', '甲客運'].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  });
  it('lists a route only where it differs from its operator, keyed operator|route', () => {
    expect(doc.routes).toEqual({ '乙客運|3': [HEX.red] });
  });
  // Operators are sorted, so their order does not follow the CSV. Ties between two equally common liveries, and the order of an operator's
  // exception routes, still follow row order (unchanged builder behaviour), so this fixture has neither.
  it('is the same whatever order the rows come in, given no tied liveries', () => {
    const rows = ['1,乙客運,blue,', '2,乙客運,blue,', '3,乙客運,red,', '10,甲客運,green,', '20,丙客運,orange,'];
    const a = busColors(csv(...rows)),
      b = busColors(csv(...[...rows].reverse()));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
  it('writes only hex colours, one or two per entry', () => {
    for (const c of [...Object.values(doc.operators), ...Object.values(doc.routes)] as string[][]) {
      expect(c.length).toBeGreaterThanOrEqual(1);
      expect(c.length).toBeLessThanOrEqual(2);
      for (const h of c) expect(h).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

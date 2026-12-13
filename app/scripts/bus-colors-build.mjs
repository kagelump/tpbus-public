// The importable part of build-bus-colors.mjs: the route × operator colour CSV in, the public/geo/bus-colors.json document out. The CLI keeps
// the file I/O, so tests/bus-colors-build.test.ts can pin the output on a small CSV.
export const HEX = {
  red: '#d9433b',
  orange: '#ee7d22',
  blue: '#2f73d1',
  green: '#2e9a62',
  pink: '#ec7fa9',
  yellow: '#f0b92b',
  black: '#3a3f46',
  gray: '#7d8791',
  silver: '#9aa4ae',
  beige: '#d9bd8c',
  white: '#f2f2ee',
};
export function parseCsv(t) {
  // RFC-4180 enough for this file: quoted fields with commas, no embedded newlines
  const rows = [];
  for (const line of t.replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line) continue;
    const f = [];
    let cur = '',
      q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) {
        f.push(cur);
        cur = '';
      } else cur += ch;
    }
    f.push(cur);
    rows.push(f);
  }
  const [h, ...b] = rows;
  return b.map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}
const BODY_OVERRIDE = { 欣欣客運: 'pink' }; // the CSV lists blue first, but its description says the buses are distinctively pink
export const livery = (kw, op) => {
  const k = kw
      .split(',')
      .map(s => s.trim())
      .filter(s => HEX[s]),
    solid = k.filter(s => s !== 'white'),
    body = BODY_OVERRIDE[op] ?? solid[0] ?? k[0];
  if (!body) return null;
  const stripe = solid.find(s => s !== body);
  return stripe ? [HEX[body], HEX[stripe]] : [HEX[body]];
};
/**
 * public/geo/bus-colors.json for the CSV text (header row: Route number, Operator, Color keywords): one livery per operator, its most common,
 * plus an exception for each (operator, route) whose livery differs. Operators are in zh-Hant order.
 */
export function busColors(csv) {
  const rows = parseCsv(csv),
    byOp = new Map();
  for (const r of rows) {
    const l = livery(r['Color keywords'], r.Operator);
    if (!l) continue;
    const c = l.join('/');
    const m = byOp.get(r.Operator) ?? byOp.set(r.Operator, new Map()).get(r.Operator);
    (m.get(c) ?? m.set(c, []).get(c)).push(r['Route number']);
  }
  const operators = {},
    routes = {};
  for (const [op, m] of [...byOp].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'))) {
    const [dom] = [...m].sort((a, b) => b[1].length - a[1].length)[0];
    operators[op] = dom.split('/');
    for (const [c, rs] of m) if (c !== dom) for (const n of rs) routes[`${op}|${n}`] = c.split('/');
  }
  return { v: 2, operators, routes };
}

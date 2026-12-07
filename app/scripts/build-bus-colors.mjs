// Compresses data/bus-route-operator-colors-source.csv (route × operator → exterior colour keywords) into public/geo/bus-colors.json.
// Buses of one operator share a livery, so the artifact is one body colour per operator plus an exception only for the (operator, route) pairs whose
// keywords differ from that operator's most common set. The body colour is the first keyword that is not white (white buses are white with coloured bands,
// and a white box vanishes on the pale map); 'multicolor' has no single colour and is left out. The optional stripe is the next non-white keyword, if any.
// Entries are [body] or [body, stripe]; a route is listed only when it differs from its operator's most common livery.
// Run: node scripts/build-bus-colors.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const SRC = new URL('../data/bus-route-operator-colors-source.csv', import.meta.url),
  OUT = new URL('../public/geo/bus-colors.json', import.meta.url);
const HEX = {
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
function parseCsv(t) {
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
const livery = (kw, op) => {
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
const rows = parseCsv(readFileSync(SRC, 'utf8')),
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
writeFileSync(OUT, JSON.stringify({ v: 2, operators, routes }) + '\n');
console.log(`bus-colors.json: ${Object.keys(operators).length} operators, ${Object.keys(routes).length} route exceptions`);

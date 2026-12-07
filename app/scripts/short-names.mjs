// Regenerate docs/design/route-short-names.csv from the seed static index, and report display ambiguities.
// Usage: node scripts/short-names.mjs [path/to/static-index.json.gz]   (defaults to public/seed-static.json.gz)
// Node 24 loads the .ts module directly.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildShortNames, isIntendedLookalike } from '../src/core/short-name.ts';

const seed = process.argv[2] ?? new URL('../public/seed-static.json.gz', import.meta.url);
const idx = JSON.parse(gunzipSync(readFileSync(seed)).toString());
const routes = Object.values(idx.routes);
const cat = buildShortNames(routes);

const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
const rows = [...cat.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'zh-Hant') || a.routeId.localeCompare(b.routeId));
const header = ['full_name', 'short_name', 'layout', 'size', 'rule', 'id', 'qualifier', 'lines', 'shared_with', 'departure', 'destination'];
const csv = [header.join(',')];
for (const e of rows) {
  const r = idx.routes[e.routeId];
  // Keep the file to names worth a look in a PR: shortened, wrapped, or 5+ characters in the source.
  if (e.text === e.fullName && e.layout !== 'wrap' && [...e.fullName].length < 5) continue;
  csv.push(
    [
      e.fullName,
      e.text,
      e.layout,
      e.size,
      e.rule,
      e.id,
      e.qualifier,
      e.lines?.join('|'),
      e.sharedWith.map(id => idx.routes[id].name).join('|'),
      r.departure,
      r.destination,
    ]
      .map(q)
      .join(','),
  );
}
const out = new URL('../../docs/design/route-short-names.csv', import.meta.url);
writeFileSync(out, '﻿' + csv.join('\n') + '\n'); // BOM so Excel/Numbers read it as UTF-8
console.log(`wrote ${csv.length - 1} rows to ${out.pathname}`);

// Ambiguity: at one boarding side (locationId), two different routes must never show the same name AND the same "往 …" line.
const dest = (r, dir) => ((dir === 0 ? r.destination : r.departure) ?? '').replace(/\(.*?\)/g, '').trim();
let clashes = 0;
for (const [lid, visits] of Object.entries(idx.visitsByLocation)) {
  const seen = new Map();
  for (const v of visits) {
    const r = idx.routes[v.routeId],
      e = cat.get(v.routeId);
    if (!r || !e) continue;
    const sub = `${e.qualifier ?? ''}往${dest(r, v.direction)}`;
    const key = `${e.text}\u0000${sub}`;
    const prev = seen.get(key);
    if (prev && prev.routeId !== v.routeId && !isIntendedLookalike(idx.routes[prev.routeId].name, r.name)) {
      clashes++;
      if (clashes <= 40)
        console.log(
          `CLASH at ${idx.locations[lid]?.name ?? lid} (${lid}): ${e.text} / ${sub}  ←  ${idx.routes[prev.routeId].name} dir${prev.direction} vs ${r.name} dir${v.direction}`,
        );
    } else if (!prev) seen.set(key, v);
  }
}
console.log(`${clashes} ambiguous (location, name, subtitle) pairs`);
if (clashes > 0) process.exitCode = 1;

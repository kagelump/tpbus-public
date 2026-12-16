// Compresses data/bus-route-operator-colors-source.csv (route × operator → exterior colour keywords) into public/geo/bus-colors.json.
// Buses of one operator share a livery, so the artifact is one body colour per operator plus an exception only for the (operator, route) pairs whose
// keywords differ from that operator's most common set. The body colour is the first keyword that is not white (white buses are white with coloured bands,
// and a white box vanishes on the pale map); 'multicolor' has no single colour and is left out. The optional stripe is the next non-white keyword, if any.
// Entries are [body] or [body, stripe]; a route is listed only when it differs from its operator's most common livery.
// Run: node scripts/build-bus-colors.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { busColors } from './bus-colors-build.mjs';
const SRC = new URL('../data/bus-route-operator-colors-source.csv', import.meta.url),
  OUT = new URL('../public/geo/bus-colors.json', import.meta.url);
const doc = busColors(readFileSync(SRC, 'utf8'));
writeFileSync(OUT, JSON.stringify(doc) + '\n');
console.log(`bus-colors.json: ${Object.keys(doc.operators).length} operators, ${Object.keys(doc.routes).length} route exceptions`);

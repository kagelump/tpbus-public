// Build step: split the unsharded lanes bundle (data/lanes.json, written by build-street.mjs) into public/geo/lanes/<n>.json shards.
//   npx vite-node scripts/build-lane-shards.mjs        (build-street.mjs runs it at its end by importing this file)
// The app fetches only the shards of the stop being opened (services/geo-bundles.ts); the shard key and the split are in src/core/lane-shards.ts.
// data/lanes.json stays outside public/ so the app bundle does not carry the 8 MB file twice; the site publishes it as the ODbL download.
// © OpenStreetMap contributors, ODbL: every shard keeps the licence / snapshot / assumption header.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { splitLaneShards, LANE_SHARDS } from '../src/core/lane-shards.ts';

const src = new URL('../data/lanes.json', import.meta.url),
  dir = new URL('../public/geo/lanes/', import.meta.url);
const doc = JSON.parse(readFileSync(src, 'utf8')),
  shards = splitLaneShards(doc, LANE_SHARDS);
mkdirSync(dir, { recursive: true });
shards.forEach((s, i) => writeFileSync(new URL(`${i}.json`, dir), JSON.stringify(s)));
// Drop stale shards (an earlier, larger count) and anything else that is not a current shard.
for (const f of readdirSync(dir)) if (!/^\d+\.json$/.test(f) || +f.split('.')[0] >= LANE_SHARDS) rmSync(new URL(f, dir));
const kb = shards.map(s => Math.round(JSON.stringify(s).length / 1024));
console.log(
  `lane shards: ${LANE_SHARDS} files, ${doc.features.length} features, ${Math.min(...kb)}–${Math.max(...kb)} KB -> ${dir.pathname}`,
);

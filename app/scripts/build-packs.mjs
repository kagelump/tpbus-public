// Writes the published static data packs (step 4.4a; renderer contract §19.3 R1): one gzip JSON pack per region, named by the sha256
// of its bytes, and the manifest a device checks once a day (src/data/pack-publisher.ts). The pack is the seed index as build-seed.mjs
// wrote it, so the device, the bundled baseline and the published pack come from the same builders. Publishing the directory to the pack
// host (config.ts PACKS_BASE) is a separate step; no host publishes packs yet.
//   npx vite-node scripts/build-packs.mjs [--index path/to/index.json.gz] [--out dist-packs]
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REGION, packProblem } from '../src/core/packs.ts';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const indexPath = arg('--index', fileURLToPath(new URL('../public/seed-static.json.gz', import.meta.url)));
const out = arg('--out', fileURLToPath(new URL('../dist-packs', import.meta.url)));
const raw = readFileSync(indexPath);
const index = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8'));

const region = DEFAULT_REGION; // one region today (src/core/packs.ts REGIONS)
const file = { format: 1, region, index };
const bytes = gzipSync(JSON.stringify(file), { level: 9 });
const version = createHash('sha256').update(bytes).digest('hex');
const entry = { region, version, builtAt: new Date(index.builtAt).toISOString(), path: `${region}/${version}.json.gz` };
const problem = packProblem(entry, file, version);
if (problem) throw new Error(`build-packs: the pack would be rejected: ${problem}`);
mkdirSync(join(out, region), { recursive: true });
writeFileSync(join(out, entry.path), bytes);
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ format: 1, packs: [entry] }, null, 2) + '\n');
console.log(`pack ${region} ${version.slice(0, 12)} (${Math.round(bytes.length / 1024)} KB, built ${entry.builtAt}) → ${out}`);

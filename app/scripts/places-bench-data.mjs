// Downloads the tpbus-geodata files a place-search bench build loads (src/app/places-bench.ts) into public/places-bench/, which is
// git-ignored. Run it before `VITE_PLACES_BENCH=1 vite build`; delete the folder afterwards so a normal build does not ship ~70 MB.
//
//   node scripts/places-bench-data.mjs [release tag]     # default v2-20261211
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

const tag = process.argv[2] ?? 'v2-20261211';
const base = `https://github.com/kagelump/tpbus-geodata/releases/download/${tag}/`;
const dir = new URL('../public/places-bench/', import.meta.url);

await mkdir(dir, { recursive: true });
const manifestRes = await fetch(base + 'manifest.json');
if (!manifestRes.ok) throw new Error(`manifest.json: HTTP ${manifestRes.status}`);
const manifestBytes = Buffer.from(await manifestRes.arrayBuffer());
await writeFile(new URL('manifest.json', dir), manifestBytes);
const manifest = JSON.parse(manifestBytes.toString('utf8'));
// the bench reads the gazetteer, Taipei's and New Taipei's POIs (v1), the all-Taiwan POIs (?places=all), and every county's address
// files (both layers), raw and Brotli
const V1 = new Set(['TPE', 'NWT']);
const wanted = f => (f.region === 'TW' ? f.kind !== 'addresses' : f.kind === 'addresses' || (f.kind === 'pois' && V1.has(f.region)));
const files = Object.entries(manifest.files)
  .filter(([, f]) => wanted(f) && f.encoding !== 'zst')
  .map(([name]) => name);
for (const name of files) {
  const res = await fetch(base + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const want = manifest.files?.[name]?.sha256;
  const got = createHash('sha256').update(bytes).digest('hex');
  if (!want) throw new Error(`${name}: the manifest has no SHA-256`);
  if (want !== got) throw new Error(`${name}: SHA-256 ${got}, manifest says ${want}`);
  await writeFile(new URL(name, dir), bytes);
  console.log(`${name}: ${(bytes.length / 1048576).toFixed(1)} MB${want ? ', SHA-256 ok' : ''}`);
}

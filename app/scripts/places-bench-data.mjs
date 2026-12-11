// Downloads the tpbus-geodata files a place-search bench build loads (src/app/places-bench.ts) into public/places-bench/, which is
// git-ignored. Run it before `VITE_PLACES_BENCH=1 vite build`; delete the folder afterwards so a normal build does not ship ~60 MB.
//
//   node scripts/places-bench-data.mjs [release tag]     # default v2-20261211
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

const tag = process.argv[2] ?? 'v2-20261211';
const base = `https://github.com/kagelump/tpbus-geodata/releases/download/${tag}/`;
const dir = new URL('../public/places-bench/', import.meta.url);
const files = ['osm.TW.addresses.tar', 'osm.TW.addresses.tar.br', 'osm.TW.pois.tar', 'osm.TW.admin.tar'];

await mkdir(dir, { recursive: true });
const manifest = await (await fetch(base + 'manifest.json')).json();
for (const name of files) {
  const res = await fetch(base + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const want = manifest.files?.[name]?.sha256;
  const got = createHash('sha256').update(bytes).digest('hex');
  if (want && want !== got) throw new Error(`${name}: SHA-256 ${got}, manifest says ${want}`);
  await writeFile(new URL(name, dir), bytes);
  console.log(`${name}: ${(bytes.length / 1048576).toFixed(1)} MB${want ? ', SHA-256 ok' : ''}`);
}

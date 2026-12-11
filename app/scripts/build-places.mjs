// Builds the place data the app ships (Ryan, 2026-12-11: ship inside the app; v1 = Taipei + New Taipei): downloads one tpbus-geodata
// release's v1 files, checks each against the release manifest's SHA-256, and writes them gzipped into public/places/ with a small
// manifest.json of its own. Gzip, not the release's Brotli: every supported WebView inflates gzip (DecompressionStream), while Brotli
// there is newer. The app reads the files on the first place search (app/place-source.ts). Generated: rerun, never hand-edit.
//
//   node scripts/build-places.mjs [release tag]     # default: config.ts PLACES_RELEASE
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const config = await readFile(new URL('../src/config.ts', import.meta.url), 'utf8');
const tag = process.argv[2] ?? /PLACES_RELEASE = '([^']+)'/.exec(config)?.[1];
if (!tag) throw new Error('no release tag: pass one, or set PLACES_RELEASE in src/config.ts');
const base = `https://github.com/kagelump/tpbus-geodata/releases/download/${tag}/`;
const dir = new URL('../public/places/', import.meta.url);

/** v1: Taipei's and New Taipei's POIs and addresses (both layers), and the gazetteer. */
const V1 = new Set(['TPE', 'NWT']);
const wanted = f => f.encoding === 'none' && (V1.has(f.region) ? f.kind === 'pois' || f.kind === 'addresses' : f.kind === 'admin');

const res = await fetch(base + 'manifest.json');
if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
const release = await res.json();
const files = {};
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
for (const [name, f] of Object.entries(release.files).sort(([a], [b]) => a.localeCompare(b))) {
  if (!wanted(f)) continue;
  const r = await fetch(base + name);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  const got = createHash('sha256').update(bytes).digest('hex');
  if (!f.sha256 || f.sha256 !== got) throw new Error(`${name}: SHA-256 ${got}, manifest says ${f.sha256}`);
  const gz = gzipSync(bytes, { level: 9 });
  await writeFile(new URL(name + '.gz', dir), gz);
  files[name] = { layer: f.layer, region: f.region, kind: f.kind, encoding: 'none', sha256: got, gzBytes: gz.length };
  console.log(`${name}: ${(bytes.length / 1048576).toFixed(1)} MB → ${(gz.length / 1048576).toFixed(1)} MB gzipped`);
}
await writeFile(new URL('manifest.json', dir), JSON.stringify({ release: tag, source: base, files }, null, 2) + '\n');

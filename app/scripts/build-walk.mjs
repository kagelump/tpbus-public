// Builds the walking graph the app ships (like the place data, inside the app): downloads one tpbus-geodata walk release's
// walkpack, checks it against the release's walk-manifest.json SHA-256, and writes it gzipped into public/walk/ with a small
// manifest.json of its own. The planner reads it on the first plan (features/plan, app/walk-load.ts). Generated: rerun, never hand-edit.
//
//   node scripts/build-walk.mjs [release tag]     # default: config.ts WALK_RELEASE
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const config = await readFile(new URL('../src/config.ts', import.meta.url), 'utf8');
const tag = process.argv[2] ?? /WALK_RELEASE = '([^']+)'/.exec(config)?.[1];
if (!tag) throw new Error('no release tag: pass one, or set WALK_RELEASE in src/config.ts');
const base = `https://github.com/kagelump/tpbus-geodata/releases/download/${tag}/`;
const dir = new URL('../public/walk/', import.meta.url);
const NAME = 'osm.TPE-NWT.walk.bin';

const res = await fetch(base + 'walk-manifest.json');
if (!res.ok) throw new Error(`walk-manifest.json: HTTP ${res.status}`);
const release = await res.json();
const want = release.assets?.[NAME]?.sha256;
const r = await fetch(base + NAME);
if (!r.ok) throw new Error(`${NAME}: HTTP ${r.status}`);
const bytes = Buffer.from(await r.arrayBuffer());
const got = createHash('sha256').update(bytes).digest('hex');
if (!want || want !== got) throw new Error(`${NAME}: SHA-256 ${got}, manifest says ${want}`);
const gz = gzipSync(bytes, { level: 9 });
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
await writeFile(new URL(NAME + '.gz', dir), gz);
const manifest = {
  release: tag,
  source: base,
  attribution: release.attribution,
  license: release.license,
  osmTimestamp: release.source?.osmTimestamp,
  files: { [NAME]: { sha256: got, bytes: bytes.length, gzBytes: gz.length } },
};
await writeFile(new URL('manifest.json', dir), JSON.stringify(manifest, null, 2) + '\n');
console.log(`${NAME}: ${(bytes.length / 1048576).toFixed(1)} MB → ${(gz.length / 1048576).toFixed(1)} MB gzipped`);

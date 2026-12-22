// The iOS map's stop catalogs outside Greater Taipei: one `geo/sched/stops-<region>.json` for each scheduled region in the web bundle, and
// `stops-kl.json` for the boot bundle's coach stops (src/core/stop-catalog.ts regionCatalogs, renderer contract §17). The renderer reads a
// region's file from the app bundle when the map comes to rest over it.
//
// Capacitor runs this after it copies the web bundle into a native project (package.json `capacitor:copy:after`), so the files always
// match the scheduled bundles beside them, nothing generated is committed, and the web, OTA and Android bundles do not carry them. A
// checkout without scheduled data (the public repo) writes none. Capacitor only logs a hook that fails, so the Xcode project checks that
// the files are there (ios/App/check-region-stops.sh).
//   node scripts/build-region-stops.mjs [<dir>]      # <dir>: a copied web bundle (default ios/App/App/public)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { runnerImport } from 'vite';

const app = fileURLToPath(new URL('..', import.meta.url));
const load = async path => (await runnerImport(join(app, path), { root: app, configFile: false, logLevel: 'error' })).module;

/** Writes the region catalogs of the web bundle in `dir` beside its scheduled bundles; returns `{ region, sides, bytes }` for each. */
export async function buildRegionStops(dir) {
  const manifestFile = join(dir, 'geo/sched/regions.json');
  if (!existsSync(manifestFile)) return [];
  const { intercityBundle, regionBundle } = await load('src/core/intercity.ts');
  const { regionManifest } = await load('src/core/sched-regions.ts');
  const { regionCatalogFile, regionCatalogs } = await load('src/core/stop-catalog.ts');
  const json = file => {
    const bytes = readFileSync(join(dir, file));
    return JSON.parse((bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8'));
  };
  const { regions } = regionManifest(json('geo/sched/regions.json'));
  const boot = existsSync(join(dir, 'geo/intercity.json.gz')) ? intercityBundle(json('geo/intercity.json.gz')) : null;
  const read = id => {
    const bundle = regionBundle(json(regions.find(r => r.id === id).file), id);
    if (!bundle) throw new Error(`region ${id}: its file is not that region's bundle`);
    return bundle;
  };
  // All built before any is written: a bundle that does not read leaves no file, which the Xcode project's check stops on.
  const catalogs = [...regionCatalogs(json('seed-static.json.gz'), boot, regions, read)];
  return catalogs.map(([region, catalog]) => {
    const text = JSON.stringify(catalog);
    writeFileSync(join(dir, 'geo/sched', regionCatalogFile(region)), text);
    return { region, sides: catalog.sides.length, bytes: Buffer.byteLength(text) };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && (process.env.CAPACITOR_PLATFORM_NAME ?? 'ios') === 'ios') {
  const written = await buildRegionStops(process.argv[2] ?? join(app, 'ios/App/App/public'));
  const sum = key => written.reduce((n, w) => n + w[key], 0);
  console.log(
    written.length
      ? `region stops: ${written.length} catalogs, ${sum('sides')} sides, ${(sum('bytes') / 1e6).toFixed(1)} MB`
      : 'region stops: no scheduled regions in this bundle',
  );
}

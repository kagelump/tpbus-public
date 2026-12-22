// Adds the city-independent stop hash (`u`, src/core/geometry/roadshapes.ts) to shape bundles built before it existed. Geometry stays as it is.
//   npx vite-node scripts/stamp-shape-stops.mjs public/geo/route-shapes.json [more bundles]
// The public repo's seed has Taipei only, so New Taipei's bundle and the learned one need the assembled app.
// A pattern is stamped only when the committed seed (public/seed-static.json.gz) still has the exact stop list it was built for.
import { readFileSync, writeFileSync } from 'node:fs';
import { citylessHash, hashIds } from '../src/core/geometry/roadshapes.ts';
import { decodeSeed } from './seed-build.mjs';
const { sequences } = decodeSeed(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url)));
for (const file of process.argv.slice(2).filter(a => a.endsWith('.json'))) {
  const text = readFileSync(file, 'utf8'),
    bundle = JSON.parse(text);
  let stamped = 0;
  for (const [key, e] of Object.entries(bundle.patterns)) {
    const ids = (sequences[key] ?? []).map(v => v.locationId);
    if (e.h !== hashIds(ids)) continue;
    const { h, u: _, ...rest } = e;
    bundle.patterns[key] = { h, u: citylessHash(ids), ...rest };
    stamped++;
  }
  if (!stamped) throw new Error(`${file}: no pattern matches the seed's stop lists`);
  writeFileSync(file, JSON.stringify(bundle) + (text.endsWith('\n') ? '\n' : ''));
  console.log(`${file}: ${stamped} of ${Object.keys(bundle.patterns).length} patterns stamped`);
}

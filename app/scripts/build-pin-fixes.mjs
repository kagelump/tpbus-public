// Build step: move stop pins that sit in the road onto the kerb their buses stop at, where the evidence agrees (the rule is in
// scripts/stop-pin-snap.mjs). Writes public/geo/pin-fixes.json, which the app applies to every index it builds from the live feeds
// (data/providers.ts), and applies the same list to the committed seed (and its iOS stop catalog).
//   npx vite-node scripts/build-pin-fixes.mjs   (after extract-street-geofabrik, build-bus-islands + build-street, build-route-shapes)
// Re-running is safe: the seed's moved pins are put back on the source coordinate first. © OpenStreetMap contributors, ODbL.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { planPinFixes } from './stop-pin-snap.mjs';
import { decodeSeed, encodeSeed } from './seed-build.mjs';
import { applyPinFixes, readPinFixes } from '../src/core/pin-fixes.ts';

const J = u => JSON.parse(readFileSync(new URL(u, import.meta.url), 'utf8'));
const raw = J('../data/street-raw.json');
if (!raw.sidewalks) throw new Error('data/street-raw.json has no sidewalks: re-run scripts/extract-street-geofabrik.mjs');
const SEED = new URL('../public/seed-static.json.gz', import.meta.url),
  OUT = new URL('../public/geo/pin-fixes.json', import.meta.url);
const prev = existsSync(OUT) ? readPinFixes(J('../public/geo/pin-fixes.json')) : [];
// undo the previous run: the seed carries `to`, the rule must see the source's own coordinate
const seed = applyPinFixes(
  decodeSeed(readFileSync(SEED)),
  prev.map(f => ({ id: f.id, from: f.to, to: f.from })),
);
const platforms = J('../public/geo/bus-platforms.json');
const shapes = {};
for (const [base, learned] of [
  ['../public/geo/route-shapes.json', '../public/geo/route-shapes-learned.json'],
  ['../public/geo/route-shapes-ntpc.json', '../public/geo/route-shapes-learned-ntpc.json'],
]) {
  if (!existsSync(new URL(base, import.meta.url))) continue;
  const b = J(base).patterns,
    o = existsSync(new URL(learned, import.meta.url)) ? J(learned).patterns : {};
  for (const [k, e] of Object.entries(b)) shapes[k] = o[k]?.h === e.h ? o[k] : e;
}
const { fixes, why } = planPinFixes({
  roads: raw.roads,
  sidewalks: raw.sidewalks,
  index: seed,
  platformLocs: new Set(platforms.features.flatMap(f => f.locs)),
  shapes,
});
writeFileSync(
  OUT,
  JSON.stringify({
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: platforms.snapshot,
    assumption:
      'a pin moves sideways onto the OSM sidewalk on the right of travel only when the route lines, the compass bearing, the road and the neighbouring stops all agree that the published coordinate is in the carriageway; `from` is the source coordinate a fix corrects and the app ignores the fix once the source changes it. Not surveyed.',
    fixes: fixes.map(f => ({ id: f.id, from: f.from, to: f.to })),
  }),
);
writeFileSync(SEED, encodeSeed(applyPinFixes(seed, fixes)));
const moves = fixes.map(f => f.moveM).sort((a, b) => a - b);
console.log(
  JSON.stringify({
    moved: fixes.length,
    wrongSide: fixes.filter(f => f.wrongSide).length,
    medianMoveM: moves[Math.floor(moves.length / 2)] ?? 0,
    maxMoveM: moves.at(-1) ?? 0,
    kept: why,
  }),
);
await import('./build-stop-catalog.mjs');

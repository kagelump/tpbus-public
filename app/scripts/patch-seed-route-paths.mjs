// Add `routeIdByPath` (live bus branch id -> route id) and each route's `servicePaths` (exact eBus page ids, Taipei and New Taipei) to the
// bundled seed WITHOUT refreshing anything else in it, so the route-shape bundle (hashed against the seed's stop lists) stays consistent. A full
// refresh is scripts/build-seed.mjs, which emits both itself.
//   npx vite-node scripts/patch-seed-route-paths.mjs
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { routeServicePaths } from '../src/data/taipei-parse.ts';
const url = new URL('../public/seed-static.json.gz', import.meta.url),
  seed = JSON.parse(gunzipSync(readFileSync(url)));
const map = {};
let servicePaths = 0;
for (const [ns, container] of [
  ['tpe', 'blobbus'],
  ['ntpc', 'ntpcbus'],
]) {
  if (!(seed.sources ?? ['tpe']).includes(ns)) continue;
  const r = await fetch(`https://tcgbusfs.blob.core.windows.net/${container}/GetRoute.gz`);
  const b = Buffer.from(await r.arrayBuffer());
  const rows = JSON.parse((b[0] === 0x1f ? gunzipSync(b) : b).toString('utf8').replace(/^\ufeff/, '')).BusInfo;
  for (const x of rows)
    if (x.pathAttributeId !== undefined && Number.isFinite(Number(x.pathAttributeId)))
      map[`${ns}:P${Number(x.pathAttributeId)}`] = `${ns}:R${x.Id}`;
  for (const [id, paths] of Object.entries(routeServicePaths(rows, ns)))
    if (seed.routes[id]) {
      seed.routes[id].servicePaths = paths;
      servicePaths++;
    }
}
const missing = Object.values(map).filter(v => !seed.routes[v]).length;
seed.routeIdByPath = { ...seed.routeIdByPath, ...map };
writeFileSync(url, gzipSync(JSON.stringify(seed)));
console.log(
  `routeIdByPath: ${Object.keys(map).length} branches -> ${new Set(Object.values(map)).size} routes (${missing} point at routes not in the seed); servicePaths on ${servicePaths} routes`,
);

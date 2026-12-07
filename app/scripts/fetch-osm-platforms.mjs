// One-off, polite build step: fetch OSM bus platform lines for Taipei in small tiles (public Overpass is shared; never call it at runtime).
// Output: data/platforms-raw.json  (OSM way geometry + tags + the Overpass snapshot timestamp). Data © OpenStreetMap contributors, ODbL.
import { writeFileSync } from 'node:fs';
const S = 24.96,
  W = 121.45,
  N = 25.21,
  E = 121.67,
  NX = 8,
  NY = 8,
  ENDPOINT = 'https://overpass-api.de/api/interpreter';
const ways = new Map();
let stamp = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (let j = 0; j < NY; j++)
  for (let i = 0; i < NX; i++) {
    const s = S + ((N - S) * j) / NY,
      n = S + ((N - S) * (j + 1)) / NY,
      w = W + ((E - W) * i) / NX,
      e = W + ((E - W) * (i + 1)) / NX,
      b = [s, w, n, e].map(x => x.toFixed(5)).join(',');
    const q = `[out:json][timeout:60];(way["highway"="platform"](${b});way["public_transport"="platform"]["bus"="yes"](${b}););out tags geom;`;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await fetch(ENDPOINT, {
          method: 'POST',
          headers: {
            'User-Agent': 'tpbus-app-build/0.1 (one-off offline data build)',
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: 'data=' + encodeURIComponent(q),
          signal: AbortSignal.timeout(90_000),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const d = await r.json();
        stamp = d.osm3s?.timestamp_osm_base ?? stamp;
        for (const el of d.elements)
          if (el.type === 'way' && el.geometry)
            ways.set(el.id, { id: el.id, tags: el.tags ?? {}, geometry: el.geometry.map(p => [p.lon, p.lat]) });
        console.log(`tile ${i},${j}: ${d.elements.length} (total ${ways.size})`);
        break;
      } catch (err) {
        console.log(`tile ${i},${j} attempt ${attempt}: ${err.message}`);
        await sleep(8000 * attempt);
      }
    }
    await sleep(2500);
  }
writeFileSync(
  new URL('../data/platforms-raw.json', import.meta.url),
  JSON.stringify({
    snapshot: stamp,
    fetched: new Date().toISOString(),
    license: 'ODbL © OpenStreetMap contributors',
    ways: [...ways.values()],
  }),
);
console.log('done', ways.size, stamp);

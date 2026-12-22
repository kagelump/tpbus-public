// Builds src/core/county-outlines.json: Taiwan's cities and counties with their names and outlines, thinned to about 200 m, so a search
// result can say which city a stop is in (core/stop-city.ts, its own chunk). Read from the gazetteer the app already ships for place
// search (public/places/osm.TW.admin.tar.gz, scripts/build-places.mjs), which is far too big to load for a label. Generated: rerun after
// build-places, never hand-edit.
//
//   node scripts/build-county-outlines.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/** Grid of the written points: degrees × 1,000 (about 100 m). The gazetteer's are × 100,000. */
const GRID = 100;
/** How far a thinned outline may stray, in gazetteer units (about 200 m). */
const TOLERANCE = 200;
/** Smaller islands than this many km² are left out: a stop there falls back to the city whose data lists it. */
const MIN_KM2 = 3;
/** The English names the app uses elsewhere (core/present.ts, the regions' manifest) where the gazetteer's differ: the two cities that share
 *  a name with their county say City. */
const EN = { HSZ: 'Hsinchu City', CYI: 'Chiayi City', TAO: 'Taoyuan', PEN: 'Penghu County', KIN: 'Kinmen County' };

/** The files of an uncompressed ustar archive, by name. */
function untar(buf) {
  const files = {};
  for (let at = 0; at + 512 <= buf.length && buf[at];) {
    const field = (from, len) => buf.toString('utf8', at + from, at + from + len).replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12), 8);
    files[field(0, 100)] = buf.toString('utf8', at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
const tar = untar(gunzipSync(readFileSync(new URL('../public/places/osm.TW.admin.tar.gz', import.meta.url))));

/** Rings per relation id, each [lat, lon][] (core/places/gazetteer.ts parsePolygons: a ring's first point is absolute, the rest deltas). */
const rings = new Map();
let into;
for (const line of tar['polygons-100m.txt'].split('\n')) {
  if (!line) continue;
  if (line[0] === '#') {
    rings.set(line.slice(1), (into = []));
    continue;
  }
  let lat = 0,
    lon = 0;
  into.push(
    line.split(' ').map(p => {
      const [dLat, dLon] = p.split(',').map(Number);
      return [(lat += dLat), (lon += dLon)];
    }),
  );
}

const km2 = r => {
  const twice = r.reduce((s, p, i) => {
    const q = r[(i + 1) % r.length];
    return s + p[0] * q[1] - q[0] * p[1];
  }, 0);
  return (Math.abs(twice) / 2e10) * 111 * 101;
};
/** Douglas-Peucker, longitudes scaled to latitude's length at 24° N. */
function thin(points) {
  const a = points[0],
    b = points.at(-1),
    dx = (b[1] - a[1]) * 0.91,
    dy = b[0] - a[0],
    length = Math.hypot(dx, dy);
  let far = 0,
    at = 0;
  points.forEach((p, i) => {
    const x = (p[1] - a[1]) * 0.91,
      y = p[0] - a[0],
      off = length ? Math.abs(dx * y - dy * x) / length : Math.hypot(x, y);
    if (off > far) [far, at] = [off, i];
  });
  return far <= TOLERANCE ? [a, b] : [...thin(points.slice(0, at + 1)).slice(0, -1), ...thin(points.slice(at))];
}
function thinRing(ring) {
  const [first, last] = [ring[0], ring.at(-1)];
  const closed = first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
  const half = closed.length >> 1;
  return [...thin(closed.slice(0, half + 1)).slice(0, -1), ...thin(closed.slice(half)).slice(0, -1)];
}
/** "lat,lon" points on the grid, the first absolute, the rest deltas. */
function write(ring) {
  let lat = 0,
    lon = 0;
  return thinRing(ring)
    .map(p => p.map(v => Math.round(v / GRID)))
    .map(([y, x]) => {
      const s = `${y - lat},${x - lon}`;
      [lat, lon] = [y, x];
      return s;
    })
    .join(' ');
}

const counties = tar['gazetteer.tsv']
  .split('\n')
  .map(l => l.split('\t'))
  .filter(f => f[1] === '4')
  .map(([id, , code, , zh, en]) => ({ code, zh, en: EN[code] ?? en, all: (rings.get(id) ?? []).filter(r => km2(r) >= MIN_KM2) }))
  // Smallest first: the gazetteer's outlines have no holes, so Taipei also lies inside New Taipei's and Chiayi City inside its county's.
  .map(c => ({ ...c, area: c.all.reduce((s, r) => s + km2(r), 0) }))
  .sort((a, b) => a.area - b.area)
  .map(({ code, zh, en, all }) => ({ code, zh, en, rings: all.map(write) }));
if (counties.length !== 22) throw new Error(`${counties.length} cities and counties, not 22`);
const out = { license: 'ODbL-1.0', source: '© OpenStreetMap contributors', counties };
writeFileSync(new URL('../src/core/county-outlines.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
for (const c of counties) console.log(c.code, c.zh, c.en, c.rings.length);

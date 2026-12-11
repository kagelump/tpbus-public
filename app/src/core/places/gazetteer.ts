// The admin gazetteer of tpbus-geodata (`osm.TW.admin.tar`): Taiwan's 22 counties and cities, their districts and townships, and
// villages (村里), with county and district outlines simplified to 100 m. It answers "which county is this?" for #700's region
// resolver: by name (the names and aliases here) and by point (regionAt, e.g. for the user's location or the map's centre).
//
// All coordinates are integers: degrees × 100,000.

export const GAZETTEER_SCALE = 100_000;

export interface AdminArea {
  /** The OSM relation id: stable, and the key between rows, parents and outlines. */
  id: number;
  /** 4 county or city, 7/8 district or township, 9 village. */
  level: number;
  /** The county code (TPE, NWT…), on counties only; see regionOf for the others. */
  region: string;
  parent: number;
  name: string;
  nameEn: string;
  altName: string;
  shortName: string;
  /** A point inside the area. */
  lat: number;
  lon: number;
  bbox: [minLat: number, minLon: number, maxLat: number, maxLon: number];
}

export interface Gazetteer {
  areas: AdminArea[];
  byId: Map<number, AdminArea>;
  /** Outline rings per relation id, each a flat [lat0, lon0, lat1, lon1, …] in absolute coordinates. */
  rings: Map<number, Int32Array[]>;
}

/** Parses gazetteer.tsv and, when given, polygons-100m.txt. */
export function parseGazetteer(tsv: string, polygons?: string): Gazetteer {
  const areas: AdminArea[] = [];
  for (const line of tsv.split('\n')) {
    if (!line) continue;
    const f = line.split('\t');
    if (f.length < 14) throw new Error(`gazetteer: bad line ${areas.length}`);
    areas.push({
      id: Number(f[0]),
      level: Number(f[1]),
      region: f[2]!,
      parent: Number(f[3] || 0),
      name: f[4]!,
      nameEn: f[5]!,
      altName: f[6]!,
      shortName: f[7]!,
      lat: Number(f[8]),
      lon: Number(f[9]),
      bbox: [Number(f[10]), Number(f[11]), Number(f[12]), Number(f[13])],
    });
  }
  const byId = new Map(areas.map(a => [a.id, a]));
  return { areas, byId, rings: polygons ? parsePolygons(polygons) : new Map() };
}

/** polygons-100m.txt: a `#<relation>` line, then one line per ring; a ring's first point is absolute, the rest deltas. */
export function parsePolygons(text: string): Map<number, Int32Array[]> {
  const out = new Map<number, Int32Array[]>();
  let cur: Int32Array[] | null = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (line[0] === '#') {
      cur = [];
      out.set(Number(line.slice(1)), cur);
      continue;
    }
    if (!cur) throw new Error('polygons: ring before any #relation line');
    const pts = line.split(' ');
    const ring = new Int32Array(pts.length * 2);
    let lat = 0;
    let lon = 0;
    for (let i = 0; i < pts.length; i++) {
      const c = pts[i]!.indexOf(',');
      lat = (i ? lat : 0) + Number(pts[i]!.slice(0, c));
      lon = (i ? lon : 0) + Number(pts[i]!.slice(c + 1));
      ring[2 * i] = lat;
      ring[2 * i + 1] = lon;
    }
    cur.push(ring);
  }
  return out;
}

/** The county code an area belongs to, through its parents (a district's or village's county). '' when the chain breaks. */
export function regionOf(gaz: Gazetteer, area: AdminArea): string {
  let a: AdminArea | undefined = area;
  for (let hops = 0; a && hops < 4; hops++) {
    if (a.level === 4) return a.region;
    a = gaz.byId.get(a.parent);
  }
  return '';
}

/** Even-odd point in polygon over all of an area's rings, so holes (enclaves) count as outside. */
function inside(rings: Int32Array[], lat: number, lon: number): boolean {
  let odd = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ay = r[2 * i]!;
      const ax = r[2 * i + 1]!;
      const by = r[2 * j]!;
      const bx = r[2 * j + 1]!;
      if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) odd = !odd;
    }
  }
  return odd;
}

/**
 * The district or township (level 7/8) whose outline holds a point, or null (at sea, or in a gap of the simplified outlines).
 * Districts rather than counties, because a county's own outline can be missing (Kaohsiung's relation does not assemble).
 */
export function districtAt(gaz: Gazetteer, lat: number, lon: number): AdminArea | null {
  for (const a of gaz.areas) {
    if (a.level !== 7 && a.level !== 8) continue;
    const [y0, x0, y1, x1] = a.bbox;
    if (lat < y0 || lat > y1 || lon < x0 || lon > x1) continue;
    const rings = gaz.rings.get(a.id);
    if (rings && inside(rings, lat, lon)) return a;
  }
  return null;
}

/** The county code at a point, or '' when no district outline holds it. */
export function regionAt(gaz: Gazetteer, lat: number, lon: number): string {
  const d = districtAt(gaz, lat, lon);
  return d ? regionOf(gaz, d) : '';
}

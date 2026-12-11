// A production-scale city for renderer bridge measurements: at least 12,000 boarding sides, deterministic from a seed.
//
// Synthetic, not derived from the bundled catalog, so the gates do not move when the seed is rebuilt. Its shape is calibrated against
// the bundled stop catalog (ios/App/App/stop-catalog.json, 2026-12: 11,609 sides in 6,604 places):
// - sides per place: 1 → 30%, 2 → 65%, 3 → 3%, 4 → 1.4%, 5–7 → 0.1%;
// - Chinese names, characters: p10 3, p50 4, p90 8, p99 13, max 18; English names, characters: p10 9, p50 18, p90 32, p99 50, max 78,
//   about 0.1% of sides without one;
// - a side's distance from its place's first side: p10 13 m, p50 28 m, p90 85 m, max about 230 m;
// - Taipei and New Taipei ids (`tpe:L…`, `ntpc:L…`, never joined by number), place ids `place:<first side>`;
// - weight: route visits across a place's sides (p50 6, p90 27, max about 160).
// Places sit in clusters (an intersection with stops on several corners, 40–220 m apart), and routes walk through them, so the city has
// nearby clusters and route occurrences like the real one.
import { encodePattern, routeShapeToken, type EncodedPattern } from '../../../src/core/geometry/roadshapes';
import { cumLen } from '../../../src/core/geo';
import type { Direction, Place, StopLocation } from '../../../src/core/types';
import type { LaneBranch } from '../../../src/data/lanes';
import type { PlatformFeature } from '../../../src/core/islands';
import type { RouteMapRenderInput } from '../../../src/presentation/context-channels';
import type { MotionKnot } from '../../../src/renderer-api';

export interface ScaleRoute {
  /** Bundle key, "routeId:direction". */
  key: string;
  routeId: string;
  direction: Direction;
  stops: StopLocation[];
  pattern: EncodedPattern;
  /** The pattern's decoded vertices and their metres along it (a bus path on this shape). */
  points: [number, number][];
  metres: number[];
  token: string;
}

export interface ScaleCity {
  seed: number;
  places: Place[];
  sides: number;
  locations: Record<string, StopLocation>;
  routes: ScaleRoute[];
  /** Label priority, as the app's `placeVisitWeight`: route visits across the place's sides. */
  weight: (p: Place) => number;
  /** The pill labels bootstrap.ts gives an open place's sides (destinations of the routes it serves). */
  sideLabels: (p: Place) => string[];
  lanes: (p: Place) => Map<string, LaneBranch[]>;
  islands: (p: Place) => PlatformFeature[];
  crossings: (p: Place) => [number, number][][];
  /** A route through the place, as bootstrap.ts hands one to the map. */
  routeInput: (r: ScaleRoute, selectedOccurrence?: number) => RouteMapRenderInput;
  /** A bus `metres` along a route's shape, with thinned knots for the next 30 s (cruise, a stop, cruise). */
  busKnots: (r: ScaleRoute, metres: number, nowMs: number) => MotionKnot[];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pick from `[value, cumulative probability]` steps. */
function step<T>(rnd: () => number, table: readonly (readonly [T, number])[]): T {
  const u = rnd();
  for (const [v, p] of table) if (u < p) return v;
  return table[table.length - 1]![0];
}

const SIDES_PER_PLACE = [
  [1, 0.3],
  [2, 0.952],
  [3, 0.981],
  [4, 0.995],
  [5, 0.998],
  [7, 1],
] as const;
const ZH_LEN = [
  [3, 0.12],
  [4, 0.5],
  [5, 0.66],
  [6, 0.78],
  [8, 0.9],
  [10, 0.96],
  [13, 0.99],
  [16, 0.998],
  [18, 1],
] as const;
const EN_LEN = [
  [9, 0.1],
  [13, 0.3],
  [18, 0.5],
  [24, 0.75],
  [32, 0.9],
  [42, 0.97],
  [50, 0.99],
  [64, 0.998],
  [78, 1],
] as const;
const SIDE_OFFSET_M = [
  [13, 0.1],
  [20, 0.3],
  [28, 0.5],
  [45, 0.7],
  [85, 0.9],
  [150, 0.99],
  [230, 1],
] as const;

const ZH_CHARS =
  '中山北路南東西民生權復興忠孝仁愛信義和平基隆羅斯福新生建國敦化光復松江長安市府站捷運國小醫院公園市場口段巷派出所大學高中農會里活動社區橋頭寺廟廣場停車場捷運圓環';
const ZH_TAILS = ['路口', '站', '國小', '捷運站', '市場', '派出所', '公園', '醫院', '二段', '三段', '(忠孝)', '(信義)'];
const EN_WORDS = [
  'Zhongshan',
  'Minsheng',
  'Fuxing',
  'Zhongxiao',
  'Xinyi',
  'Heping',
  'Keelung',
  'Roosevelt',
  'Songjiang',
  "Chang'an",
  'Dunhua',
];
const EN_TAILS = [
  'Rd.',
  'Sec. 3',
  'MRT Sta.',
  'Elementary School',
  'Market',
  'Police Station',
  'Park',
  'Hospital',
  'Intersection',
  'Bridge',
];

/** Metres to degrees near Taipei. */
const M_LAT = 1 / 110_540;
const M_LON = 1 / (111_320 * Math.cos((25.05 * Math.PI) / 180));

function zhName(rnd: () => number): string {
  const n = step(rnd, ZH_LEN);
  const tail = ZH_TAILS[Math.floor(rnd() * ZH_TAILS.length)]!;
  let s = '';
  while ([...s].length < n - [...tail].length) s += ZH_CHARS[Math.floor(rnd() * ZH_CHARS.length)];
  return [...(s + tail)].slice(0, Math.max(n, 2)).join('');
}

function enName(rnd: () => number): string {
  const n = step(rnd, EN_LEN);
  const words: string[] = [];
  while (words.join(' ').length < n)
    words.push(rnd() < 0.6 ? EN_WORDS[Math.floor(rnd() * EN_WORDS.length)]! : EN_TAILS[Math.floor(rnd() * EN_TAILS.length)]!);
  return words.join(' ').slice(0, n).trim();
}

const cache = new Map<string, ScaleCity>();

/** The city for `seed` with at least `minSides` boarding sides (memoised: the same object for the same arguments). */
export function productionScaleCity(opts: { seed?: number; minSides?: number } = {}): ScaleCity {
  const seed = opts.seed ?? 271,
    minSides = opts.minSides ?? 12_000;
  const key = `${seed}:${minSides}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const city = buildProductionScaleCity(seed, minSides);
  cache.set(key, city);
  return city;
}

/** The same city, built afresh (no memo). */
export function buildProductionScaleCity(seed: number, minSides: number): ScaleCity {
  const rnd = mulberry32(seed);
  const places: Place[] = [];
  const locations: Record<string, StopLocation> = {};
  let sides = 0,
    nextId = 1;
  // Intersections on a jittered grid over Taipei and New Taipei (about 30 × 22 km), each with 1–5 places close together.
  const COLS = 70;
  for (let cell = 0; sides < minSides; cell++) {
    const gx = cell % COLS,
      gy = Math.floor(cell / COLS);
    const cLon = 121.42 + gx * 450 * M_LON + (rnd() - 0.5) * 300 * M_LON;
    const cLat = 24.96 + gy * 450 * M_LAT + (rnd() - 0.5) * 300 * M_LAT;
    const nPlaces = step(rnd, [
      [1, 0.35],
      [2, 0.7],
      [3, 0.9],
      [4, 0.97],
      [5, 1],
    ] as const);
    for (let k = 0; k < nPlaces && sides < minSides; k++) {
      const ang = rnd() * 2 * Math.PI,
        dist = k === 0 ? 0 : 40 + rnd() * 180;
      const pLon = cLon + Math.cos(ang) * dist * M_LON,
        pLat = cLat + Math.sin(ang) * dist * M_LAT;
      const name = zhName(rnd);
      const nameEn = rnd() < 0.999 ? enName(rnd) : undefined;
      const n = step(rnd, SIDES_PER_PLACE);
      const locs: StopLocation[] = [];
      for (let i = 0; i < n; i++) {
        const city = rnd() < 0.46 ? 'tpe' : 'ntpc';
        const id = `${city}:L${nextId++}`;
        const off = i === 0 ? 0 : step(rnd, SIDE_OFFSET_M) * (0.7 + rnd() * 0.3),
          a = rnd() * 2 * Math.PI;
        const loc: StopLocation = {
          id,
          name,
          address: '',
          lat: Math.round((pLat + Math.sin(a) * off * M_LAT) * 1e6) / 1e6,
          lon: Math.round((pLon + Math.cos(a) * off * M_LON) * 1e6) / 1e6,
          bearing: 'NESW'[Math.floor(rnd() * 4)]!,
          ...(nameEn ? { nameEn } : {}),
        };
        locs.push(loc);
        locations[id] = loc;
      }
      sides += n;
      places.push({
        id: `place:${locs[0]!.id}`,
        name,
        ...(nameEn ? { nameEn } : {}),
        lat: locs[0]!.lat,
        lon: locs[0]!.lon,
        locations: locs,
      });
    }
  }

  // Routes: walks from a random place in a slowly turning heading, about 400 m between stops, taking the nearest unvisited side.
  const GRID_M = 300;
  const grid = new Map<string, StopLocation[]>();
  const cellOf = (lon: number, lat: number) => `${Math.floor(lon / (GRID_M * M_LON))}:${Math.floor(lat / (GRID_M * M_LAT))}`;
  for (const l of Object.values(locations)) {
    const k = cellOf(l.lon, l.lat);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(l);
  }
  const nearest = (lon: number, lat: number, used: Set<string>): StopLocation | null => {
    const cx = Math.floor(lon / (GRID_M * M_LON)),
      cy = Math.floor(lat / (GRID_M * M_LAT));
    let best: StopLocation | null = null,
      bd = Infinity;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const l of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
          if (used.has(l.id)) continue;
          const d = ((l.lon - lon) / M_LON) ** 2 + ((l.lat - lat) / M_LAT) ** 2;
          if (d < bd) {
            bd = d;
            best = l;
          }
        }
    return best;
  };
  const allLocs = Object.values(locations);
  const routes: ScaleRoute[] = [];
  const visits = new Map<string, number>();
  for (let r = 0; r < 1000; r++) {
    const start = allLocs[Math.floor(rnd() * allLocs.length)]!;
    const len = 20 + Math.floor(rnd() * 50);
    let heading = rnd() * 2 * Math.PI,
      lon = start.lon,
      lat = start.lat;
    const used = new Set<string>([start.id]);
    const stops: StopLocation[] = [start];
    for (let i = 1; i < len; i++) {
      heading += (rnd() - 0.5) * 0.6;
      lon += Math.cos(heading) * 420 * M_LON;
      lat += Math.sin(heading) * 420 * M_LAT;
      const next = nearest(lon, lat, used);
      if (!next) break;
      used.add(next.id);
      stops.push(next);
    }
    if (stops.length < 12) continue;
    for (const dir of [0, 1] as const) {
      const seq = dir === 0 ? stops : [...stops].reverse();
      // Two shape vertices between stops, off the chord by a few metres, as a road does.
      const pts: [number, number][] = [];
      const stopIdx: number[] = [];
      seq.forEach((l, i) => {
        stopIdx.push(pts.length);
        pts.push([l.lon, l.lat]);
        const nx = seq[i + 1];
        if (!nx) return;
        for (const f of [0.33, 0.66]) pts.push([l.lon + (nx.lon - l.lon) * f + 3 * M_LON, l.lat + (nx.lat - l.lat) * f + 3 * M_LAT]);
      });
      const routeId = `tpe:R${1000 + r}`;
      const pattern = encodePattern(
        pts,
        stopIdx,
        seq.map(l => l.id),
      );
      const decoded = pts.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5] as [number, number]);
      routes.push({
        key: `${routeId}:${dir}`,
        routeId,
        direction: dir,
        stops: seq,
        pattern,
        points: decoded,
        metres: cumLen(decoded),
        token: routeShapeToken(pattern),
      });
      for (const l of seq) visits.set(l.id, (visits.get(l.id) ?? 0) + 1);
    }
  }
  return assembleCity(seed, places, locations, routes, p => p.locations.reduce((s, l) => s + (visits.get(l.id) ?? 0), 0));
}

/**
 * A city from its places and routes: the label weight, and the per-place extras bootstrap.ts hands the map (side pills, lanes, islands,
 * crossings), a route's render input and bus knots. Shared by the synthetic city and the bundled Taipei catalog (bundled-city.ts).
 */
export function assembleCity(
  seed: number,
  places: Place[],
  locations: Record<string, StopLocation>,
  routes: ScaleRoute[],
  weightOf: (p: Place) => number,
): ScaleCity {
  const weights = new Map(places.map(p => [p.id, weightOf(p)] as const));
  const sides = places.reduce((s, p) => s + p.locations.length, 0);
  const routesAt = new Map<string, ScaleRoute[]>();
  for (const r of routes) for (const l of r.stops) (routesAt.get(l.id) ?? routesAt.set(l.id, []).get(l.id)!).push(r);

  const line = (from: StopLocation, bearingRad: number, metres: number, n: number): [number, number][] =>
    Array.from({ length: n }, (_, i) => {
      const d = (metres * i) / (n - 1);
      return [
        Math.round((from.lon + Math.cos(bearingRad) * d * M_LON) * 1e7) / 1e7,
        Math.round((from.lat + Math.sin(bearingRad) * d * M_LAT) * 1e7) / 1e7,
      ];
    });
  const bearingOf = (l: StopLocation) => 'ENWS'.indexOf(l.bearing) * (Math.PI / 2);

  return {
    seed,
    places,
    sides,
    locations,
    routes,
    weight: p => weights.get(p.id) ?? 0,
    sideLabels: p =>
      p.locations.map(l => {
        const rs = routesAt.get(l.id) ?? [];
        const dest = rs.slice(0, 2).map(r => r.stops[r.stops.length - 1]!.name);
        return dest.length ? `往 ${dest.join('、')}` : '';
      }),
    // Each side: the approach (buses drive towards the stop) and the departure, 12 vertices over 220 m each, as the lane shards carry.
    lanes: p =>
      new Map(
        p.locations.map(l => [
          l.id,
          [
            { k: 'in' as const, coords: line(l, bearingOf(l) + Math.PI, 220, 12) },
            { k: 'out' as const, coords: line(l, bearingOf(l), 220, 12), w: 6.5 },
          ],
        ]),
      ),
    islands: p =>
      p.locations.slice(0, 2).map((l, i) => ({
        id: `isl:${l.id}`,
        kind: 'island' as const,
        coords: [...line(l, bearingOf(l) + 0.2, 30, 5), ...line(l, bearingOf(l) - 0.2, 30, 5).reverse()],
        locs: [l.id],
        ...(i === 0 ? { closed: true as const } : {}),
      })),
    crossings: p => p.locations.slice(0, 2).map(l => line(l, bearingOf(l) + Math.PI / 2, 24, 2)),
    routeInput: (r, selectedOccurrence) => ({
      sequence: r.stops.map(l => ({ locationId: l.id, stopId: l.id.replace(':L', ':S'), name: l.name })),
      locations: Object.fromEntries(r.stops.map(l => [l.id, l])),
      direction: r.direction,
      contextOccurrence: selectedOccurrence ?? null,
      selectedOccurrence: selectedOccurrence ?? null,
      roadPattern: r.pattern,
      roadPatternKey: r.key,
    }),
    busKnots: (r, metres, nowMs) => {
      const total = r.metres[r.metres.length - 1]!;
      const s0 = Math.min(metres, total - 300);
      return [
        { atEpochMs: nowMs, distanceMetres: s0, speedMetresPerSecond: 9 },
        { atEpochMs: nowMs + 12_000, distanceMetres: s0 + 108, speedMetresPerSecond: 0 },
        { atEpochMs: nowMs + 27_000, distanceMetres: s0 + 108, speedMetresPerSecond: 0 },
        { atEpochMs: nowMs + 30_000, distanceMetres: s0 + 121.5, speedMetresPerSecond: 9 },
      ];
    },
  };
}

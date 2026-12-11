// Reader for walkpack (version 1), the on-device walking graph of tpbus-geodata (kagelump/tpbus-geodata, docs/walkpack.md; its
// scripts/walk.py writes it). The file is a 64-byte header and flat little-endian arrays, so reading it is making typed-array views
// over the bytes: nothing is decoded or copied.
//
// - Nodes are junctions and way ends, in Hilbert order (neighbours sit together), as integer micro-degrees.
// - Edges join two different nodes (closed loops are split by the builder) and are undirected (unless flagged one-way, then u → v only) with a length in decimetres and a kind (road, footway, steps,
//   crossing...). Chains of plain points between junctions are an edge's shape, stored as int16 deltas from the edge's u end.
// Pure: no DOM, no network.

const MAGIC = 0x4b575054; // "TPWK" little-endian
export const WALKPACK_VERSION = 1;

/** Edge kinds: the low 4 bits of an edge's flag byte. Keep in sync with tpbus-geodata scripts/walk.py. */
export const WalkKind = {
  Road: 0,
  Footway: 1,
  Steps: 2,
  Elevator: 3,
  /** A crossing whose control is not mapped. */
  Crossing: 4,
  CrossingSignals: 5,
  CrossingMarked: 6,
  CrossingUnmarked: 7,
  /** A path or track off the street grid (hiking trails, farm tracks). */
  Trail: 8,
  Escalator: 9,
  /** Primary, secondary and trunk roads: too wide to cross mid-block. */
  MajorRoad: 10,
} as const;
/** A road whose sidewalks are mapped as ways of their own. */
export const F_SIDEWALK_SEPARATE = 0x10;
/** Indoors or covered (station corridors, arcades mapped as covered). */
export const F_INDOOR = 0x20;
/** A primary or trunk road with no sidewalk mapped. */
export const F_BUSY = 0x40;
/** Walkable from u to v only. */
export const F_ONEWAY = 0x80;

export interface WalkPack {
  version: number;
  nodes: number;
  edges: number;
  shapePoints: number;
  /** Coordinates are integers: degrees × scale. */
  scale: number;
  bbox: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  lat: Int32Array;
  lon: Int32Array;
  edgeU: Uint32Array;
  edgeV: Uint32Array;
  /** Length in decimetres. */
  edgeLen: Uint16Array;
  edgeFlags: Uint8Array;
  /** Shape points of edge e are shape[2 * shapeAt[e] .. 2 * shapeAt[e + 1]), (dlat, dlon) pairs, each from the previous point. */
  shapeAt: Uint32Array;
  shape: Int16Array;
}

const align4 = (n: number) => (n + 3) & ~3;

/** Views over a walkpack's bytes. Throws on a file that is not one, or is cut short. */
export function readWalkPack(buf: ArrayBuffer, byteOffset = 0): WalkPack {
  const dv = new DataView(buf, byteOffset);
  if (dv.byteLength < 64 || dv.getUint32(0, true) !== MAGIC) throw new Error('not a walkpack');
  const version = dv.getUint32(4, true);
  if (version !== WALKPACK_VERSION) throw new Error(`walkpack version ${version} is not supported`);
  const nodes = dv.getUint32(8, true),
    edges = dv.getUint32(12, true),
    shapePoints = dv.getUint32(16, true),
    scale = dv.getUint32(20, true);
  const bbox = {
    minLat: dv.getInt32(24, true) / scale,
    minLon: dv.getInt32(28, true) / scale,
    maxLat: dv.getInt32(32, true) / scale,
    maxLon: dv.getInt32(36, true) / scale,
  };
  let at = byteOffset + 64;
  const take = <T>(make: (b: ArrayBuffer, o: number, n: number) => T, count: number, bytes: number): T => {
    if (at + count * bytes > buf.byteLength) throw new Error('walkpack is truncated');
    const v = make(buf, at, count);
    at += align4(count * bytes);
    return v;
  };
  return {
    version,
    nodes,
    edges,
    shapePoints,
    scale,
    bbox,
    lat: take((b, o, n) => new Int32Array(b, o, n), nodes, 4),
    lon: take((b, o, n) => new Int32Array(b, o, n), nodes, 4),
    edgeU: take((b, o, n) => new Uint32Array(b, o, n), edges, 4),
    edgeV: take((b, o, n) => new Uint32Array(b, o, n), edges, 4),
    edgeLen: take((b, o, n) => new Uint16Array(b, o, n), edges, 2),
    edgeFlags: take((b, o, n) => new Uint8Array(b, o, n), edges, 1),
    shapeAt: take((b, o, n) => new Uint32Array(b, o, n), edges + 1, 4),
    shape: take((b, o, n) => new Int16Array(b, o, n), shapePoints * 2, 2),
  };
}

export interface WalkPackInput {
  scale?: number;
  /** [lat, lon] in degrees. */
  nodes: [number, number][];
  /** u, v, flags, optional interior shape points [lat, lon] in degrees from u towards v, optional length in metres (else measured). */
  edges: { u: number; v: number; flags?: number; shape?: [number, number][]; m?: number }[];
}

/** Writes a walkpack: for tests and fixtures (the real packs come from tpbus-geodata's scripts/walk.py). */
export function encodeWalkPack(input: WalkPackInput): ArrayBuffer {
  const scale = input.scale ?? 1_000_000;
  const N = input.nodes.length,
    E = input.edges.length;
  const q = (d: number) => Math.round(d * scale);
  const G = input.edges.reduce((s, e) => s + (e.shape?.length ?? 0), 0);
  const size = 64 + align4(N * 4) * 2 + align4(E * 4) * 2 + align4(E * 2) + align4(E) + align4((E + 1) * 4) + align4(G * 4);
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  const lats = input.nodes.map(n => n[0]),
    lons = input.nodes.map(n => n[1]);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, WALKPACK_VERSION, true);
  dv.setUint32(8, N, true);
  dv.setUint32(12, E, true);
  dv.setUint32(16, G, true);
  dv.setUint32(20, scale, true);
  dv.setInt32(24, q(Math.min(...lats)), true);
  dv.setInt32(28, q(Math.min(...lons)), true);
  dv.setInt32(32, q(Math.max(...lats)), true);
  dv.setInt32(36, q(Math.max(...lons)), true);
  let at = 64;
  const put = <T extends { length: number; set(a: ArrayLike<number>): void }>(
    make: (o: number, n: number) => T,
    values: number[],
    bytes: number,
  ) => {
    make(at, values.length).set(values);
    at += align4(values.length * bytes);
  };
  put((o, n) => new Int32Array(buf, o, n), lats.map(q), 4);
  put((o, n) => new Int32Array(buf, o, n), lons.map(q), 4);
  put(
    (o, n) => new Uint32Array(buf, o, n),
    input.edges.map(e => e.u),
    4,
  );
  put(
    (o, n) => new Uint32Array(buf, o, n),
    input.edges.map(e => e.v),
    4,
  );
  const lenDm = input.edges.map(e => {
    const pts = [input.nodes[e.u]!, ...(e.shape ?? []), input.nodes[e.v]!];
    let m = 0;
    for (let i = 1; i < pts.length; i++) m += metres(pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]);
    const dm = Math.round((e.m ?? m) * 10);
    if (dm > 65535) throw new Error('walkpack edge longer than 6.5 km: split it');
    if (e.u === e.v) throw new Error('walkpack edges join two different nodes');
    return Math.max(1, dm);
  });
  put((o, n) => new Uint16Array(buf, o, n), lenDm, 2);
  put(
    (o, n) => new Uint8Array(buf, o, n),
    input.edges.map(e => e.flags ?? 0),
    1,
  );
  const shapeAt = [0];
  const shape: number[] = [];
  for (const e of input.edges) {
    let prev = [q(input.nodes[e.u]![0]), q(input.nodes[e.u]![1])];
    for (const p of e.shape ?? []) {
      const cur = [q(p[0]), q(p[1])];
      const dLat = cur[0]! - prev[0]!,
        dLon = cur[1]! - prev[1]!;
      if (Math.abs(dLat) > 32767 || Math.abs(dLon) > 32767) throw new Error('walkpack shape step too long for int16');
      shape.push(dLat, dLon);
      prev = cur;
    }
    shapeAt.push(shape.length / 2);
  }
  put((o, n) => new Uint32Array(buf, o, n), shapeAt, 4);
  put((o, n) => new Int16Array(buf, o, n), shape, 2);
  return buf;
}

/** Metres between two points in degrees, equirectangular (street scale; matches scripts/walk.py). */
export function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const k = Math.PI / 180;
  const x = (bLon - aLon) * k * Math.cos((aLat + bLat) * 0.5 * k);
  const y = (bLat - aLat) * k;
  return 6_371_008.8 * Math.hypot(x, y);
}

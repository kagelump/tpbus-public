import { describe, expect, it } from 'vitest';
import { WalkGraph, WALK_M_PER_S } from '../src/core/walking/graph';
import { F_ONEWAY, WalkKind, encodeWalkPack, metres, readWalkPack, type WalkPackInput } from '../src/core/walking/pack';
import { inSlices, routedWalks, slice, straightWalk, straightWalks, type WalkProvider } from '../src/core/walking/provider';
import { buildTransfers, buildTransfersInSlices } from '../src/core/walking/transfers';

// A road about 22 m wide with a mapped sidewalk on each side, 400 m long, and a crossing at each end: signals in the west, a
// zebra in the east. A rider on the south side by the middle wants the north side by the middle: about 30 m in a straight line,
// about 420 m on foot, by the zebra.
const LAT = 25.04,
  LON = 121.5;
const ladder = (): WalkPackInput => ({
  nodes: [
    [LAT, LON], // 0 S west
    [LAT, LON + 0.002], // 1 S middle
    [LAT, LON + 0.004], // 2 S east
    [LAT + 0.0002, LON], // 3 N west
    [LAT + 0.0002, LON + 0.002], // 4 N middle
    [LAT + 0.0002, LON + 0.004], // 5 N east
    // an island, far from the ladder: one 50 m path
    [LAT + 0.01, LON + 0.01], // 6
    [LAT + 0.01, LON + 0.0105], // 7
  ],
  edges: [
    { u: 0, v: 1, flags: WalkKind.Footway },
    { u: 1, v: 2, flags: WalkKind.Footway },
    { u: 3, v: 4, flags: WalkKind.Footway },
    { u: 4, v: 5, flags: WalkKind.Footway, shape: [[LAT + 0.0002, LON + 0.003]] },
    { u: 0, v: 3, flags: WalkKind.CrossingSignals },
    { u: 2, v: 5, flags: WalkKind.CrossingMarked },
    { u: 6, v: 7, flags: WalkKind.Footway },
  ],
});
const graphOf = (input: WalkPackInput) => new WalkGraph(readWalkPack(encodeWalkPack(input)), { minComponentNodes: 3 });
const south = { lat: LAT - 0.00004, lon: LON + 0.002 }; // 4 m south of S middle
const north = { lat: LAT + 0.00024, lon: LON + 0.002 }; // 4 m north of N middle

describe('walkpack', () => {
  it('round-trips nodes, edges and shape', () => {
    const pack = readWalkPack(encodeWalkPack(ladder()));
    expect(pack.nodes).toBe(8);
    expect(pack.edges).toBe(7);
    expect(pack.shapePoints).toBe(1);
    expect(pack.lat[4]).toBe(Math.round((LAT + 0.0002) * 1e6));
    expect(pack.edgeFlags[4]).toBe(WalkKind.CrossingSignals);
    expect(pack.edgeLen[0]! / 10).toBeCloseTo(metres(LAT, LON, LAT, LON + 0.002), 0);
    expect(pack.bbox.maxLat).toBeCloseTo(LAT + 0.01, 6);
  });
  it('refuses to encode what the format cannot hold', () => {
    expect(() => encodeWalkPack({ nodes: [[LAT, LON]], edges: [{ u: 0, v: 0 }] })).toThrow('two different nodes');
    expect(() =>
      encodeWalkPack({
        nodes: [
          [LAT, LON],
          [LAT, LON + 0.1],
        ],
        edges: [{ u: 0, v: 1, shape: [[LAT + 0.05, LON]] }],
      }),
    ).toThrow();
  });
  it('rejects other files', () => {
    expect(() => readWalkPack(new ArrayBuffer(64))).toThrow('not a walkpack');
    expect(() => readWalkPack(encodeWalkPack(ladder()).slice(0, 100))).toThrow('truncated');
  });
});

describe('WalkGraph', () => {
  it('snaps a point to the nearest way, with the distance along it', () => {
    const g = graphOf(ladder());
    const s = g.snap(south.lat, south.lon)!;
    expect([0, 1]).toContain(s.edge); // the south sidewalk, at its shared middle node
    expect(s.offM).toBeCloseTo(4.4, 0);
    const n = g.snap(LAT + 0.00025, LON + 0.003)!; // by the shape point of edge 3
    expect(n.edge).toBe(3);
    expect(n.along).toBeCloseTo(metres(LAT, LON + 0.002, LAT, LON + 0.003), -1);
    expect(g.snap(LAT + 0.05, LON)).toBeNull();
  });
  it('costs crossings: signals wait longer than a zebra', () => {
    const g = graphOf(ladder());
    expect(g.cost[4]! - g.cost[5]!).toBeGreaterThan(20);
  });
});

describe('routedWalks', () => {
  const walks = routedWalks(graphOf(ladder()));

  it('walks round to a crossing instead of across the road', () => {
    const r = walks.path(south, north)!;
    expect(r.walk.source).toBe('routed');
    expect(r.walk.m).toBeGreaterThan(400);
    expect(r.walk.m).toBeLessThan(460);
    expect(r.walk.crossings).toBe(1);
    // the zebra in the east: 400 m + 22 m and 6 s, beats the signals in the west (30 s)
    expect(r.line.some(([lo]) => lo > LON + 0.0039)).toBe(true);
    expect(r.walk.s).toBeCloseTo(r.walk.m / WALK_M_PER_S + 6, -1);
    expect(r.line[0]).toEqual([south.lon, south.lat]);
    expect(r.line[r.line.length - 1]).toEqual([north.lon, north.lat]);
    // the line's length is the walk's
    let m = 0;
    for (let i = 1; i < r.line.length; i++) m += metres(r.line[i - 1]![1], r.line[i - 1]![0], r.line[i]![1], r.line[i]![0]);
    expect(m).toBeCloseTo(r.walk.m, -1);
    expect(r.walk.uncertaintyS).toBeGreaterThan(0);
  });

  it('walks along one way without leaving it', () => {
    const a = { lat: LAT - 0.00003, lon: LON + 0.0005 },
      b = { lat: LAT - 0.00003, lon: LON + 0.0015 };
    const w = walks.walk(a, b)!;
    expect(w.m).toBeCloseTo(metres(LAT, LON + 0.0005, LAT, LON + 0.0015) + 2 * metres(LAT, LON, LAT + 0.00003, LON), -1);
    expect(w.crossings).toBe(0);
  });

  it('gives null when the walk is longer than maxS', () => {
    expect(walks.walk(south, north, 120)).toBeNull();
  });

  it('reaches the same targets with the same times as single walks', () => {
    const lat = [north.lat, LAT + 0.00024, LAT - 0.00003, LAT + 0.05],
      lon = [north.lon, LON + 0.0039, LON + 0.0001, LON];
    const t = walks.targets(lat, lon);
    const got = walks.reach(south, t, 900);
    const byTarget = new Map(got.map(r => [r.target, r.walk]));
    expect([...byTarget.keys()].sort()).toEqual([0, 1, 2]);
    for (const i of [0, 1, 2]) {
      const single = walks.walk(south, { lat: lat[i]!, lon: lon[i]! })!;
      expect(byTarget.get(i)!.s).toBeCloseTo(single.s, 3);
      expect(byTarget.get(i)!.m).toBeCloseTo(single.m, 3);
    }
    // bounded by time
    expect(walks.reach(south, t, 200).map(r => r.target)).toEqual([2]);
  });

  it('reaches toward a point (egress) as well', () => {
    const t = walks.targets([north.lat], [north.lon]);
    const [r] = walks.reach(south, t, 900, { toPoint: true });
    expect(r!.walk.from).toEqual({ lat: north.lat, lon: north.lon });
    expect(r!.walk.to).toEqual(south);
    expect(r!.walk.s).toBeCloseTo(walks.walk(north, south)!.s, 3);
  });

  it('respects one-way ways (an up escalator)', () => {
    const input = ladder();
    input.edges[5]!.flags = WalkKind.Escalator | F_ONEWAY; // S east → N east only
    const w = routedWalks(graphOf(input));
    const up = w.path(south, north)!;
    const down = w.path(north, south)!;
    expect(up.walk.crossings).toBe(0);
    expect(down.walk.crossings).toBe(1); // back by the signals in the west
    expect(down.line.some(([lo]) => lo > LON + 0.0039)).toBe(false);
  });

  it('crosses a major road at a junction, not mid-block', () => {
    // one 400 m major road (a centreline: no sidewalks mapped) with a side street at each end
    const input: WalkPackInput = {
      nodes: [
        [LAT, LON],
        [LAT, LON + 0.004],
        [LAT + 0.002, LON],
        [LAT + 0.002, LON + 0.004],
      ],
      edges: [
        { u: 0, v: 1, flags: WalkKind.MajorRoad },
        { u: 0, v: 2, flags: WalkKind.Road },
        { u: 1, v: 3, flags: WalkKind.Road },
      ],
    };
    const w = routedWalks(graphOf(input));
    const a = { lat: LAT - 0.0001, lon: LON + 0.001 },
      b = { lat: LAT + 0.0001, lon: LON + 0.001 },
      c = { lat: LAT - 0.0001, lon: LON + 0.002 };
    const across = w.walk(a, b)!;
    expect(across.m).toBeGreaterThan(200); // to the west junction (100 m) and back
    expect(across.crossings).toBe(1);
    const sameSide = w.walk(a, c)!;
    expect(sameSide.m).toBeLessThan(130);
    expect(sameSide.crossings).toBe(0);
    // reach agrees
    const t = w.targets([b.lat], [b.lon]);
    expect(w.reach(a, t, 900)[0]!.walk.s).toBeCloseTo(across.s, 3);
    // a minor road may be crossed anywhere
    input.edges[0]!.flags = WalkKind.Road;
    expect(routedWalks(graphOf(input)).walk(a, b)!.m).toBeLessThan(30);
  });

  it('falls back to the straight estimate off the graph, and says so', () => {
    const far = { lat: LAT + 0.05, lon: LON };
    const w = walks.walk(far, { lat: LAT + 0.051, lon: LON })!;
    expect(w.source).toBe('straight');
    expect(w.s).toBeCloseTo(straightWalk(far, { lat: LAT + 0.051, lon: LON }).s, 6);
  });

  it('counts a crossing only when the walk uses it, not for touching its end', () => {
    const nearZebraStart = { lat: LAT + 0.00001, lon: LON + 0.00402 }; // by the south end of the zebra
    const w = walks.walk(south, nearZebraStart)!;
    expect(w.crossings).toBe(0);
    expect(walks.walk(south, north)!.crossings).toBe(1);
  });

  it('falls back to the straight estimate between pieces of the graph that do not join', () => {
    const input = ladder();
    // a second, separate piece of three nodes 300 m north: no mapped way joins it to the ladder
    const base = input.nodes.length;
    input.nodes.push([LAT + 0.003, LON], [LAT + 0.003, LON + 0.001], [LAT + 0.003, LON + 0.002]);
    input.edges.push({ u: base, v: base + 1, flags: WalkKind.Footway }, { u: base + 1, v: base + 2, flags: WalkKind.Footway });
    const w = routedWalks(graphOf(input));
    const there = { lat: LAT + 0.00302, lon: LON + 0.001 };
    expect(w.walk(south, there)?.source).toBe('straight');
    const t = w.targets([there.lat, north.lat], [there.lon, north.lon]);
    const got = new Map(w.reach(south, t, 900).map(r => [r.target, r.walk.source]));
    expect(got.get(0)).toBe('straight');
    expect(got.get(1)).toBe('routed');
  });

  it('routes targets prepared by the straight provider', () => {
    const t = straightWalks().targets([north.lat], [north.lon]);
    expect(walks.reach(south, t, 900)[0]!.walk.source).toBe('routed');
  });

  it('handles an unbounded reach', () => {
    const t = walks.targets([north.lat], [north.lon]);
    expect(walks.reach(south, t, Infinity)).toHaveLength(1);
    expect(straightWalks().reach(south, t, Infinity)).toHaveLength(1);
  });

  it('never snaps to an island of the graph', () => {
    const onIsland = { lat: LAT + 0.01, lon: LON + 0.0101 };
    const w = walks.walk(onIsland, south);
    expect(w?.source).toBe('straight');
  });
});

describe('buildTransfers', () => {
  it("lists each stop's short walks to other stops, as CSR", () => {
    const walks = routedWalks(graphOf(ladder()));
    const lat = [south.lat, north.lat, LAT - 0.00003, LAT + 0.05],
      lon = [south.lon, north.lon, LON + 0.0004, LON];
    const t = walks.targets(lat, lon);
    const tr = buildTransfers(walks, t, 600, 300);
    const of = (i: number) => Array.from(tr.to.subarray(tr.at[i], tr.at[i + 1]));
    expect(of(0)).toEqual([2]); // the north stop is 420 m round by the zebra: over 300 m
    expect(of(2).sort()).toEqual([0, 1]); // round by the signals in the west: about 265 m
    expect(of(1)).toEqual([2]);
    expect(of(3)).toEqual([]);
    expect(tr.s[0]).toBeCloseTo(walks.walk(south, { lat: lat[2]!, lon: lon[2]! })!.s, 3);
    // only from served stops
    const some = buildTransfers(walks, t, 600, 300, [0, 0, 1, 0]);
    expect(Array.from(some.to).sort()).toEqual([0, 1]);
  });
});

describe('straightWalks', () => {
  const walks: WalkProvider = straightWalks();
  it('is core/walk.ts: the straight line times 1.3 at 75 m a minute, labelled straight', () => {
    const w = walks.walk({ lat: LAT, lon: LON }, { lat: LAT, lon: LON + 0.01 })!;
    expect(w.source).toBe('straight');
    expect(w.s).toBeCloseTo((metres(LAT, LON, LAT, LON + 0.01) * 1.3 * 60) / 75, -1);
    expect(walks.path({ lat: LAT, lon: LON }, { lat: LAT, lon: LON + 0.01 })!.line).toHaveLength(2);
  });
  it('reaches targets within the time', () => {
    const t = walks.targets([LAT, LAT, LAT], [LON + 0.001, LON + 0.005, LON + 0.05]);
    expect(
      walks
        .reach({ lat: LAT, lon: LON }, t, 600)
        .map(r => r.target)
        .sort(),
    ).toEqual([0, 1]);
  });
});

describe('slice', () => {
  const line: [number, number][] = [
    [LON, LAT],
    [LON + 0.001, LAT],
    [LON + 0.002, LAT],
  ];
  const step = metres(LAT, LON, LAT, LON + 0.001);
  it('cuts a line between two distances, either way round', () => {
    const fwd = slice(line, step / 2, step * 1.5);
    expect(fwd).toHaveLength(3);
    expect(fwd[0]![0]).toBeCloseTo(LON + 0.0005, 6);
    expect(fwd[2]![0]).toBeCloseTo(LON + 0.0015, 6);
    const back = slice(line, Infinity, step / 2);
    expect(back[0]).toEqual(line[2]);
    expect(back[back.length - 1]![0]).toBeCloseTo(LON + 0.0005, 6);
  });
});

describe('slices', () => {
  it('runs every step in order, pausing between slices', async () => {
    const seen: number[] = [];
    let pauses = 0;
    await inSlices(
      50,
      i => seen.push(i),
      async () => void pauses++,
      0,
    );
    expect(seen).toEqual([...Array(50).keys()]);
    expect(pauses).toBeGreaterThan(0);
  });

  it('prepares targets and transfers in slices exactly as at once', async () => {
    const walks = routedWalks(graphOf(ladder()));
    const lat = [south.lat, north.lat, LAT, LAT + 0.0002],
      lon = [south.lon, north.lon, LON + 0.004, LON + 0.004];
    const pause = () => Promise.resolve();
    const sliced = await walks.targetsInSlices(lat, lon, pause, 0);
    const whole = walks.targets(lat, lon);
    const a = buildTransfers(walks, whole, 900, 1200);
    const b = await buildTransfersInSlices(walks, sliced, 900, 1200, pause, { sliceMs: 0 });
    expect(Array.from(b.at)).toEqual(Array.from(a.at));
    expect(Array.from(b.to)).toEqual(Array.from(a.to));
    expect(Array.from(b.s)).toEqual(Array.from(a.s));
    expect(a.to.length).toBeGreaterThan(0);
  });
});

describe('a way that ends at the point', () => {
  // A path through a building ends at its south door, 12 m short of the pavement outside; the only mapped way between the two is a
  // long loop. (Taipei City Hall MRT exit 2: 60 m to the bus station, 590 m by the building's path alone.)
  const M = 1 / 111_195; // a metre of latitude
  const door = ({ road = false, gapM = 12 } = {}): WalkPackInput => ({
    nodes: [
      [LAT, LON], // 0 the door
      [LAT + 200 * M, LON], // 1 the far door
      [LAT + 200 * M, LON + 0.003], // 2
      [LAT - gapM * M, LON + 0.003], // 3 the pavement, east
      [LAT - gapM * M, LON - 0.001], // 4 the pavement, west
      [LAT - (gapM / 2) * M, LON - 0.0005], // 5 the west end of a major road between the two (`road`)
      [LAT - (gapM / 2) * M, LON + 0.003], // 6
    ],
    edges: [
      { u: 0, v: 1, flags: WalkKind.Footway },
      { u: 1, v: 2, flags: WalkKind.Footway },
      { u: 2, v: 6, flags: WalkKind.Footway },
      { u: 6, v: 3, flags: WalkKind.CrossingMarked },
      { u: 3, v: 4, flags: WalkKind.Footway },
      ...(road ? [{ u: 5, v: 6, flags: WalkKind.MajorRoad }] : []),
    ],
  });
  const at = { lat: LAT - 1 * M, lon: LON }; // at the door
  const stop = { lat: LAT - 13 * M, lon: LON - 0.0006 }; // on the pavement, about 60 m away

  it('steps out to the pavement beside it, both ways and in reach()', () => {
    const w = routedWalks(graphOf(door()));
    for (const x of [w.walk(at, stop)!, w.walk(stop, at)!]) {
      expect(x.source).toBe('routed');
      expect(x.m).toBeLessThan(90);
    }
    const p = w.path(at, stop)!;
    expect(p.line[0]).toEqual([at.lon, at.lat]);
    expect(p.line.at(-1)).toEqual([stop.lon, stop.lat]);
    const t = w.targets([stop.lat], [stop.lon]);
    for (const toPoint of [false, true]) expect(w.reach(at, t, 1200, { toPoint })[0]!.walk.m).toBeCloseTo(w.walk(at, stop)!.m, 0);
  });
  it('never across a major road, nor to a way much farther off', () => {
    const beside = (g: WalkGraph) => g.besideDeadEnd(at.lat, at.lon, g.snap(at.lat, at.lon)!);
    expect(beside(graphOf(door()))).not.toBeNull();
    expect(beside(graphOf(door({ gapM: 30 })))).toBeNull();
    // The road's own line is the next way; the pavement beyond it is not an end of this walk.
    const g = graphOf(door({ road: true }));
    expect(g.pack.edgeFlags[beside(g)!.edge]).toBe(WalkKind.MajorRoad);
    expect(routedWalks(g).walk(at, stop)!.m).toBeGreaterThan(400);
  });
  it('only at a dead end: beside a way that goes on, the nearest way alone counts', () => {
    const g = graphOf(ladder());
    expect(g.besideDeadEnd(south.lat, south.lon, g.snap(south.lat, south.lon)!)).toBeNull();
  });
});

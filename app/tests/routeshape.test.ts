import { describe, it, expect } from 'vitest';
import { RoadRouter, RSHAPE, type ShapeStop } from '../src/core/routeshape';
import type { RawRoad } from '../src/core/street';

const M = 1 / 111195,
  lon = (x: number) => 121.55 + (x * M) / Math.cos((25.04 * Math.PI) / 180),
  lat = (y: number) => 25.04 + y * M;
const ll = (x: number, y: number): [number, number] => [lon(x), lat(y)];
const road = (id: number, pts: [number, number][], tags: Record<string, string> = { highway: 'secondary' }): RawRoad => ({
  id,
  tags,
  geometry: pts.map(([x, y]) => ll(x, y)),
});
const stop = (id: string, x: number, y: number, bearing?: string): ShapeStop => ({
  id,
  lat: lat(y),
  lon: lon(x),
  ...(bearing ? { bearing } : {}),
});
const toXY = (c: [number, number]) =>
  [(c[0] - 121.55) * 111195 * Math.cos((25.04 * Math.PI) / 180), (c[1] - 25.04) * 111195] as [number, number];
const len = (pts: [number, number][]) =>
  pts.slice(1).reduce((s, p, i) => s + Math.hypot(toXY(p)[0] - toXY(pts[i]!)[0], toXY(p)[1] - toXY(pts[i]!)[1]), 0);

describe('RoadRouter', () => {
  it('selects the observed directed carriageway across successive stops', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        2,
        [
          [0, 12],
          [1000, 12],
        ],
        { highway: 'primary', oneway: 'yes', 'bus:lanes:forward': 'designated' },
      ),
      road(
        3,
        [
          [1000, 16],
          [0, 16],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
    ];
    const stops = [stop('a', 100, 1), stop('b', 500, 1), stop('c', 900, 1)];
    const observations = {
      0: Array.from({ length: 21 }, (_, i) => ll(100 + i * 20, 12)),
      1: Array.from({ length: 21 }, (_, i) => ll(500 + i * 20, 12)),
    };
    const r = new RoadRouter(roads).routePattern(stops, observations)!;
    expect(r.stats.routed).toBe(2);
    expect(toXY(r.pts[r.stopIdx[1]!]!)[1]).toBeCloseTo(12, 0);
    expect(toXY(r.pts[r.stopIdx[2]!]!)[1]).toBeCloseTo(12, 0);
  });
  it('uses direction-specific bus tags to break a near-equal GPS match', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        2,
        [
          [0, 8],
          [1000, 8],
        ],
        { highway: 'primary', oneway: 'yes', 'bus:lanes:forward': 'designated' },
      ),
    ];
    const stops = [stop('a', 100, 4), stop('b', 900, 4)];
    const r = new RoadRouter(roads).routePattern(stops, { 0: Array.from({ length: 41 }, (_, i) => ll(100 + i * 20, 4)) })!;
    expect(toXY(r.pts[r.stopIdx[1]!]!)[1]).toBeCloseTo(8, 0);
  });
  it('ignores sparse, distant, and reverse-direction observations', () => {
    const router = new RoadRouter([
      road(1, [
        [0, 0],
        [1000, 0],
      ]),
      road(2, [
        [0, 12],
        [1000, 12],
      ]),
    ]);
    const stops = [stop('a', 100, 1), stop('b', 900, 1)];
    const plain = router.routePattern(stops);
    for (const hint of [
      [ll(100, 12), ll(900, 12)],
      [ll(490, 100), ll(510, 100)],
      [ll(510, 12), ll(490, 12)],
    ])
      expect(router.routePattern(stops, { 0: hint })).toEqual(plain);
  });
  it('falls back to the original pattern if guided pairs cannot meet', () => {
    const roads = [
      road(1, [
        [0, 0],
        [500, 0],
      ]),
      road(2, [
        [500, 12],
        [1000, 12],
      ]),
    ];
    const stops = [stop('a', 100, 0), stop('b', 500, 6), stop('c', 900, 12)];
    const router = new RoadRouter(roads);
    const hints = { 0: [ll(480, 0), ll(500, 0)], 1: [ll(500, 12), ll(520, 12)] };
    expect(router.routePattern(stops, hints)).toEqual(router.routePattern(stops));
  });
  it('never routes against a one-way because of observations: the pair is retried without them', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      // observed carriageway that ends where the only way on is a westbound one-way
      road(
        2,
        [
          [0, 12],
          [500, 12],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        3,
        [
          [1000, 12],
          [500, 12],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
    ];
    const stops = [stop('a', 100, 6), stop('b', 490, 6), stop('c', 900, 4)];
    const router = new RoadRouter(roads);
    const plain = router.routePattern(stops)!;
    expect(plain.stats.contra).toBe(0);
    const guided = router.routePattern(stops, { 0: Array.from({ length: 20 }, (_, i) => ll(100 + i * 20, 12)) })!;
    expect(guided.stats.contra).toBe(0);
    expect(guided.stats).toMatchObject({ routed: plain.stats.routed, chord: 0 });
  });
  it('bridges a dangling busway start to the junction beside it, and never uses a private road when guided', () => {
    // 東門圓環 / 仁愛路 in miniature: the contraflow busway starts 20 m past a junction without touching it; the only mapped way in
    // is a private service road from the south.
    const roads = [
      road(
        1,
        [
          [0, 0],
          [100, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        2,
        [
          [100, 0],
          [100, -50],
          [100, -100],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        3,
        [
          [120, 5],
          [130, 5],
          [500, 5],
        ],
        { highway: 'busway', oneway: 'yes', lanes: '1' },
      ),
      road(
        4,
        [
          [100, -50],
          [130, 5],
        ],
        { highway: 'service', access: 'private' },
      ),
    ];
    const stops = [stop('a', 50, 1), stop('b', 300, 6)];
    const router = new RoadRouter(roads);
    const plain = router.routePattern(stops)!;
    expect(Math.min(...plain.pts.map(p => toXY(p)[1]))).toBeLessThan(-40); // unchanged: plain routing takes the private road
    const hints = { 0: Array.from({ length: 13 }, (_, i) => ll(60 + i * 20, i < 3 ? 0 : 5)) };
    const guided = router.routePattern(stops, hints)!;
    expect(guided.stats).toMatchObject({ routed: 1, contra: 0, chord: 0 });
    const ys = guided.pts.map(p => toXY(p)[1]);
    expect(Math.min(...ys)).toBeGreaterThan(-1); // straight from the junction into the busway
    expect(guided.pts.some(p => Math.hypot(toXY(p)[0] - 100, toXY(p)[1]) < 1)).toBe(true);
  });
  it('never lets hints or continuity add a detour: a much longer guided pair falls back to the plain route', () => {
    // 仰德大道 (a stop in a one-way bus bay whose exit leads the wrong way), 民權東路六段, 299 at 中興北街: continuing from where the
    // guided previous pair ended forced a loop. Hints choose among parallel carriageways of similar length, nothing more.
    const roads = [
      road(1, [
        [0, 0],
        [1000, 0],
      ]),
    ];
    class Detouring extends RoadRouter {
      override routePair(A: ShapeStop, B: ShapeStop, allowContra: boolean, observations?: [number, number][], previous?: [number, number]) {
        const plain = super.routePair(A, B, allowContra);
        if (!plain || !(observations || previous)) return plain;
        return {
          ...plain,
          len: plain.len * 2,
          pts: [...plain.pts.slice(0, 1), [plain.pts[0]![0], 300] as [number, number], ...plain.pts.slice(1)],
        };
      }
    }
    const stops = [stop('a', 100, 1), stop('b', 500, 1), stop('c', 900, 1)];
    const hints = {
      0: Array.from({ length: 21 }, (_, i) => ll(100 + i * 20, 0)),
      1: Array.from({ length: 21 }, (_, i) => ll(500 + i * 20, 0)),
    };
    const guided = new Detouring(roads).routePattern(stops, hints)!;
    expect(Math.max(...guided.pts.map(p => toXY(p)[1]))).toBeLessThan(5); // the 300 m excursion was rejected both times
    expect(guided).toEqual(new RoadRouter(roads).routePattern(stops));
  });
  it('lets a bus use a contraflow bus lane on a one-way street (oneway:bus=no)', () => {
    const tags = { highway: 'secondary', oneway: 'yes', 'oneway:bus': 'no', 'lanes:backward': '1', 'bus:lanes:backward': 'designated' };
    const router = new RoadRouter([
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        tags,
      ),
    ]);
    const r = router.routePattern([stop('a', 900, 0), stop('b', 100, 0)])!;
    expect(r.stats).toMatchObject({ routed: 1, contra: 0 });
  });
  it('never moves a stop onto a road farther away than plain snapping allows, whatever the hints say', () => {
    // 中華路北站, 捷運忠孝敦化站: a 50 m guided snap radius put 11% of stops over 30 m from where they stand
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        2,
        [
          [0, 40],
          [1000, 40],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
    ];
    const stops = [stop('a', 100, 2), stop('b', 500, 2), stop('c', 900, 2)];
    const hints = {
      0: Array.from({ length: 21 }, (_, i) => ll(100 + i * 20, 40)),
      1: Array.from({ length: 21 }, (_, i) => ll(500 + i * 20, 40)),
    };
    const r = new RoadRouter(roads).routePattern(stops, hints)!;
    for (const i of r.stopIdx) expect(Math.abs(toXY(r.pts[i]!)[1] - 2)).toBeLessThanOrEqual(RSHAPE.snapM);
  });
  it('keeps the plain route when the guided one follows its own evidence worse (281 on 松仁路)', () => {
    const roads = [
      road(1, [
        [0, 0],
        [1000, 0],
      ]),
    ];
    class Astray extends RoadRouter {
      override routePair(
        A: ShapeStop,
        B: ShapeStop,
        allowContra: boolean,
        observations?: [number, number][],
        _previous?: [number, number],
      ) {
        const plain = super.routePair(A, B, allowContra);
        if (!plain || !observations) return plain;
        // same length, so the detour guard does not fire, but 40 m off to the side of where the evidence is
        return { ...plain, pts: plain.pts.map(([x, y]) => [x, y + 40] as [number, number]) };
      }
    }
    const stops = [stop('a', 100, 1), stop('b', 900, 1)];
    const hints = { 0: Array.from({ length: 41 }, (_, i) => ll(100 + i * 20, 0)) };
    const r = new Astray(roads).routePattern(stops, hints)!;
    expect(Math.max(...r.pts.map(p => toXY(p)[1]))).toBeLessThan(5);
  });
  it('keeps the bus-lane tie-break on a one-way street with a contraflow bus exemption (信義路)', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: 'yes' },
      ),
      road(
        2,
        [
          [0, 8],
          [1000, 8],
        ],
        { highway: 'primary', oneway: 'yes', 'oneway:bus': 'no', 'bus:lanes': 'designated' },
      ),
    ];
    const stops = [stop('a', 100, 4), stop('b', 900, 4)];
    const r = new RoadRouter(roads).routePattern(stops, { 0: Array.from({ length: 41 }, (_, i) => ll(100 + i * 20, 4)) })!;
    expect(toXY(r.pts[r.stopIdx[1]!]!)[1]).toBeCloseTo(8, 0);
  });
  it('falls back to plain contraflow before a straight chord when every guided attempt fails', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [1000, 0],
        ],
        { highway: 'primary', oneway: '-1' },
      ),
    ]; // only legal westwards
    class NoGuided extends RoadRouter {
      override routePair(A: ShapeStop, B: ShapeStop, allowContra: boolean, observations?: [number, number][], previous?: [number, number]) {
        return observations || previous ? null : super.routePair(A, B, allowContra);
      }
    }
    const stops = [stop('a', 100, 1), stop('b', 900, 1)];
    const r = new NoGuided(roads).routePattern(stops, { 0: Array.from({ length: 41 }, (_, i) => ll(100 + i * 20, 0)) })!;
    expect(r.stats).toMatchObject({ routed: 1, contra: 1, chord: 0 });
  });
  it('respects explicit reversed and two-way busways in guided routing', () => {
    for (const oneway of ['-1', 'no']) {
      const router = new RoadRouter([
        road(
          1,
          [
            [0, 0],
            [1000, 0],
          ],
          { highway: 'busway', oneway },
        ),
      ]);
      const stops = [stop('a', 900, 0), stop('b', 100, 0)];
      const observations = { 0: Array.from({ length: 41 }, (_, i) => ll(900 - i * 20, 0)) };
      expect(router.routePattern(stops, observations)!.stats).toMatchObject({ routed: 1, contra: 0 });
    }
  });
  it('leaves long-gap selection unchanged by observations', () => {
    const roads = [
      road(1, [
        [0, 0],
        [4000, 0],
      ]),
      road(2, [
        [0, 12],
        [4000, 12],
      ]),
    ];
    const stops = [stop('a', 100, 1), stop('b', 3900, 1)];
    const router = new RoadRouter(roads);
    expect(router.routePattern(stops, { 0: [ll(100, 12), ll(3900, 12)] })).toEqual(router.routePattern(stops));
  });

  // An L: east along y=0 to the corner (1000,0), then north along x=1000. The straight chord from A to B cuts the corner.
  const L = [
    road(1, [
      [0, 0],
      [1000, 0],
    ]),
    road(2, [
      [1000, 0],
      [1000, 1000],
    ]),
  ];
  it('follows the roads around a corner instead of cutting across', () => {
    const r = new RoadRouter(L).routePattern([stop('a', 100, 4, 'E'), stop('b', 1004, 800, 'N')])!;
    expect(r.stats).toMatchObject({ pairs: 1, routed: 1, chord: 0 });
    const L2 = len(r.pts);
    expect(L2).toBeGreaterThan(1650);
    expect(L2).toBeLessThan(1750); // 900 east + 800 north, not the 1,200 m diagonal
    const nearCorner = r.pts.some(p => Math.hypot(toXY(p)[0] - 1000, toXY(p)[1]) < 15);
    expect(nearCorner).toBe(true);
    expect(
      r.pts.every(p => {
        const [x, y] = toXY(p);
        return Math.abs(y) < 6 || Math.abs(x - 1000) < 6;
      }),
    ).toBe(true); // every vertex is on a road
  });
  it('gives every stop a vertex, in order, even after simplification', () => {
    const r = new RoadRouter(L).routePattern([stop('a', 100, 4, 'E'), stop('m', 600, 3, 'E'), stop('b', 1004, 800, 'N')])!;
    expect(r.stopIdx).toHaveLength(3);
    expect(r.stopIdx[0]).toBe(0);
    expect(r.stopIdx[1]!).toBeGreaterThan(0);
    expect(r.stopIdx[2]!).toBe(r.pts.length - 1);
    const mid = toXY(r.pts[r.stopIdx[1]!]!);
    expect(Math.abs(mid[0] - 600)).toBeLessThan(10);
  });
  it('keeps the chord when the road path is a huge detour', () => {
    // Two stops 200 m apart across a gap; the only road connecting them goes 3 km around.
    const roads = [
      road(1, [
        [0, 0],
        [0, 1500],
        [200, 1500],
        [200, 0],
      ]),
    ];
    const r = new RoadRouter(roads).routePattern([stop('a', 3, 10, 'N'), stop('b', 197, 10, 'S')])!;
    expect(r.stats.chord).toBe(1);
    expect(len(r.pts)).toBeLessThan(250);
  });
  it('runs against a one-way road only when nothing legal exists, and says so', () => {
    const oneWayWrongWay = [
      road(
        1,
        [
          [0, 0],
          [800, 0],
        ],
        { highway: 'secondary', oneway: '-1' },
      ),
    ]; // drawn west->east but legal only east->west
    const r = new RoadRouter(oneWayWrongWay).routePattern([stop('a', 100, 3), stop('b', 700, 3)])!;
    expect(r.stats).toMatchObject({ routed: 1, contra: 1 });
    const legal = new RoadRouter([
      road(
        1,
        [
          [0, 0],
          [800, 0],
        ],
        { highway: 'secondary', oneway: 'yes' },
      ),
    ]).routePattern([stop('a', 100, 3), stop('b', 700, 3)])!;
    expect(legal.stats.contra).toBe(0);
  });
  it('prefers a main road to a service road when both connect the stops', () => {
    const roads = [
      road(1, [
        [0, 0],
        [1000, 0],
      ]),
      road(
        2,
        [
          [0, 40],
          [1000, 40],
        ],
        { highway: 'service' },
      ),
    ];
    const r = new RoadRouter(roads, []).routePattern([stop('a', 100, 3, 'E'), stop('b', 900, 3, 'E')])!;
    expect(r.pts.every(p => Math.abs(toXY(p)[1]) < 8)).toBe(true);
  });
  it('ignores parking aisles, and never routes a short pair through a tunnel', () => {
    const aisle = road(
      1,
      [
        [0, 0],
        [1000, 0],
      ],
      { highway: 'service', service: 'parking_aisle' },
    );
    expect(new RoadRouter([aisle]).edgeCount).toBe(0);
    const tunnel = road(
      2,
      [
        [0, 0],
        [1000, 0],
      ],
      { highway: 'secondary', tunnel: 'yes' },
    );
    const r = new RoadRouter([tunnel]).routePattern([stop('a', 100, 3, 'E'), stop('b', 900, 3, 'E')])!;
    expect(r.stats.chord).toBe(1); // tunnels are in the graph for long gaps only, and stops never snap onto them
  });
  it('routes through a bus terminal whose bays are mapped as bus-only parking aisles (板橋公車站)', () => {
    // The terminal bay (parking_aisle, bus=designed as mapped there) leaves the main road at x=200 and rejoins it at x=800, 30 m off it.
    const main = road(1, [
      [0, 0],
      [200, 0],
      [800, 0],
      [1000, 0],
    ]);
    const bayTags = { highway: 'service', service: 'parking_aisle', bus: 'designed', motorcar: 'no', oneway: 'yes' };
    const bay = road(
      2,
      [
        [200, 0],
        [250, 40],
        [750, 40],
        [800, 0],
      ],
      bayTags,
    );
    const stops = [stop('a', 100, 3, 'E'), stop('terminal', 500, 44, 'E'), stop('b', 900, 3, 'E')];
    const r = new RoadRouter([main], [], [bay]).routePattern(stops)!;
    expect(r.stats.chord).toBe(0);
    expect(toXY(r.pts[r.stopIdx[1]!]!)[1]).toBeCloseTo(40, 0); // the terminal stop stands on its bay
    // Without the terminal ways the stop has no road within reach and both of its pairs stay chords.
    expect(new RoadRouter([main]).routePattern(stops)!.stats.chord).toBe(2);
    // A parking aisle with no bus tag (or bus=no) is still not a road for buses.
    expect(
      new RoadRouter(
        [],
        [],
        [
          road(
            3,
            [
              [0, 0],
              [100, 0],
            ],
            { highway: 'service', service: 'parking_aisle' },
          ),
        ],
      ).edgeCount,
    ).toBe(0);
    expect(
      new RoadRouter(
        [],
        [],
        [
          road(
            4,
            [
              [0, 0],
              [100, 0],
            ],
            { ...bayTags, bus: 'no' },
          ),
        ],
      ).edgeCount,
    ).toBe(0);
  });
  it('stands a terminal stop on its one-way bay even when the bay runs across the heading to the next stop, with no U-turn spur', () => {
    // Main road along y=0 (two-way). A one-way bay leaves at x=500, runs north to y=80, west to x=300 and back down to the road: the
    // stop sits on the westbound stretch, against the eastward heading of both of its stop pairs.
    const main = road(1, [
      [0, 0],
      [300, 0],
      [500, 0],
      [1000, 0],
    ]);
    const bay = road(
      2,
      [
        [500, 0],
        [500, 80],
        [300, 80],
        [300, 0],
      ],
      { highway: 'service', service: 'parking_aisle', bus: 'designed', oneway: 'yes' },
    );
    const r = new RoadRouter([main], [], [bay]).routePattern([stop('a', 100, 3, 'E'), stop('t', 400, 82, 'E'), stop('b', 900, 3, 'E')])!;
    expect(r.stats).toMatchObject({ chord: 0, contra: 0 });
    const at = toXY(r.pts[r.stopIdx[1]!]!);
    expect(Math.hypot(at[0] - 400, at[1] - 80)).toBeLessThan(1);
    // The line never goes back over itself: no vertex repeats on either side of the stop.
    const i = r.stopIdx[1]!;
    expect(toXY(r.pts[i - 1]!)).not.toEqual(toXY(r.pts[i + 1]!));
  });
  it('keeps a private terminal way open to buses in guided routing', () => {
    const main = road(1, [
      [0, 0],
      [200, 0],
      [800, 0],
      [1000, 0],
    ]);
    const bay = road(
      2,
      [
        [200, 0],
        [250, 40],
        [750, 40],
        [800, 0],
      ],
      { highway: 'service', service: 'parking_aisle', access: 'private', bus: 'designed', oneway: 'yes' },
    );
    const stops = [stop('a', 100, 3, 'E'), stop('t', 500, 44, 'E'), stop('b', 900, 3, 'E')];
    const obs = { 0: [ll(100, 1), ll(300, 40), ll(480, 40)], 1: [ll(520, 40), ll(700, 40), ll(900, 1)] };
    const r = new RoadRouter([main], [], [bay]).routePattern(stops, obs)!;
    expect(r.stats.chord).toBe(0);
    expect(toXY(r.pts[r.stopIdx[1]!]!)[1]).toBeCloseTo(40, 0);
  });
  it('reads psv when there is no bus tag, and a bus tag over psv', () => {
    const way = (id: number, t: Record<string, string>) =>
      road(
        id,
        [
          [0, 0],
          [100, 0],
        ],
        { highway: 'service', service: 'parking_aisle', ...t },
      );
    expect(new RoadRouter([], [], [way(1, { psv: 'designated' })]).edgeCount).toBe(2);
    expect(new RoadRouter([], [], [way(2, { bus: 'no', psv: 'yes' })]).edgeCount).toBe(0);
  });
  it('simplifies a straight road to a handful of vertices', () => {
    const many = road(
      1,
      Array.from({ length: 101 }, (_, i) => [i * 10, 0] as [number, number]),
    );
    const r = new RoadRouter([many]).routePattern([stop('a', 50, 3, 'E'), stop('b', 950, 3, 'E')])!;
    expect(r.pts.length).toBeLessThanOrEqual(4);
    expect(RSHAPE.simplifyM).toBeGreaterThan(0);
  });
});

describe('RoadRouter long-gap mode', () => {
  const sec = (id: number, pts: [number, number][]) => road(id, pts);
  /** Stubs at both ends (so a stop snaps to a road shared by every alternative), the alternatives between x=200 and x=3800 (times k). */
  const layout = (k: number, alt: RawRoad[]) => [
    sec(1, [
      [0, 0],
      [200 * k, 0],
    ]),
    sec(2, [
      [3800 * k, 0],
      [4000 * k, 0],
    ]),
    ...alt,
  ];
  const direct = (k: number) =>
    sec(3, [
      [200 * k, 0],
      [3800 * k, 0],
    ]);
  const viaMotorway = (k: number, tags: Record<string, string> = { highway: 'motorway' }, rev = false) => {
    const p: [number, number][] = [
      [200 * k, 0],
      [2000 * k, 800 * k],
      [3800 * k, 0],
    ];
    return road(4, rev ? p.reverse() : p, tags);
  };
  const run = (k: number, alt: RawRoad[]) =>
    new RoadRouter(layout(k, alt)).routePattern([stop('a', 50 * k, 3, 'E'), stop('b', 3950 * k, 3, 'E')])!;
  const maxY = (r: { pts: [number, number][] }) => Math.max(...r.pts.map(p => Math.abs(toXY(p)[1])));

  it('takes a motorway about 10% longer than a secondary road on a long pair', () => {
    const r = run(1, [direct(1), viaMotorway(1)]);
    expect(maxY(r)).toBeGreaterThan(700);
  });
  it('keeps the shorter secondary road on a short pair', () => {
    const r = run(0.5, [direct(0.5), viaMotorway(0.5)]);
    expect(maxY(r)).toBeLessThan(10);
  });
  it('uses a tunnel on a long pair but never on a short one', () => {
    const tunnel = (k: number) =>
      road(
        5,
        [
          [200 * k, 0],
          [3800 * k, 0],
        ],
        { highway: 'trunk', tunnel: 'yes' },
      );
    const detour = (k: number) =>
      sec(6, [
        [200 * k, 0],
        [2000 * k, 1500 * k],
        [3800 * k, 0],
      ]);
    expect(maxY(run(1, [tunnel(1), detour(1)]))).toBeLessThan(10);
    const s = run(0.5, [tunnel(0.5), detour(0.5)]);
    expect(maxY(s)).toBeGreaterThan(700);
    expect(s.stats.chord).toBe(0);
  });
  it('follows a tunnel from a pass-by point inside it, on a short pair too, but not from a stop there', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [2000, 0],
          [2000, 600],
        ],
        { highway: 'trunk', tunnel: 'yes' },
      ),
      road(2, [
        [2000, 600],
        [2000, 1500],
      ]),
    ];
    const run = (passBy: boolean) =>
      new RoadRouter(roads).routePattern([{ ...stop('a', 500, 3, 'E'), passBy }, stop('b', 1997, 1200, 'N')])!;
    expect(run(false).stats).toMatchObject({ routed: 0, chord: 1 });
    expect(run(true).stats).toMatchObject({ routed: 1, chord: 0 });
    expect(run(true).pts.some(p => Math.hypot(toXY(p)[0] - 2000, toXY(p)[1]) < 2)).toBe(true); // round the tunnel's corner
    // with a surface road in reach the point stays on it
    const above = road(3, [
      [0, 10],
      [1990, 10],
      [2000, 600],
    ]);
    const r = new RoadRouter([...roads, above]).routePattern([{ ...stop('a', 500, 3, 'E'), passBy: true }, stop('b', 1997, 1200, 'N')])!;
    expect(r.pts.some(p => Math.hypot(toXY(p)[0] - 1990, toXY(p)[1] - 10) < 2)).toBe(true);
  });
  it('never snaps a stop onto a tunnel, even when it is nearer than the surface road', () => {
    const roads = [
      road(
        1,
        [
          [0, 0],
          [4000, 0],
        ],
        { highway: 'trunk', tunnel: 'yes' },
      ),
      road(2, [
        [0, 15],
        [4000, 15],
      ]),
    ];
    const r = new RoadRouter(roads).routePattern([stop('a', 500, 3, 'E'), stop('b', 3500, 3, 'E')])!;
    expect(r.stats.routed).toBe(1);
    expect(r.pts.slice(1, -1).every(p => Math.abs(toXY(p)[1] - 15) < 2)).toBe(true); // first/last vertex are the stops themselves
  });
  it('ignores a discount that only shaves a token stretch of trunk road', () => {
    // 300 m of trunk on a bump makes the bumpy path cheaper than the direct one (3,564 vs 3,600) but 8% of it is not following an expressway
    const bump = road(
      4,
      [
        [200, 0],
        [1750, 300],
      ],
      { highway: 'secondary' },
    );
    const top = road(
      5,
      [
        [1750, 300],
        [2050, 300],
      ],
      { highway: 'trunk' },
    );
    const down = road(
      6,
      [
        [2050, 300],
        [3800, 0],
      ],
      { highway: 'secondary' },
    );
    const r = run(1, [direct(1), bump, top, down]);
    expect(maxY(r)).toBeLessThan(10);
  });
  it('stays legal: a one-way motorway against the direction of travel is not used', () => {
    const r = run(1, [direct(1), viaMotorway(1, { highway: 'motorway', oneway: 'yes' }, true)]);
    expect(maxY(r)).toBeLessThan(10);
    expect(r.stats.contra).toBe(0);
  });
  it('still keeps the chord when even the discounted path is a huge detour', () => {
    const far = road(
      4,
      [
        [200, 0],
        [2000, 9000],
        [3800, 0],
      ],
      { highway: 'motorway' },
    );
    const r = run(1, [far]);
    expect(r.stats.chord).toBe(1);
    expect(r.pts).toHaveLength(2);
  });
});

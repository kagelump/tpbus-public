import { describe, it, expect } from 'vitest';
import {
  buildRouteLanesTwoPass,
  FALLBACK_HIGHWAYS,
  isMarkedCrossing,
  buildCrossings,
  inferBrtMedians,
  buildLanes,
  buildRouteLanes,
  splitAtStop,
  type RawRoad,
} from '../src/core/street';
const M = 1 / 111195,
  lon = (x: number) => 121.55 + (x * M) / Math.cos((25.04 * Math.PI) / 180),
  lat = (y: number) => 25.04 + y * M; // metres -> degrees around the projection origin
const ll = (x: number, y: number): [number, number] => [lon(x), lat(y)];
const loc = (id: string, x: number, y: number, bearing = 'N') => ({ id, lon: lon(x), lat: lat(y), bearing });
describe('isMarkedCrossing', () => {
  it('accepts zebra markings and common Taiwan tagging', () => {
    for (const t of <Record<string, string>[]>[
      { 'crossing:markings': 'zebra' },
      { crossing: 'zebra' },
      { crossing: 'marked' },
      { crossing: 'traffic_signals', crossing_ref: 'zebra' },
      { 'crossing:markings': 'ladder:skewed' },
    ])
      expect(isMarkedCrossing(t)).toBe(true);
  });
  it('rejects unmarked, bare yes, no, and underground', () => {
    for (const t of <Record<string, string>[]>[
      { crossing: 'unmarked' },
      { crossing: 'yes' },
      { crossing: 'no', crossing_ref: 'zebra' },
      { 'crossing:markings': 'no' },
      { crossing: 'zebra', layer: '-1' },
      { crossing: 'zebra', tunnel: 'yes' },
    ])
      expect(isMarkedCrossing(t)).toBe(false);
  });
});
describe('buildCrossings', () => {
  const road: RawRoad = { id: 1, tags: { highway: 'primary', lanes: '4' }, geometry: [ll(-100, 0), ll(100, 0)] }; // east-west road
  const locs = [loc('a', 0, 10)];
  it('keeps zebra ways and derives a perpendicular segment from a zebra node', () => {
    const r = buildCrossings(
      [
        { id: 'w1', tags: { 'crossing:markings': 'zebra' }, geometry: [ll(30, -8), ll(30, 8)] },
        { id: 'n1', tags: { crossing: 'zebra' }, geometry: [ll(-20, 0)] },
      ],
      [road],
      locs,
    );
    expect(r.stats).toMatchObject({ ways: 1, nodes: 1 });
    const n = r.features.find(f => f.id === 'n1')!;
    expect(n.src).toBe('node');
    const [a, b] = n.coords;
    expect(Math.abs(a![0] - b![0])).toBeLessThan(1e-6); // perpendicular to an east-west road: constant longitude
    expect(Math.abs(a![1] - b![1]) / M).toBeCloseTo(4 * 3.25 + 2, 0);
  });
  it('drops a node that sits on an already-drawn crossing way, and anything far from stops', () => {
    const r = buildCrossings(
      [
        { id: 'w1', tags: { crossing: 'zebra' }, geometry: [ll(30, -8), ll(30, 8)] },
        { id: 'n1', tags: { crossing: 'zebra' }, geometry: [ll(30, 0)] },
        { id: 'far', tags: { crossing: 'zebra' }, geometry: [ll(-300, 0)] },
      ],
      [road],
      locs,
    );
    expect(r.features.map(f => f.id)).toEqual(['w1']);
  });
});
describe('inferBrtMedians', () => {
  const busway: RawRoad = { id: 10, tags: { highway: 'busway', oneway: 'yes' }, geometry: [ll(-100, 0), ll(100, 0)] };
  const north: RawRoad = { id: 11, tags: { highway: 'secondary', oneway: 'yes' }, geometry: [ll(-100, 12), ll(100, 12)] },
    south: RawRoad = { id: 12, tags: { highway: 'secondary', oneway: 'yes' }, geometry: [ll(-100, -12), ll(100, -12)] };
  it('puts a median platform where the stop is on a busway between two carriageways', () => {
    const r = inferBrtMedians([busway, north, south], [loc('s1', 0, 2, 'E')], new Set());
    expect(r.features).toHaveLength(1);
    expect(r.features[0]).toMatchObject({ kind: 'brt', closed: true, locs: ['s1'] });
    const ring = r.features[0]!.coords;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });
  it('not when only one side has a carriageway (a kerbside busway)', () => {
    expect(inferBrtMedians([busway, north], [loc('s1', 0, 2)], new Set()).features).toHaveLength(0);
  });
  it('skips locations that already have a mapped platform, and merges two directions into one island', () => {
    expect(inferBrtMedians([busway, north, south], [loc('s1', 0, 2)], new Set(['s1'])).features).toHaveLength(0);
    const r = inferBrtMedians([busway, north, south], [loc('s1', -4, 2), loc('s2', 6, -2)], new Set());
    expect(r.features).toHaveLength(1);
    expect(r.features[0]!.locs.sort()).toEqual(['s1', 's2']);
  });
  it('a two-way >=4-lane bus-lane road: only when the stop is on its centreline', () => {
    const two: RawRoad = {
      id: 20,
      tags: { highway: 'primary', lanes: '6', 'bus:lanes': 'designated||||' },
      geometry: [ll(-100, 0), ll(100, 0)],
    };
    expect(inferBrtMedians([two], [loc('mid', 0, 2)], new Set()).features).toHaveLength(1);
    expect(inferBrtMedians([two], [loc('kerb', 0, 9)], new Set()).features).toHaveLength(0);
  });
});
describe('buildLanes', () => {
  const east: RawRoad = { id: 1, tags: { highway: 'secondary', oneway: 'yes' }, geometry: [ll(-100, 0), ll(100, 0)] };
  it('follows the carriageway (centred on a one-way road) along the stop bearing; 60 m behind to the end of the way', () => {
    const r = buildLanes([east], [loc('e', 0, 5, 'E')]);
    expect(r.features).toHaveLength(1);
    const c = r.features[0]!.coords,
      a = c[0]!,
      z = c[c.length - 1]!;
    expect(z[0]).toBeGreaterThan(a[0]); // oriented along travel (east)
    expect((lat(0) - a[1]) / M).toBeCloseTo(0, 0); // one-way: carriageway centreline
    expect(((z[0] - a[0]) / M) * Math.cos((25.04 * Math.PI) / 180)).toBeCloseTo(160, 0);
  });
  it('ignores a one-way road whose direction opposes the stop, and stops with no bearing or road', () => {
    expect(buildLanes([east], [loc('w', 0, 5, 'W')]).features).toHaveLength(0);
    expect(buildLanes([east], [loc('x', 0, 5, '')]).features).toHaveLength(0);
    expect(buildLanes([east], [loc('far', 0, 60, 'E')]).features).toHaveLength(0);
  });
  it('cuts at the next tertiary-or-larger junction at least 40 m ahead, but not at residential side streets', () => {
    const cross: RawRoad = { id: 3, tags: { highway: 'secondary' }, geometry: [ll(70, -50), ll(70, 0), ll(70, 50)] },
      side: RawRoad = { id: 4, tags: { highway: 'residential' }, geometry: [ll(30, -50), ll(30, 0), ll(30, 50)] };
    const long: RawRoad = { ...east, geometry: [ll(-100, 0), ll(30, 0), ll(70, 0), ll(500, 0)] };
    const c = buildLanes([long, cross, side], [loc('e', 0, 5, 'E')]).features[0]!.coords;
    expect(((c[c.length - 1]![0] - c[0]![0]) / M) * Math.cos((25.04 * Math.PI) / 180)).toBeCloseTo(130, 0); // -60 .. +70
    const far = buildLanes([long], [loc('e', 0, 5, 'E')]).features[0]!.coords;
    expect(((far[far.length - 1]![0] - far[0]![0]) / M) * Math.cos((25.04 * Math.PI) / 180)).toBeCloseTo(510, 0);
  });
  it('picks the carriageway whose kerb the stop is at, not merely the nearest line', () => {
    const inner: RawRoad = { id: 5, tags: { highway: 'secondary', oneway: 'yes', lanes: '2' }, geometry: [ll(-100, 3), ll(100, 3)] },
      outer: RawRoad = { id: 6, tags: { highway: 'secondary', oneway: 'yes', lanes: '4' }, geometry: [ll(-100, -3), ll(100, -3)] };
    // stop at y=-9: inner (y=3) is 12 m left-to-right... right offset 12 vs half 3.25; outer (y=-3) right offset 6 vs half 6.5 -> outer wins although both are eastbound
    const c = buildLanes([inner, outer], [loc('k', 0, -9, 'E')]).features[0]!.coords;
    expect(Math.abs((c[0]![1] - lat(-3)) / M)).toBeLessThan(0.5);
  });
  it('a busway is swapped for the closest visible carriageway within 15 m, else kept', () => {
    const bw: RawRoad = { id: 7, tags: { highway: 'busway', oneway: 'yes' }, geometry: [ll(-100, 2), ll(100, 2)] };
    const opp: RawRoad = { id: 8, tags: { highway: 'secondary', oneway: 'yes', lanes: '3' }, geometry: [ll(100, 9), ll(-100, 9)] }; // westbound, drawn dark, 13 m left of the stop
    const same: RawRoad = { id: 9, tags: { highway: 'secondary', oneway: 'yes', lanes: '3' }, geometry: [ll(-100, -9), ll(100, -9)] }; // eastbound, 5 m right of the stop
    const y = (r: RawRoad[]) => {
      const f = buildLanes(r, [loc('b', 0, -4, 'E')]).features[0]!;
      return { lat: (f.coords[0]![1] - lat(0)) / M, o: f.coords[0]![0] < f.coords[f.coords.length - 1]![0] };
    };
    expect(y([bw]).lat).toBeCloseTo(2, 0); // nothing visible nearby: the busway
    expect(y([bw, same]).lat).toBeCloseTo(-9, 0); // same-direction carriageway 5 m away wins
    expect(y([bw, opp, same]).lat).toBeCloseTo(-9, 0); // same direction preferred over the closer opposite one
    const o = y([bw, opp]);
    expect(o.lat).toBeCloseTo(9, 0);
    expect(o.o).toBe(true); // only an opposite carriageway: use it, still oriented along the stop's travel
    const far: RawRoad = { ...same, id: 10, geometry: [ll(-100, -30), ll(100, -30)] };
    expect(y([bw, far]).lat).toBeCloseTo(2, 0); // 26 m away: not visible-adjacent, keep busway
  });
  it('two-way road: westbound stop gets the north side', () => {
    const two: RawRoad = { id: 2, tags: { highway: 'primary' }, geometry: [ll(-100, 0), ll(100, 0)] };
    const a = buildLanes([two], [loc('w', 0, 9, 'W')]).features[0]!.coords[0]!;
    expect((a[1] - lat(0)) / M).toBeCloseTo(6.5, 0);
  });
});

describe('buildRouteLanes', () => {
  const east: RawRoad = {
    id: 1,
    tags: { highway: 'secondary', oneway: 'yes', lanes: '2' },
    geometry: [ll(-300, 0), ll(0, 0), ll(150, 0), ll(300, 0)],
  };
  const north: RawRoad = {
    id: 2,
    tags: { highway: 'tertiary', oneway: 'yes', lanes: '2' },
    geometry: [ll(150, 0), ll(150, 100), ll(150, 300)],
  }; // joins the road at x=150, heading north
  const xm = (c: [number, number]) => ((c[0] - lon(0)) / M) * Math.cos((25.04 * Math.PI) / 180),
    ym = (c: [number, number]) => (c[1] - lat(0)) / M;
  it('out follows the road to the next stop; in comes back along the road toward the previous stop; both start at the stop', () => {
    const nb = new Map([['s', { nexts: [ll(250, 0)] as [number, number][], prevs: [ll(-200, 0)] as [number, number][] }]]);
    const r = buildRouteLanes([east], [loc('s', 0, -6)], nb);
    const o = r.features.find(f => f.k === 'out')!,
      i = r.features.find(f => f.k === 'in')!;
    expect(Math.abs(xm(o.coords[0]!))).toBeLessThan(3);
    expect(xm(o.coords[o.coords.length - 1]!)).toBeGreaterThan(200);
    expect(xm(o.coords[o.coords.length - 1]!)).toBeLessThan(300); // stops once it reaches the next stop
    expect(Math.abs(xm(i.coords[0]!))).toBeLessThan(3);
    expect(xm(i.coords[i.coords.length - 1]!)).toBeLessThan(-150);
  });
  it('turns with the route: the next stop is up the side road, so the out branch leaves the main road there', () => {
    const nb = new Map([['s', { nexts: [ll(150, 250)] as [number, number][], prevs: [] as [number, number][] }]]);
    const o = buildRouteLanes([east, north], [loc('s', 0, -6)], nb).features.find(f => f.k === 'out')!,
      end = o.coords[o.coords.length - 1]!;
    expect(ym(end)).toBeGreaterThan(150);
    expect(Math.abs(xm(end) - 150)).toBeLessThan(12);
  });
  it('several routes with different next stops give several out branches (deduped when they share a road)', () => {
    const nb = new Map([['s', { nexts: [ll(250, 0), ll(150, 250)] as [number, number][], prevs: [] as [number, number][] }]]);
    expect(buildRouteLanes([east, north], [loc('s', 0, -6)], nb).features.filter(f => f.k === 'out').length).toBe(2);
  });
  it('buses running against a one-way road (unmapped contraflow bus lane): no bogus branch the wrong way; out and in follow the route', () => {
    const nb = new Map([['s', { nexts: [ll(-250, 0)] as [number, number][], prevs: [ll(250, 0)] as [number, number][] }]]); // buses go west on an eastbound one-way road
    const r = buildRouteLanes([east], [loc('s', 0, 6, 'W')], nb),
      o = r.features.filter(f => f.k === 'out'),
      i = r.features.filter(f => f.k === 'in');
    expect(o).toHaveLength(1);
    expect(i).toHaveLength(1);
    expect(r.stats.contraflowBranches).toBe(2);
    expect(xm(o[0]!.coords[o[0]!.coords.length - 1]!)).toBeLessThan(-150);
    expect(xm(i[0]!.coords[i[0]!.coords.length - 1]!)).toBeGreaterThan(150);
  });
  it('a one-way loop whose previous stop lies ahead (Songshan Airport): the in branch comes round the loop, not up the exit road against traffic', () => {
    // Anticlockwise one-way loop: up the east side (x=150), west along the top (y=0, the stop), down the west side (x=-50) and away south.
    // The previous stop is south-west, i.e. ahead of the westbound bus, so no legal start edge points back toward it: the old fallback took the
    // contraflow graph and walked the 'in' branch west and down the exit road, overlapping the 'out' branch in the other direction (chevrons X).
    const t = { highway: 'secondary', oneway: 'yes', lanes: '2' };
    const up: RawRoad = { id: 30, tags: t, geometry: [ll(150, -300), ll(150, -100), ll(150, 0)] };
    const top: RawRoad = { id: 31, tags: t, geometry: [ll(150, 0), ll(0, 0), ll(-50, 0)] };
    const down: RawRoad = { id: 32, tags: t, geometry: [ll(-50, 0), ll(-50, -100), ll(-50, -300)] };
    const nb = new Map([['s', { nexts: [ll(-50, -250)] as [number, number][], prevs: [ll(-60, -320)] as [number, number][] }]]);
    const r = buildRouteLanes([up, top, down], [loc('s', 0, 6, 'W')], nb),
      i = r.features.filter(f => f.k === 'in'),
      o = r.features.filter(f => f.k === 'out');
    expect(r.stats.contraflowBranches).toBe(0);
    expect(o).toHaveLength(1);
    expect(i).toHaveLength(1);
    expect(Math.max(...i[0]!.coords.map(xm))).toBeGreaterThan(140); // walks back east to the loop's entry side
    expect(Math.min(...i[0]!.coords.map(xm))).toBeGreaterThan(-10); // never onto the west (exit) road
  });
  it('a legal road is still preferred over contraflow', () => {
    const nb = new Map([['s', { nexts: [ll(250, 0)] as [number, number][], prevs: [ll(-200, 0)] as [number, number][] }]]);
    expect(buildRouteLanes([east], [loc('s', 0, -6)], nb).stats.contraflowBranches).toBe(0);
  });
  it('a stub that only ENDS near the stop is not its kerb: median stop between a side road and the main road (Dunhua N Rd @ Minsheng)', () => {
    // two-way main carriageway on x=0, one-way southbound side road on x=-30, a short residential street leaving the side road's junction node diagonally SW.
    // The stop sits in the tree median 19 m right of the main road's centreline; the stub's infinite line passes ~5 m from it, but the stub itself ends 22 m away.
    const main: RawRoad = { id: 10, tags: { highway: 'secondary', lanes: '4' }, geometry: [ll(0, 300), ll(0, 0), ll(0, -300)] };
    const side: RawRoad = {
      id: 11,
      tags: { highway: 'secondary', oneway: 'yes', lanes: '3' },
      geometry: [ll(-30, 300), ll(-30, 0), ll(-30, -300)],
    };
    const stub: RawRoad = {
      id: 12,
      tags: { highway: 'residential', oneway: 'yes', lanes: '1' },
      geometry: [ll(-30, 0), ll(-45, -15), ll(-90, -60)],
    };
    const nb = new Map([['s', { nexts: [ll(-17, -300)] as [number, number][], prevs: [ll(-17, 300)] as [number, number][] }]]);
    const f = buildRouteLanes([main, side, stub], [loc('s', -19, 18, 'S')], nb).features;
    expect(f.length).toBeGreaterThan(0);
    for (const x of f) expect(x.way).toBe(10);
  });
  it('a median island stop does not start on the crossing road next to it (Minquan E Rd @ Songjiang Rd, tpe:L1240)', () => {
    // Dual carriageways, all one-way: Minquan westbound at y=+5.5 and eastbound at y=-12, Songjiang northbound at x=-16 and southbound at x=-31.
    // The westbound stop (bearing W) is on the island between the Minquan carriageways, i.e. LEFT of its own carriageway (kerb-side penalty), while the
    // northbound Songjiang edge between the two Minquan nodes runs alongside it 16 m away on its right: it looked like a better kerb, so lanes began
    // there, went north through the junction, and the 'in' branch came up Songjiang from the south.
    const t = (n: string) => ({ highway: 'primary', oneway: 'yes', lanes: '3', name: n });
    const wb: RawRoad = { id: 20, tags: t('民權東路'), geometry: [ll(400, 5.5), ll(0, 5.5), ll(-16, 5.5), ll(-31, 5.5), ll(-400, 5.5)] };
    const eb: RawRoad = { id: 21, tags: t('民權東路'), geometry: [ll(-400, -12), ll(-31, -12), ll(-16, -12), ll(400, -12)] };
    const nbd: RawRoad = { id: 22, tags: t('松江路'), geometry: [ll(-16, -300), ll(-16, -12), ll(-16, 5.5), ll(-16, 300)] };
    const sbd: RawRoad = { id: 23, tags: t('松江路'), geometry: [ll(-31, 300), ll(-31, 5.5), ll(-31, -12), ll(-31, -300)] };
    const nb = new Map([['s', { nexts: [ll(-350, 6), ll(-31, -210)] as [number, number][], prevs: [ll(400, 0)] as [number, number][] }]]);
    const f = buildRouteLanes([wb, eb, nbd, sbd], [loc('s', 0, 0, 'W')], nb).features;
    expect(f.filter(x => x.k === 'out')).toHaveLength(2);
    expect(f.filter(x => x.k === 'in')).toHaveLength(1);
    for (const x of f) {
      expect(x.way).toBe(20);
      expect(Math.abs(xm(x.coords[0]!))).toBeLessThan(3);
    } // every branch starts at the stop, on its own carriageway
    const south = f.find(x => x.k === 'out' && ym(x.coords[x.coords.length - 1]!) < -100)!;
    expect(Math.abs(xm(south.coords[south.coords.length - 1]!) + 31)).toBeLessThan(3); // left turn onto southbound Songjiang
  });
  it('splitAtStop turns a compass lane into in/out halves that start at the stop', () => {
    const f = { lid: 'x', coords: [ll(-60, 0), ll(-20, 0), ll(20, 0), ll(60, 0)] as [number, number][] },
      h = splitAtStop(f, ll(0, 0));
    expect(h.map(x => x.k).sort()).toEqual(['in', 'out']);
    expect(xm(h.find(x => x.k === 'out')!.coords[0]!)).toBeGreaterThan(-0.5);
    expect(xm(h.find(x => x.k === 'in')!.coords[0]!)).toBeLessThan(1);
  });
  it('service roads are ignored unless the caller opts in (bus turnaround mapped as highway=service, MRT Yuanshan)', () => {
    const svc: RawRoad = { id: 20, tags: { highway: 'service', oneway: 'yes', bus: 'designated' }, geometry: [ll(-300, 0), ll(300, 0)] };
    const nb = new Map([['s', { nexts: [ll(250, 0)] as [number, number][], prevs: [ll(-200, 0)] as [number, number][] }]]);
    expect(buildRouteLanes([svc], [loc('s', 0, -4, 'E')], nb).features.length).toBe(0);
    const f = buildRouteLanes([svc], [loc('s', 0, -4, 'E')], nb, undefined, undefined, FALLBACK_HIGHWAYS).features;
    expect(f.some(x => x.k === 'out')).toBe(true);
    expect(f.every(x => x.way === 20)).toBe(true);
  });
  it('a branch starts at the stop even when the best edge begins well ahead of it (turnaround loop, MRT Yuanshan)', () => {
    // one-way service road: a stem north along x=0 (the stop is at y=0 on it), then a loop whose first node is 18 m ahead and that comes back south on x=-30.
    // The next stop lies south-west, so the stem (heading away from it) is rejected and the loop's first edge wins the start-edge contest: the branch must
    // still begin at the stop, not 18 m up the road at the loop.
    const stem: RawRoad = { id: 30, tags: { highway: 'service', oneway: 'yes' }, geometry: [ll(0, -100), ll(0, 18)] };
    const loop: RawRoad = {
      id: 31,
      tags: { highway: 'service', oneway: 'yes' },
      geometry: [ll(0, 18), ll(-15, 28), ll(-30, 10), ll(-30, -100)],
    };
    const nb = new Map([['s', { nexts: [ll(-30, -60)] as [number, number][], prevs: [] as [number, number][] }]]);
    const o = buildRouteLanes([stem, loop], [loc('s', 3, 0, 'N')], nb, undefined, undefined, FALLBACK_HIGHWAYS).features.find(
      f => f.k === 'out',
    )!;
    const ym = (c: [number, number]) => (c[1] - lat(0)) * 111195;
    expect(Math.abs(ym(o.coords[0]!))).toBeLessThan(5);
  });
  it('two-pass: a legacy raw file without serviceRoads still builds (no second pass), and with them the unplaced stop gets a width', () => {
    const svc: RawRoad = { id: 20, tags: { highway: 'service', oneway: 'yes', lanes: '2' }, geometry: [ll(-300, 0), ll(300, 0)] };
    const nb = new Map([['s', { nexts: [ll(250, 0)] as [number, number][], prevs: [ll(-200, 0)] as [number, number][] }]]);
    const legacy = buildRouteLanesTwoPass([], undefined, [loc('s', 0, -4, 'E')], nb);
    expect(legacy.features.length).toBe(0);
    expect(legacy.stats.secondPassPlaced).toBe(0);
    const r = buildRouteLanesTwoPass([], [svc], [loc('s', 0, -4, 'E')], nb);
    expect(r.stats.secondPassPlaced).toBe(1);
    expect(r.stats.noRoad).toBe(0);
    for (const f of r.features) expect(f.w).toBe(7.5); // 2 lanes x 3.25 + 1
  });
  it('two-pass: the width is averaged over the roads the branch runs on, not just the first one', () => {
    // 40 m of narrow service road, then a 4-lane secondary road: the drawn width must be well above the service road's own 7.5 m
    const svc: RawRoad = { id: 21, tags: { highway: 'service', oneway: 'yes', lanes: '2' }, geometry: [ll(-300, 0), ll(40, 0)] };
    const main: RawRoad = { id: 22, tags: { highway: 'secondary', oneway: 'yes', lanes: '4' }, geometry: [ll(40, 0), ll(400, 0)] };
    const nb = new Map([['s', { nexts: [ll(350, 0)] as [number, number][], prevs: [] as [number, number][] }]]);
    const f = buildRouteLanesTwoPass([main], [svc], [loc('s', 0, -4, 'E')], nb).features.find(x => x.k === 'out')!;
    expect(f.w).toBeGreaterThan(10);
  });
});

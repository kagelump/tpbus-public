import { describe, expect, it } from 'vitest';
import { carriagewayChains, laneConstraints, lanesFor, staleLaneKeys } from '../scripts/route-lane-tags.mjs';

describe('lane layouts from OSM tags', () => {
  it('gives lane centres left of travel for one-way and two-way roads, with the designated bus lane', () => {
    expect(lanesFor({ highway: 'secondary', oneway: 'yes', lanes: '4', 'bus:lanes': 'designated|||' }, true)).toEqual({
      c: [4.875, 1.625, -1.625, -4.875],
      d: 0,
    });
    expect(lanesFor({ highway: 'secondary', oneway: 'yes', lanes: '4' }, false)).toBeNull(); // against a one-way
    expect(lanesFor({ highway: 'secondary', oneway: 'yes' }, true)).toBeNull(); // lane count unknown
    // two-way, 4 lanes, untagged split: two lanes each way, both right of the centreline
    expect(lanesFor({ highway: 'secondary', lanes: '4', 'bus:lanes:forward': '|designated' }, true)).toEqual({ c: [-1.625, -4.875], d: 1 });
    expect(lanesFor({ highway: 'secondary', lanes: '4', 'bus:lanes:forward': '|designated' }, false)).toEqual({
      c: [-1.625, -4.875],
      d: -1,
    });
    // asymmetric split
    expect(lanesFor({ highway: 'primary', lanes: '3', 'lanes:forward': '2', 'lanes:backward': '1' }, true)).toEqual({
      c: [0, -3.25],
      d: -1,
    });
    // bus:lanes disagreeing with lanes: an edge bus lane is still the edge lane; a middle one is ambiguous
    expect(lanesFor({ highway: 'secondary', oneway: 'yes', lanes: '2', 'bus:lanes': 'designated||' }, true)).toEqual({
      c: [1.625, -1.625],
      d: 0,
    });
    expect(lanesFor({ highway: 'secondary', oneway: 'yes', lanes: '2', 'bus:lanes': '||designated' }, true)).toEqual({
      c: [1.625, -1.625],
      d: 1,
    });
    expect(lanesFor({ highway: 'secondary', oneway: 'yes', lanes: '2', 'bus:lanes': '|designated|' }, true)).toEqual({
      c: [1.625, -1.625],
      d: -1,
    });
    // no lane count on a two-way road: one lane each way
    expect(lanesFor({ highway: 'residential' }, true)).toEqual({ c: [-1.625], d: -1 });
    expect(lanesFor({ highway: 'busway', oneway: 'yes', lanes: '1' }, true)).toBe('busway');
    // 信義路: one-way for traffic, with a contraflow bus lane
    const xinyi = { highway: 'secondary', oneway: 'yes', 'oneway:bus': 'no', lanes: '4', 'lanes:forward': '3', 'lanes:backward': '1' };
    expect(lanesFor({ ...xinyi, 'bus:lanes:backward': 'designated' }, false)).toEqual({ c: [-4.875], d: 0 }); // the north edge: the westbound bus's right
    expect(lanesFor(xinyi, true)).toEqual({ c: [1.625, -1.625, -4.875], d: -1 });
  });

  it('matches route vertices to one direction of one way, keeps a separate busway, and leaves other roads alone', () => {
    const a: [number, number] = [121.54, 25.06],
      b: [number, number] = [121.541, 25.06],
      c: [number, number] = [121.542, 25.06];
    const match = laneConstraints([
      { id: 7, geometry: [a, b], tags: { highway: 'secondary', oneway: 'yes', lanes: '4', 'bus:lanes': 'designated|||' } },
      { id: 8, geometry: [b, c], tags: { highway: 'busway', oneway: 'yes', lanes: '1' } },
      { id: 9, geometry: [c, [121.543, 25.06]], tags: { highway: 'tertiary', lanes: '2' } },
    ]);
    expect(match([a, b, c])).toEqual({ l: [[0, 1, 7, 0, 4.875, 1.625, -1.625, -4.875]], b: [[1, 2]] });
    expect(match([[121.543, 25.06], c])).toEqual({ b: [], l: [[0, 1, -9, -1, -1.625]] }); // against the way: negative id
    expect(match([c, b, a])).toEqual({ b: [], l: [] }); // against the one-ways
    expect(match([a, b, c].map(([x, y]) => [x, y + 0.0001]))).toEqual({ b: [], l: [] }); // 11 m off: another road
  });

  it('keeps a routed segment that spans several ways, by the way covering most of it', () => {
    const tags = { highway: 'secondary', oneway: 'yes', lanes: '2' };
    const match = laneConstraints([
      {
        id: 1,
        geometry: [
          [121.54, 25.06],
          [121.5403, 25.06],
        ],
        tags,
      },
      {
        id: 2,
        geometry: [
          [121.5403, 25.06],
          [121.542, 25.06],
        ],
        tags,
      },
    ]);
    // simplification dropped the shared node: one segment; both unnamed ways are separate chains, way 2 covers most of it
    expect(
      match([
        [121.54, 25.06],
        [121.542, 25.06],
      ]),
    ).toEqual({ b: [], l: [[0, 1, 2, -1, 1.625, -1.625]] });
  });

  it('chains consecutive pieces of one named road, but not across a change of lanes or at a fork', () => {
    const p = (x: number): [number, number] => [121.54 + x * 0.001, 25.06];
    const road = { highway: 'secondary', oneway: 'yes', lanes: '3', name: '和平東路' };
    const chains = carriagewayChains([
      { id: 5, geometry: [p(0), p(1)], tags: road },
      { id: 3, geometry: [p(1), p(2)], tags: road },
      { id: 9, geometry: [p(2), p(3)], tags: { ...road, lanes: '4' } },
      { id: 4, geometry: [p(3), p(4)], tags: { ...road, lanes: '4' } },
      { id: 6, geometry: [p(3), [121.543, 25.061]], tags: { ...road, lanes: '4' } }, // fork at p(3)
    ]);
    expect([...chains]).toEqual([
      [5, 3],
      [3, 3],
      [9, 9],
      [4, 4],
      [6, 6],
    ]);
  });

  it('marks a learned shape stale when its lane layout changed, even if the road did not', () => {
    const lanes = { a: { h: 1, b: [], l: [[0, 1, 7, 0, 4.875]] }, b: { h: 2, b: [], l: [] } };
    const overlay = { patterns: { a: {}, b: {}, c: {} } };
    expect(staleLaneKeys(lanes, { ...lanes, a: { h: 1, b: [[0, 1]], l: [[0, 1, 7, 0, 4.875]] } }, overlay)).toEqual(['a']);
    expect(staleLaneKeys(lanes, lanes, overlay)).toEqual([]); // c has no lanes either side: nothing to compare
  });
});

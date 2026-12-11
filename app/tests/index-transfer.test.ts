// An index sent to the page in parts (data/index-transfer.ts) arrives whole: the same data, its places on its own location objects, its
// sequences on its stops' own visit objects, through a real structured clone per message as a worker's postMessage would do.
import { describe, expect, it } from 'vitest';
import { IndexAssembler, isIndexPart, splitIndex } from '../src/data/index-transfer';
import { groupPlaces } from '../src/core/group';
import { shareVisits } from '../src/core/shared-visits';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const loc = (id: string, name: string, lat: number): StopLocation =>
  ({ id, name, lat, lon: 121.5, address: `${name} addr` }) as StopLocation;
const visit = (routeId: string, direction: 0 | 1, seq: number, locationId: string, extra: Partial<RouteVisit> = {}): RouteVisit => ({
  routeId,
  stopId: `${locationId}-s`,
  direction,
  seq,
  locationId,
  name: locationId,
  ...extra,
});

/** A small index built the parsers' way: each visit is one object in both of its lists. */
function sample(stops = 30): StaticIndex {
  const locations: Record<string, StopLocation> = {},
    visitsByLocation: Record<string, RouteVisit[]> = {},
    sequences: Record<string, RouteVisit[]> = {};
  for (let i = 0; i < stops; i++) locations[`tpe:L${i}`] = loc(`tpe:L${i}`, `Stop ${i % 7}`, 25 + i * 0.01);
  for (const [r, d] of [
    ['tpe:R1', 0],
    ['tpe:R1', 1],
    ['tpe:R2', 0],
  ] as const) {
    const seq: RouteVisit[] = [];
    for (let i = 0; i < stops; i += r === 'tpe:R2' ? 2 : 1) {
      const v = visit(r, d, seq.length, `tpe:L${i}`);
      seq.push(v);
      (visitsByLocation[v.locationId] ??= []).push(v);
    }
    // a set-down-only stop: in its sequence, in no stop's list
    seq.push(visit(r, d, seq.length, 'tpe:L0', { alightOnly: true }));
    sequences[`${r}:${d}`] = seq;
  }
  return {
    version: 1,
    builtAt: 1,
    sourceUpdatedAt: 'x',
    locations,
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '1' } as never, 'tpe:R2': { id: 'tpe:R2', name: '2' } as never },
    visitsByLocation,
    sequences,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

/** Through the wire: every message cloned on its own, as postMessage does. */
function send(index: StaticIndex, partVisits?: number) {
  const places = groupPlaces(Object.values(index.locations));
  const { parts, head } = splitIndex(index, places, partVisits);
  const assembler = new IndexAssembler();
  for (const part of parts) {
    const m = structuredClone(part);
    expect(isIndexPart(m)).toBe(true);
    assembler.add(m);
  }
  return { parts, ...assembler.finish(structuredClone(head)), sentPlaces: places };
}

describe('index transfer', () => {
  it('arrives as the same data, in several parts', () => {
    const index = sample();
    const { parts, index: got, places, sentPlaces } = send(index, 10);
    expect(parts.length).toBeGreaterThan(3);
    expect(got).toEqual(index);
    expect(Object.keys(got.locations)).toEqual(Object.keys(index.locations));
    expect(Object.keys(got.visitsByLocation)).toEqual(Object.keys(index.visitsByLocation));
    expect(places).toEqual(sentPlaces);
    expect(send(index).places).toEqual(sentPlaces);
  });

  it('shares objects as the worker had them: a place holds the index location, a sequence the stop visit', () => {
    const { index: got, places } = send(sample(), 10);
    for (const p of places) for (const l of p.locations) expect(l).toBe(got.locations[l.id]);
    for (const list of Object.values(got.sequences))
      for (const v of list) {
        if (v.alightOnly) expect(got.visitsByLocation[v.locationId]).not.toContain(v);
        else expect(got.visitsByLocation[v.locationId]).toContain(v);
      }
  });

  it('refuses an index whose parts did not all arrive', () => {
    const index = sample();
    const { parts, head } = splitIndex(index, groupPlaces(Object.values(index.locations)), 10);
    const assembler = new IndexAssembler();
    for (const part of parts.slice(1)) assembler.add(structuredClone(part));
    expect(() => assembler.finish(structuredClone(head))).toThrow(/parts/);
    // and starts the next one clean
    for (const part of parts) assembler.add(structuredClone(part));
    expect(assembler.finish(structuredClone(head)).index).toEqual(index);
  });
});

describe('shareVisits', () => {
  it('gives an index read back from JSON one object per visit again, without changing its data', () => {
    const index = sample();
    const copied: StaticIndex = JSON.parse(JSON.stringify(index));
    const v = copied.sequences['tpe:R1:0']![1]!;
    expect(copied.visitsByLocation[v.locationId]).not.toContain(v);
    const shared = shareVisits(copied);
    expect(shared).toEqual(copied);
    expect(shared.visitsByLocation[v.locationId]).toContain(shared.sequences['tpe:R1:0']![1]);
    expect(copied.sequences['tpe:R1:0']![1]).toBe(v); // the input is not changed
  });

  it('leaves an index that already shares, and a visit whose stop lists a different one, as they are', () => {
    const index = sample();
    expect(shareVisits(index)).toBe(index);
    const copied: StaticIndex = JSON.parse(JSON.stringify(index));
    copied.sequences['tpe:R1:0']![1]!.nameEn = 'Only here';
    const shared = shareVisits(copied);
    expect(shared.sequences['tpe:R1:0']![1]!.nameEn).toBe('Only here');
    expect(shared).toEqual(copied);
  });
});

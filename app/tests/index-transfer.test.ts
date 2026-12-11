// An index sent to the page in parts (data/index-transfer.ts) arrives whole: the same data, its places on its own location objects, its
// sequences on its stops' own visit objects, through a real structured clone per message as a worker's postMessage would do.
import { describe, expect, it } from 'vitest';
import { IndexAssembler, isIndexPart, splitIndex } from '../src/data/index-transfer';
import { groupPlaces } from '../src/core/group';
import type { StaticIndex } from '../src/core/types';
import { sampleIndex as sample } from './support/index-sample';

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

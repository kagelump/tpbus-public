import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { searchPlaces } from '../src/core/places/place-search';
import { resolveRegion } from '../src/core/places/region';
import { regionAt } from '../src/core/places/gazetteer';
import { buildPlaces, packPlaces, unpackPlaces } from '../src/core/places/transfer';

const dir = join(__dirname, 'fixtures/places');
const file = (name: string) => new Uint8Array(readFileSync(join(dir, name)));
const build = () =>
  buildPlaces({
    addresses: [
      { layer: 'osm', region: 'LIE', tar: file('osm.LIE.addresses.tar') },
      { layer: 'gov', region: 'TPE', tar: file('synthetic-gov.addresses.tar') },
    ],
    pois: () => file('osm.LIE.pois.tar'),
    admin: () => file('osm.admin.tar'),
  });

describe('places across a worker boundary', () => {
  it('rebuilds the same tables from transferred buffers', async () => {
    const before = await build();
    const { wire, transfer } = packPlaces(await build());
    // what postMessage does: clone, moving the transferred buffers
    const after = unpackPlaces(structuredClone(wire, { transfer }));
    expect(transfer.every(b => b.byteLength === 0)).toBe(true);
    expect(after.index.pois.name).toEqual(before.index.pois.name);
    expect(after.index.poiKeys).toEqual(before.index.poiKeys);
    expect(after.index.addresses.streets).toEqual(before.index.addresses.streets);
    expect(after.index.addresses).toEqual(before.index.addresses);
    expect(after.region).toEqual(before.region);
    expect(after.gazetteer).toEqual(before.gazetteer);
  });

  it('searches the same after the move', async () => {
    const before = await build();
    const { wire, transfer } = packPlaces(await build());
    const after = unpackPlaces(structuredClone(wire, { transfer }));
    const name = before.index.pois.name.text.split('\n')[3]!;
    expect(searchPlaces(after.index, name)).toEqual(searchPlaces(before.index, name));
    const street = before.index.addresses.streets.names.text.split('\n')[0]!;
    expect(searchPlaces(after.index, street)).toEqual(searchPlaces(before.index, street));
    expect(resolveRegion(after.region, '台北市信義區')).toEqual(resolveRegion(before.region, '台北市信義區'));
    expect(regionAt(after.gazetteer, 2503400, 12156450)).toBe('TPE');
  });

  it('transfers each buffer once', async () => {
    const { transfer } = packPlaces(await build());
    expect(new Set(transfer).size).toBe(transfer.length);
  });
});

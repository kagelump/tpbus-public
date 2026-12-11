// Loading the all-Taiwan place data makes a lot of short-lived garbage: the raw files, their decoded text, a string per field. Even once
// freed, the WebView's allocator keeps much of that memory (on an iPhone 11 Pro, 80 MB of live data held ~175 MB, and loading peaked
// ~500 MB above the app's baseline). So the data is built in a worker that is thrown away afterwards, and only the finished tables
// cross to the page: every text column as one UTF-16 buffer, every number column as a typed array, all transferred, not copied.
// The page turns each text buffer back into one string (TextDecoder), so it holds a few large flat strings and typed arrays, and the
// garbage dies with the worker.

import { buildAddressBook, type AddressBook, type SourceFile } from './address-book';
import type { Gazetteer } from './gazetteer';
import type { KeyColumn } from './key-column';
import { buildPlaceIndex, type PlaceIndex } from './place-search';
import { PoiBuilder, type PoiTable } from './pois';
import type { RegionIndex } from './region';
import { buildRegionIndex } from './region';
import { parseGazetteer } from './gazetteer';
import { member, readTar } from './tar';
import { joinColumn, textAt, type TextColumn } from './text-column';

/** Everything place search needs: the search index (POIs, addresses, keys), the region resolver and the gazetteer. */
export interface Places {
  index: PlaceIndex;
  region: RegionIndex;
  gazetteer: Gazetteer;
}

/** Where buildPlaces gets the release's uncompressed tar files. */
export interface PlaceFiles {
  /** The POI files (`osm.<region>.pois.tar`), one at a time: v1 reads Taipei's and New Taipei's, `osm.TW.pois.tar` is all of Taiwan. */
  pois: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /** `osm.TW.admin.tar`. */
  admin: () => Promise<Uint8Array> | Uint8Array;
  /** Every `<layer>.<region>.addresses.tar`, one at a time. */
  addresses: AsyncIterable<SourceFile> | Iterable<SourceFile>;
}

/**
 * Builds Places from the release files, one file at a time so each raw file can be freed before the next arrives. The address book
 * comes back with no house numbers loaded. Meant for a worker: it allocates freely.
 */
export async function buildPlaces(files: PlaceFiles, maxPacks?: number): Promise<Places> {
  // each step reads its file in its own function, so the raw bytes are unreachable once the step returns, not kept by this frame
  const book = await buildAddressBook(files.addresses, maxPacks);
  const pois = await readPois(files.pois);
  const gazetteer = readAdmin(await files.admin());
  return { index: buildPlaceIndex(pois, book), region: buildRegionIndex(gazetteer, book), gazetteer };
}

const utf8 = new TextDecoder();

async function readPois(files: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<PoiTable> {
  const b = new PoiBuilder();
  for await (const tar of files) addPois(b, tar);
  return b.finish();
}

function addPois(b: PoiBuilder, tar: Uint8Array): void {
  const f = readTar(tar);
  b.add(utf8.decode(member(f, 'pois.tsv')), utf8.decode(member(f, 'cats.tsv')));
}

function readAdmin(tar: Uint8Array): Gazetteer {
  const f = readTar(tar);
  return parseGazetteer(utf8.decode(member(f, 'gazetteer.tsv')), utf8.decode(member(f, 'polygons-100m.txt')));
}

/** A TextColumn on the wire. */
interface WireColumn {
  u16: Uint16Array;
  start: Uint32Array;
}

/** Places on the wire: plain data and typed arrays, with the buffers to transfer. */
export interface WirePlaces {
  addresses: Omit<AddressBook, 'streets' | 'packs'> & {
    streets: { names: WireColumn; area: Uint16Array; areas: AddressBook['streets']['areas'] };
  };
  pois: Omit<PoiTable, 'name' | 'nameEn' | 'address' | 'aliases' | 'aliasesEn'> &
    Record<'name' | 'nameEn' | 'address' | 'aliases' | 'aliasesEn', WireColumn>;
  /** Key columns without their raw column, which is the POI or street column of the same name. */
  poiKeys: Record<keyof PlaceIndex['poiKeys'], WireKeys>;
  streetKeys: WireKeys;
  areaKeys: PlaceIndex['areaKeys'];
  region: {
    regions: string[];
    regionCount: number;
    maps: Record<'counties' | 'districts' | 'streets' | 'villages', { keys: WireColumn; masks: Int32Array }>;
    fullNames: WireColumn;
  };
  gazetteer: { areas: Gazetteer['areas']; rings: Gazetteer['rings'] };
}

function packColumn(c: TextColumn, transfer: ArrayBuffer[]): WireColumn {
  const u16 = new Uint16Array(c.text.length);
  for (let i = 0; i < c.text.length; i++) u16[i] = c.text.charCodeAt(i);
  transfer.push(u16.buffer, c.start.buffer as ArrayBuffer);
  return { u16, start: c.start };
}

interface WireKeys {
  rows: Uint32Array;
  keys: WireColumn;
}

function packKeys(k: KeyColumn, transfer: ArrayBuffer[]): WireKeys {
  transfer.push(k.rows.buffer as ArrayBuffer);
  return { rows: k.rows, keys: packColumn(k.keys, transfer) };
}

const unpackKeys = (w: WireKeys, raw: TextColumn): KeyColumn => ({ raw, rows: w.rows, keys: unpackColumn(w.keys) });

// ignoreBOM: a column whose first value starts with U+FEFF must keep it, or every offset after it shifts
const utf16 = new TextDecoder('utf-16le', { ignoreBOM: true });
const unpackColumn = (w: WireColumn): TextColumn => ({ text: utf16.decode(w.u16), start: w.start });

function packMap(m: Map<string, number>, transfer: ArrayBuffer[]): { keys: WireColumn; masks: Int32Array } {
  const keys = [...m.keys()];
  const masks = Int32Array.from(keys, k => m.get(k)!);
  transfer.push(masks.buffer);
  return { keys: packColumn(joinColumn(keys), transfer), masks };
}

function unpackMap(w: { keys: WireColumn; masks: Int32Array }): Map<string, number> {
  const keys = unpackColumn(w.keys);
  const m = new Map<string, number>();
  for (let i = 0; i < w.masks.length; i++) m.set(textAt(keys, i), w.masks[i]!);
  return m;
}

/** Turns Places into wire data and the list of buffers to transfer with it. Places must not be used afterwards; loaded packs stay behind. */
export function packPlaces(p: Places): { wire: WirePlaces; transfer: ArrayBuffer[] } {
  const t: ArrayBuffer[] = [];
  const a = p.index.addresses;
  const pois = p.index.pois;
  const own = <T extends ArrayBufferView>(x: T): T => {
    t.push(x.buffer as ArrayBuffer);
    return x;
  };
  const wire: WirePlaces = {
    addresses: {
      sources: a.sources,
      maxPacks: a.maxPacks,
      streets: { names: packColumn(a.streets.names, t), area: own(a.streets.area), areas: a.streets.areas },
      streetSource: own(a.streetSource),
      streetLat: own(a.streetLat),
      streetLon: own(a.streetLon),
    },
    pois: {
      count: pois.count,
      idType: own(pois.idType),
      idNum: own(pois.idNum),
      name: packColumn(pois.name, t),
      nameEn: packColumn(pois.nameEn, t),
      address: packColumn(pois.address, t),
      aliases: packColumn(pois.aliases, t),
      aliasesEn: packColumn(pois.aliasesEn, t),
      category: own(pois.category),
      lat: own(pois.lat),
      lon: own(pois.lon),
      categories: pois.categories,
    },
    poiKeys: {
      name: packKeys(p.index.poiKeys.name, t),
      nameEn: packKeys(p.index.poiKeys.nameEn, t),
      aliases: packKeys(p.index.poiKeys.aliases, t),
      aliasesEn: packKeys(p.index.poiKeys.aliasesEn, t),
    },
    streetKeys: packKeys(p.index.streetKeys, t),
    areaKeys: p.index.areaKeys,
    region: {
      regions: p.region.regions,
      regionCount: p.region.regionCount,
      maps: {
        counties: packMap(p.region.counties, t),
        districts: packMap(p.region.districts, t),
        streets: packMap(p.region.streets, t),
        villages: packMap(p.region.villages, t),
      },
      fullNames: packColumn(joinColumn([...p.region.fullNames]), t),
    },
    gazetteer: { areas: p.gazetteer.areas, rings: p.gazetteer.rings },
  };
  // a typed array that is a view into a larger buffer would transfer all of it; the builders above make each its own buffer
  return { wire, transfer: [...new Set(t)] };
}

/** Rebuilds Places from wire data, on the page. */
export function unpackPlaces(w: WirePlaces): Places {
  const wa = w.addresses;
  const addresses: AddressBook = {
    ...wa,
    streets: { names: unpackColumn(wa.streets.names), area: wa.streets.area, areas: wa.streets.areas },
    packs: new Map(),
  };
  const wp = w.pois;
  const pois: PoiTable = {
    ...wp,
    name: unpackColumn(wp.name),
    nameEn: unpackColumn(wp.nameEn),
    address: unpackColumn(wp.address),
    aliases: unpackColumn(wp.aliases),
    aliasesEn: unpackColumn(wp.aliasesEn),
  };
  const fullNames = unpackColumn(w.region.fullNames);
  const region: RegionIndex = {
    regions: w.region.regions,
    regionCount: w.region.regionCount,
    counties: unpackMap(w.region.maps.counties),
    districts: unpackMap(w.region.maps.districts),
    streets: unpackMap(w.region.maps.streets),
    villages: unpackMap(w.region.maps.villages),
    fullNames: new Set(Array.from({ length: fullNames.start.length - 1 }, (_, i) => textAt(fullNames, i))),
  };
  const gazetteer: Gazetteer = { ...w.gazetteer, byId: new Map(w.gazetteer.areas.map(a => [a.id, a])) };
  return {
    index: {
      pois,
      addresses,
      poiKeys: {
        name: unpackKeys(w.poiKeys.name, pois.name),
        nameEn: unpackKeys(w.poiKeys.nameEn, pois.nameEn),
        aliases: unpackKeys(w.poiKeys.aliases, pois.aliases),
        aliasesEn: unpackKeys(w.poiKeys.aliasesEn, pois.aliasesEn),
      },
      streetKeys: unpackKeys(w.streetKeys, addresses.streets.names),
      areaKeys: w.areaKeys,
    },
    region,
    gazetteer,
  };
}

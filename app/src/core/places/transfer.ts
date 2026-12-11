// Loading the all-Taiwan place data makes a lot of short-lived garbage: the raw files, their decoded text, a string per field. Even once
// freed, the WebView's allocator keeps much of that memory (on an iPhone 11 Pro, 80 MB of live data held ~175 MB, and loading peaked
// ~500 MB above the app's baseline). So the data is built in a worker that is thrown away afterwards, and only the finished tables
// cross to the page: every text column as one UTF-16 buffer, every number column as a typed array, all transferred, not copied.
// The page turns each text buffer back into one string (TextDecoder), so it holds a few large flat strings and typed arrays, and the
// garbage dies with the worker.

import type { AddrPack } from './addrpack';
import type { Gazetteer } from './gazetteer';
import { buildPlaceIndex, type PlaceIndex } from './place-search';
import { parsePois, type PoiTable } from './pois';
import type { RegionIndex } from './region';
import { buildRegionIndex } from './region';
import { indexAddrPack, parseStreets } from './addrpack';
import { parseGazetteer } from './gazetteer';
import { readTar } from './tar';
import { joinColumn, textAt, type TextColumn } from './text-column';

/** Everything place search needs: the search index (POIs, addresses, keys), the region resolver and the gazetteer. */
export interface Places {
  index: PlaceIndex;
  region: RegionIndex;
  gazetteer: Gazetteer;
}

/** The release's uncompressed tar files: `osm.TW.<kind>.tar`. */
export type PlaceFile = 'addresses' | 'pois' | 'admin';

/**
 * Builds Places from the release files, reading one file at a time so each raw file can be freed before the next arrives. Meant for a
 * worker: it allocates freely.
 */
export async function buildPlaces(read: (kind: PlaceFile) => Promise<Uint8Array> | Uint8Array): Promise<Places> {
  // each step reads its file in its own function, so the raw bytes are unreachable once the step returns, not kept by this frame
  const { streets, addresses } = readAddresses(await read('addresses'));
  const pois = readPois(await read('pois'));
  const gazetteer = readAdmin(await read('admin'));
  return { index: buildPlaceIndex(pois, addresses), region: buildRegionIndex(gazetteer, streets), gazetteer };
}

const utf8 = new TextDecoder();

function readAddresses(tar: Uint8Array) {
  const f = readTar(tar);
  const streets = parseStreets(utf8.decode(f.get('streets.tsv')));
  // its own buffer, so it can be transferred without the rest of the tar
  return { streets, addresses: indexAddrPack(f.get('addresses.bin')!.slice(), streets) };
}

function readPois(tar: Uint8Array): PoiTable {
  const f = readTar(tar);
  return parsePois(utf8.decode(f.get('pois.tsv')), utf8.decode(f.get('cats.tsv')));
}

function readAdmin(tar: Uint8Array): Gazetteer {
  const f = readTar(tar);
  return parseGazetteer(utf8.decode(f.get('gazetteer.tsv')), utf8.decode(f.get('polygons-100m.txt')));
}

/** A TextColumn on the wire. */
interface WireColumn {
  u16: Uint16Array;
  start: Uint32Array;
}

/** Places on the wire: plain data and typed arrays, with the buffers to transfer. */
export interface WirePlaces {
  addresses: Omit<AddrPack, 'streets' | 'irregularText'> & {
    streets: { names: WireColumn; area: Uint16Array; areas: AddrPack['streets']['areas'] };
    irregularText: WireColumn;
  };
  pois: Omit<PoiTable, 'name' | 'nameEn' | 'address' | 'aliases' | 'aliasesEn'> &
    Record<'name' | 'nameEn' | 'address' | 'aliases' | 'aliasesEn', WireColumn>;
  poiKeys: WireColumn;
  streetKeys: WireColumn;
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

const utf16 = new TextDecoder('utf-16le');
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

/** Turns Places into wire data and the list of buffers to transfer with it. Places must not be used afterwards. */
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
      header: a.header,
      streets: { names: packColumn(a.streets.names, t), area: own(a.streets.area), areas: a.streets.areas },
      bin: own(a.bin),
      groupStreet: own(a.groupStreet),
      groupKey: own(a.groupKey),
      groupCount: own(a.groupCount),
      groupOffset: own(a.groupOffset),
      groupLat: own(a.groupLat),
      groupLon: own(a.groupLon),
      irregularStreet: own(a.irregularStreet),
      irregularText: packColumn(joinColumn(a.irregularText), t),
      irregularLat: own(a.irregularLat),
      irregularLon: own(a.irregularLon),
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
    poiKeys: packColumn(p.index.poiKeys, t),
    streetKeys: packColumn(p.index.streetKeys, t),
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
  const irregular = unpackColumn(wa.irregularText);
  const addresses: AddrPack = {
    ...wa,
    streets: { names: unpackColumn(wa.streets.names), area: wa.streets.area, areas: wa.streets.areas },
    irregularText: Array.from({ length: wa.irregularStreet.length }, (_, i) => textAt(irregular, i)),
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
    index: { pois, addresses, poiKeys: unpackColumn(w.poiKeys), streetKeys: unpackColumn(w.streetKeys), areaKeys: w.areaKeys },
    region,
    gazetteer,
  };
}

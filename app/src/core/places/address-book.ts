// Every street in Taiwan, with the house numbers of only the counties in use.
//
// The release has one address file per (layer, county): `osm.<region>.addresses.tar` from OpenStreetMap for all 22 counties, and
// `gov.<region>.addresses.tar` from the county's own 門牌 data where it is open (Taipei, New Taipei, Nantou). All of them are baked
// into the app, but holding every house number in memory costs ~30 MB, so the book keeps:
//   - always: every source's street names (one nationwide StreetTable) and one point per street, for street search, pins and the
//     region resolver;
//   - on demand: a source's house numbers (its AddrPack), loaded when an address query needs them and evicted least recently used.
// A street is identified by its index in the nationwide table; each source holds a contiguous range of it.

import {
  indexAddrPack,
  locateDoor,
  nearestDoor,
  parseStreets,
  readGroup,
  findGroup,
  streetCount,
  type AddrPack,
  type DoorLocation,
  type EstimateLimits,
  type StreetTable,
} from './addrpack';
import { member, readTar } from './tar';
import { ColumnBuilder, textAt } from './text-column';

/** `osm` is ODbL (© OpenStreetMap contributors); `gov` is OGDL-Taiwan-1.0 with each county's own attribution. Show both. */
export type AddressLayer = 'osm' | 'gov';

export interface AddressSource {
  layer: AddressLayer;
  /** County code (TPE, NWT…). */
  region: string;
  /** Its streets' range in the nationwide table. */
  first: number;
  count: number;
  /** The attribution the file names (a gov county's dataset, e.g. 臺北市門牌位置數值資料), for the credit line. */
  credit?: string;
}

export interface AddressBook {
  sources: AddressSource[];
  streets: StreetTable;
  /** Per nationwide street: its source (index into `sources`) and a point near its middle (degrees × 100,000; 0 when none). */
  streetSource: Uint16Array;
  streetLat: Int32Array;
  streetLon: Int32Array;
  /** Loaded house numbers, by source index. */
  packs: Map<number, AddrPack>;
  /** Most packs to hold at once; the least recently used goes first. */
  maxPacks: number;
}

/** One source's file as read: its streets, and the house numbers until the caller drops them. */
export interface SourceFile {
  layer: AddressLayer;
  region: string;
  tar: Uint8Array;
}

const utf8 = new TextDecoder();

/** Reads a source's tar: streets and the indexed pack. Throws on a damaged file. */
export function readSource(tar: Uint8Array): AddrPack {
  const f = readTar(tar);
  const bin = member(f, 'addresses.bin');
  // its own buffer, so the pack does not keep the whole tar alive
  return indexAddrPack(bin.slice(), parseStreets(utf8.decode(member(f, 'streets.tsv'))));
}

/** A door near the middle of a street's first side, or null for a street with only irregular numbers. */
export function streetPoint(pack: AddrPack, street: number): { lat: number; lon: number } | null {
  for (let parity = 0; parity < 2; parity++) {
    const g = findGroup(pack, street, 0, parity);
    if (g < 0) continue;
    const d = readGroup(pack, g);
    const mid = d.base.length >> 1;
    return { lat: d.lat[mid]!, lon: d.lon[mid]! };
  }
  for (let i = 0; i < pack.irregularStreet.length; i++)
    if (pack.irregularStreet[i] === street) return { lat: pack.irregularLat[i]!, lon: pack.irregularLon[i]! };
  return null;
}

/**
 * Builds the book from every source, one at a time (`next` yields them), keeping only streets and street points. Meant for a worker:
 * each file is read whole and dropped.
 */
export async function buildAddressBook(
  next: AsyncIterable<SourceFile> | Iterable<SourceFile>,
  maxPacks = DEFAULT_MAX_PACKS,
): Promise<AddressBook> {
  const sources: AddressSource[] = [];
  const names = new ColumnBuilder();
  let count = 0;
  const areaIds = new Map<string, number>();
  const areas: { city: string; district: string }[] = [];
  const area: number[] = [];
  const source: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  for await (const file of next) {
    const pack = readSource(file.tar);
    const n = streetCount(pack.streets);
    const s = sources.length;
    if (s > 0xffff) throw new Error('addresses: too many sources');
    sources.push({ layer: file.layer, region: file.region, first: count, count: n, credit: pack.header.source });
    for (let i = 0; i < n; i++) {
      const a = pack.streets.areas[pack.streets.area[i]!]!;
      const key = a.city + '\t' + a.district;
      let id = areaIds.get(key);
      if (id === undefined) {
        areaIds.set(key, (id = areas.length));
        areas.push(a);
      }
      names.push(textAt(pack.streets.names, i));
      count++;
      area.push(id);
      source.push(s);
      const p = streetPoint(pack, i);
      lat.push(p?.lat ?? 0);
      lon.push(p?.lon ?? 0);
    }
  }
  if (areas.length > 0xffff) throw new Error('addresses: too many districts');
  return {
    sources,
    streets: { names: names.finish(), area: Uint16Array.from(area), areas },
    streetSource: Uint16Array.from(source),
    streetLat: Int32Array.from(lat),
    streetLon: Int32Array.from(lon),
    packs: new Map(),
    maxPacks,
  };
}

/** House numbers kept in memory: v1 (Taipei and New Taipei, both layers) is 4 sources, ~2–4 MB each. */
export const DEFAULT_MAX_PACKS = 4;

/** Marks a loaded pack as just used, so loading others does not evict it. */
export function touchPack(book: AddressBook, source: number): void {
  const pack = book.packs.get(source);
  if (!pack) return;
  book.packs.delete(source);
  book.packs.set(source, pack);
}

/** Index of the source for (layer, region), or -1. */
export const sourceIndex = (book: AddressBook, layer: AddressLayer, region: string): number =>
  book.sources.findIndex(s => s.layer === layer && s.region === region);

/**
 * Adds a source's house numbers (from readSource), evicting the least recently used pack beyond `maxPacks`. Throws if the file does not
 * match the streets the book was built with.
 */
export function addPack(book: AddressBook, source: number, pack: AddrPack): void {
  const src = book.sources[source];
  if (!src) throw new Error(`addresses: no source ${source}`);
  if (streetCount(pack.streets) !== src.count) throw new Error(`addresses: ${src.layer}.${src.region} has another street list`);
  const h = pack.header;
  if ((h.layer && h.layer !== src.layer) || (h.region && h.region !== src.region))
    throw new Error(`addresses: ${src.layer}.${src.region} was given ${h.layer}.${h.region}`);
  book.packs.delete(source);
  book.packs.set(source, pack);
  while (book.packs.size > book.maxPacks) book.packs.delete(book.packs.keys().next().value!);
}

/** The source a nationwide street belongs to, and its index within that source's file. */
export function localStreet(book: AddressBook, street: number): { source: number; local: number } {
  const source = book.streetSource[street]!;
  return { source, local: street - book.sources[source]!.first };
}

/**
 * Locates a house number on a nationwide street: a DoorLocation, null when it can't be placed, or 'not-loaded' when its source's house
 * numbers are not in memory (load them with addPack and ask again).
 */
export function locate(book: AddressBook, street: number, number: string, limits?: EstimateLimits): DoorLocation | null | 'not-loaded' {
  const { source, local } = localStreet(book, street);
  const pack = book.packs.get(source);
  if (!pack) return 'not-loaded';
  touchPack(book, source);
  return locateDoor(pack, local, number, limits);
}

/** The closest number a nationwide street has to one it doesn't (nearestDoor); null when its source is not loaded or it has none. */
export function nearestNumber(book: AddressBook, street: number, number: string): { number: string; lat: number; lon: number } | null {
  const { source, local } = localStreet(book, street);
  const pack = book.packs.get(source);
  return pack ? nearestDoor(pack, local, number) : null;
}

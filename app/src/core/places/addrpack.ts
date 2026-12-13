// Reader for addrpack (schema 1), the compact lossless address file of tpbus-geodata (kagelump/tpbus-geodata, docs/addrpack.md;
// its scripts/addrpack.py is the reference decoder, and tests/places-addrpack.test.ts checks this one against its output).
//
// An `addresses.tar` holds `streets.tsv` (city, district, street; lanes and alleys are part of the street) and `addresses.bin`
// (every known house number with its point). Doors are grouped by (street, prefix, parity of the base number): the odd and even
// sides of a street are separate sequences.
//
// The reader keeps the file as it is and indexes its groups (indexAddrPack): one scan records where each group starts, and a
// lookup decodes only the group it needs (readGroup). Decoding all of Taiwan's 5.2M addresses into arrays would hold about 135 MB;
// the index holds the 22 MB file plus about 7 MB, and the streets table about 3 MB. A number that is not in the file can be estimated from its group's neighbours
// (locateDoor); that is always labelled approximate, never claimed as an existing address.

import { joinColumn, rowAt, textAt, type TextColumn } from './text-column';

const MAGIC = [0x54, 0x50, 0x41, 0x44]; // "TPAD"
export const ADDRPACK_SCHEMA = 1;
/** The house-number prefixes, by their index in the file: none, 臨 (temporary) and 建 (under construction). */
export const PREFIXES = ['', '臨', '建'] as const;

export interface AddrPackHeader {
  schema: number;
  coordScale: number;
  streets: number;
  groups: number;
  doors: number;
  irregular: number;
  duplicatesDropped?: number;
  layer?: string;
  region?: string;
  source?: string;
}

export interface Street {
  city: string;
  district: string;
  street: string;
}

/**
 * streets.tsv, compactly: the street names as one TextColumn (so a name search is one indexOf over it), and each street's
 * (city, district) as an index into a small table. All of Taiwan's 199k streets take about 3 MB this way, against about 23 MB as
 * one object per street.
 */
export interface StreetTable {
  names: TextColumn;
  /** Per street, an index into `areas`. */
  area: Uint16Array;
  /** The distinct (city, district) pairs. */
  areas: { city: string; district: string }[];
}

export const streetCount = (t: StreetTable): number => t.area.length;

export function streetAt(t: StreetTable, i: number): Street {
  const a = t.areas[t.area[i]!]!;
  return { city: a.city, district: a.district, street: textAt(t.names, i) };
}

/** The street whose name covers a position in `names.text` (e.g. an indexOf hit). */
export const streetAtOffset = (t: StreetTable, offset: number): number => rowAt(t.names, offset);

export interface AddrPack {
  header: AddrPackHeader;
  streets: StreetTable;
  /** The file itself; groups are decoded from it on demand. */
  bin: Uint8Array;
  /** Per group: its street index, `prefix * 2 + parity`, door count, the byte offset of its first door, and the running point before it. */
  groupStreet: Uint32Array;
  groupKey: Uint8Array;
  groupCount: Uint32Array;
  groupOffset: Uint32Array;
  groupLat: Int32Array;
  groupLon: Int32Array;
  /** Numbers that are not one house number (e.g. "76;78"), kept as written, with their street and point. */
  irregularStreet: Uint32Array;
  irregularText: string[];
  irregularLat: Int32Array;
  irregularLon: Int32Array;
}

/** One group's doors, sorted by base then sub. Points are degrees × coordScale. */
export interface GroupDoors {
  base: Uint32Array;
  sub: Uint32Array;
  lat: Int32Array;
  lon: Int32Array;
}

// full-width digits and dash (U+FF10–FF19, U+FF0D) become ASCII before matching
const NUM = /^(臨|建)?(\d+)號?(?:(?:之|-)(\d+))?號?$/;

/** A single house number as (prefix index, base, sub), e.g. `臨84號之1` → [1, 84, 1]; null for anything else. Mirrors canonical(). */
export function canonicalNumber(text: string): [number, number, number] | null {
  const m = NUM.exec(text.trim().replace(/[\uff10-\uff19\uff0d]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
  if (!m) return null;
  return [PREFIXES.indexOf((m[1] ?? '') as (typeof PREFIXES)[number]), Number(m[2]), Number(m[3] ?? 0)];
}

/** The canonical text of a number: prefix, base and `之sub`, e.g. `臨3之2`. The full address adds city, district, street and 號. */
export function numberText(prefix: number, base: number, sub: number): string {
  return PREFIXES[prefix] + String(base) + (sub ? '之' + String(sub) : '');
}

/** Parses streets.tsv. */
export function parseStreets(tsv: string): StreetTable {
  const areaIds = new Map<string, number>();
  const areas: { city: string; district: string }[] = [];
  const names: string[] = [];
  const area: number[] = [];
  let at = 0;
  while (at < tsv.length) {
    let end = tsv.indexOf('\n', at);
    if (end < 0) end = tsv.length;
    const line = tsv.slice(at, end);
    at = end + 1;
    if (!line) continue;
    const a = line.indexOf('\t');
    const b = line.indexOf('\t', a + 1);
    if (a < 0 || b < 0 || line.indexOf('\t', b + 1) >= 0) throw new Error(`addrpack: bad streets.tsv line ${names.length}`);
    const key = line.slice(0, b);
    let id = areaIds.get(key);
    if (id === undefined) {
      id = areas.length;
      if (id > 0xffff) throw new Error('addrpack: too many districts');
      areaIds.set(key, id);
      areas.push({ city: line.slice(0, a), district: line.slice(a + 1, b) });
    }
    area.push(id);
    names.push(line.slice(b + 1));
  }
  return { names: joinColumn(names), area: Uint16Array.from(area), areas };
}

class Reader {
  pos: number;
  constructor(
    readonly buf: Uint8Array,
    pos: number,
  ) {
    this.pos = pos;
  }
  varint(): number {
    let n = 0;
    let mul = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      if (b === undefined) throw new Error('addrpack: truncated');
      n += (b & 0x7f) * mul;
      if (b < 0x80) return n;
      mul *= 128;
    }
  }
  zz(): number {
    const n = this.varint();
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  }
}

/**
 * Indexes addresses.bin with its streets: one pass that records each group and decodes the (few) irregular numbers. Throws on a
 * wrong magic, an unknown schema, a count mismatch or trailing bytes, so a damaged file is caught before any lookup.
 */
export function indexAddrPack(bin: Uint8Array, streets: StreetTable): AddrPack {
  for (let i = 0; i < 4; i++) if (bin[i] !== MAGIC[i]) throw new Error('addrpack: not an addrpack file');
  if (bin[4] !== ADDRPACK_SCHEMA) throw new Error(`addrpack: schema ${bin[4]}, this reader knows ${ADDRPACK_SCHEMA}`);
  const hlen = bin[5]! | (bin[6]! << 8) | (bin[7]! << 16) | (bin[8]! * 2 ** 24);
  const header = JSON.parse(new TextDecoder().decode(bin.subarray(9, 9 + hlen))) as AddrPackHeader;
  if (header.schema !== ADDRPACK_SCHEMA) throw new Error(`addrpack: header schema ${header.schema}`);
  if (header.streets !== streetCount(streets)) throw new Error(`addrpack: ${streetCount(streets)} streets, header says ${header.streets}`);
  // points everywhere in core/places are degrees × 100,000 (street points are mixed with door points)
  if (header.coordScale !== 100000) throw new Error(`addrpack: coordScale ${header.coordScale}, want 100000`);

  const r = new Reader(bin, 9 + hlen);
  const ng = header.groups;
  const groupStreet = new Uint32Array(ng);
  const groupKey = new Uint8Array(ng);
  const groupCount = new Uint32Array(ng);
  const groupOffset = new Uint32Array(ng);
  const groupLat = new Int32Array(ng);
  const groupLon = new Int32Array(ng);
  let lat = 0;
  let lon = 0;
  let s = 0;
  let doors = 0;
  for (let g = 0; g < ng; g++) {
    s += r.varint();
    groupStreet[g] = s;
    const key = r.varint();
    if (key >> 1 >= PREFIXES.length) throw new Error(`addrpack: group ${g} has key ${key}`);
    groupKey[g] = key;
    const count = r.varint();
    groupCount[g] = count;
    groupOffset[g] = r.pos;
    groupLat[g] = lat;
    groupLon[g] = lon;
    for (let k = 0; k < count; k++) {
      r.varint();
      r.varint();
      lat += r.zz();
      lon += r.zz();
    }
    doors += count;
  }
  if (doors !== header.doors) throw new Error(`addrpack: ${doors} doors, header says ${header.doors}`);

  const ni = header.irregular;
  const irregularStreet = new Uint32Array(ni);
  const irregularText: string[] = new Array<string>(ni);
  const irregularLat = new Int32Array(ni);
  const irregularLon = new Int32Array(ni);
  const utf8 = new TextDecoder();
  s = 0;
  for (let i = 0; i < ni; i++) {
    s += r.varint();
    const len = r.varint();
    irregularStreet[i] = s;
    irregularText[i] = utf8.decode(bin.subarray(r.pos, r.pos + len));
    r.pos += len;
    lat += r.zz();
    lon += r.zz();
    irregularLat[i] = lat;
    irregularLon[i] = lon;
  }
  if (r.pos !== bin.length) throw new Error(`addrpack: ${bin.length - r.pos} trailing bytes`);
  return {
    header,
    streets,
    bin,
    groupStreet,
    groupKey,
    groupCount,
    groupOffset,
    groupLat,
    groupLon,
    irregularStreet,
    irregularText,
    irregularLat,
    irregularLon,
  };
}

/** Decodes one group's doors. */
export function readGroup(pack: AddrPack, g: number): GroupDoors {
  const n = pack.groupCount[g]!;
  const out: GroupDoors = { base: new Uint32Array(n), sub: new Uint32Array(n), lat: new Int32Array(n), lon: new Int32Array(n) };
  const r = new Reader(pack.bin, pack.groupOffset[g]!);
  let b = pack.groupKey[g]! & 1;
  let lat = pack.groupLat[g]!;
  let lon = pack.groupLon[g]!;
  for (let k = 0; k < n; k++) {
    b += 2 * r.varint();
    out.base[k] = b;
    out.sub[k] = r.varint();
    lat += r.zz();
    lon += r.zz();
    out.lat[k] = lat;
    out.lon[k] = lon;
  }
  return out;
}

/** Every door in file order (groups, then irregular numbers), as (street index, number text, lat, lon). For checks and exports. */
export function forEachDoor(pack: AddrPack, fn: (street: number, number: string, lat: number, lon: number) => void): void {
  for (let g = 0; g < pack.groupStreet.length; g++) {
    const d = readGroup(pack, g);
    const prefix = pack.groupKey[g]! >> 1;
    for (let k = 0; k < d.base.length; k++) fn(pack.groupStreet[g]!, numberText(prefix, d.base[k]!, d.sub[k]!), d.lat[k]!, d.lon[k]!);
  }
  for (let i = 0; i < pack.irregularText.length; i++)
    fn(pack.irregularStreet[i]!, pack.irregularText[i]!, pack.irregularLat[i]!, pack.irregularLon[i]!);
}

/** The group of a (street, prefix, parity), by binary search: groups are sorted by street, then key. -1 if there is none. */
export function findGroup(pack: AddrPack, street: number, prefix: number, parity: number): number {
  const key = prefix * 2 + parity;
  let lo = 0;
  let hi = pack.groupStreet.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const ms = pack.groupStreet[mid]!;
    if (ms < street || (ms === street && pack.groupKey[mid]! < key)) lo = mid + 1;
    else hi = mid;
  }
  return lo < pack.groupStreet.length && pack.groupStreet[lo] === street && pack.groupKey[lo] === key ? lo : -1;
}

/** Where a house number is: `exact` when the file has it, `approximate` when estimated from its neighbours. */
export interface DoorLocation {
  /** Degrees × coordScale. */
  lat: number;
  lon: number;
  precision: 'exact' | 'approximate';
}

export interface EstimateLimits {
  /** Largest base-number gap between the two neighbours to interpolate across. */
  maxGap: number;
  /** Largest distance between the two neighbours, metres. */
  maxSpanM: number;
}

/**
 * Not measured yet; deliberately tight. The download policy asks for explicit error budgets, so tune these from the leave-one-out error the bundle
 * investigation measured (median 1–3 m, p95 22–60 m in cities, far worse on sparse rural roads).
 */
export const DEFAULT_ESTIMATE_LIMITS: EstimateLimits = { maxGap: 40, maxSpanM: 400 };

/** The first door with base ≥ `b` in [lo, hi). */
function lowerBound(base: Uint32Array, lo: number, hi: number, b: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (base[mid]! < b) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function spanM(d: GroupDoors, a: number, b: number, scale: number): number {
  const dLat = ((d.lat[b]! - d.lat[a]!) / scale) * 111_195;
  const dLon = ((d.lon[b]! - d.lon[a]!) / scale) * 111_195 * Math.cos(((d.lat[a]! / scale) * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

/**
 * Locates a house number on a street. Exact when the file has it. Otherwise, approximate: the same base with another sub (84之3
 * when only 84 and 84之1 exist) takes that base's point, and a missing base is interpolated linearly between its neighbours on the
 * same side, within `limits`. Never extrapolates past either end of a side. Null when the number can't be placed: the caller falls
 * back to the street.
 */
export function locateDoor(
  pack: AddrPack,
  street: number,
  number: string,
  limits: EstimateLimits = DEFAULT_ESTIMATE_LIMITS,
): DoorLocation | null {
  const c = canonicalNumber(number);
  if (!c) {
    const text = number.trim();
    for (let i = 0; i < pack.irregularText.length; i++)
      if (pack.irregularStreet[i] === street && pack.irregularText[i] === text)
        return { lat: pack.irregularLat[i]!, lon: pack.irregularLon[i]!, precision: 'exact' };
    return null;
  }
  const [prefix, b, sb] = c;
  const g = findGroup(pack, street, prefix, b % 2);
  if (g < 0) return null;
  const d = readGroup(pack, g);
  const n = d.base.length;
  const at = lowerBound(d.base, 0, n, b);
  if (at < n && d.base[at] === b) {
    for (let i = at; i < n && d.base[i] === b; i++) if (d.sub[i] === sb) return { lat: d.lat[i]!, lon: d.lon[i]!, precision: 'exact' };
    return { lat: d.lat[at]!, lon: d.lon[at]!, precision: 'approximate' };
  }
  if (at === 0 || at === n) return null;
  // neighbours: the first door of the base below (its sub-0 door when there is one) and the first of the base above
  const above = at;
  const belowBase = d.base[at - 1]!;
  const below = lowerBound(d.base, 0, at, belowBase);
  const gap = d.base[above]! - belowBase;
  if (gap > limits.maxGap || spanM(d, below, above, pack.header.coordScale) > limits.maxSpanM) return null;
  const t = (b - belowBase) / gap;
  return {
    lat: Math.round(d.lat[below]! + t * (d.lat[above]! - d.lat[below]!)),
    lon: Math.round(d.lon[below]! + t * (d.lon[above]! - d.lon[below]!)),
    precision: 'approximate',
  };
}

/**
 * The known door whose number is closest to one that can't be placed, on the same street and with the same prefix (臨, 建 or none),
 * either side: what to offer instead of nothing (689 asked, 671 known). Same side first on a tie. Null for a street without numbers.
 */
export function nearestDoor(pack: AddrPack, street: number, number: string): { number: string; lat: number; lon: number } | null {
  const c = canonicalNumber(number);
  if (!c) return null;
  const [prefix, b] = c;
  let best: { number: string; lat: number; lon: number } | null = null;
  let bestGap = Infinity;
  for (const parity of [b % 2, 1 - (b % 2)]) {
    const g = findGroup(pack, street, prefix, parity);
    if (g < 0) continue;
    const d = readGroup(pack, g);
    const at = lowerBound(d.base, 0, d.base.length, b);
    for (const i of [at - 1, at]) {
      if (i < 0 || i >= d.base.length) continue;
      // the first door of that base: its sub-0 door when there is one
      const k = lowerBound(d.base, 0, i + 1, d.base[i]!);
      const gap = Math.abs(d.base[k]! - b);
      if (gap < bestGap) {
        bestGap = gap;
        best = { number: numberText(prefix, d.base[k]!, d.sub[k]!), lat: d.lat[k]!, lon: d.lon[k]! };
      }
    }
  }
  return best;
}

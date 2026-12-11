// Offline place search over the baked tpbus-geodata bundle (#698, #361): POIs by name and alias, streets by name, and house
// numbers on a street. Pure and synchronous; the caller owns debounce, region intent (#700) and how hits mix with bus results (#368).
//
// Text is folded with core/search's `norm` (NFKC, 臺 → 台, no spaces or punctuation, lower case) after dropping accents, so 臺大
// finds 台大, "Taipei Main" finds "Taipei main station" and "guoli taiwan" finds the pinyin alias "Guólì Táiwān". Each searchable name is one line of a key column; a query is a few indexOf scans over it
// (see TextColumn), so there is no per-name index to hold in memory.

import { norm } from '../search';
import {
  canonicalNumber,
  findGroup,
  locateDoor,
  numberText,
  readGroup,
  streetAt,
  streetCount,
  type AddrPack,
  type DoorLocation,
} from './addrpack';
import { aliasesOf, poiId, type PoiTable } from './pois';
import { joinColumn, rowAt, textAt, type TextColumn } from './text-column';

/** How well a name matched, best first. */
export const enum Match {
  Exact = 0,
  Prefix = 1,
  Substring = 2,
}

export interface PoiHit {
  kind: 'poi';
  poi: number;
  id: string;
  /** The name or alias that matched, as written in the data. */
  matched: string;
  match: Match;
  /** The match was on an alias, not the POI's own name. */
  alias: boolean;
  lat: number;
  lon: number;
}

export interface StreetHit {
  kind: 'street';
  street: number;
  city: string;
  district: string;
  name: string;
  match: Match;
  /** A door near the middle of the street's first side: where to put a pin for the street as a whole. */
  lat: number;
  lon: number;
}

export interface AddressHit {
  kind: 'address';
  street: number;
  city: string;
  district: string;
  name: string;
  /** The house number as asked, canonical (e.g. 84之1). */
  number: string;
  /** Exact when the bundle has the number; approximate when estimated from its neighbours (show it as 約略位置). */
  location: DoorLocation;
}

export type PlaceHit = PoiHit | StreetHit | AddressHit;

export interface PlaceIndex {
  pois: PoiTable;
  addresses: AddrPack;
  /** Per POI, its folded name then aliases, joined with '\t' (one line per POI). */
  poiKeys: TextColumn;
  /** Per street, its folded name. */
  streetKeys: TextColumn;
  /** Per area of `addresses.streets.areas`, its folded city and district. */
  areaKeys: { city: string; district: string }[];
}

/** The search fold: accents dropped (pinyin and Pe̍h-ōe-jī aliases), then core/search's `norm`. */
export const fold = (s: string): string => norm(s.normalize('NFD').replace(/\p{M}/gu, ''));

/** Builds the search keys. Run once per loaded bundle. */
export function buildPlaceIndex(pois: PoiTable, addresses: AddrPack): PlaceIndex {
  const pk = new Array<string>(pois.count);
  for (let i = 0; i < pois.count; i++) {
    const names = [textAt(pois.name, i), textAt(pois.nameEn, i), ...aliasesOf(pois, i)];
    // empty keys stay, so a key's position is its position in `names` (0 name, 1 English name, then aliases)
    pk[i] = names.map(fold).join('\t');
  }
  const n = streetCount(addresses.streets);
  const sk = new Array<string>(n);
  for (let i = 0; i < n; i++) sk[i] = fold(textAt(addresses.streets.names, i));
  return {
    pois,
    addresses,
    poiKeys: joinColumn(pk),
    streetKeys: joinColumn(sk),
    areaKeys: addresses.streets.areas.map(a => ({ city: fold(a.city), district: fold(a.district) })),
  };
}

export interface PlaceSearchOptions {
  /** Ranks nearer places first within the same match quality: degrees × 100,000. */
  near?: { lat: number; lon: number };
  /** Most hits to return (default 20). */
  limit?: number;
  /** Most raw matches to consider per kind before ranking, so a one-character query stays cheap (default 5000). */
  maxCandidates?: number;
}

/** Squared distance in scaled degrees, with longitude shrunk for Taiwan's latitude: enough to order by distance. */
function dist2(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dy = aLat - bLat;
  const dx = (aLon - bLon) * 0.91;
  return dx * dx + dy * dy;
}

/** Every row of a key column holding `q`, with the best match quality among its '\t'-separated keys. */
function scan(col: TextColumn, q: string, max: number): Map<number, { match: Match; key: number }> {
  const out = new Map<number, { match: Match; key: number }>();
  const text = col.text;
  let at = text.indexOf(q);
  while (at >= 0 && out.size < max) {
    const row = rowAt(col, at);
    // which key of the row, and where it starts
    let keyStart = at;
    while (keyStart > col.start[row]! && text[keyStart - 1] !== '\t') keyStart--;
    let keyEnd = at + q.length;
    while (text[keyEnd] !== '\t' && text[keyEnd] !== '\n') keyEnd++;
    let key = 0;
    for (let i = col.start[row]!; i < keyStart; i++) if (text[i] === '\t') key++;
    const match = keyStart === at ? (keyEnd === at + q.length ? Match.Exact : Match.Prefix) : Match.Substring;
    const prev = out.get(row);
    if (!prev || match < prev.match) out.set(row, { match, key });
    at = text.indexOf(q, at + 1);
  }
  return out;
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

// A house number at the end of a query: 122, 122號, 5之2, 5-2, 臨7, with an optional trailing 號 and floor (3樓) dropped.
const ADDRESS_TAIL = /^(.*?)((?:臨|建)?\d+(?:號)?(?:(?:之|-)\d+)?號?)(?:\d+樓.*)?$/;

/**
 * Street-and-number queries: 重慶南路一段122號, 台北市中正區重慶南路一段122號, 中正區重慶南路一段5之2. The street must end the
 * text before the number; whatever comes before it must name that street's city, district or both. Returns nothing for a query
 * without a number.
 */
export function searchAddress(ix: PlaceIndex, query: string, limit = 20): AddressHit[] {
  const raw = query.normalize('NFKC').replace(/\s+/g, '');
  const m = ADDRESS_TAIL.exec(raw);
  if (!m || !m[1]) return [];
  const number = canonicalNumber(m[2]!);
  if (!number) return [];
  const head = fold(m[1]);
  const out: AddressHit[] = [];
  const text = ix.streetKeys.text;
  // every suffix of the head that is a whole street name, longest first
  for (let cut = 0; cut < head.length - 1 && out.length < limit; cut++) {
    const key = head.slice(cut);
    const lead = head.slice(0, cut);
    let at = text.indexOf(key + '\n');
    while (at >= 0 && out.length < limit) {
      const street = rowAt(ix.streetKeys, at);
      if (ix.streetKeys.start[street] === at && leadFits(ix, street, lead)) {
        const s = streetAt(ix.addresses.streets, street);
        const location = locateDoor(ix.addresses, street, m[2]!);
        if (location)
          out.push({
            kind: 'address',
            street,
            city: s.city,
            district: s.district,
            name: s.street,
            number: numberText(...number),
            location,
          });
      }
      at = text.indexOf(key + '\n', at + 1);
    }
    if (out.length) break;
  }
  return out;
}

/** Whether the text before a street names its city and/or district (or is empty). Short forms such as 台北 for 台北市 count. */
function leadFits(ix: PlaceIndex, street: number, lead: string): boolean {
  if (!lead) return true;
  const a = ix.areaKeys[ix.addresses.streets.area[street]!]!;
  const short = (s: string) => (s.length > 2 ? s.slice(0, -1) : s); // 台北市 → 台北, 中正區 → 中正
  for (const c of ['', a.city, short(a.city)])
    for (const d of ['', a.district, short(a.district)]) if ((c || d) && c + d === lead) return true;
  return false;
}

/**
 * Searches POIs and streets by name, and house numbers when the query ends in one. Ranking: address hits first (the query asked for
 * a door), then by match quality (whole name, prefix, anywhere in the name), then a POI's own name before an alias, then distance to
 * `near`, then shorter names.
 */
export function searchPlaces(ix: PlaceIndex, query: string, opts: PlaceSearchOptions = {}): PlaceHit[] {
  const limit = opts.limit ?? 20;
  const max = opts.maxCandidates ?? 5000;
  const q = fold(query);
  if (!q) return [];
  const addresses = searchAddress(ix, query, limit);

  type Ranked = { hit: PoiHit | StreetHit; match: Match; alias: boolean; d: number; len: number };
  const ranked: Ranked[] = [];
  const near = opts.near;
  for (const [poi, { match, key }] of scan(ix.poiKeys, q, max)) {
    const t = ix.pois;
    const names = [textAt(t.name, poi), textAt(t.nameEn, poi), ...aliasesOf(t, poi)];
    const matched = names[key] ?? textAt(t.name, poi);
    const alias = key > 1;
    const lat = t.lat[poi]!;
    const lon = t.lon[poi]!;
    ranked.push({
      hit: { kind: 'poi', poi, id: poiId(t, poi), matched, match, alias, lat, lon },
      match,
      alias,
      d: near ? dist2(lat, lon, near.lat, near.lon) : 0,
      len: matched.length,
    });
  }
  for (const [street, { match }] of scan(ix.streetKeys, q, max)) {
    const p = streetPoint(ix.addresses, street);
    if (!p) continue;
    const s = streetAt(ix.addresses.streets, street);
    ranked.push({
      hit: { kind: 'street', street, city: s.city, district: s.district, name: s.street, match, ...p },
      match,
      alias: false,
      d: near ? dist2(p.lat, p.lon, near.lat, near.lon) : 0,
      len: s.street.length,
    });
  }
  ranked.sort((a, b) => a.match - b.match || Number(a.alias) - Number(b.alias) || a.d - b.d || a.len - b.len);
  return [...addresses, ...ranked.map(r => r.hit)].slice(0, limit);
}

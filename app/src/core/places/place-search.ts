// Offline place search over the baked tpbus-geodata bundle (#698, #361): POIs by name and alias, streets by name, and house
// numbers on a street. Pure and synchronous; the caller owns debounce, region intent (#700) and how hits mix with bus results (#368).
//
// Text is folded with core/search's `norm` (NFKC, 臺 → 台, no spaces or punctuation, lower case) after dropping accents, so 臺大
// finds 台大, "Taipei Main" finds "Taipei main station" and "guoli taiwan" finds the pinyin alias "Guólì Táiwān". Each searchable name is one line of a key column; a query is a few indexOf scans over it
// (see TextColumn), so there is no per-name index to hold in memory.
//
// House numbers come from the AddressBook, which holds only the counties in use: an address query whose county is not loaded answers
// with the street's point (precision `street`, `pending`), and addressSources says which sources to load before asking again.

import { norm } from '../search';
import { canonicalNumber, numberText, streetAt, streetCount } from './addrpack';
import { locate, type AddressBook, type AddressLayer } from './address-book';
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
  layer: AddressLayer;
  city: string;
  district: string;
  name: string;
  match: Match;
  /** A door near the middle of the street: where to put a pin for the street as a whole. */
  lat: number;
  lon: number;
}

export interface AddressLocation {
  /** Degrees × 100,000. */
  lat: number;
  lon: number;
  /**
   * `exact`: the data has this number. `approximate`: estimated from its neighbours (show it as 約略位置). `street`: only the street is
   * known, because the number can't be placed or its county's house numbers are not loaded (`pending`).
   */
  precision: 'exact' | 'approximate' | 'street';
}

export interface AddressHit {
  kind: 'address';
  street: number;
  /** The source of the location: credit © OpenStreetMap contributors (osm) or the county's open data (gov). */
  layer: AddressLayer;
  city: string;
  district: string;
  name: string;
  /** The house number as asked, canonical (e.g. 84之1). */
  number: string;
  location: AddressLocation;
  /** A source that could place this number better is not loaded yet; load it (addressSources) and search again. */
  pending: boolean;
}

export type PlaceHit = PoiHit | StreetHit | AddressHit;

export interface PlaceIndex {
  pois: PoiTable;
  addresses: AddressBook;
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
export function buildPlaceIndex(pois: PoiTable, addresses: AddressBook): PlaceIndex {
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

// A house number at the end of a query: 122, 122號, 5之2, 5-2, 臨7, with an optional trailing 號 and floor (3樓) dropped.
const ADDRESS_TAIL = /^(.*?)((?:臨|建)?\d+(?:號)?(?:(?:之|-)\d+)?號?)(?:\d+樓.*)?$/;

/** The streets an address query could mean, and its house number as typed and canonical; null for a query without a number. */
function addressStreets(ix: PlaceIndex, query: string, limit: number): { streets: number[]; typed: string; number: string } | null {
  const raw = query.normalize('NFKC').replace(/\s+/g, '');
  const m = ADDRESS_TAIL.exec(raw);
  if (!m || !m[1]) return null;
  const number = canonicalNumber(m[2]!);
  if (!number) return null;
  const head = fold(m[1]);
  const streets: number[] = [];
  const text = ix.streetKeys.text;
  // every suffix of the head that is a whole street name, longest first; stop at the first length that names any
  for (let cut = 0; cut < head.length - 1 && !streets.length; cut++) {
    const key = head.slice(cut);
    const lead = head.slice(0, cut);
    for (let at = text.indexOf(key + '\n'); at >= 0 && streets.length < limit * 4; at = text.indexOf(key + '\n', at + 1)) {
      const street = rowAt(ix.streetKeys, at);
      if (ix.streetKeys.start[street] === at && leadFits(ix, street, lead)) streets.push(street);
    }
  }
  return { streets, typed: m[2]!, number: numberText(...number) };
}

/** The sources whose house numbers an address query needs and that are not loaded: load them (addPack), then search again. */
export function addressSources(ix: PlaceIndex, query: string, limit = 20): number[] {
  const a = addressStreets(ix, query, limit);
  if (!a) return [];
  const book = ix.addresses;
  return [...new Set(a.streets.map(s => book.streetSource[s]!))].filter(src => !book.packs.has(src));
}

const PRECISION_RANK = { exact: 0, approximate: 1, street: 2 } as const;

/**
 * Street-and-number queries: 重慶南路一段122號, 台北市中正區重慶南路一段122號, 中正區重慶南路一段5之2. The street must end the
 * text before the number; whatever comes before it must name that street's city, district or both. One hit per (city, district,
 * street): where both layers have the street, the better placed number wins, the county's own data on a tie. Returns nothing for a
 * query without a number.
 */
export function searchAddress(ix: PlaceIndex, query: string, limit = 20): AddressHit[] {
  const a = addressStreets(ix, query, limit);
  if (!a) return [];
  const book = ix.addresses;
  const best = new Map<string, AddressHit>();
  for (const street of a.streets) {
    const s = streetAt(book.streets, street);
    const layer = book.sources[book.streetSource[street]!]!.layer;
    const found = locate(book, street, a.typed);
    const pending = found === 'not-loaded';
    let location: AddressLocation | null = found && found !== 'not-loaded' ? found : null;
    if (!location) {
      if (!book.streetLat[street]) continue;
      location = { lat: book.streetLat[street]!, lon: book.streetLon[street]!, precision: 'street' };
    }
    const hit: AddressHit = {
      kind: 'address',
      street,
      layer,
      city: s.city,
      district: s.district,
      name: s.street,
      number: a.number,
      location,
      pending,
    };
    const key = `${s.city}\t${s.district}\t${s.street}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, hit);
      continue;
    }
    const better =
      PRECISION_RANK[hit.location.precision] - PRECISION_RANK[prev.location.precision] ||
      (hit.layer === 'gov' ? -1 : 0) - (prev.layer === 'gov' ? -1 : 0);
    const keep = better < 0 ? hit : prev;
    // still worth loading the other source while the kept one is not exact
    best.set(key, { ...keep, pending: keep.location.precision !== 'exact' && (hit.pending || prev.pending) });
  }
  return [...best.values()].slice(0, limit);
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
  const book = ix.addresses;
  const seen = new Set<string>();
  for (const [street, { match }] of scan(ix.streetKeys, q, max)) {
    const lat = book.streetLat[street]!;
    const lon = book.streetLon[street]!;
    if (!lat) continue;
    const s = streetAt(book.streets, street);
    // the same street in both layers is one result
    const key = `${s.city}\t${s.district}\t${s.street}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const layer = book.sources[book.streetSource[street]!]!.layer;
    const p = { lat, lon };
    ranked.push({
      hit: { kind: 'street', street, layer, city: s.city, district: s.district, name: s.street, match, ...p },
      match,
      alias: false,
      d: near ? dist2(p.lat, p.lon, near.lat, near.lon) : 0,
      len: s.street.length,
    });
  }
  ranked.sort((a, b) => a.match - b.match || Number(a.alias) - Number(b.alias) || a.d - b.d || a.len - b.len);
  return [...addresses, ...ranked.map(r => r.hit)].slice(0, limit);
}

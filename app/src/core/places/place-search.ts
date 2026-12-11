// Offline place search over the baked tpbus-geodata bundle (#698, #361): POIs by name and alias, streets by name, and house
// numbers on a street. Pure and synchronous; the caller owns debounce, region intent (#700) and how hits mix with bus results (#368).
//
// Text is folded with core/search's `norm` (NFKC, 臺 → 台, no spaces or punctuation, lower case) after dropping accents, so 臺大
// finds 台大, "Taipei Main" finds "Taipei main station" and "guoli taiwan" finds the pinyin alias "Guólì Táiwān". Names are searched in place, with indexOf over their columns: a name that is its own
// folded key needs no copy, and only the rest have a folded copy (see KeyColumn), so there is no per-name index to hold in memory.
//
// House numbers come from the AddressBook, which holds only the counties in use: an address query whose county is not loaded answers
// with the street's point (precision `street`, `pending`), and addressSources says which sources to load before asking again.

import { norm } from '../search';
import { canonicalNumber, numberText, streetAt } from './addrpack';
import { locate, touchPack, type AddressBook, type AddressLayer } from './address-book';
import { aliasesOf, poiId, type PoiTable } from './pois';
import { buildKeyColumn, exactRows, Match, scanKeys, type KeyColumn, type KeyMatch } from './key-column';
import { textAt } from './text-column';

export { Match };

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
  /** Keys of the POI columns name, nameEn, aliases and aliasesEn (the alias lists stay ';'-joined). */
  poiKeys: { name: KeyColumn; nameEn: KeyColumn; aliases: KeyColumn; aliasesEn: KeyColumn };
  /** Keys of the street names. */
  streetKeys: KeyColumn;
  /** Per area of `addresses.streets.areas`, its folded city and district. */
  areaKeys: { city: string; district: string }[];
}

/** The search fold: accents dropped (pinyin and Pe̍h-ōe-jī aliases), then core/search's `norm`. */
export const fold = (s: string): string => norm(s.normalize('NFD').replace(/\p{M}/gu, ''));

/** Builds the search keys. Run once per loaded bundle. */
export function buildPlaceIndex(pois: PoiTable, addresses: AddressBook): PlaceIndex {
  return {
    pois,
    addresses,
    poiKeys: {
      name: buildKeyColumn(pois.name, fold),
      nameEn: buildKeyColumn(pois.nameEn, fold),
      aliases: buildKeyColumn(pois.aliases, fold, ';'),
      aliasesEn: buildKeyColumn(pois.aliasesEn, fold, ';'),
    },
    streetKeys: buildKeyColumn(addresses.streets.names, fold),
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
  /**
   * Also answer with whole streets (default false): street-name hits, and a house number placed only at its street's middle. A street
   * is not a place to go, so journey search leaves them out; an address whose county is still loading is kept (`pending`).
   */
  streets?: boolean;
}

/** Squared distance in scaled degrees, with longitude shrunk for Taiwan's latitude: enough to order by distance. */
function dist2(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dy = aLat - bLat;
  const dx = (aLon - bLon) * 0.91;
  return dx * dx + dy * dy;
}

/** POIs holding `q` in a name or alias. `key` counts as in aliasesOf's list after name (0) and English name (1). */
function scanPois(ix: PlaceIndex, q: string, max: number): Map<number, KeyMatch> {
  const k = ix.poiKeys;
  const out = scanKeys(k.name, q, max);
  // one budget for all four columns, so a one-character query costs about what it did with one key column
  const add = (col: KeyColumn, sep: string | undefined, keyOf: (poi: number, key: number) => number) => {
    if (out.size >= max) return;
    for (const [poi, m] of scanKeys(col, q, max - out.size, sep)) {
      const key = keyOf(poi, m.key);
      const prev = out.get(poi);
      if (!prev || m.match < prev.match || (m.match === prev.match && key < prev.key)) out.set(poi, { match: m.match, key });
    }
  };
  add(k.nameEn, undefined, () => 1);
  add(k.aliases, ';', (_, key) => 2 + key);
  add(k.aliasesEn, ';', (poi, key) => {
    const zh = textAt(ix.pois.aliases, poi);
    return 2 + (zh ? zh.split(';').length : 0) + key;
  });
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
  // every suffix of the head that is a whole street name, longest first; stop at the first length that names any
  for (let cut = 0; cut < head.length - 1 && !streets.length; cut++) {
    const key = head.slice(cut);
    const lead = head.slice(0, cut);
    for (const street of exactRows(ix.streetKeys, key, Infinity)) {
      if (streets.length >= limit * 4) break;
      if (leadFits(ix, street, lead)) streets.push(street);
    }
  }
  return { streets, typed: m[2]!, number: numberText(...number) };
}

/**
 * The sources whose house numbers a query uses: those of its streets, in street order, at most `maxPacks` so that loading them all
 * never evicts one of them (more would load and evict in turn forever).
 */
function neededSources(ix: PlaceIndex, streets: number[]): number[] {
  const book = ix.addresses;
  return [...new Set(streets.map(s => book.streetSource[s]!))].slice(0, book.maxPacks);
}

/**
 * The sources whose house numbers an address query needs and that are not loaded: load them (addPack), then search again. Settles:
 * after they are loaded this returns []. Marks the needed packs that are loaded as just used, so loading the rest keeps them.
 */
export function addressSources(ix: PlaceIndex, query: string, limit = 20): number[] {
  const a = addressStreets(ix, query, limit);
  if (!a) return [];
  const book = ix.addresses;
  const needed = neededSources(ix, a.streets);
  for (const src of needed) touchPack(book, src);
  return needed.filter(src => !book.packs.has(src));
}

const PRECISION_RANK = { exact: 0, approximate: 1, street: 2 } as const;

/**
 * Street-and-number queries: 重慶南路一段122號, 台北市中正區重慶南路一段122號, 中正區重慶南路一段5之2. The street must end the
 * text before the number; whatever comes before it must name that street's city, district or both. One hit per (city, district,
 * street): where both layers have the street, the better placed number wins, the county's own data on a tie. Returns nothing for a
 * query without a number.
 */
export function searchAddress(
  ix: PlaceIndex,
  query: string,
  limit = 20,
  streets = true,
  near?: { lat: number; lon: number },
): AddressHit[] {
  const a = addressStreets(ix, query, limit);
  if (!a) return [];
  const book = ix.addresses;
  const needed = new Set(neededSources(ix, a.streets));
  const best = new Map<string, AddressHit>();
  for (const street of a.streets) {
    const s = streetAt(book.streets, street);
    const layer = book.sources[book.streetSource[street]!]!.layer;
    const found = locate(book, street, a.typed);
    // a source past the load budget is never loaded for this query, so its hit is not waiting for anything
    const pending = found === 'not-loaded' && needed.has(book.streetSource[street]!);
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
  const d = (h: AddressHit) => (near ? dist2(h.location.lat, h.location.lon, near.lat, near.lon) : 0);
  return [...best.values()]
    .filter(h => streets || h.pending || h.location.precision !== 'street')
    .sort(
      (x, y) =>
        PRECISION_RANK[x.location.precision] - PRECISION_RANK[y.location.precision] || Number(x.pending) - Number(y.pending) || d(x) - d(y),
    )
    .slice(0, limit);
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
  // a common street name (中正路100號) is in many districts: addresses take at most half the list while places match, so they still show
  const addresses = searchAddress(ix, query, limit, opts.streets ?? false, opts.near);

  type Ranked = { hit: PoiHit | StreetHit; match: Match; alias: boolean; d: number; len: number; order: number };
  const ranked: Ranked[] = [];
  const near = opts.near;
  for (const [poi, { match, key }] of scanPois(ix, q, max)) {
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
      order: poi,
    });
  }
  const book = ix.addresses;
  const seen = new Set<string>();
  for (const [street, { match }] of opts.streets ? scanKeys(ix.streetKeys, q, max) : []) {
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
      order: ix.pois.count + street,
    });
  }
  ranked.sort((a, b) => a.match - b.match || Number(a.alias) - Number(b.alias) || a.d - b.d || a.len - b.len || a.order - b.order);
  const shown = addresses.slice(0, Math.max(Math.ceil(limit / 2), limit - ranked.length));
  return [...shown, ...ranked.map(r => r.hit)].slice(0, limit);
}

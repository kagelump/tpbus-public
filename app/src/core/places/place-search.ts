// Offline place search over the baked tpbus-geodata bundle: POIs by name and alias, streets by name, and house
// numbers on a street. Pure and synchronous; the caller owns debounce, region intent and how hits mix with bus results.
//
// Text is folded with core/search's `norm` (NFKC, 臺 → 台, no spaces or punctuation, lower case) after dropping accents, so 臺大
// finds 台大, "Taipei Main" finds "Taipei main station" and "guoli taiwan" finds the pinyin alias "Guólì Táiwān". Names are searched in place, with indexOf over their columns: a name that is its own
// folded key needs no copy, and only the rest have a folded copy (see KeyColumn), so there is no per-name index to hold in memory.
//
// House numbers come from the AddressBook, which holds only the counties in use: an address query whose county is not loaded answers
// with the street's point (precision `street`, `pending`), and addressSources says which sources to load before asking again.

import { norm } from '../search';
import { canonicalNumber, numberText, streetAt } from './addrpack';
import { locate, nearestNumber, touchPack, type AddressBook, type AddressLayer } from './address-book';
import { aliasesOf, poiId, type PoiTable } from './pois';
import {
  buildKeyColumn,
  Candidates,
  exactRows,
  Match,
  rowsStartingWith,
  scanInto,
  scanKeys,
  type KeyColumn,
  type KeyMatch,
} from './key-column';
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
   * `exact`: the data has this number. `approximate`: estimated from its neighbours (show it as 約略位置). `street`: this number isn't
   * placed, because the street doesn't have it or its county's house numbers are not loaded (`pending`); the point is then the
   * closest number the street has (AddressHit.nearest) or, without one, the street's middle.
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
  /**
   * The street doesn't have this number (precision `street`): the closest number it has, where `location` points (689 asked, 671
   * shown). Absent when the street has no number with the asked prefix (臨, 建 or none), and then `location` is the street's middle.
   */
  nearest?: string;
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
  /**
   * Ranks nearer places first within the same match quality: degrees × 100,000. For a street name in many places (中正路100號), the
   * nearest of them comes first and its county's house numbers load first.
   */
  near?: { lat: number; lon: number };
  /**
   * Counties to prefer, best first (county codes, e.g. the region resolver's candidates or the county the map shows): an address on a
   * street in many counties ranks and loads these first, ahead of distance. Counties not listed come after, nearest first. Only house
   * number answers use it; street-name and POI rows rank by match and distance.
   */
  regions?: readonly string[];
  /** Most hits to return (default 20). */
  limit?: number;
  /**
   * About how many matches to rank per kind, so a one-character query stays cheap (default 5000). Whole-name matches are always
   * ranked, and prefixes fill the budget before names that only contain the query.
   */
  maxCandidates?: number;
  /**
   * Also answer with whole streets (default false): street-name hits, and every street with the asked name whose number can't be
   * placed. A street is not a place to go, so journey search leaves them out, except that a number no street has still answers with
   * its streets (at their closest known number) rather than nothing, and an address whose county is still loading is kept (`pending`).
   */
  streets?: boolean;
}

/** Squared distance in scaled degrees, with longitude shrunk for Taiwan's latitude: enough to order by distance. */
function dist2(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dy = aLat - bLat;
  const dx = (aLon - bLon) * 0.91;
  return dx * dx + dy * dy;
}

/**
 * POIs holding `q` in a name or alias: every whole-name match and about `max` others, prefixes first (Candidates). `key` counts as in
 * aliasesOf's list after name (0) and English name (1).
 */
function scanPois(ix: PlaceIndex, q: string, max: number): Map<number, KeyMatch> {
  const k = ix.poiKeys;
  // one budget for all four columns, so a one-character query costs about what it does with one key column
  const c = new Candidates(max);
  scanInto(k.name, q, c);
  scanInto(k.nameEn, q, c, undefined, () => 1);
  scanInto(k.aliases, q, c, ';', (_, key) => 2 + key);
  scanInto(k.aliasesEn, q, c, ';', (poi, key) => {
    const zh = textAt(ix.pois.aliases, poi);
    return 2 + (zh ? zh.split(';').length : 0) + key;
  });
  return c.result();
}

// A house number at the end of a query: 122, 122號, 5之2, 5-2, 臨7, with an optional trailing 號, and a floor dropped (3樓, 3F, B1).
const ADDRESS_TAIL = /^(.*?)((?:臨|建)?\d+(?:號)?(?:(?:之|-)\d+)?號?)(?:(?:\d+樓|\d*[Ff]|[Bb]\d+[Ff]?|地下\d*樓?).*)?$/;
// What a full postal address puts before the city: the country and a 3-, 5- or 6-digit postcode, in either order.
// The country only where a postcode or a city or county follows, so 台灣大道 (a street in Taichung) keeps its name.
const COUNTRY = /^(?:中華民國|[臺台]灣省?)(?=\d|\p{Script=Han}{2}[市縣])/u;
const POSTCODE = /^\d{3}(?:\d{2,3})?(?=[^\d號之樓Ff-])/;
const NUMERALS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

/** A section number as the street names write it: 1 → 一, 10 → 十, 12 → 十二. */
function sectionNumeral(n: number): string {
  if (n <= 10) return NUMERALS[n]!;
  return (n >= 20 ? NUMERALS[Math.floor(n / 10)]! : '') + '十' + NUMERALS[n % 10]!;
}

// A house number typed before the street, the way it is said in English (689 民族東路): the number, then a name that does not end in one.
const FLOOR_END = /(?:\d+樓|\d+[Ff]|[Bb]\d+[Ff]?|地下\d*樓?)$/;
// (no dash form in front: 7-11 重慶南路 is a shop, not 7之11)
const NUMBER_FIRST = /^((?:臨|建)?\d+(?:號)?(?:之\d+)?號?)(\p{Script=Han}.*\D)$/u;

/** A road or street name that could go on with a section (路, 街, 大道, not one that already names its 段). */
const SECTIONED = /(?:路|街|大道)$/;
/** 一段 to 十段 (Taiwan's longest roads stop at 8), as the section after a road's name. */
const SECTION = /^(?:[一二三四五六七八九]|十)段$/;

/** 重慶南路1段 → 重慶南路一段, as the street names write sections. */
const sectionsAsNamed = (s: string): string =>
  s.replace(/(?<!\d)(\d{1,2})段/g, (_, n: string) => (Number(n) >= 1 && Number(n) <= 99 ? sectionNumeral(Number(n)) : n) + '段');

/** One reading of an address query: the text before the house number, and the number as typed. */
interface AddressSplit {
  head: string;
  typed: string;
  /** Number-first without 號, 之 or 臨 to mark it a door: only a bare street counts (100 台北市… is a postcode). */
  bare: boolean;
}

/**
 * The readings of an address query, likeliest first: drops spaces, the country and postcode in front and a floor after, and writes
 * Arabic section numbers as the street names do (重慶南路1段 → 重慶南路一段). The usual order ends in the number (重慶南路一段122號);
 * a number in front can be the house number (689 民族東路, said the English way) or a postcode, so it is read first as the house
 * number, then as a postcode: the caller keeps the first reading that names a street.
 */
function splitAddress(query: string): AddressSplit[] {
  const nfkc = query.normalize('NFKC').trim();
  // a space between two numbers ends the house number (5-2 4F is 5之2, floor 4), other spaces go
  let raw = nfkc.replace(/(\d)\s+(?=\d)/g, '$1號').replace(/\s+/g, '');
  for (let i = 0; i < 2; i++) raw = raw.replace(COUNTRY, '');
  const out: AddressSplit[] = [];
  // a floor after the street (689 民族東路 3樓, 5F, B1) goes; a 5- or 6-digit lead is always a postcode
  const f = /^\d{5,6}\D/.test(raw) ? null : NUMBER_FIRST.exec(sectionsAsNamed(raw.replace(FLOOR_END, '')));
  // before a city or district, 3 digits are a postcode (100 台北市…) unless 號, 之 or 臨 says they are the door (689號 台北市民族東路); before a
  // bare street they are the door either way
  if (f) out.push({ head: f[2]!, typed: f[1]!, bare: !/號|之|^[臨建]/.test(f[1]!) });
  let tail = raw;
  for (let i = 0; i < 2; i++) tail = tail.replace(POSTCODE, '').replace(COUNTRY, '');
  const m = ADDRESS_TAIL.exec(sectionsAsNamed(tail));
  // …B1 at the end is a basement, not house number 1
  if (m && m[1] && !/[A-Za-z]$/.test(m[1])) out.push({ head: m[1], typed: m[2]!, bare: false });
  return out;
}

/**
 * Where an ambiguous address should be looked for first: preferred counties, then nearest. Pass the same one to searchPlaces (or
 * searchAddress) and addressSources for a query, so the packs that load are the ones the hits wait for.
 */
export interface AddressRank {
  near?: { lat: number; lon: number };
  regions?: readonly string[];
}

/**
 * The streets a folded head names: every suffix that is a whole street name, longest first, stopping at the first length that names
 * any; what comes before must fit (leadFits), or be nothing when `bare`. A road typed without its section (民權東路 for 民權東路一段…
 * 六段) means every section: the number tells them apart. `names`: how many distinct names matched.
 */
function streetsNamed(ix: PlaceIndex, head: string, bare: boolean): { streets: number[]; names: number } {
  const streets: number[] = [];
  let names = 0;
  for (let cut = 0; cut < (bare ? 1 : head.length - 1) && !streets.length; cut++) {
    const key = head.slice(cut);
    const lead = head.slice(0, cut);
    // the key and, for a road, the key with any section after it, in one pass
    const found = SECTIONED.test(key)
      ? rowsStartingWith(ix.streetKeys, key, tail => tail === '' || SECTION.test(tail))
      : exactRows(ix.streetKeys, key, Infinity);
    const matched = new Set<string>();
    for (const street of found)
      if (leadFits(ix, street, lead)) {
        streets.push(street);
        matched.add(textAt(ix.addresses.streets.names, street));
      }
    names = matched.size;
  }
  return { streets, names };
}

/**
 * The streets an address query could mean, most likely first, and its house number as typed and canonical; null for a query without
 * a number. A street name is often in many districts and counties (中正路 is in all 22), so the order decides both which house
 * numbers load (neededSources) and which hits rank first: preferred counties (`regions`) first, then nearest to `near`, then table
 * order. A name in more districts than fit keeps the most likely.
 */
function addressStreets(
  ix: PlaceIndex,
  query: string,
  limit: number,
  rank: AddressRank = {},
): { streets: number[]; typed: string; number: string } | null {
  const splits = splitAddress(query).filter(sp => canonicalNumber(sp.typed));
  if (!splits.length) return null;
  let split = splits[0]!;
  let streets: number[] = [];
  let names = 0;
  for (const sp of splits) {
    ({ streets, names } = streetsNamed(ix, fold(sp.head), sp.bare));
    if (streets.length) {
      split = sp;
      break;
    }
  }
  const number = canonicalNumber(split.typed)!;
  // each section is its own name, so the cap grows with them: a missing section must not cut the right district
  streets = orderStreets(ix, streets, rank).slice(0, limit * 4 * Math.max(1, names));
  return { streets, typed: split.typed, number: numberText(...number) };
}

/** The rank of a county in `regions` (unlisted after all listed). */
function regionRank(regions: readonly string[] | undefined, region: string): number {
  const i = regions ? regions.indexOf(region) : -1;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** Nationwide streets most likely first: preferred county, then distance (streets without a point last), then table order. */
function orderStreets(ix: PlaceIndex, streets: number[], { near, regions }: AddressRank): number[] {
  const book = ix.addresses;
  if (!near && !regions?.length) return streets.sort((x, y) => Number(!book.streetLat[x]) - Number(!book.streetLat[y]) || x - y);
  // each street's key once: a common name is in hundreds of districts, and this runs on every keystroke
  const keyed = streets.map(s => ({
    s,
    r: regionRank(regions, book.sources[book.streetSource[s]!]!.region),
    d: !book.streetLat[s] ? Number.MAX_VALUE : near ? dist2(book.streetLat[s]!, book.streetLon[s]!, near.lat, near.lon) : 0,
  }));
  return keyed.sort((x, y) => x.r - y.r || x.d - y.d || x.s - y.s).map(k => k.s);
}

/**
 * The sources whose house numbers a query uses: those of its streets, most likely street first (so the budget goes to the nearest or
 * preferred counties, not the first in the table), at most `maxPacks` so that loading them all never evicts one of them (more would
 * load and evict in turn forever).
 */
function neededSources(ix: PlaceIndex, streets: number[]): number[] {
  const book = ix.addresses;
  return [...new Set(streets.map(s => book.streetSource[s]!))].slice(0, book.maxPacks);
}

/**
 * The sources whose house numbers an address query needs and that are not loaded: load them (addPack), then search again. Settles:
 * after they are loaded this returns []. Marks the needed packs that are loaded as just used, so loading the rest keeps them.
 */
export function addressSources(ix: PlaceIndex, query: string, limit = 20, rank: AddressRank = {}): number[] {
  const a = addressStreets(ix, query, limit, rank);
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
 *
 * Ranking: a placed door (exact or approximate) first, then a street answer waiting for its county's house numbers (pending: a load
 * that fails leaves it so, and it must not sit above real doors), then streets without the number (at their closest number); within
 * the first two, preferred county (`regions`), then distance to `near`, since for a street name in many places the rider almost
 * always means the one nearby, even if only estimated there; within the last, nearest district first, then closest numbers.
 */
export function searchAddress(ix: PlaceIndex, query: string, limit = 20, streets = true, rank: AddressRank = {}): AddressHit[] {
  return addressHits(ix, query, limit, streets, rank).slice(0, limit);
}

/** Whether an answer to `query` still waits for house numbers, even one ranked past `limit`: placed, it may come first. */
export function addressWaits(ix: PlaceIndex, query: string, limit = 20, rank: AddressRank = {}): boolean {
  return addressHits(ix, query, limit, false, rank).some(h => h.pending);
}

/** Every answer, best first (`limit` bounds only the streets looked at). */
function addressHits(ix: PlaceIndex, query: string, limit: number, streets: boolean, rank: AddressRank): AddressHit[] {
  const { near, regions } = rank;
  const a = addressStreets(ix, query, limit, rank);
  if (!a) return [];
  const book = ix.addresses;
  const needed = new Set(neededSources(ix, a.streets));
  const best = new Map<string, AddressHit>();
  // between two layers' closest numbers, the closer one
  const asked = canonicalNumber(a.typed);
  const gapTo = (h: AddressHit) => {
    const n = h.nearest ? canonicalNumber(h.nearest) : null;
    return n && asked ? Math.abs(n[1] - asked[1]) : Number.MAX_SAFE_INTEGER;
  };
  for (const street of a.streets) {
    const s = streetAt(book.streets, street);
    const layer = book.sources[book.streetSource[street]!]!.layer;
    const found = locate(book, street, a.typed);
    // a source past the load budget is never loaded for this query, so its hit is not waiting for anything
    const pending = found === 'not-loaded' && needed.has(book.streetSource[street]!);
    // past the load budget its number was never looked up: not a "not found", so only a street search shows it
    if (found === 'not-loaded' && !pending && !streets) continue;
    let location: AddressLocation | null = found && found !== 'not-loaded' ? found : null;
    // a number the street doesn't have: point at the closest one it does, else at the street
    const near1 = found === null ? nearestNumber(book, street, a.typed) : null;
    if (!location && near1) location = { lat: near1.lat, lon: near1.lon, precision: 'street' };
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
      ...(near1 ? { nearest: near1.number } : {}),
    };
    const key = `${s.city}\t${s.district}\t${s.street}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, hit);
      continue;
    }
    const better =
      PRECISION_RANK[hit.location.precision] - PRECISION_RANK[prev.location.precision] ||
      gapTo(hit) - gapTo(prev) ||
      (hit.layer === 'gov' ? -1 : 0) - (prev.layer === 'gov' ? -1 : 0);
    const keep = better < 0 ? hit : prev;
    // still worth loading the other source while the kept one is not exact
    best.set(key, { ...keep, pending: keep.location.precision !== 'exact' && (hit.pending || prev.pending) });
  }
  const d = (h: AddressHit) => (near ? dist2(h.location.lat, h.location.lon, near.lat, near.lon) : 0);
  const r = (h: AddressHit) => regionRank(regions, book.sources[book.streetSource[h.street]!]!.region);
  // placed, then waiting for house numbers, then the street only
  const tier = (h: AddressHit) => (h.location.precision !== 'street' ? 0 : h.pending ? 1 : 2);
  const all = [...best.values()];
  const region = (h: AddressHit) => book.sources[book.streetSource[h.street]!]!.region;
  // a number a county's streets don't have still gets an answer there (its streets, at their closest numbers); where one of that
  // county's streets has it, that is the answer and the rest are noise
  const placedIn = new Set(all.filter(h => tier(h) === 0).map(region));
  // (in journey search, only as a real door: the closest number, never a street's middle)
  const shown = all.filter(h => streets || tier(h) < 2 || (h.nearest && !placedIn.has(region(h))));
  // streets without the number: nearest district first, then within a district (sections of one road) the closest numbers, then
  // distance
  const area = (h: AddressHit) => h.city + h.district;
  const areaD = new Map<string, number>();
  for (const h of shown) if (tier(h) === 2) areaD.set(area(h), Math.min(areaD.get(area(h)) ?? Infinity, d(h)));
  const c = (h: AddressHit) => (tier(h) === 2 ? areaD.get(area(h))! : 0);
  const g = (h: AddressHit) => (tier(h) === 2 ? gapTo(h) : 0);
  return shown.sort(
    (x, y) =>
      tier(x) - tier(y) ||
      r(x) - r(y) ||
      c(x) - c(y) ||
      g(x) - g(y) ||
      d(x) - d(y) ||
      PRECISION_RANK[x.location.precision] - PRECISION_RANK[y.location.precision] ||
      Number(x.pending) - Number(y.pending),
  );
}

// A village (里, or 村 outside the cities) and neighbourhood (鄰) between the district and the street: 黎明里, 黎明里5鄰, 5鄰.
// The village holds no district or city mark, so 台中市北區光大里 does not fit a street in 中區 (北區 is not a village).
const VILLAGE = /^(?:(?:(?![區鄉鎮市])\p{Script=Han}){1,4}?[里村])?(?:[\d一二三四五六七八九十]+鄰)?$/u;

/**
 * Whether the text before a street names its city and/or district (or is empty), optionally followed by a village and
 * neighbourhood. Short forms such as 台北 for 台北市 count.
 */
function leadFits(ix: PlaceIndex, street: number, lead: string): boolean {
  if (!lead) return true;
  const a = ix.areaKeys[ix.addresses.streets.area[street]!]!;
  const short = (s: string) => (s.length > 2 ? s.slice(0, -1) : s); // 台北市 → 台北, 中正區 → 中正
  for (const c of ['', a.city, short(a.city)])
    for (const d of ['', a.district, short(a.district)]) {
      const area = c + d;
      if (area && lead.startsWith(area) && VILLAGE.test(lead.slice(area.length))) return true;
    }
  return false;
}

/** A name that says the place is closed for good or for now: 「美麗華戲院 (廢)」, 「(停業中)」. */
const CLOSED = /[(（][^()（）]*(廢|歇業|停業)[^()（）]*[)）]$/u;
/** The categories (cats.tsv) of a place whose parts are named after it: a mall's cinema and Ferris wheel, a hospital's post office. */
const WHOLE = /^(shop=(mall|department_store)|amenity=(hospital|university))$/;
/** How near its parts are: 400 m, in degrees × 100,000 squared (dist2). */
const PART_D2 = 360 ** 2;

/**
 * Searches POIs and streets by name, and house numbers when the query ends in one. Ranking: address hits first (the query asked for
 * a door), then by match quality (whole name, prefix, anywhere in the name), then a POI's own name before an alias, then distance to
 * `near`, then shorter names. A mall, hospital or university stands before the places beside it that match no better, and a closed place
 * after all others.
 */
export function searchPlaces(ix: PlaceIndex, query: string, opts: PlaceSearchOptions = {}): PlaceHit[] {
  const limit = opts.limit ?? 20;
  const max = opts.maxCandidates ?? 5000;
  const q = fold(query);
  if (!q) return [];
  // a common street name (中正路100號) is in many districts: addresses take at most half the list while places match, so they still show
  const addresses = searchAddress(ix, query, limit, opts.streets ?? false, opts);

  type Ranked = { hit: PoiHit | StreetHit; match: Match; alias: boolean; closed?: boolean; d: number; len: number; order: number };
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
      closed: CLOSED.test(names[0]!),
      d: near ? dist2(lat, lon, near.lat, near.lon) : 0,
      len: matched.length,
      order: poi,
    });
  }
  const book = ix.addresses;
  // the same street in both layers is one result: the county's own data (its point and credit), as for addresses
  const seen = new Map<string, number>();
  for (const [street, { match }] of opts.streets ? scanKeys(ix.streetKeys, q, max) : []) {
    const lat = book.streetLat[street]!;
    const lon = book.streetLon[street]!;
    if (!lat) continue;
    const s = streetAt(book.streets, street);
    const key = `${s.city}\t${s.district}\t${s.street}`;
    const layer = book.sources[book.streetSource[street]!]!.layer;
    const at = seen.get(key);
    if (at !== undefined && (layer !== 'gov' || (ranked[at]!.hit as StreetHit).layer === 'gov')) continue;
    const p = { lat, lon };
    const row: Ranked = {
      hit: { kind: 'street', street, layer, city: s.city, district: s.district, name: s.street, match, ...p },
      match,
      alias: false,
      d: near ? dist2(p.lat, p.lon, near.lat, near.lon) : 0,
      len: s.street.length,
      order: ix.pois.count + street,
    };
    if (at === undefined) seen.set(key, ranked.push(row) - 1);
    else ranked[at] = { ...row, order: ranked[at]!.order };
  }
  ranked.sort(
    (a, b) =>
      Number(!!a.closed) - Number(!!b.closed) ||
      a.match - b.match ||
      Number(a.alias) - Number(b.alias) ||
      a.d - b.d ||
      a.len - b.len ||
      a.order - b.order,
  );
  // Only those that may be shown are looked at: a short query matches thousands.
  const whole = (r: Ranked) => r.hit.kind === 'poi' && WHOLE.test(ix.pois.categories[ix.pois.category[r.hit.poi]!]!);
  for (let i = 1; i < Math.min(ranked.length, limit * 2); i++) {
    const r = ranked[i]!;
    if (r.closed || !whole(r)) continue;
    const beside = (o: Ranked) => dist2(o.hit.lat, o.hit.lon, r.hit.lat, r.hit.lon) <= PART_D2;
    const part = ranked.findIndex((o, j) => j < i && o.match === r.match && o.alias === r.alias && !whole(o) && beside(o));
    if (part >= 0) ranked.splice(part, 0, ...ranked.splice(i, 1));
  }
  // a door that is (or will be) where asked comes first; a stand-in (closest number, or a street) only after every place that matches
  // (a closest number shown while the county's own data loads is a stand-in too)
  const standIn = (h: AddressHit) => h.location.precision === 'street' && (!h.pending || !!h.nearest);
  const shown = addresses.filter(h => !standIn(h)).slice(0, Math.max(Math.ceil(limit / 2), limit - ranked.length));
  return [...shown, ...ranked.map(r => r.hit), ...addresses.filter(standIn)].slice(0, limit);
}

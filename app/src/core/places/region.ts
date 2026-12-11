// Which county or city a place query means (#700): a local, deterministic resolver over the admin gazetteer and the street table.
// It returns ranked candidates with reasons, never one forced answer; the download policy (#698) decides what to do with them.
//
// Evidence, strongest first:
//   - an explicit county or city name at the start of the query (台南市, 台南, 臺南, Tainan; 新竹 means both 新竹市 and 新竹縣);
//   - a district or township name (礁溪, 永康區), weighted by how few counties share it (東區 is in four); a short form (永康 for
//     永康區) counts for less than the full name, since it is often part of another name (Taipei's 永康街);
//   - a street name (德陽路), weighted the same way: 中正路 is in 22 counties and says nothing;
//   - a village (村里) name (墾丁, 墾丁里), weaker still;
//   - the counties of places whose name matches the whole query, when the caller passes them. Then the query is a place name and
//     the names inside it say nothing: 台南擔仔麵, a Taipei restaurant, is not read as Tainan, nor 永康牛肉麵 as Tainan's 永康區;
//   - the user's or the map's current county, a weak prior that only breaks ties.
// The weights are first guesses, to be tuned against a labelled query corpus as #700 asks; nothing here is a fixed threshold.

import { fold } from './place-search';
import type { Gazetteer } from './gazetteer';
import { regionOf } from './gazetteer';
import { streetCount } from './addrpack';
import type { AddressBook } from './address-book';
import { textAt } from './text-column';

export type RegionReason = 'county-prefix' | 'county' | 'district' | 'street' | 'village' | 'place' | 'nearby';

export interface RegionCandidate {
  region: string;
  score: number;
  /** This candidate's share of all candidates' scores, 0–1. */
  confidence: number;
  reasons: { reason: RegionReason; text: string }[];
}

/**
 * The name dictionaries map a folded name to the counties it is in, as a bit mask over `regions` (bit i = regions[i]): a number per
 * name rather than a Set, which keeps the 28k street names to a few MB.
 */
export interface RegionIndex {
  /** County codes, by bit. */
  regions: string[];
  /** Folded county names and short forms. */
  counties: Map<string, number>;
  /** Folded district and township names and short forms. */
  districts: Map<string, number>;
  /** Folded street names, lanes and alleys dropped. */
  streets: Map<string, number>;
  /** Folded village (村里) names and short forms. */
  villages: Map<string, number>;
  /** The district and village keys that are full names (永康區), not short forms (永康). */
  fullNames: Set<string>;
  /** Number of counties, for the inverse-frequency weight. */
  regionCount: number;
}

/** The counties in a mask. */
function regionsIn(ix: RegionIndex, mask: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < ix.regions.length; i++) if (mask & (1 << i)) out.push(ix.regions[i]!);
  return out;
}

/** 台南市 → 台南, 永康區 → 永康, 礁溪鄉 → 礁溪; a two-character name keeps its suffix (東區 stays 東區). */
const shortForm = (name: string): string => (name.length > 2 && /[市縣區鄉鎮村里]$/.test(name) ? name.slice(0, -1) : name);
/** "Yilan County" → "yilan", "Taoyuan City" → "taoyuan". */
const shortEn = (name: string): string => fold(name.replace(/\s+(county|city|district|township)$/i, ''));
/** 中正路514巷3弄 → 中正路. */
const baseStreet = (name: string): string => name.replace(/\d+巷.*$/, '');

export function buildRegionIndex(gaz: Gazetteer, book: AddressBook): RegionIndex {
  const regions = [...new Set(gaz.areas.filter(a => a.level === 4 && a.region).map(a => a.region))].sort();
  if (regions.length > 31) throw new Error('region index: more than 31 counties');
  const bit = new Map(regions.map((r, i) => [r, 1 << i]));
  const add = (m: Map<string, number>, key: string, region: string) => {
    const b = bit.get(region);
    if (key.length < 2 || !b) return;
    m.set(key, (m.get(key) ?? 0) | b);
  };
  const counties = new Map<string, number>();
  const districts = new Map<string, number>();
  const villages = new Map<string, number>();
  const fullNames = new Set<string>();
  for (const a of gaz.areas) {
    if (a.level === 4) {
      for (const n of [a.name, a.altName, a.shortName]) {
        if (!n) continue;
        add(counties, fold(n), a.region);
        add(counties, fold(shortForm(n)), a.region);
      }
      add(counties, fold(a.nameEn), a.region);
      add(counties, shortEn(a.nameEn), a.region);
    } else {
      const region = regionOf(gaz, a);
      const m = a.level === 9 ? villages : districts;
      for (const n of [a.name, a.altName, a.shortName]) {
        if (!n) continue;
        add(m, fold(n), region);
        add(m, fold(shortForm(n)), region);
        fullNames.add(fold(n));
      }
    }
  }
  const streetMap = new Map<string, number>();
  // a street's county is its source file's, which the release assigns by where its doors are (not by the city it is tagged with)
  const sourceRegion = book.sources.map(s => s.region);
  for (let i = 0; i < streetCount(book.streets); i++) {
    const key = fold(baseStreet(textAt(book.streets.names, i)));
    // a street must say more than a bare suffix: 路, 一路 and the like are not names
    if (key.length >= 3) add(streetMap, key, sourceRegion[book.streetSource[i]!]!);
  }
  return { regions, counties, districts, streets: streetMap, villages, fullNames, regionCount: Math.max(2, regions.length) };
}

export interface ResolveOptions {
  /** The county the user is in, or the map shows: a weak prior. */
  nearbyRegion?: string;
  /** Counties of places whose name or alias matches the whole query (one entry per place), from the caller's search. */
  placeRegions?: readonly string[];
}

type Kind = 'county' | 'district' | 'street' | 'village';

/**
 * Splits a query into the names it holds, left to right, taking the longest name at each position across all three dictionaries
 * (a county before a district before a street before a village at equal length). So 中正路 is a street, not the district 中正 plus 路, and 永康街 is
 * Taipei's street, not Tainan's 永康.
 */
function findNames(ix: RegionIndex, q: string): { kind: Kind; key: string; at: number }[] {
  const dicts: [Kind, Map<string, number>][] = [
    ['county', ix.counties],
    ['district', ix.districts],
    ['street', ix.streets],
    ['village', ix.villages],
  ];
  const out: { kind: Kind; key: string; at: number }[] = [];
  for (let at = 0; at < q.length;) {
    let best: { kind: Kind; key: string } | null = null;
    for (let len = Math.min(16, q.length - at); len >= 2 && !best; len--) {
      const key = q.slice(at, at + len);
      for (const [kind, d] of dicts)
        if (d.has(key)) {
          best = { kind, key };
          break;
        }
    }
    if (best) {
      out.push({ ...best, at });
      at += best.key.length;
    } else at++;
  }
  return out;
}

const W = { countyPrefix: 4, county: 2.5, district: 3, street: 2, village: 1, shortForm: 0.6, place: 3, nearby: 0.5 };

/** Ranked county candidates for a query, best first; empty when nothing in it points anywhere. */
export function resolveRegion(ix: RegionIndex, query: string, opts: ResolveOptions = {}): RegionCandidate[] {
  const q = fold(query);
  const scores = new Map<string, RegionCandidate>();
  const credit = (region: string, score: number, reason: RegionReason, text: string) => {
    let c = scores.get(region);
    if (!c) scores.set(region, (c = { region, score: 0, confidence: 0, reasons: [] }));
    c.score += score;
    c.reasons.push({ reason, text });
  };
  // inverse geographic frequency: 1 for a name in one county, 0 for a name in all of them
  const idf = (n: number) => Math.log(ix.regionCount / n) / Math.log(ix.regionCount);
  const places = opts.placeRegions ?? [];

  if (q && !places.length) {
    for (const { kind, key, at } of findNames(ix, q)) {
      if (kind === 'county') {
        const regions = regionsIn(ix, ix.counties.get(key)!);
        const reason = at === 0 ? 'county-prefix' : 'county';
        for (const r of regions) credit(r, (at === 0 ? W.countyPrefix : W.county) / regions.length, reason, key);
      } else {
        const regions = regionsIn(ix, (kind === 'district' ? ix.districts : kind === 'street' ? ix.streets : ix.villages).get(key)!);
        const short = kind !== 'street' && !ix.fullNames.has(key) ? W.shortForm : 1;
        for (const r of regions) credit(r, W[kind] * idf(regions.length) * short, kind, key);
      }
    }
  }
  if (places.length) {
    const counts = new Map<string, number>();
    for (const r of places) if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
    for (const [r, n] of counts) credit(r, (W.place * n) / places.length, 'place', q);
  }
  // the nearby prior only breaks ties between candidates the query itself supports
  if (opts.nearbyRegion && scores.has(opts.nearbyRegion)) credit(opts.nearbyRegion, W.nearby, 'nearby', opts.nearbyRegion);

  const out = [...scores.values()].filter(c => c.score > 0);
  const total = out.reduce((s, c) => s + c.score, 0);
  for (const c of out) c.confidence = c.score / total;
  return out.sort((a, b) => b.score - a.score || a.region.localeCompare(b.region));
}

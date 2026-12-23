// The place data once it is in memory: searching it, naming a point's district, and loading a county's house numbers when an address
// query needs them (addressSources, then addPack and search again). A chunk of its own: place-source.ts, in the launch bundle, loads it
// with the data, at the first place search.
import type { Lang } from '../core/i18n';
import { addPack, readSource } from '../core/places/address-book';
import { districtAt } from '../core/places/gazetteer';
import { addressSources, searchPlaces, type AddressRank, type PlaceHit } from '../core/places/place-search';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
import { placeRows } from '../features/search/place-rows';
import type { PlaceRow } from '../features/search/places';
import { fetchPlaceFile } from './places-fetch';

/** A train station asked for with the other words for "station" (台北火車站: 台北車站); none when the query names no such station. */
export function otherStation(q: string): string[] {
  if (/.火車站/u.test(q)) return [q.replace('火車站', '車站')];
  if (/[^火公汽]車站/u.test(q)) return [q.replace('車站', '火車站')];
  const en = /^(?!(?:rail(?:way)?|train)\s+sta)(.*?\S)\s+((?:rail(?:way)?|train)\s+)?sta(?:tion|\.)?\s*$/i.exec(q);
  return en ? ['', 'Railway ', 'Train '].map(w => `${en[1]} ${w}Station`).filter(o => o.toLowerCase() !== q.trim().toLowerCase()) : [];
}

/** `find`'s hits for a query, and for the other words for a train station: places wholly named by either first, then the query's own. */
export function findStation(q: string, limit: number, find: (q: string) => PlaceHit[]): PlaceHit[] {
  const hits = find(q);
  const seen = new Set(hits.flatMap(h => (h.kind === 'poi' ? [h.id] : [])));
  const more = otherStation(q)
    .flatMap(find)
    .filter(h => h.kind === 'poi' && !seen.has(h.id) && seen.add(h.id));
  if (!more.length) return hits;
  const whole = (h: PlaceHit) => h.kind !== 'poi' || h.match === 0;
  const rest = (h: PlaceHit) => !whole(h);
  return [...hits.filter(whole), ...more.filter(whole), ...hits.filter(rest), ...more.filter(rest)].slice(0, limit);
}

export class PlaceData {
  private readonly places: Places;
  private refining = new Set<number>();
  /** How each recent query was ranked (by limit and query: the search screen's and the trip picker's), so refine loads the house
   *  numbers of the streets that search showed. */
  private rankOf = new Map<string, AddressRank & { limit: number }>();

  constructor(
    wire: WirePlaces,
    /** Where the release files are, absolute. */
    private readonly base: string,
    /** A county's house numbers failed to load. */
    private readonly onFailed: (err: unknown) => void,
  ) {
    this.places = unpackPlaces(wire);
  }

  /** Place rows for `q`. `from`: the rider, to rank nearer places first and show distances. */
  search(q: string, lang: Lang, from: { lat: number; lon: number } | null, limit: number): PlaceRow[] {
    const near = from ? { lat: Math.round(from.lat * 1e5), lon: Math.round(from.lon * 1e5) } : undefined;
    // the search screen and the trip picker share this data, each with its own point
    const rank = { near, limit };
    const key = `${limit} ${q}`;
    this.rankOf.delete(key);
    this.rankOf.set(key, rank);
    if (this.rankOf.size > 8) this.rankOf.delete(this.rankOf.keys().next().value!);
    const hits = findStation(q, limit, o => searchPlaces(this.places.index, o, rank));
    return placeRows(this.places, hits, lang, from);
  }

  /** The district a point is in (大安區, "Da'an District"); '' outside Taiwan. */
  district(lat: number, lon: number, lang: Lang): string {
    const a = districtAt(this.places.gazetteer, Math.round(lat * 1e5), Math.round(lon * 1e5));
    return a ? (lang === 'en' && a.nameEn) || a.name : '';
  }

  /** Load the house numbers an address query needs (`limit`: the search's); resolves true when any loaded (search again for the refined rows). */
  async refine(q: string, limit: number): Promise<boolean> {
    const { index } = this.places;
    const book = index.addresses;
    let loaded = false;
    const rank = this.rankOf.get(`${limit} ${q}`);
    for (const src of addressSources(index, q, rank?.limit, rank)) {
      if (this.refining.has(src) || book.packs.has(src)) continue;
      const s = book.sources[src]!;
      this.refining.add(src);
      try {
        const tar = await fetchPlaceFile(this.base, `${s.layer}.${s.region}.addresses.tar`, 'gzip');
        addPack(book, src, readSource(tar));
        loaded = true;
      } catch (err) {
        console.warn('[tpbus] house numbers failed to load', s.layer, s.region, err);
        this.onFailed(err);
      } finally {
        this.refining.delete(src);
      }
    }
    return loaded;
  }
}

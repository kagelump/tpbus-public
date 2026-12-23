// The place data once it is in memory: searching it, naming a point's district, and loading a county's house numbers when an address
// query needs them (addressSources, then addPack and search again). A chunk of its own: place-source.ts, in the launch bundle, loads it
// with the data, at the first place search.
import type { Lang } from '../core/i18n';
import { addPack, readSource } from '../core/places/address-book';
import { districtAt } from '../core/places/gazetteer';
import { addressSources, addressWaits, searchPlaces, type AddressRank, type PlaceHit } from '../core/places/place-search';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
import { placeRowsHtml } from '../features/search/place-list';
import { placeRows } from '../features/search/place-rows';
import type { PlaceRow } from '../features/search/places';
import { PLACES_RETRY_MS, RETRY_SHOWN_MS } from './place-source';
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
  /** The house numbers loading now, by source. */
  private refining = new Map<number, Promise<void>>();
  /** When each source's house numbers last failed to load: they are not asked for again by each keystroke. */
  private failedAt = new Map<number, number>();
  private retried = false;
  /** How each recent query was ranked (by limit and query: the search screen's and the trip picker's), so refine loads the house
   *  numbers of the streets that search showed. */
  private rankOf = new Map<string, AddressRank & { limit: number }>();

  constructor(
    wire: WirePlaces,
    /** Where the release files are, absolute. */
    private readonly base: string,
    /** A county's house numbers failed to load. */
    private readonly onFailed: (err: unknown) => void,
    private readonly now = () => performance.now(),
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
    const rows = placeRows(this.places, hits, lang, from);
    const missing = this.missing(q, rank);
    if (!missing.length) return rows;
    // on every row, not only the pending ones: those come last, so a nearer address may not be among `limit` rows at all
    const numbers = missing.every(src => this.failed(src)) ? 'failed' : 'loading';
    return rows.map(r => ({ ...r, numbers }));
  }

  /** `rows` for the search list. */
  html = placeRowsHtml;

  /** The district a point is in (大安區, "Da'an District"); '' outside Taiwan. */
  district(lat: number, lon: number, lang: Lang): string {
    const a = districtAt(this.places.gazetteer, Math.round(lat * 1e5), Math.round(lon * 1e5));
    return a ? (lang === 'en' && a.nameEn) || a.name : '';
  }

  private failed(src: number): boolean {
    return this.now() - (this.failedAt.get(src) ?? -Infinity) < PLACES_RETRY_MS;
  }
  /** The sources `q` still needs house numbers from: none once every answer is as well placed as it can be. */
  private missing(q: string, rank?: AddressRank & { limit: number }): number[] {
    const { index } = this.places;
    if (!addressWaits(index, q, rank?.limit, rank)) return [];
    return addressSources(index, q, rank?.limit, rank).filter(src => !index.addresses.packs.has(src));
  }
  /** The rider asked to try again. */
  retry(): void {
    this.failedAt.clear();
    this.retried = true;
  }

  /** Load the house numbers an address query needs (`limit`: the search's); resolves true when any loaded or failed (search again for the
   *  rows as they are now). */
  async refine(q: string, limit: number): Promise<boolean> {
    const rank = this.rankOf.get(`${limit} ${q}`);
    let changed = false;
    for (const src of this.missing(q, rank)) {
      if (this.failed(src)) continue;
      // an earlier query may be loading it: this one waits for the same load, or its row would never hear of it
      let load = this.refining.get(src);
      if (!load) this.refining.set(src, (load = this.loadNumbers(src).finally(() => this.refining.delete(src))));
      await load;
      changed = true;
    }
    // Those that failed, failed together: on a slow network the first would otherwise be due again when the last fails, without end.
    if (changed) for (const src of this.missing(q, rank)) if (this.failedAt.has(src)) this.failedAt.set(src, this.now());
    return changed;
  }

  private async loadNumbers(src: number): Promise<void> {
    const book = this.places.index.addresses;
    const s = book.sources[src]!;
    const shown = this.retried && new Promise(r => setTimeout(r, RETRY_SHOWN_MS));
    this.retried = false;
    try {
      addPack(book, src, readSource(await fetchPlaceFile(this.base, `${s.layer}.${s.region}.addresses.tar`, 'gzip')));
    } catch (err) {
      console.warn('[tpbus] house numbers failed to load', s.layer, s.region, err);
      this.onFailed(err);
      await shown;
      this.failedAt.set(src, this.now());
    }
  }
}

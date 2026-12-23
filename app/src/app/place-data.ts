// The place data once it is in memory: searching it, naming a point's district, and loading a county's house numbers when an address
// query needs them (addressSources, then addPack and search again). A chunk of its own: place-source.ts, in the launch bundle, loads it
// with the data, at the first place search.
import type { Lang } from '../core/i18n';
import { addPack, readSource } from '../core/places/address-book';
import { districtAt } from '../core/places/gazetteer';
import { addressSources, searchPlaces, type AddressRank } from '../core/places/place-search';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
import { placeRowsHtml } from '../features/search/place-list';
import { placeRows } from '../features/search/place-rows';
import type { PlaceRow } from '../features/search/places';
import { PLACES_RETRY_MS, RETRY_SHOWN_MS } from './place-source';
import { fetchPlaceFile } from './places-fetch';

export class PlaceData {
  private readonly places: Places;
  /** The house numbers loading now, by source. */
  private refining = new Map<number, Promise<void>>();
  /** When house numbers last failed to load: their rows say so, and are not asked for again by each keystroke. */
  private failedAt = -Infinity;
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
    const rows = placeRows(this.places, searchPlaces(this.places.index, q, rank), lang, from);
    return this.failed ? rows.map(r => (r.pending ? { ...r, failed: true } : r)) : rows;
  }

  /** `rows` for the search list. */
  html = placeRowsHtml;

  /** The district a point is in (大安區, "Da'an District"); '' outside Taiwan. */
  district(lat: number, lon: number, lang: Lang): string {
    const a = districtAt(this.places.gazetteer, Math.round(lat * 1e5), Math.round(lon * 1e5));
    return a ? (lang === 'en' && a.nameEn) || a.name : '';
  }

  private get failed(): boolean {
    return this.now() - this.failedAt < PLACES_RETRY_MS;
  }
  /** The rider asked to try again. */
  retry(): void {
    this.failedAt = -Infinity;
    this.retried = true;
  }

  /** Load the house numbers an address query needs (`limit`: the search's); resolves true when any loaded or failed (search again for the
   *  rows as they are now). */
  async refine(q: string, limit: number): Promise<boolean> {
    if (this.failed) return false;
    const { index } = this.places;
    const book = index.addresses;
    let changed = false;
    const rank = this.rankOf.get(`${limit} ${q}`);
    for (const src of addressSources(index, q, rank?.limit, rank)) {
      if (book.packs.has(src)) continue;
      // an earlier query may be loading it: this one waits for the same load, or its row would never hear of it
      let load = this.refining.get(src);
      if (!load) this.refining.set(src, (load = this.loadNumbers(src).finally(() => this.refining.delete(src))));
      await load;
      changed = true;
    }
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
      this.failedAt = this.now();
    }
  }
}

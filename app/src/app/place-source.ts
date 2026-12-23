// The place data for search, shipped inside the app (public/places/, scripts/build-places.mjs; Ryan, 2026-12-11) and loaded on demand (Ryan, 2026-12-11: at the first place search, not at launch; a short loading line is
// fine). It is built in a throwaway worker (places-worker.ts) and unpacked here; a county's house numbers load when an address query
// needs them (addressSources, then addPack and search again). v1 reads Taipei's and New Taipei's files only.
import type { Lang } from '../core/i18n';
import { addPack, readSource, type AddressLayer } from '../core/places/address-book';
import { districtAt } from '../core/places/gazetteer';
import { addressSources, searchPlaces, type AddressRank } from '../core/places/place-search';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
import { placeRows, type PlaceRow, type PlaceState } from '../features/search/places';
import { fetchPlaceFile } from './places-fetch';

/** The counties whose place files v1 loads (where the bus data is). */
const V1_REGIONS = ['TPE', 'NWT'];

export class PlaceSource {
  private places: Places | null = null;
  private loading: Promise<void> | null = null;
  private failed = false;
  private refining = new Set<number>();
  /** How each recent query was ranked (by limit and query: the search screen's and the trip picker's), so refine loads the house
   *  numbers of the streets that search showed. */
  private rankOf = new Map<string, AddressRank & { limit: number }>();
  /** A place file failed to load (the app reports it as `static_data_failed`). */
  onFailed: (err: unknown) => void = () => {};

  constructor(
    private readonly d: {
      /** Where the release files are (config PLACES_BASE). */
      base: string;
      /** The data arrived or failed: show the section again. */
      changed(): void;
    },
  ) {}

  get state(): PlaceState | 'idle' {
    return this.places ? 'ready' : this.failed ? 'failed' : this.loading ? 'loading' : 'idle';
  }

  /** Start loading, once. */
  ensure(): Promise<void> {
    return (this.loading ??= this.load().then(
      p => {
        this.places = p;
        this.d.changed();
      },
      err => {
        this.failed = true;
        console.warn('[tpbus] place data failed to load', err);
        this.onFailed(err);
        this.d.changed();
      },
    ));
  }

  private async load(): Promise<Places> {
    const base = new URL(this.d.base, location.href).href;
    const m = (await (await fetch(base + 'manifest.json')).json()) as {
      files: Record<string, { layer: AddressLayer; region: string; kind: string; encoding: string }>;
    };
    const sources = Object.values(m.files)
      .filter(f => f.kind === 'addresses' && f.encoding === 'none' && V1_REGIONS.includes(f.region))
      .map(f => ({ layer: f.layer, region: f.region }));
    const worker = new Worker(new URL('./places-worker.ts', import.meta.url), { type: 'module' });
    try {
      const msg = await new Promise<{ wire?: WirePlaces; error?: string }>((res, rej) => {
        worker.onmessage = e => res(e.data);
        worker.onerror = e => rej(new Error(e.message));
        worker.postMessage({ base, brotli: 'gzip', sources, poiRegions: V1_REGIONS });
      });
      if (!msg.wire) throw new Error(msg.error ?? 'no place data');
      return unpackPlaces(msg.wire);
    } finally {
      worker.terminate();
    }
  }

  /** Place rows for `q` (none until the data is in). `from`: the rider, to rank nearer places first and show distances. */
  search(q: string, lang: Lang, from: { lat: number; lon: number } | null, limit = 8): PlaceRow[] {
    const p = this.places;
    if (!p) return [];
    const near = from ? { lat: Math.round(from.lat * 1e5), lon: Math.round(from.lon * 1e5) } : undefined;
    // the search screen and the trip picker share this source, each with its own point
    const rank = { near, limit };
    const key = `${limit} ${q}`;
    this.rankOf.delete(key);
    this.rankOf.set(key, rank);
    if (this.rankOf.size > 8) this.rankOf.delete(this.rankOf.keys().next().value!);
    return placeRows(p, searchPlaces(p.index, q, rank), lang, from);
  }

  /** The district a point is in (大安區, "Da'an District"); '' until the data is in, or outside Taiwan. */
  district(lat: number, lon: number, lang: Lang): string {
    const a = this.places && districtAt(this.places.gazetteer, Math.round(lat * 1e5), Math.round(lon * 1e5));
    return a ? (lang === 'en' && a.nameEn) || a.name : '';
  }

  /** Load the house numbers an address query needs (`limit`: the search's); resolves true when any loaded (search again for the refined rows). */
  async refine(q: string, limit = 8): Promise<boolean> {
    const p = this.places;
    if (!p) return false;
    const book = p.index.addresses;
    const base = new URL(this.d.base, location.href).href;
    let loaded = false;
    const rank = this.rankOf.get(`${limit} ${q}`);
    for (const src of addressSources(p.index, q, rank?.limit, rank)) {
      if (this.refining.has(src) || book.packs.has(src)) continue;
      const s = book.sources[src]!;
      this.refining.add(src);
      try {
        const tar = await fetchPlaceFile(base, `${s.layer}.${s.region}.addresses.tar`, 'gzip');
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

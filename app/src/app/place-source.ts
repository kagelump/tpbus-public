// The place data for search, shipped inside the app (public/places/, scripts/build-places.mjs; Ryan, 2026-12-11) and loaded on demand (Ryan, 2026-12-11: at the first place search, not at launch; a short loading line is
// fine). It is built in a throwaway worker (places-worker.ts) while the code that reads it loads beside it (place-data.ts, a chunk of its
// own), so the launch bundle carries only this. v1 reads Taipei's and New Taipei's files only.
import type { Lang } from '../core/i18n';
import type { AddressLayer } from '../core/places/address-book';
import type { WirePlaces } from '../core/places/transfer';
import type { PlaceRow, PlaceState } from '../features/search/places';
import type { PlaceListHtml } from '../features/search/place-list';
import type { PlaceData } from './place-data';

/** The counties whose place files v1 loads (where the bus data is). */
const V1_REGIONS = ['TPE', 'NWT'];
/** After a failed load, a search this much later tries again (offline, or a web page older than the files on its host). */
export const PLACES_RETRY_MS = 10_000;
/** Another try that fails at once would look like a dead button: it says it is loading for at least this long. */
export const RETRY_SHOWN_MS = 600;

export class PlaceSource {
  private data: PlaceData | null = null;
  private loading: Promise<void> | null = null;
  private failedAt = -Infinity;
  /** A place file failed to load (the app reports it as `static_data_failed`). */
  onFailed: (err: unknown) => void = () => {};

  constructor(
    private readonly d: {
      /** Where the release files are (config PLACES_BASE). */
      base: string;
      /** The data arrived or failed: show the section again. */
      changed(): void;
    },
    private readonly importChunk: () => Promise<{ PlaceData: typeof PlaceData }> = () => import('./place-data'),
    private readonly now = () => performance.now(),
  ) {}

  get state(): PlaceState | 'idle' {
    if (this.data) return 'ready';
    if (this.loading) return 'loading';
    return this.now() - this.failedAt < PLACES_RETRY_MS ? 'failed' : 'idle';
  }

  /** 再試一次: load again what failed to, without waiting PLACES_RETRY_MS. */
  retry(): void {
    if (this.data) this.data.retry();
    else void this.ensure();
  }

  /** Start loading, once; again only after a load failed. */
  ensure(): Promise<void> {
    const shown = this.failedAt > 0 && new Promise(r => setTimeout(r, RETRY_SHOWN_MS));
    return (this.loading ??= this.load().then(
      data => {
        this.data = data;
        this.d.changed();
      },
      async err => {
        await shown;
        this.loading = null;
        this.failedAt = this.now();
        console.warn('[tpbus] place data failed to load', err);
        this.onFailed(err);
        this.d.changed();
      },
    ));
  }

  private async load(): Promise<PlaceData> {
    const base = new URL(this.d.base, location.href).href;
    const [chunk, wire] = await Promise.all([this.importChunk(), this.build(base)]);
    return new chunk.PlaceData(wire, base, err => this.onFailed(err));
  }

  private async build(base: string): Promise<WirePlaces> {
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
      return msg.wire;
    } finally {
      worker.terminate();
    }
  }

  /** Place rows for `q` (none until the data is in). `from`: the rider, to rank nearer places first and show distances. */
  search(q: string, lang: Lang, from: { lat: number; lon: number } | null, limit = 8): PlaceRow[] {
    return this.data?.search(q, lang, from, limit) ?? [];
  }

  /** `rows` as the search list draws them. */
  html(rows: readonly PlaceRow[], lang: Lang, lead: boolean): PlaceListHtml {
    return this.data?.html(rows, lang, lead) ?? { lead: '', rest: '', credit: '' };
  }

  /** The district a point is in (大安區, "Da'an District"); '' until the data is in, or outside Taiwan. */
  district(lat: number, lon: number, lang: Lang): string {
    return this.data?.district(lat, lon, lang) ?? '';
  }

  /** Load the house numbers an address query needs (`limit`: the search's); resolves true when any loaded or failed (search again). */
  async refine(q: string, limit = 8): Promise<boolean> {
    return this.data?.refine(q, limit) ?? false;
  }
}

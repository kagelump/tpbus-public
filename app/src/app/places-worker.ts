// Builds the place data off the page (core/places/transfer.ts says why): fetches the release files, undoes Brotli when asked, builds
// the tables, and posts them back as transferred buffers. The page terminates the worker once it has them, so the garbage of building
// goes with it.
import type { AddressLayer, SourceFile } from '../core/places/address-book';
import { buildPlaces, packPlaces } from '../core/places/transfer';
import { fetchPlaceFile as fetchFile } from './places-fetch';

export interface PlacesWorkerRequest {
  /** URL prefix of the files. */
  base: string;
  /** true: fetch `<name>.br` and decompress it in the WebView (DecompressionStream 'brotli'); 'gzip': `<name>.gz` (the app's copy). */
  brotli: boolean | 'gzip';
  /** The address files to read (`<layer>.<region>.addresses.tar`), in order. */
  sources: { layer: AddressLayer; region: string }[];
  /** The POI files to read (`osm.<region>.pois.tar`): ['TPE', 'NWT'] for v1, ['TW'] for all of Taiwan. */
  poiRegions: string[];
}

export interface PlacesWorkerTimings {
  fetchMs: number;
  buildMs: number;
  packMs: number;
}

self.onmessage = async (e: MessageEvent<PlacesWorkerRequest>) => {
  try {
    const { base, brotli, sources, poiRegions } = e.data;
    const t0 = performance.now();
    let fetchMs = 0;
    const timed = async (name: string) => {
      const t = performance.now();
      const bytes = await fetchFile(base, name, brotli);
      fetchMs += performance.now() - t;
      return bytes;
    };
    async function* addresses(): AsyncGenerator<SourceFile> {
      for (const s of sources) yield { ...s, tar: await timed(`${s.layer}.${s.region}.addresses.tar`) };
    }
    async function* pois(): AsyncGenerator<Uint8Array> {
      for (const r of poiRegions) yield await timed(`osm.${r}.pois.tar`);
    }
    const places = await buildPlaces({
      addresses: addresses(),
      pois: pois(),
      admin: () => timed('osm.TW.admin.tar'),
    });
    const t2 = performance.now();
    const { wire, transfer } = packPlaces(places);
    const timings: PlacesWorkerTimings = { fetchMs, buildMs: t2 - t0 - fetchMs, packMs: performance.now() - t2 };
    (self as unknown as Worker).postMessage({ wire, timings }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: String((err as Error)?.message ?? err) });
  }
};

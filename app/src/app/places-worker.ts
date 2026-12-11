// Builds the place data off the page (core/places/transfer.ts says why): fetches the release files, undoes Brotli when asked, builds
// the tables, and posts them back as transferred buffers. The page terminates the worker once it has them, so the garbage of building
// goes with it.
import { buildPlaces, packPlaces } from '../core/places/transfer';

export interface PlacesWorkerRequest {
  /** URL prefix of the files. */
  base: string;
  /** Fetch `<name>.br` and decompress it in the WebView (DecompressionStream 'brotli'). */
  brotli: boolean;
}

export interface PlacesWorkerTimings {
  fetchMs: number;
  buildMs: number;
  packMs: number;
}

async function fetchFile(base: string, name: string, brotli: boolean): Promise<Uint8Array> {
  const res = await fetch(base + name + (brotli ? '.br' : ''));
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
  const body = brotli ? res.body.pipeThrough(new DecompressionStream('brotli' as CompressionFormat)) : res.body;
  return new Uint8Array(await new Response(body).arrayBuffer());
}

self.onmessage = async (e: MessageEvent<PlacesWorkerRequest>) => {
  try {
    const { base, brotli } = e.data;
    const t0 = performance.now();
    let fetchMs = 0;
    const places = await buildPlaces(async kind => {
      const t = performance.now();
      const bytes = await fetchFile(base, `osm.TW.${kind}.tar`, brotli);
      fetchMs += performance.now() - t;
      return bytes;
    });
    const t2 = performance.now();
    const { wire, transfer } = packPlaces(places);
    const timings: PlacesWorkerTimings = { fetchMs, buildMs: t2 - t0 - fetchMs, packMs: performance.now() - t2 };
    (self as unknown as Worker).postMessage({ wire, timings }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: String((err as Error)?.message ?? err) });
  }
};

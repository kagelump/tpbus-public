// Fetches one tpbus-geodata release file, undoing Brotli in the WebView when asked (`<name>.br`, DecompressionStream 'brotli', which
// iOS 18's WebKit has). Shared by the places worker and the page, which loads a county's house numbers on demand.
//
// The app's own copy (public/places/, scripts/build-places.mjs) is gzipped (`<name>.gz`), which every supported WebView inflates.
export type PlaceFileEncoding = 'br' | 'gzip' | 'none';

export async function fetchPlaceFile(base: string, name: string, encoding: boolean | PlaceFileEncoding): Promise<Uint8Array> {
  const enc: PlaceFileEncoding = encoding === true ? 'br' : encoding === false ? 'none' : encoding;
  const res = await fetch(base + name + (enc === 'br' ? '.br' : enc === 'gzip' ? '.gz' : ''));
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
  if (enc === 'br') return bytesOf(res.body.pipeThrough(new DecompressionStream('brotli' as CompressionFormat)));
  const bytes = await bytesOf(res.body);
  // A server may already have inflated a `.gz` (Vite's dev server sends it with Content-Encoding: gzip): inflate only gzip bytes.
  if (enc === 'gzip' && bytes[0] === 0x1f && bytes[1] === 0x8b)
    return bytesOf(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')));
  return bytes;
}

async function bytesOf(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(body).arrayBuffer());
}

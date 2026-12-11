// Fetches one tpbus-geodata release file, undoing Brotli in the WebView when asked (`<name>.br`, DecompressionStream 'brotli', which
// iOS 18's WebKit has). Shared by the places worker and the page, which loads a county's house numbers on demand.
export async function fetchPlaceFile(base: string, name: string, brotli: boolean): Promise<Uint8Array> {
  const res = await fetch(base + name + (brotli ? '.br' : ''));
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
  const body = brotli ? res.body.pipeThrough(new DecompressionStream('brotli' as CompressionFormat)) : res.body;
  return new Uint8Array(await new Response(body).arrayBuffer());
}

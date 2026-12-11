// Loads the walking graph (tpbus-geodata walkpack `osm.TPE-NWT.walk.bin`) and wraps it as the routed WalkProvider. The app ships a
// gzipped copy (public/walk/, scripts/build-walk.mjs, config WALK_BASE); the planner loads it on its first plan and keeps straight-line
// walks until it is in, or if it fails. About 12 MB in memory as the file plus about 15 MB of search tables, built in ~0.3 s (Node).
import { WalkGraph } from '../core/walking/graph';
import { readWalkPack } from '../core/walking/pack';
import { routedWalks, type WalkProvider } from '../core/walking/provider';
import { fetchPlaceFile, type PlaceFileEncoding } from './places-fetch';

export const WALK_PACK = 'osm.TPE-NWT.walk.bin';

export async function loadWalkProvider(base: string, encoding: PlaceFileEncoding = 'gzip'): Promise<WalkProvider> {
  const bytes = await fetchPlaceFile(new URL(base, location.href).href, WALK_PACK, encoding);
  // readWalkPack makes typed-array views over the bytes, which must start on a 4-byte boundary of their own buffer
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer;
  const buf = own ? (bytes.buffer as ArrayBuffer) : bytes.slice().buffer;
  return routedWalks(new WalkGraph(readWalkPack(buf)));
}
